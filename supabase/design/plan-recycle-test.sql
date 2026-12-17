-- Disposable isolated regression for the plan recycle bin. Rolls back.
begin;
do $$begin
 if exists(select from public.profiles) or exists(select from auth.users) then
   raise exception '计划回收站测试仅允许在无账号的隔离数据库运行';
 end if;
end $$;
create temporary table actors(employee uuid,leader uuid,outsider uuid,admin_id uuid,d date);
insert into actors select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today();
insert into auth.users(id,email) select fixture_users.id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from (select unnest(array[employee,leader,outsider,admin_id]) from actors) as fixture_users(id);
insert into public.profiles(id,display_name,is_leader,is_admin) select employee,'plan employee',false,false from actors union all select leader,'plan supervisor',true,false from actors union all select outsider,'plan outsider',true,false from actors union all select admin_id,'plan administrator',false,false from actors;
do $$begin
 if exists(select 1 from pg_trigger where tgrelid='public.profiles'::regclass and tgname='guard_sole_admin_profile') then
  alter table public.profiles disable trigger guard_sole_admin_profile;
 end if;
end $$;
update public.profiles set is_admin=true where id=(select admin_id from actors);
do $$begin
 if exists(select 1 from pg_trigger where tgrelid='public.profiles'::regclass and tgname='guard_sole_admin_profile') then
  alter table public.profiles enable trigger guard_sole_admin_profile;
 end if;
end $$;
insert into acf_private.system_owner(user_id) select admin_id from actors;
-- A past formal plan, deleted later to exercise re-request after deletion.
insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
 select employee,d-14,d-8,1,'[{"content":"past one"}]'::jsonb,employee from actors;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
grant select on actors to authenticated;
set local role authenticated;
do $test$
declare f actors; targets jsonb; bin uuid; req uuid; who uuid; tokens uuid[]; rev integer;
begin
 select * into f from actors;
 -- Employee submits a two-item plan for the current period.
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 -- Submit sequentially so item order is deterministic.
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d,'period_end',f.d+6,'content','first'));
 select array_agg(change_token) into tokens from public.my_plan_drafts();
 if public.submit_plan_drafts(tokens)<>1 then raise exception 'plan submission failed';end if;
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d,'period_end',f.d+6,'content','second'));
 select array_agg(change_token) into tokens from public.my_plan_drafts();
 if public.submit_plan_drafts(tokens)<>1 then raise exception 'plan submission failed';end if;
 req:=public.request_plan_change(f.d,f.d+6,2,'[{"content":"first"},{"content":"changed"}]'::jsonb,'please');
 targets=jsonb_build_array(jsonb_build_object('user_id',f.employee,'period_start',f.d,'period_end',f.d+6,'revision',2,'item_index',0));
 foreach who in array array[f.employee,f.leader,f.outsider] loop
  perform set_config('request.jwt.claim.sub',who::text,true);
  begin perform public.delete_plan_reports(targets,'','selection');raise exception 'unauthorized plan deletion accepted';
  exception when raise_exception then if sqlerrm<>'没有该员工的计划管理权限' then raise;end if;end;
 end loop;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_manage_reports',true);
 perform public.set_operation_grant(f.leader,'can_restore_reports',true);
 -- Delete one item: remainder stays effective, pending request is cancelled.
 perform public.delete_plan_reports(targets,'wrong item','selection');
 if (select items from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d)<>'[{"content":"second"}]'::jsonb
 then raise exception 'remaining plan items mismatch';end if;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if not exists(select from public.my_plan_requests('cancelled') where id=req) then raise exception 'pending plan request survived deletion';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 select id into strict bin from public.plan_recycle_bin where user_id=f.employee;
 if (select items from public.plan_recycle_bin where id=bin)<>'[{"content":"first"}]'::jsonb then raise exception 'recycle item mismatch';end if;
 begin perform public.purge_plan_reports(array[bin],false);raise exception 'supervisor plan purge accepted';
 exception when raise_exception then if sqlerrm<>'没有所选记录的永久删除权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select from public.plan_recycle_bin where id=bin) then raise exception 'plan recycle leak';end if;
 -- Restore the item; original order returns.
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select from public.restore_current_plan(bin)) then raise exception 'missing plan restore context';end if;
 perform public.restore_plan_reports(jsonb_build_array(jsonb_build_object('id',bin)));
 if (select items from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d)<>'[{"content":"first"},{"content":"second"}]'::jsonb
 then raise exception 'plan restore order mismatch';end if;
 -- Delete the whole plan: it disappears from personal, team and manageable views.
 select revision into strict rev from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d;
 perform public.delete_plan_reports(
  jsonb_build_array(jsonb_build_object('user_id',f.employee,'period_start',f.d,'period_end',f.d+6,'revision',rev)),null,'selection');
 if exists(select from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d) then raise exception 'deleted plan still manageable';end if;
 if exists(select from public.team_plan_versions(f.d,f.d+6) where user_id=f.employee and period_start=f.d) then raise exception 'deleted plan still in team view';end if;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if exists(select from public.my_plan_versions(f.d,f.d+6) where period_start=f.d) then raise exception 'deleted plan still personal';end if;
 -- A fresh submission after deletion makes whole-entry restore conflict;
 -- selected positions append instead, leaving the rest in the bin.
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d,'period_end',f.d+6,'content','third'));
 select array_agg(change_token) into tokens from public.my_plan_drafts();
 if public.submit_plan_drafts(tokens)<>1 then raise exception 'resubmission failed';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 select id into strict bin from public.plan_recycle_bin where user_id=f.employee and period_start=f.d;
 begin perform public.restore_plan_reports(jsonb_build_array(jsonb_build_object('id',bin)));raise exception 'conflicting plan restore accepted';
 exception when raise_exception then if sqlerrm not like '恢复冲突%' then raise;end if;end;
 select revision into strict rev from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d;
 perform public.restore_plan_reports(jsonb_build_array(jsonb_build_object('id',bin,'expected_revision',rev,'positions',array[0])));
 if (select items from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d)<>'[{"content":"third"},{"content":"first"}]'::jsonb
 then raise exception 'partial plan restore mismatch';end if;
 if (select items from public.plan_recycle_bin where id=bin)<>'[{"content":"second"}]'::jsonb then raise exception 'partial restore remainder mismatch';end if;
 select revision into strict rev from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d;
 perform public.restore_plan_reports(jsonb_build_array(jsonb_build_object('id',bin,'expected_revision',rev,'positions',array[0])));
 if exists(select from public.plan_recycle_bin where id=bin) then raise exception 'restored entry still in bin';end if;
 -- Purge scrubs historical snapshots once nothing recoverable remains.
 select revision into strict rev from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d;
 perform public.delete_plan_reports(
  jsonb_build_array(jsonb_build_object('user_id',f.employee,'period_start',f.d,'period_end',f.d+6,'revision',rev)),null,'selection');
 select id into strict bin from public.plan_recycle_bin where user_id=f.employee and period_start=f.d;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_purge_reports',true);
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select from public.purgeable_plan_recycle_entries() where id=bin) then raise exception 'missing purgeable plan entry';end if;
 begin perform public.purge_plan_reports(array[bin],true);raise exception 'non-admin clear bin accepted';
 exception when raise_exception then if sqlerrm<>'没有所选记录的永久删除权限' then raise;end if;end;
 perform public.purge_plan_reports(array[bin],false);
 if exists(select from public.plan_recycle_bin where id=bin) then raise exception 'purged plan entry remains';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 if exists(select from public.manageable_plan_versions() where user_id=f.employee and period_start=f.d)
 then raise exception 'purged plan snapshot remains';end if;
 if not exists(select from public.report_management_logs where user_id=f.employee and operation='plan_purge')
 or not exists(select from public.report_management_logs where user_id=f.employee and operation='plan_delete_item')
 or not exists(select from public.report_management_logs where user_id=f.employee and operation='plan_restore')
 then raise exception 'missing plan management audit';end if;
 -- Export needs the export capability on top of team view.
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d+7,'period_end',f.d+13,'content','next week'));
 select array_agg(change_token) into tokens from public.my_plan_drafts();
 if public.submit_plan_drafts(tokens)<>1 then raise exception 'second period submission failed';end if;
 -- Leaders hold team view/export by role; a plain employee does not.
 begin perform public.exportable_plan_versions(f.d,f.d+13);raise exception 'export without capability accepted';
 exception when raise_exception then if sqlerrm<>'没有导出权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select from public.exportable_plan_versions(f.d,f.d+13) where user_id=f.employee and period_start=f.d+7)
 then raise exception 'exportable plan missing';end if;
 -- Deleted past plan: employee re-requests against effective revision 0
 -- and approval lands on top of the deletion revision.
 perform public.delete_plan_reports(
  jsonb_build_array(jsonb_build_object('user_id',f.employee,'period_start',f.d-14,'period_end',f.d-8,'revision',1)),null,'selection');
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 req:=public.request_plan_change(f.d-14,f.d-8,0,'[{"content":"past again"}]'::jsonb,'late');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_plan_request(req,'approved');
 if (select items from public.team_plan_versions(f.d-14,f.d-8) where user_id=f.employee)<>'[{"content":"past again"}]'::jsonb
 then raise exception 're-request after deletion mismatch';end if;
end $test$;
reset role;
-- Expiry: entries older than 30 days are purged by the scheduled job,
-- with the system actor in the audit log.
update public.plan_recycle_bin set deleted_at=now()-interval '31 days' where true;
select set_config('request.jwt.claim.sub','',true);
do $expire$
declare n integer;
begin
 n:=acf_private.purge_expired_plans();
 if n<1 then raise exception 'expired plan entries not purged';end if;
 if exists(select from public.plan_recycle_bin) then raise exception 'expired plan entry remains';end if;
 if not exists(select from public.report_management_logs where operation='plan_expire' and actor_name='系统')
 then raise exception 'missing plan expiry audit';end if;
 -- The expired entry's items are scrubbed from historical snapshots.
 if exists(select from public.plan_versions v cross join lateral jsonb_array_elements(v.items) item
           where item->>'content' in ('past one','first','second','third'))
 then raise exception 'purged plan snapshot remains';end if;
end $expire$;
rollback;

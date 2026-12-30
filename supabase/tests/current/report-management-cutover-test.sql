-- Run only on an empty, isolated test database. This test exercises system reset.
begin;
do $$begin
 if exists(select from public.profiles) or exists(select from auth.users) then
   raise exception '系统重置测试仅允许在无账号的隔离数据库运行';
 end if;
end $$;
create temporary table actors(employee uuid,leader uuid,outsider uuid,admin_id uuid,session_id uuid,d date,items jsonb);
insert into actors select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today(),
 '[{"shift":"日班","area":"","line":"","job":"first","hours":2,"status":"完成","note":""},{"shift":"日班","area":"","line":"","job":"second","hours":3,"status":"完成","note":""}]'::jsonb;
insert into auth.users(id,email) select fixture_users.id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from (select unnest(array[employee,leader,outsider,admin_id]) from actors) as fixture_users(id);
insert into public.profiles(id,display_name,is_leader,is_admin) select employee,'test employee',false,false from actors union all select leader,'test supervisor',true,false from actors union all select outsider,'test outsider',true,false from actors union all select admin_id,'test administrator',false,true from actors;
insert into acf_private.system_owner(user_id) select admin_id from actors;
insert into public.report_versions select employee,d-i,1,items,now(),employee,now() from actors cross join generate_series(0,2)i;
update actors a set items=(select r.items from public.report_versions r where r.user_id=a.employee and r.work_date=a.d);
-- Seed non-report business data before reducing privileges: prove it is removed.
insert into public.plan_drafts(user_id,period_start,period_end,content)
 select employee,d,d,'reset test plan' from actors;
insert into public.publications(kind,current_version,original_publisher)
 select 'notice',1,admin_id from actors;
select set_config('request.headers' ,jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
grant select on actors to authenticated;
set local role authenticated;
do $test$
declare f actors; targets jsonb; bin uuid; ticket jsonb; req uuid; who uuid; prior uuid; employee_count integer;
begin
 select * into f from actors;
 targets=jsonb_build_array(jsonb_build_object('user_id',f.employee,'work_date',f.d,'revision',1,'item_index',0));
 foreach who in array array[f.employee,f.leader,f.outsider] loop
  perform set_config('request.jwt.claim.sub',who::text,true);
  begin perform public.delete_work_reports(targets,'','selection');raise exception 'unauthorized deletion accepted';
  exception when raise_exception then if sqlerrm<>'没有该员工的报表管理权限' then raise;end if;end;
  begin perform public.reset_report_system(gen_random_uuid(),'确认重置');raise exception 'unauthorized reset accepted';
  exception when raise_exception then if sqlerrm<>'需要管理员确认重置' then raise;end if;end;
 end loop;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 insert into public.work_drafts(work_date,shift,job,hours,status) values(f.d,'日班','private',1,'完成');
 req=public.request_report_change(f.d,1,f.items,null,'{}');
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_manage_reports',true);
 perform public.set_operation_grant(f.leader,'can_restore_reports',true);
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 begin perform public.delete_work_reports(targets,'','selection');raise exception 'ungranted deletion accepted';
 exception when raise_exception then if sqlerrm<>'没有该员工的报表管理权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.delete_work_reports(targets,'','selection');
 if (select items from public.manageable_work_reports() where user_id=f.employee and work_date=f.d)<>f.items-0 then raise exception 'remaining items mismatch';end if;
 if not exists(select from public.report_requests where id=req and status='cancelled' and cancellation_reason is not null) then raise exception 'pending request survived deletion';end if;
 begin perform public.decide_report_request(req,'approved');raise exception 'cancelled request approved';
 exception when raise_exception then if sqlerrm<>'申请已处理' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if exists(select from public.work_drafts) then raise exception 'manager draft leak';end if;
 select id into strict bin from public.report_recycle_bin where user_id=f.employee;
 begin perform public.purge_work_reports(array[bin],false);raise exception 'supervisor purge accepted';
 exception when raise_exception then if sqlerrm<>'没有所选记录的永久删除权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_restore_reports',false);
 perform public.set_operation_grant(f.leader,'can_purge_reports',true);
 perform public.set_operation_grant(f.leader,'can_read_logs',true);
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select from public.purgeable_recycle_entries() where id=bin) or not exists(select from public.report_management_logs where user_id=f.employee) then raise exception 'missing scoped capabilities';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_purge_reports',false);
 perform public.set_operation_grant(f.leader,'can_read_logs',false);
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if exists(select from public.report_recycle_bin where id=bin) then raise exception 'delete-only recycle access'; end if;
 begin perform public.restore_work_reports(jsonb_build_array(jsonb_build_object('id',bin)));raise exception 'delete-only restore accepted';
 exception when raise_exception then if sqlerrm<>'无权恢复或记录已失效' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_manage_reports',false);
 perform public.set_operation_grant(f.leader,'can_restore_reports',true);
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select from public.restore_current_report(bin)) then raise exception 'missing restore context'; end if;
 begin perform public.delete_work_reports(targets,'','selection');raise exception 'restore-only delete accepted';
 exception when raise_exception then if sqlerrm<>'没有该员工的报表管理权限' then raise;end if;end;
 perform public.restore_work_reports(jsonb_build_array(jsonb_build_object('id',bin)));
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_manage_reports',true);
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if (select items from public.manageable_work_reports() where user_id=f.employee and work_date=f.d)<>f.items then raise exception 'restore order mismatch';end if;
 select jsonb_agg(jsonb_build_object('user_id',user_id,'work_date',work_date,'revision',revision)) into targets from public.manageable_work_reports() where user_id=f.employee;
 perform public.delete_work_reports(targets,null,'scope');
 if exists(select from public.manageable_work_reports() where user_id=f.employee) then raise exception 'empty date still visible';end if;
 select jsonb_agg(jsonb_build_object('id',id)) into targets from public.report_recycle_bin where user_id=f.employee;
 perform public.restore_work_reports(targets);
 select jsonb_build_array(jsonb_build_object('user_id',user_id,'work_date',work_date,'revision',revision)) into targets from public.manageable_work_reports() where user_id=f.employee and work_date=f.d;
 perform public.delete_work_reports(targets,null,'selection');
 select id into strict bin from public.report_recycle_bin where user_id=f.employee;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 perform public.submit_work_reports(array(select change_token from public.work_drafts));
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 begin perform public.restore_work_reports(jsonb_build_array(jsonb_build_object('id',bin)));raise exception 'conflicting restore accepted';
 exception when raise_exception then if sqlerrm not like '恢复冲突%' then raise;end if;end;
 perform public.restore_work_reports(jsonb_build_array(jsonb_build_object('id',bin,'expected_revision',(select revision from public.manageable_work_reports() where user_id=f.employee and work_date=f.d),'positions',array[0])));
 if (select jsonb_array_length(items) from public.manageable_work_reports() where user_id=f.employee and work_date=f.d)<>2 then raise exception 'merge mismatch';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.purge_work_reports(array[bin],false);
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select from public.report_management_logs where user_id=f.employee) then raise exception 'audit scope leak';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',f.session_id)::text,true);
 prior=public.report_generation();
 ticket=public.preview_report_reset();
 if (ticket->'counts'->>'plan_drafts')::int < 1 or (ticket->'counts'->>'publications')::int < 1 then raise exception 'business reset preview incomplete';end if;
 begin perform public.reset_report_system((ticket->>'challenge')::uuid,'确认重置');raise exception 'reset without reauthentication accepted';
 exception when raise_exception then if sqlerrm<>'请重新验证管理员身份' then raise;end if;end;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',gen_random_uuid(),'amr',jsonb_build_array(jsonb_build_object('method','password','timestamp',ceil(extract(epoch from clock_timestamp())))))::text,true);
 select count(*) into employee_count from public.profiles;
 perform public.reset_report_system((ticket->>'challenge')::uuid,'确认重置');
 if public.report_generation()=prior or exists(select from public.work_reports) or exists(select from public.report_recycle_bin) or exists(select from public.report_versions) or exists(select from public.report_requests) or exists(select from public.report_tasks) then raise exception 'incomplete reset';end if;
 if exists(select from public.plan_drafts) or exists(select from public.plan_versions)
 or exists(select from public.plan_requests) or exists(select from acf_private.plan_tasks)
 or exists(select from public.plan_recycle_bin) or exists(select from public.publications)
 or exists(select from public.publication_drafts) or exists(select from public.publication_versions)
 or exists(select from public.publication_recipients) or exists(select from public.publication_reads)
 or exists(select from public.publication_hides) or exists(select from acf_private.publication_audit)
 or exists(select from acf_private.business_restore_history)
 or exists(select from acf_private.full_restore_history)
 or exists(select from acf_private.publication_save_receipts)
 or exists(select from acf_private.draft_save_receipts)
 or exists(select from acf_private.report_review_dismissals)
 or exists(select from acf_private.plan_review_dismissals)
 then raise exception 'non-report business data survived reset';end if;
 if not exists(select from public.report_management_logs where operation='reset_system') or not exists(select from public.report_management_logs where user_id=f.employee and operation='delete_item') then raise exception 'missing audit';end if;
 if (select count(*) from public.profiles)<>employee_count or (select count(*) from auth.users)<>employee_count or not exists(select from public.system_settings) or not exists(select from acf_private.system_owner) then raise exception 'reset damaged accounts or configuration';end if;
 perform public.set_operation_grant(f.leader,'can_read_logs',true);
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if exists(select from public.report_management_logs where user_id is null) then raise exception 'system audit leaked to delegated leader';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.leader,'can_read_logs',false);
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 begin insert into public.work_drafts(work_date,shift,job,hours,status) values(f.d,'日班','stale',1,'完成');raise exception 'stale draft accepted';
 exception when raise_exception then if sqlerrm not like '报表系统已重置%' then raise;end if;end;
end $test$;
reset role;
do $$begin if exists(select from public.work_drafts) then raise exception 'draft survived reset';end if;end$$;
rollback;

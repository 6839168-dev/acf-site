begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
create temporary table checks(employee uuid, leader uuid, admin_id uuid, d date, items jsonb);
insert into checks select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), acf_private.factory_today(),
 '[{"shift":"日班","job":"replace filter","hours":1,"status":"完成","area":"","line":"","note":""}]'::jsonb;
insert into auth.users(id) select unnest(array[employee,leader,admin_id]) from checks;
insert into public.profiles(id,display_name,is_leader,is_admin,can_approve_reports)
 select employee,'test employee',false,false,false from checks union all
 select leader,'test leader',true,false,true from checks union all
 select admin_id,'test admin',false,true,false from checks;
update public.profiles set can_assign_tasks=true where id=(select leader from checks);
insert into public.team_members select leader,employee from checks;
insert into public.report_versions select employee,d,1,items,now(),employee,now() from checks;
update checks c set items=(select v.items from public.report_versions v where v.user_id=c.employee);
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
from acf_private.report_system_state;
grant select on checks to authenticated;
set local role authenticated;
do $$
declare f checks; task uuid; req uuid; bin_id uuid; revised jsonb;
begin
 select * into strict f from checks;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if exists(select from public.work_reports where user_id=f.employee) then raise exception 'approval-only team read'; end if;
 if exists(select from public.manageable_work_reports() where user_id=f.employee) then raise exception 'approval-only management read'; end if;
 perform public.assign_report_tasks(f.employee,array[f.d],'first');
 perform public.assign_report_tasks(f.employee,array[f.d],'duplicate');
 select id into strict task from public.report_task_history where user_id=f.employee and reason='first' and task_status='待处理';
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 revised=jsonb_set(f.items,'{0,job}','"updated filter"');
 req=public.request_report_change(f.d,1,revised,null,'{}');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if public.review_original_items(req) is distinct from f.items then raise exception 'approval original missing'; end if;
 if (select task_status from public.report_task_history where id=task) is distinct from '审批中' then raise exception 'task not in review'; end if;
 perform public.cancel_report_task(task);
 perform public.decide_report_request(req,'approved');
 if (select task_status from public.report_task_history where id=task) is distinct from '已取消' then raise exception 'cancelled task changed'; end if;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 perform public.read_report_result(req);
 if not exists(select from public.report_requests where id=req and result_read_at is not null) then raise exception 'no read receipt'; end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 update public.profiles set can_view_team_reports=true,can_approve_reports=false where id=f.leader;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select from public.work_reports where user_id=f.employee) then raise exception 'granted report missing'; end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 update public.profiles set can_view_team_reports=false,can_manage_reports=true where id=f.leader;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if exists(select from public.work_reports where user_id=f.employee) then raise exception 'revoked read still enabled'; end if;
 if not exists(select from public.manageable_work_reports() where user_id=f.employee) then raise exception 'manager report missing'; end if;
 perform public.delete_work_reports(jsonb_build_array(jsonb_build_object('user_id',f.employee,'work_date',f.d,'revision',2)),null,'selection');
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 select id into strict bin_id from public.report_recycle_bin where user_id=f.employee;
 perform public.purge_work_reports(array[bin_id],false);
 if exists(select from public.report_versions where user_id=f.employee and items<>'[]') then raise exception 'purged history retained'; end if;
 if exists(select from public.report_requests where id=req and items<>'[]') then raise exception 'purged application retained'; end if;
end $$;
rollback;

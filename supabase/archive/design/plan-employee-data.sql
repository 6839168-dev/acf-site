-- Candidate only; install after plan-tasks.sql. Extend the existing employee removal contract.
create or replace function public.employee_removal_preview(employee uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not acf_private.allowed('admin') or employee is null or employee=auth.uid()
 or not exists(select 1 from public.profiles p where p.id=employee and not p.is_admin
 and not exists(select 1 from acf_private.system_owner o where o.user_id=p.id))
 then raise exception '无权完全删除该员工'; end if;
 return jsonb_build_object(
 'fingerprint',encode(sha256(convert_to(jsonb_build_array(
 (select to_jsonb(p) from public.profiles p where p.id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_versions x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.work_drafts x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_requests x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_tasks x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_recycle_bin x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.user_preferences x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_task_history x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from acf_private.operation_grants x where x.holder=employee)
,
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_drafts x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_versions x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_requests x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from acf_private.plan_tasks x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from acf_private.plan_review_dismissals x where x.reviewer_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_recycle_bin x where x.user_id=employee)
 )::text,'UTF8')),'hex'),
 'reports',(select count(*) from public.work_reports where user_id=employee),
 'versions',(select count(*) from public.report_versions where user_id=employee),
 'drafts',(select count(*) from public.work_drafts where user_id=employee),
 'requests',(select count(*) from public.report_requests where user_id=employee),
 'tasks',(select count(*) from public.report_tasks where user_id=employee),
 'recycle',(select count(*) from public.report_recycle_bin where user_id=employee),
 'task_history',(select count(*) from public.report_task_history where user_id=employee),
 'grants',(select count(*) from acf_private.operation_grants where holder=employee),
 'preferences',(select count(*) from public.user_preferences where user_id=employee),
 'plan_drafts',(select count(*) from public.plan_drafts x where x.user_id=employee),
 'plan_versions',(select count(*) from public.plan_versions x where x.user_id=employee),
 'plan_requests',(select count(*) from public.plan_requests x where x.user_id=employee),
 'plan_tasks',(select count(*) from acf_private.plan_tasks x where x.user_id=employee),
 'plan_review_dismissals',(select count(*) from acf_private.plan_review_dismissals x where x.reviewer_id=employee),
 'plan_recycle',(select count(*) from public.plan_recycle_bin x where x.user_id=employee),
 'other_report_versions',(select count(*) from public.report_versions where recorded_by=employee and user_id<>employee),
 'other_reviews',(select count(*) from public.report_requests where reviewed_by=employee and user_id<>employee),
 'other_tasks',(select count(*) from public.report_tasks where requested_by=employee and user_id<>employee),
 'other_deletions',(select count(*) from public.report_recycle_bin where deleted_by=employee and user_id<>employee)
 +(select count(*) from public.plan_recycle_bin where deleted_by=employee and user_id<>employee));
end $$;

create or replace function public.permanently_remove_employee(employee uuid, expected jsonb, confirmation text)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles; preview jsonb;
begin
 if not acf_private.allowed('admin') then raise exception '无权完全删除该员工'; end if;
 lock table public.profiles, public.report_versions, public.work_drafts,
 public.report_requests, public.report_tasks, public.report_recycle_bin,
 public.user_preferences, public.report_task_history, public.report_management_logs, acf_private.employee_identity_log, acf_private.operation_grants,
 public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,acf_private.plan_review_dismissals,public.plan_recycle_bin in share row exclusive mode;
 select * into target from public.profiles where id=employee for update;
 preview:=public.employee_removal_check(employee,expected);
 if target.retired_at is not null then
  if not exists(select 1 from acf_private.retired_account_confirmation c where c.employee_id=employee and c.account_digest=sha256(convert_to(confirmation,'UTF8'))) then raise exception '确认账号不匹配'; end if;
 elsif not exists(select 1 from auth.users u where u.id=employee
 and nullif(u.raw_app_meta_data->>'acf_account','')=confirmation)
 then raise exception '确认账号不匹配'; end if;
 -- Other employees retain their historical actor UUIDs and business records.
 update public.report_recycle_bin set deleted_by_name='已删除员工' where deleted_by=employee and user_id<>employee;
 update public.plan_recycle_bin set deleted_by_name='已删除员工' where deleted_by=employee and user_id<>employee;
 update public.report_management_logs set actor_name='已删除员工' where actor_id=employee;
 update public.report_management_logs set employee_name='已删除员工' where user_id=employee;
 delete from acf_private.draft_save_receipts d where d.employee=permanently_remove_employee.employee;
 delete from public.report_requests where user_id=employee;
 delete from public.report_tasks where user_id=employee;
 delete from public.report_task_history where user_id=employee;
 delete from public.report_recycle_bin where user_id=employee;
 delete from public.work_drafts where user_id=employee;
 delete from public.report_versions where user_id=employee;
 delete from public.user_preferences where user_id=employee;
 with removed as (delete from acf_private.operation_grants where holder=employee returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee,permission,false from removed;
 update acf_private.employee_identity_log set old_value=null,new_value=null where employee_id=employee;
 insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
 values(employee,auth.uid(),'employee_purged',null,null);
 insert into acf_private.employee_purge_guard values(employee,txid_current());
 -- Preserve other employees' plan versions and approvals, including actor UUIDs.
 -- Foreign-key task sender references are cleared by ON DELETE SET NULL.
 delete from acf_private.plan_tasks where user_id=employee;
 delete from public.plan_requests where user_id=employee;
 delete from public.plan_drafts where user_id=employee;
 delete from public.plan_versions where user_id=employee;
 delete from acf_private.plan_review_dismissals where reviewer_id=employee;
 delete from public.plan_recycle_bin where user_id=employee;
 delete from public.profiles where id=employee;
 if not found then raise exception '员工档案状态已变化'; end if;
 delete from acf_private.employee_purge_guard g where g.employee_id=employee;
 delete from acf_private.retired_account_confirmation c where c.employee_id=employee;
 if target.retired_at is null then
  delete from auth.users where id=employee;
  if not found then raise exception '登录账号状态已变化'; end if;
 end if;
end $$;

create or replace function public.employee_removal_backup(employee uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare preview jsonb;
begin
 preview:=public.employee_removal_preview(employee);
 return jsonb_build_object('format','openaa-employee-backup-v2','exported_at',statement_timestamp(),
 'preview',preview,'employee',(select jsonb_build_object('id',p.id,'display_name',p.display_name,'active',p.active,'is_leader',p.is_leader,'retired_at',p.retired_at) from public.profiles p where p.id=employee),
 'report_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_versions x where x.user_id=employee),
 'work_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.work_drafts x where x.user_id=employee),
 'report_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_requests x where x.user_id=employee),
 'report_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_tasks x where x.user_id=employee),
 'report_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_recycle_bin x where x.user_id=employee),
 'report_task_history',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_task_history x where x.user_id=employee),
 'operation_grants',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.operation_grants x where x.holder=employee),
 'user_preferences',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.user_preferences x where x.user_id=employee),
 'plan_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_drafts x where x.user_id=employee),
 'plan_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_versions x where x.user_id=employee),
 'plan_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_requests x where x.user_id=employee),
 'plan_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_tasks x where x.user_id=employee),
 'plan_review_dismissals',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_review_dismissals x where x.reviewer_id=employee),
 'plan_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_recycle_bin x where x.user_id=employee)
 );
end $$;

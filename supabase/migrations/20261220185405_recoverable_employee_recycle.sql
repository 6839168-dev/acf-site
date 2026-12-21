-- Recoverable retirement keeps the same identity and reserves the logical login.
-- The marker also requires a live session for every subsequently restored user.
create table acf_private.employee_recycle_auth_guard (
 employee_id uuid primary key references public.profiles(id) on delete cascade,
 previous_banned_until timestamptz
);
alter table acf_private.employee_recycle_auth_guard enable row level security;
revoke all on acf_private.employee_recycle_auth_guard from public,anon,authenticated;

create or replace function acf_private.owner_session_current()
returns boolean language sql stable security definer set search_path='' as $$
 select case when not exists(select 1 from acf_private.system_owner o where o.user_id=auth.uid())
 and not exists(select 1 from acf_private.employee_recycle_auth_guard g where g.employee_id=auth.uid()) then true
 else exists(select 1 from auth.sessions s where s.user_id=auth.uid()
 and s.id::text=auth.jwt()->>'session_id') end
$$;

create or replace function acf_private.preserve_retired_profile()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.retired_at is not null then
  if exists(select 1 from acf_private.employee_purge_guard g
     where g.employee_id=old.id and g.transaction_id=txid_current()) then
   if tg_op='DELETE' then return old; end if;
   if new.retired_at is null and not new.active and not new.is_admin
      and new.id=old.id and new.display_name=old.display_name
      and new.is_leader=old.is_leader and acf_private.allowed('admin')
      and exists(select 1 from acf_private.employee_recycle_auth_guard g where g.employee_id=old.id)
      then return new; end if;
  end if;
  raise exception '已注销员工档案不可修改或删除';
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;

create or replace function public.retire_employee_account(employee uuid, confirmation text)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles; login_name text; previous_ban timestamptz;
begin
 if confirmation is distinct from '删除账号' then raise exception '请输入删除账号'; end if;
 select * into target from public.profiles where id=employee for update;
 if not exists(select from public.retirable_accounts() where employee_id=employee) then
  raise exception '无权删除该账号或账号已删除'; end if;
 select coalesce(nullif(u.raw_app_meta_data->>'acf_account',''),u.email),u.banned_until
 into login_name,previous_ban from auth.users u where u.id=employee for update;
 if not found or login_name is null then raise exception '登录账号状态已变化'; end if;
 insert into acf_private.employee_recycle_auth_guard values(employee,previous_ban)
 on conflict(employee_id) do update set previous_banned_until=excluded.previous_banned_until;
 insert into acf_private.retired_account_confirmation(employee_id,account_digest)
 values(employee,sha256(convert_to(login_name,'UTF8')))
 on conflict(employee_id) do update set account_digest=excluded.account_digest;
 update public.profiles set active=false,retired_at=now() where id=employee;
 with removed as (delete from acf_private.operation_grants where holder=employee returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee,permission,false from removed;
 delete from acf_private.employee_auth_changes c where c.employee=retire_employee_account.employee;
 update auth.users set banned_until='9999-12-31 23:59:59+00'::timestamptz where id=employee;
 delete from auth.sessions where user_id=employee;
 delete from auth.refresh_tokens where user_id=employee::text;
 insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
 values(employee,auth.uid(),'account_retired',target.display_name,null);
end $$;

create or replace function public.restore_recycled_employee(employee uuid)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles; previous_ban timestamptz;
begin
 if auth.uid() is null or not acf_private.allowed('admin') then raise exception '无权恢复员工'; end if;
 select * into target from public.profiles where id=employee for update;
 if not found or target.retired_at is null or target.is_admin then raise exception '员工不在回收站'; end if;
 select g.previous_banned_until into previous_ban from acf_private.employee_recycle_auth_guard g where g.employee_id=employee;
 if not found then raise exception '旧版注销账号无法直接恢复'; end if;
 update auth.users set banned_until=previous_ban where id=employee;
 if not found then raise exception '旧版注销账号无法直接恢复'; end if;
 delete from auth.sessions where user_id=employee;
 delete from auth.refresh_tokens where user_id=employee::text;
 insert into acf_private.employee_purge_guard values(employee,txid_current());
 update public.profiles set retired_at=null,active=false where id=employee;
 delete from acf_private.employee_purge_guard g where g.employee_id=employee;
 delete from acf_private.retired_account_confirmation c where c.employee_id=employee;
 insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
 values(employee,auth.uid(),'account_restored',null,target.display_name);
end $$;
revoke all on function public.restore_recycled_employee(uuid) from public,anon,authenticated;
grant execute on function public.restore_recycled_employee(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.permanently_remove_employee(employee uuid, expected jsonb, confirmation text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target public.profiles; preview jsonb;
begin
 if not acf_private.allowed('admin') then raise exception '无权完全删除该员工'; end if;
 lock table public.profiles, public.report_versions, public.work_drafts,
 public.report_requests, public.report_tasks, public.report_recycle_bin,
 public.user_preferences, public.report_task_history, public.report_management_logs, acf_private.employee_identity_log, acf_private.operation_grants,
 public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,acf_private.plan_review_dismissals,public.plan_recycle_bin,public.publication_drafts in share row exclusive mode;
 select * into target from public.profiles where id=employee for update;
 preview:=public.employee_removal_check(employee,expected);
 if confirmation is distinct from '永久删除' then
 if target.retired_at is not null then
  if not exists(select 1 from acf_private.retired_account_confirmation c where c.employee_id=employee and c.account_digest=sha256(convert_to(confirmation,'UTF8'))) then raise exception '确认账号不匹配'; end if;
 elsif not exists(select 1 from auth.users u where u.id=employee
 and nullif(u.raw_app_meta_data->>'acf_account','')=confirmation)
 then raise exception '确认账号不匹配'; end if;
 end if;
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
 -- Own arrangement/notice drafts are personal data and their author
 -- foreign key otherwise blocks the profile delete. Published
 -- arrangements/notices keep their historical publisher UUID.
 delete from public.publication_drafts where author_id=employee;
 -- Grants this employee gave others survive under the acting
 -- administrator instead of blocking the delete or being revoked.
 update acf_private.operation_grants set granted_by=auth.uid()
  where granted_by=employee and holder<>employee;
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
 delete from auth.users where id=employee;
 if not found and target.retired_at is null then raise exception '登录账号状态已变化'; end if;
end $function$;

CREATE OR REPLACE FUNCTION public.employee_recycle_entries()
 RETURNS TABLE(employee_id uuid, display_name text, login_account text, deleted_at timestamp with time zone, deleted_by_name text, can_restore boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select p.id,p.display_name,coalesce(u.raw_app_meta_data->>'acf_account',u.email)::text,p.retired_at,actor.display_name,(u.id is not null and exists(select 1 from acf_private.employee_recycle_auth_guard g where g.employee_id=p.id))
 from public.profiles p
 left join auth.users u on u.id=p.id
 left join lateral (select l.actor_id from acf_private.employee_identity_log l where l.employee_id=p.id and l.field='account_retired' order by l.changed_at desc,l.id desc limit 1) audit on true
 left join public.profiles actor on actor.id=audit.actor_id
 where auth.uid() is not null and acf_private.allowed('admin') and p.retired_at is not null
 order by p.retired_at desc,p.id
$function$;


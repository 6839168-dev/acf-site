-- ACF 权限合并与后端审计修复（第一段，2026-12-17 定版）
-- 1) 额外授权 17 项合并为 10 组（另 2 项管理员专属，见下）（基础到高危），领导自带前 5 组；
--    can_clean_test_data / can_retire_accounts 只留管理员、不再可授予，
--    身份类能力仍不可授予普通员工。底层能力不变，已有部分授权保留，
--    界面显示组勾选、保存时补齐整组、取消时整组收回。
-- 2) 员工卡片保存原子化：save_employee_permissions 一次事务保存
--    启用/领导/额外授权；旧「授权员工」入口走 set_operation_grant_group。
-- 3) 完全删除员工一并清本人安排/通知草稿（publication_drafts 外键），
--    其授予他人的授权转交执行管理员保留。
-- 4) 含已注销员工记录的业务备份按历史身份恢复（不恢复登录）；
--    完整系统恢复仍拦截备份后注销的员工身份复活。
-- 5) fixed_operation 管理员分支改能力白名单，拼错的能力不放行。
-- 本文件为单事务：任一语句失败整批回滚。
begin;

-- ===== 能力白名单与授权组定义 =====
create or replace function acf_private.fixed_operation(role_name text, capability text)
returns boolean language sql immutable set search_path='' as $$
 select case when role_name='admin' then capability in (
  'can_write','can_view_team_reports','can_export_reports','can_approve_reports',
  'can_assign_tasks','can_manage_reports','can_restore_reports','can_read_logs',
  'can_purge_reports','can_rename_accounts','can_rename_employees',
  'can_reset_passwords','can_set_employee_status','can_retire_accounts',
  'can_create_employees','can_set_deadline','can_edit_catalog',
  'can_clean_test_data','can_publish_arrangements','can_publish_notices')
 when role_name='leader' then capability in ('can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_publish_arrangements','can_publish_notices','can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status')
 when role_name='employee' then capability='can_write' else false end
$$;
revoke all on function acf_private.fixed_operation(text,text) from public,anon,authenticated;

-- Extra grant rows never confer administrator-only or identity powers,
-- even if an old full backup reintroduces such rows on restore. Identity
-- powers come from the leader role; clean/retire from the administrator.
create or replace function acf_private.operation_allowed(capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and acf_private.owner_session_current() and (
 acf_private.fixed_operation(case when exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or (capability not in ('can_clean_test_data','can_retire_accounts',
      'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status')
     and exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability)))
 from public.profiles p where p.id=auth.uid()),false)
$$;
revoke all on function acf_private.operation_allowed(text) from public,anon,authenticated;

-- The ten merged grant groups, basic to high-risk. NULL for unknown ids.
create function acf_private.operation_grant_group_capabilities(grant_group text)
returns text[] language sql immutable set search_path='' as $$
 select case grant_group
  when 'team_view_export' then array['can_view_team_reports','can_export_reports','can_read_logs']
  when 'report_review' then array['can_approve_reports','can_assign_tasks']
  when 'publish' then array['can_publish_arrangements','can_publish_notices']
  when 'employee_account' then array['can_rename_accounts','can_rename_employees','can_reset_passwords']
  when 'employee_status' then array['can_set_employee_status']
  when 'create_employee' then array['can_create_employees']
  when 'catalog' then array['can_edit_catalog']
  when 'deadline' then array['can_set_deadline']
  when 'report_delete_restore' then array['can_manage_reports','can_restore_reports']
  when 'purge_recycle' then array['can_purge_reports']
 end
$$;
create function acf_private.operation_grant_group_is_leader_fixed(grant_group text)
returns boolean language sql immutable set search_path='' as $$
 select grant_group in ('team_view_export','report_review','publish','employee_account','employee_status')
$$;
create function acf_private.operation_grant_group_is_identity(grant_group text)
returns boolean language sql immutable set search_path='' as $$
 select grant_group in ('employee_account','employee_status')
$$;
revoke all on function acf_private.operation_grant_group_capabilities(text),
 acf_private.operation_grant_group_is_leader_fixed(text),
 acf_private.operation_grant_group_is_identity(text) from public,anon,authenticated;

-- Existing administrator-only grant rows stop being effective now; remove
-- them with audit so the stored state matches the new rule. Partial group
-- grants and every other existing grant are kept untouched.
with removed as (
 delete from acf_private.operation_grants
 where permission in ('can_clean_test_data','can_retire_accounts')
 returning holder,permission)
insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
select coalesce((select user_id from acf_private.system_owner limit 1),holder),
 holder,permission,false from removed;

-- ===== 单项授权：拒绝管理员专属/身份类误授 =====
create or replace function public.set_operation_grant(recipient uuid, capability text, enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 changed integer;
begin
 if not acf_private.allowed('admin') or recipient is null or recipient=auth.uid() or enabled is null then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=recipient for update;
 if not found or target.is_admin or (enabled and not target.active) or exists(select 1 from acf_private.system_owner where user_id=recipient) then
 raise exception '不能修改该账号授权'; end if;
 if enabled and capability not in (
  'can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks',
  'can_manage_reports','can_restore_reports','can_read_logs','can_purge_reports',
  'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status',
  'can_create_employees','can_set_deadline','can_edit_catalog',
  'can_publish_arrangements','can_publish_notices') then
 raise exception '不能修改该账号授权'; end if;
 -- Identity management is fixed to leaders and the administrator; an extra
 -- grant must not give an ordinary employee account/identity powers.
 if enabled and not target.is_leader and capability in
  ('can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status','can_retire_accounts') then
 raise exception '不能修改该账号授权'; end if;
 if enabled then
 insert into acf_private.operation_grants(holder,permission,granted_by)
 values(recipient,capability,auth.uid()) on conflict(holder,permission) do nothing;
 else
 delete from acf_private.operation_grants where holder=recipient and permission=capability;
 end if;
 get diagnostics changed = row_count;
 if changed > 0 then
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 values(auth.uid(),recipient,capability,enabled);
 end if;
end $$;
revoke all on function public.set_operation_grant(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.set_operation_grant(uuid,text,boolean) to authenticated;

-- ===== 整组授权（报表页「授权员工」入口） =====
create function public.set_operation_grant_group(recipient uuid, grant_group text, enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 capabilities text[]:=acf_private.operation_grant_group_capabilities(grant_group);
begin
 if not acf_private.allowed('admin') or recipient is null or recipient=auth.uid()
 or enabled is null or capabilities is null then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=recipient for update;
 if not found or target.is_admin
 or (enabled and (not target.active or target.retired_at is not null))
 or exists(select 1 from acf_private.system_owner where user_id=recipient) then
 raise exception '不能修改该账号授权'; end if;
 -- Leader-fixed groups are already held by role; identity groups can
 -- never be extra-granted to an ordinary employee.
 if enabled and ((target.is_leader and acf_private.operation_grant_group_is_leader_fixed(grant_group))
 or (not target.is_leader and acf_private.operation_grant_group_is_identity(grant_group))) then
 raise exception '不能修改该账号授权'; end if;
 if enabled then
  with added as (
   insert into acf_private.operation_grants(holder,permission,granted_by)
   select recipient,capability,auth.uid() from unnest(capabilities) capability
   on conflict(holder,permission) do nothing returning permission)
  insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
  select auth.uid(),recipient,permission,true from added;
 else
  with removed as (
   delete from acf_private.operation_grants
   where holder=recipient and permission=any(capabilities) returning permission)
  insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
  select auth.uid(),recipient,permission,false from removed;
 end if;
end $$;
revoke all on function public.set_operation_grant_group(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.set_operation_grant_group(uuid,text,boolean) to authenticated;

-- ===== 员工卡片原子保存：启用/领导/额外授权一次事务 =====
-- Order matters: the profile update runs first, so the role-change
-- trigger clears every extra grant (audited) when leadership flips; the
-- desired group set is then applied exactly, so the final stored grants
-- are deterministic regardless of the previous partial state. Leader-
-- fixed groups in the payload are dropped for leaders (held by role,
-- never duplicated as grants); identity groups for ordinary employees
-- are rejected. Grants may be stored while the employee is disabled:
-- they stay inert until re-enabled, matching status-change retention.
create function public.save_employee_permissions(
 employee_id uuid, employee_active boolean, employee_leader boolean, grant_groups text[])
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 desired text[];
begin
 if not acf_private.allowed('admin') or employee_id is null or employee_id=auth.uid()
 or employee_active is null or employee_leader is null or grant_groups is null
 or exists(select 1 from unnest(grant_groups) g
   where acf_private.operation_grant_group_capabilities(g) is null) then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=employee_id for update;
 if not found or target.is_admin or target.retired_at is not null
 or exists(select 1 from acf_private.system_owner where user_id=employee_id) then
 raise exception '不能修改该账号授权'; end if;
 if not employee_leader and exists(select 1 from unnest(grant_groups) g
   where acf_private.operation_grant_group_is_identity(g)) then
 raise exception '不能修改该账号授权'; end if;
 select coalesce(array_agg(distinct capability),'{}'::text[]) into desired
 from unnest(grant_groups) g
 cross join lateral unnest(acf_private.operation_grant_group_capabilities(g)) capability
 where not (employee_leader and acf_private.operation_grant_group_is_leader_fixed(g));
 if target.active is distinct from employee_active then
  insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
  values(employee_id,auth.uid(),'active',target.active::text,employee_active::text);
 end if;
 if target.is_leader is distinct from employee_leader then
  insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
  values(employee_id,auth.uid(),'is_leader',target.is_leader::text,employee_leader::text);
 end if;
 update public.profiles set active=employee_active,is_leader=employee_leader
 where id=employee_id;
 with removed as (
  delete from acf_private.operation_grants
  where holder=employee_id and not (permission=any(desired)) returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee_id,permission,false from removed;
 with added as (
  insert into acf_private.operation_grants(holder,permission,granted_by)
  select employee_id,capability,auth.uid() from unnest(desired) capability
  on conflict(holder,permission) do nothing returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee_id,permission,true from added;
end $$;
revoke all on function public.save_employee_permissions(uuid,boolean,boolean,text[]) from public,anon,authenticated;
grant execute on function public.save_employee_permissions(uuid,boolean,boolean,text[]) to authenticated;

-- ===== 完全删除员工：清本人安排/通知草稿 =====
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
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_recycle_bin x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.publication_drafts x where x.author_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from acf_private.operation_grants x where x.granted_by=employee and x.holder<>employee)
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
 'publication_drafts',(select count(*) from public.publication_drafts x where x.author_id=employee),
 'grants_given',(select count(*) from acf_private.operation_grants x where x.granted_by=employee and x.holder<>employee),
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
 public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,acf_private.plan_review_dismissals,public.plan_recycle_bin,public.publication_drafts in share row exclusive mode;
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
 'plan_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_recycle_bin x where x.user_id=employee),
 'publication_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.publication_drafts x where x.author_id=employee)
 );
end $$;


-- ===== 业务备份：已注销员工按历史身份恢复 =====
create or replace function public.preview_backup_restore(backup jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $preview$
declare kind text; payload jsonb; business jsonb; configuration jsonb; expected jsonb; counts jsonb; current_counts jsonb; k text; missing_users bigint:=0; retired_users bigint:=0; owner_matches boolean:=true; current_business_checksum text; current_full_data jsonb; current_full_checksum text; configuration_legacy boolean:=false;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 if jsonb_typeof(backup) is distinct from 'object' or backup->'schema_version' is distinct from '1'::jsonb
 or jsonb_typeof(backup->'data') is distinct from 'object' then raise exception '备份格式无效';end if;
 kind:=case backup->>'format' when 'openaa-business-backup-v1' then 'business' when 'openaa-configuration-backup-v1' then 'configuration' when 'openaa-full-backup-v1' then 'full' end;
 if kind is null then raise exception '备份格式无效';end if;
 payload:=backup->'data';
 if backup->>'checksum' is distinct from acf_private.backup_checksum(payload) then raise exception '备份校验失败';end if;
 if kind='full' then
  expected:=public.export_full_backup()->'data';
  current_full_data:=expected;
  if backup->'authentication_included' is distinct from 'false'::jsonb then raise exception '备份格式无效';end if;
  if (select array_agg(key order by key) from jsonb_object_keys(payload) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  owner_matches:=payload->>'owner_id'=auth.uid()::text;
  if owner_matches is distinct from true then raise exception '备份管理员身份不匹配';end if;
  foreach k in array array['employees','user_preferences','operation_grants','operation_grant_audit','employee_identity_log','report_management_logs','owner_email_audit'] loop
   if jsonb_typeof(payload->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
  end loop;
  if (select count(*) from jsonb_array_elements(payload->'employees') p where p->'is_admin'='true'::jsonb)<>1
   or not exists(select 1 from jsonb_array_elements(payload->'employees') p where p->>'id'=auth.uid()::text and p->'is_admin'='true'::jsonb and p->'active'='true'::jsonb)
   then raise exception '备份管理员身份不匹配';end if;
  perform acf_private.validate_backup_full_identity(payload);
  -- A name now held by someone outside the backup (created after it) cannot
  -- be overwritten by a restore; display names stay unique system-wide.
  if exists(select 1 from jsonb_array_elements(payload->'employees') e
   join public.profiles p on lower(btrim(p.display_name))=lower(btrim(e->>'display_name'))
   where p.id<>(e->>'id')::uuid) then
   raise exception '姓名已被使用，请添加数字或其他文字区分';end if;
  business:=payload->'business'; configuration:=payload->'configuration';
 elsif kind='business' then business:=payload;
 else configuration:=payload;
 end if;
 if kind in ('business','full') then
  expected:=public.export_business_backup()->'data';
  if jsonb_typeof(business) is distinct from 'object' then raise exception '备份数据结构无效';end if;
  -- Backups exported before the plan recycle bin and publication sections
  -- existed remain restorable: absent sections read as empty (the file
  -- checksum above was verified against the file as exported). Unknown
  -- extra sections are still rejected by the exact key-set check.
  foreach k in array array['plan_recycle_bin','publication_drafts','publications',
   'publication_versions','publication_recipients','publication_reads',
   'publication_hides','publication_audit'] loop
   if not (business ? k) then business:=business||jsonb_build_object(k,'[]'::jsonb);end if;
  end loop;
  if (select array_agg(key order by key) from jsonb_object_keys(business) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  for k in select jsonb_object_keys(expected) loop
   if jsonb_typeof(business->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
   if exists(select 1 from jsonb_array_elements(business->k) item where jsonb_typeof(item) is distinct from 'object') then raise exception '备份数据结构无效';end if;
  end loop;
  select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(business);
  select jsonb_object_agg(key,jsonb_array_length(value)) into current_counts from jsonb_each(expected);
  current_business_checksum:=acf_private.backup_checksum(acf_private.normalize_business_data(expected));
  if kind='business' and backup->'counts' is distinct from
   (select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from jsonb_each(counts)
    where backup->'counts' ? key)
  then raise exception '备份记录数量不匹配';end if;
  perform acf_private.validate_backup_plans(business);
  perform acf_private.validate_backup_publications(business);
  perform acf_private.validate_backup_reports(business);
  perform acf_private.validate_backup_business_links(business);
  perform acf_private.validate_backup_business_rows(business);
  -- Every record owner must resolve to a current employee. Historical actor IDs are separate.
  -- A full restore also rewrites employee identities, so every employee in
  -- the backup must still exist; Auth identities are never recreated.
  select count(distinct owners.id) into missing_users from (
   select coalesce(item->>'user_id',item->>'employee',item->>'reviewer_id') id
   from jsonb_each(business) t cross join lateral jsonb_array_elements(t.value) item
   union all
   select item->>'requested_by' from jsonb_array_elements(business->'plan_tasks') item
   union all
   select item->>'author_id' from jsonb_array_elements(business->'publication_drafts') item
   union all
   select item->>'id' from jsonb_array_elements(
     case when kind='full' then payload->'employees' else '[]'::jsonb end) item
  ) owners where owners.id is not null and not exists(select 1 from public.profiles p where p.id::text=owners.id);
  -- Retired employees are counted for the warning either way. A business
  -- restore only rewrites business records, so records of a retired
  -- employee restore under that historical identity and never recreate a
  -- login. A full restore also rewrites identities: an employee retired
  -- after the backup still blocks it, while a full backup taken after the
  -- retirement already records the retired state and stays restorable.
  if kind='full' then
   select count(distinct e->>'id') into retired_users
   from jsonb_array_elements(payload->'employees') e
   join public.profiles p on p.id=(e->>'id')::uuid
   where e->>'retired_at' is null and p.retired_at is not null;
  else
   select count(distinct owners.id) into retired_users from (
    select coalesce(item->>'user_id',item->>'employee',item->>'reviewer_id') id
    from jsonb_each(business) t cross join lateral jsonb_array_elements(t.value) item
    union all
    select item->>'requested_by' from jsonb_array_elements(business->'plan_tasks') item
    union all
    select item->>'author_id' from jsonb_array_elements(business->'publication_drafts') item
   ) owners join public.profiles p on p.id::text=owners.id
   where p.retired_at is not null;
  end if;
 end if;
 if kind in ('configuration','full') then
  expected:=public.export_configuration_backup()->'data';
  if jsonb_typeof(configuration) is distinct from 'object' then raise exception '备份数据结构无效';end if;
  -- Backups exported before the pagination/configuration fields existed
  -- carry only the original eight keys; they stay restorable and the new
  -- settings reset to defaults. Any other key set is rejected.
  configuration_legacy:=not (configuration ? 'report_page_days');
  configuration:=acf_private.expand_backup_configuration(configuration);
  if (select array_agg(key order by key) from jsonb_object_keys(configuration) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  foreach k in array array['areas','inactive_areas','lines','inactive_lines','quick_words','inactive_quick_words'] loop
   if jsonb_typeof(configuration->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
   if exists(select 1 from jsonb_array_elements(configuration->k) item where jsonb_typeof(item) is distinct from 'string') then raise exception '备份数据结构无效';end if;
  end loop;
  perform acf_private.validate_backup_configuration(configuration);
 end if;
 if kind='full' then
  current_full_checksum:=acf_private.backup_checksum(acf_private.normalize_full_data(current_full_data));
 end if;
 return jsonb_build_object('kind',kind,'checksum_valid',true,'counts',counts,'current_counts',current_counts,
 'missing_current_employees',missing_users,'retired_current_employees',retired_users,'owner_matches',owner_matches,
 'restore_enabled',(kind='configuration' or (kind='business' and missing_users=0) or (kind='full' and missing_users=0 and retired_users=0)),
 'current_business_checksum',current_business_checksum,
 'current_full_checksum',current_full_checksum,
 'current_configuration_checksum',case when kind in ('configuration','full') then acf_private.backup_checksum(expected) end,
 'configuration_legacy',configuration_legacy,
 'preflight_scope','checksum_structure_and_current_record_owners');
end $preview$;
create or replace function public.restore_business_backup(backup jsonb, expected_current_checksum text)
returns jsonb language plpgsql volatile security definer set search_path='' as $restore$
declare previous jsonb; preview jsonb; receipt uuid; actual jsonb; business jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 if backup->>'format' is distinct from 'openaa-business-backup-v1' then raise exception '备份格式无效';end if;
 perform set_config('lock_timeout','15s',true);
 perform set_config('statement_timeout','5min',true);
 -- Writers take the system-state row FOR SHARE first (check_generation);
 -- taking it FOR UPDATE first waits for in-flight writers and blocks new
 -- ones without deadlocking against their later profile/table locks.
 perform 1 from acf_private.report_system_state for update;
 perform acf_private.check_generation();
 lock table public.profiles,public.report_versions,public.work_drafts,public.report_requests,
  public.report_tasks,public.report_recycle_bin,acf_private.report_review_dismissals,
  public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,
  acf_private.plan_review_dismissals,acf_private.draft_save_receipts,public.plan_recycle_bin,
  public.publication_drafts,public.publications,public.publication_versions,
  public.publication_recipients,public.publication_reads,public.publication_hides,
  acf_private.publication_audit
  in share row exclusive mode;
 previous:=public.export_business_backup();
 if expected_current_checksum is distinct from
    acf_private.backup_checksum(acf_private.normalize_business_data(previous->'data')) then
  raise exception '业务数据已变化，请重新检查备份';
 end if;
 preview:=public.preview_backup_restore(backup);
 if preview->>'kind' is distinct from 'business' then raise exception '备份格式无效';end if;
 if (preview->>'missing_current_employees')::bigint>0 then
  raise exception '备份缺少对应员工，无法恢复';
 end if;
 -- Retired record owners restore under their historical identity; their
 -- deleted login accounts are not recreated (profiles are not rewritten).
 business:=backup->'data';
 -- Historical drafts/items must be restored verbatim: the entry-date guard
 -- and item-identity tagging are for live entry, not for restore. The
 -- generation guard stays enabled; the caller's header was verified above.
 alter table public.work_drafts disable trigger check_draft_date;
 alter table public.report_versions disable trigger tag_version_items;
 alter table public.report_requests disable trigger tag_requested_items;
 -- Delete children before parents, then insert parents before children.
 delete from acf_private.report_review_dismissals where true;
 delete from acf_private.plan_review_dismissals where true;
 delete from acf_private.plan_tasks where true;
 delete from acf_private.draft_save_receipts where true;
 delete from public.work_drafts where true;
 delete from public.report_requests where true;
 delete from public.report_tasks where true;
 delete from public.report_recycle_bin where true;
 delete from public.report_versions where true;
 delete from public.plan_drafts where true;
 delete from public.plan_requests where true;
 delete from public.plan_recycle_bin where true;
 delete from public.plan_versions where true;
 delete from public.publication_hides where true;
 delete from public.publication_reads where true;
 delete from public.publication_recipients where true;
 delete from public.publication_versions where true;
 delete from public.publication_drafts where true;
 delete from acf_private.publication_audit where true;
 delete from public.publications where true;
 perform acf_private.restore_business_section(business->'report_versions','public.report_versions');
 perform acf_private.restore_business_section(business->'work_drafts','public.work_drafts');
 perform acf_private.restore_business_section(business->'report_requests','public.report_requests');
 perform acf_private.restore_business_section(business->'report_tasks','public.report_tasks');
 perform acf_private.restore_business_section(business->'report_recycle_bin','public.report_recycle_bin');
 perform acf_private.restore_business_section(business->'report_review_dismissals','acf_private.report_review_dismissals');
 perform acf_private.restore_business_section(business->'plan_versions','public.plan_versions');
 perform acf_private.restore_business_section(business->'plan_drafts','public.plan_drafts');
 perform acf_private.restore_business_section(business->'plan_requests','public.plan_requests');
 perform acf_private.restore_business_section(business->'plan_tasks','acf_private.plan_tasks');
 perform acf_private.restore_business_section(business->'plan_review_dismissals','acf_private.plan_review_dismissals');
 perform acf_private.restore_business_section(business->'draft_save_receipts','acf_private.draft_save_receipts');
 perform acf_private.restore_business_section(business->'plan_recycle_bin','public.plan_recycle_bin');
 perform acf_private.restore_business_section(business->'publications','public.publications');
 perform acf_private.restore_business_section(business->'publication_versions','public.publication_versions');
 perform acf_private.restore_business_section(business->'publication_recipients','public.publication_recipients');
 perform acf_private.restore_business_section(business->'publication_reads','public.publication_reads');
 perform acf_private.restore_business_section(business->'publication_hides','public.publication_hides');
 perform acf_private.restore_business_section(business->'publication_drafts','public.publication_drafts');
 perform acf_private.restore_business_section(business->'publication_audit','acf_private.publication_audit');
 alter table public.work_drafts enable trigger check_draft_date;
 alter table public.report_versions enable trigger tag_version_items;
 alter table public.report_requests enable trigger tag_requested_items;
 actual:=public.export_business_backup();
 if acf_private.backup_checksum(acf_private.normalize_business_data(actual->'data'))
    is distinct from acf_private.backup_checksum(acf_private.normalize_business_data(business))
 then raise exception '备份校验失败';end if;
 insert into acf_private.business_restore_history(actor,previous_backup,previous_checksum,restored_checksum,counts)
 values(auth.uid(),previous,previous->>'checksum',backup->>'checksum',preview->'counts')
 returning id into receipt;
 perform acf_private.log_management(gen_random_uuid(),'business_restore',null,null,'[]','receipt:'||receipt,0);
 -- Invalidate stale pages so pre-restore state cannot be written back.
 update acf_private.report_system_state set generation=gen_random_uuid() where true;
 return jsonb_build_object('kind','business','restored',true,'receipt_id',receipt,
 'previous_checksum',previous->>'checksum','restored_checksum',backup->>'checksum','counts',preview->'counts');
end $restore$;

revoke all on function public.preview_backup_restore(jsonb) from public,anon,authenticated;
grant execute on function public.preview_backup_restore(jsonb) to authenticated;
revoke all on function public.restore_business_backup(jsonb,text) from public,anon,authenticated;
grant execute on function public.restore_business_backup(jsonb,text) to authenticated;

commit;

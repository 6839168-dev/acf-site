-- ACF 新系统完整替换旧系统：批次 1/4 权限切换
-- 由 supabase/design/ 原文按 CI fresh 安装序生成，未改写逻辑；
-- 每节文件头标注源文件。design 文件保留作源，CI 改跑本迁移。
-- 前置：20261217010000_clear_legacy_data.sql 已清空旧账号与测试数据。
-- 本文件为单事务：任一语句失败整批回滚。
begin;

-- ===== 源文件：supabase/design/operation-permissions.sql（原文） =====
-- Candidate permission model, deliberately outside automatic migrations.
-- Install only in an isolated database until all callers are migrated.
create schema if not exists acf_private;
create table acf_private.operation_grants (
 holder uuid not null references public.profiles(id),
 permission text not null check (permission in (
 'can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks',
 'can_manage_reports','can_restore_reports','can_read_logs','can_purge_reports',
 'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status',
 'can_retire_accounts','can_create_employees','can_set_deadline','can_edit_catalog','can_clean_test_data',
 'can_publish_arrangements','can_publish_notices')),
 granted_by uuid not null references public.profiles(id),
 granted_at timestamptz not null default now(),
 primary key(holder,permission)
);
alter table acf_private.operation_grants enable row level security;
revoke all on acf_private.operation_grants from public,anon,authenticated;
create function acf_private.fixed_operation(role_name text, capability text)
returns boolean language sql immutable set search_path='' as $$
 select case when role_name='admin' then coalesce(length(btrim(capability))>0,false)
 when role_name='leader' then capability in ('can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_publish_arrangements','can_publish_notices','can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status')
 when role_name='employee' then capability='can_write' else false end
$$;
create function acf_private.operation_allowed(capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and (
 acf_private.fixed_operation(case when p.is_admin or exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability))
 from public.profiles p where p.id=auth.uid()),false)
$$;
revoke all on function acf_private.operation_allowed(text),acf_private.fixed_operation(text,text) from public,anon,authenticated;

-- ===== 源文件：supabase/design/operation-access.sql（原文） =====
-- Candidate adapters: install after operation-permissions.sql in isolated DB.
create function acf_private.operation_report_access(capability text, subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select capability in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_restore_reports','can_read_logs','can_purge_reports')
 and acf_private.operation_allowed(capability)
 and (exists(select 1 from public.profiles where id=subject)
 or (capability='can_read_logs' and acf_private.allowed('admin')))
$$;
create function acf_private.operation_can_review(subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((subject<>auth.uid() or acf_private.allowed('admin')) and acf_private.operation_report_access('can_approve_reports',subject),false)
$$;
create function acf_private.operation_identity_access(capability text, subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(subject<>auth.uid() and capability in ('can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status','can_retire_accounts')
 and acf_private.operation_allowed(capability)
 and (acf_private.allowed('admin') or acf_private.allowed('leader'))
 and exists(select 1 from public.profiles p where p.id=subject
 and not exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 and (acf_private.allowed('admin') or (not p.is_admin and not p.is_leader))),false)
$$;
revoke all on function acf_private.operation_report_access(text,uuid),acf_private.operation_can_review(uuid),acf_private.operation_identity_access(text,uuid) from public,anon,authenticated;

-- ===== 源文件：supabase/design/operation-admin.sql（原文） =====
create table acf_private.operation_grant_audit (
 id bigint generated always as identity primary key,
 actor uuid not null,
 recipient uuid not null,
 permission text not null,
 enabled boolean not null,
 changed_at timestamptz not null default clock_timestamp()
);
alter table acf_private.operation_grant_audit enable row level security;
revoke all on acf_private.operation_grant_audit from public,anon,authenticated;
-- Candidate administrative RPCs; isolated branch only.
create function public.operation_can_create_employee()
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.operation_allowed('can_create_employees')
$$;
create function public.set_operation_grant(recipient uuid, capability text, enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 changed integer;
begin
 if not acf_private.allowed('admin') or recipient is null or recipient=auth.uid() or enabled is null then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=recipient for update;
 if not found or target.is_admin or (enabled and not target.active) or exists(select 1 from acf_private.system_owner where user_id=recipient) then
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
create function acf_private.operation_provision_employee()
returns trigger language plpgsql security definer set search_path='' as $$
declare provision jsonb=new.raw_app_meta_data->'acf_provision';
 actor uuid=(provision->>'actor')::uuid;
begin
 if provision is null then return new; end if;
 if not exists(select 1 from public.profiles p where p.id=actor and p.active and
 (p.is_admin or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 or exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission='can_create_employees')))
 then raise exception '没有创建员工的权限'; end if;
 if exists(select 1 from public.profiles p
  where lower(btrim(p.display_name))=lower(btrim(provision->>'name'))) then
  raise exception '姓名已被使用，请添加数字或其他文字区分'; end if;
 insert into public.profiles(id,display_name) values(new.id,trim(provision->>'name'));
 return new;
end $$;
-- Display names are unique across the whole system (trimmed, case-insensitive
-- for Latin letters), including disabled and retired accounts. Creation and
-- rename check first for a clear error; this index is the database backstop.
-- NOTE: applying it to a database that already has duplicate names fails;
-- check for duplicates before the production migration.
create unique index profiles_display_name_unique
 on public.profiles (lower(btrim(display_name)));
-- Rename keeps the scoped identity-access rule and adds the same immediate
-- duplicate-name rejection as creation.
create or replace function public.rename_managed_employee(employee uuid,new_name text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not acf_private.report_access('can_rename_employees',employee) or employee=auth.uid()
 or new_name is null or length(trim(new_name)) not between 1 and 100 then raise exception '无权修改或姓名无效'; end if;
 if exists(select 1 from public.profiles p where p.id<>employee
  and lower(btrim(p.display_name))=lower(trim(new_name))) then
  raise exception '姓名已被使用，请添加数字或其他文字区分'; end if;
 update public.profiles set display_name=trim(new_name) where id=employee and not is_admin;
 if not found then raise exception '无法修改该员工';end if;
end $$;
revoke all on function public.rename_managed_employee(uuid,text) from public,anon;
grant execute on function public.rename_managed_employee(uuid,text) to authenticated;
revoke all on function public.operation_can_create_employee(),public.set_operation_grant(uuid,text,boolean),acf_private.operation_provision_employee() from public,anon,authenticated;
grant execute on function public.operation_can_create_employee(),public.set_operation_grant(uuid,text,boolean) to authenticated;

create function public.list_operation_grants()
returns table(recipient uuid,capability text,display_name text)
language sql stable security definer set search_path='' as $$
 select g.holder,g.permission,p.display_name from acf_private.operation_grants g
 join public.profiles p on p.id=g.holder where acf_private.allowed('admin')
 order by p.display_name,g.permission
$$;
revoke all on function public.list_operation_grants() from public,anon,authenticated;
grant execute on function public.list_operation_grants() to authenticated;

-- Role changes invalidate extra grants; status changes alone retain grants,
-- but inactive accounts cannot exercise them.
create function acf_private.review_operation_grants_on_role_change()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.is_leader is distinct from new.is_leader or old.is_admin is distinct from new.is_admin then
   with removed as (
     delete from acf_private.operation_grants where holder=new.id returning permission
   )
   insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
   select coalesce(auth.uid(),new.id),new.id,permission,false from removed;
 end if;
 return new;
end $$;
revoke all on function acf_private.review_operation_grants_on_role_change() from public,anon,authenticated;
create trigger review_operation_grants_on_role_change after update of is_leader,is_admin on public.profiles
 for each row execute function acf_private.review_operation_grants_on_role_change();

-- ===== 源文件：supabase/design/operation-cutover.sql（原文） =====
-- Isolated cutover candidate. Not a production migration.
create or replace function acf_private.allowed(flag text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and case flag
 when 'active' then true when 'write' then true
 when 'admin' then p.is_admin or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 when 'leader' then p.is_leader or p.is_admin or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 else false end from public.profiles p where p.id=auth.uid()),false)
$$;
create or replace function acf_private.report_access(capability text,subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select case when capability in ('can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status','can_retire_accounts')
 then acf_private.operation_identity_access(capability,subject)
 else acf_private.operation_report_access(capability,subject) end
$$;
create or replace function acf_private.settings_access(capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.operation_allowed(capability)
$$;
create or replace function acf_private.can_review(employee uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.operation_can_review(employee)
$$;
create or replace function public.my_report_capabilities()
returns setof text language sql stable security definer set search_path='' as $$
 select k from unnest(array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_restore_reports','can_read_logs','can_purge_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status','can_retire_accounts','can_create_employees','can_set_deadline','can_edit_catalog','can_clean_test_data','can_publish_arrangements','can_publish_notices']) k
 where acf_private.operation_allowed(k)
$$;
drop trigger provision_acf_employee on auth.users;
create trigger provision_acf_employee after insert on auth.users for each row
 when(new.raw_app_meta_data ? 'acf_provision') execute function acf_private.operation_provision_employee();
drop trigger provision_acf_employee_on_metadata on auth.users;
create trigger provision_acf_employee_on_metadata after update of raw_app_meta_data on auth.users for each row
 when ((new.raw_app_meta_data ? 'acf_provision') and not coalesce(old.raw_app_meta_data ? 'acf_provision',false))
 execute function acf_private.operation_provision_employee();
-- Legacy grant APIs must not remain usable after cutover.
revoke execute on function public.set_report_delegation(uuid,uuid,text,boolean),public.save_report_template(text,text[]) from authenticated,anon,public;

-- Replace direct team membership dependency in profile visibility.
drop policy profile_team_read on public.profiles;
create function acf_private.can_read_team_profiles()
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.operation_allowed('can_view_team_reports')
$$;
revoke all on function acf_private.can_read_team_profiles() from public,anon;
grant execute on function acf_private.can_read_team_profiles() to authenticated;
create policy profile_team_read on public.profiles for select to authenticated
 using (acf_private.can_read_team_profiles());

create or replace function acf_private.manages(employee uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin') or
 (acf_private.allowed('leader') and exists(select 1 from public.profiles p
 where p.id=employee and not p.is_admin and not p.is_leader
 and not exists(select 1 from acf_private.system_owner o where o.user_id=p.id)))
$$;

-- Remove obsolete public entry points without cascading into other objects.
drop function public.report_permission_template(text);
drop function public.save_report_template(text,text[]);
drop function public.sent_report_grants();
drop function public.set_report_delegation(uuid,uuid,text,boolean);
-- Employee creation no longer uses configurable basic permissions.
create or replace function acf_private.employee_write_default()
returns boolean language sql stable security definer set search_path='' as $$
 select true
$$;

drop trigger sync_leader_grants on public.profiles;
drop trigger end_team_grants on public.team_members;
create table acf_private.retired_account_confirmation (
 employee_id uuid primary key,
 account_digest bytea not null
);
alter table acf_private.retired_account_confirmation enable row level security;
revoke all on acf_private.retired_account_confirmation from public,anon,authenticated;

create or replace function public.retire_employee_account(employee uuid, confirmation text)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
begin
 if confirmation is distinct from '删除账号' then raise exception '请输入删除账号';end if;
 select * into target from public.profiles where id=employee for update;
 if not exists(select from public.retirable_accounts() where employee_id=employee) then raise exception '无权删除该账号或账号已删除';end if;
 insert into acf_private.retired_account_confirmation(employee_id,account_digest)
 select u.id,sha256(convert_to(u.raw_app_meta_data->>'acf_account','UTF8'))
 from auth.users u where u.id=employee and nullif(u.raw_app_meta_data->>'acf_account','') is not null;
 update public.profiles set active=false,retired_at=now() where id=employee;
 with removed as (delete from acf_private.operation_grants where holder=employee returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee,permission,false from removed;
 delete from auth.users where id=employee;
 if not found then raise exception '登录账号状态已变化';end if;
 insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
 values(employee,auth.uid(),'account_retired',target.display_name,null);
end $$;

-- All former callers have been replaced above. RESTRICT is intentional.
drop function public.employee_creation_teams();
drop function acf_private.provision_employee();
drop function acf_private.creation_teams(uuid);
drop function acf_private.sync_leader_grants();
drop function acf_private.end_team_grants();
drop table acf_private.report_grants restrict;
drop table acf_private.report_templates restrict;
drop table public.team_members restrict;

-- Grant changes are audited by the unified operation grant mechanism.
drop trigger audit_management_permission on public.profiles;
drop function acf_private.audit_management_permission();

-- Fixed role rights and operation grants replace profile permission flags.
alter table public.profiles
 drop column can_approve_reports restrict,
 drop column can_assign_tasks restrict,
 drop column can_clean_test_data restrict,
 drop column can_create_employees restrict,
 drop column can_edit_catalog restrict,
 drop column can_export_reports restrict,
 drop column can_manage_reports restrict,
 drop column can_purge_reports restrict,
 drop column can_read_logs restrict,
 drop column can_rename_accounts restrict,
 drop column can_rename_employees restrict,
 drop column can_reset_passwords restrict,
 drop column can_restore_reports restrict,
 drop column can_retire_accounts restrict,
 drop column can_set_deadline restrict,
 drop column can_set_employee_status restrict,
 drop column can_view_team_reports restrict,
 drop column can_write restrict;

-- Read-only preflight for permanent employee removal; no destructive RPC yet.
create function public.employee_removal_preview(employee uuid)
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
 'other_report_versions',(select count(*) from public.report_versions where recorded_by=employee and user_id<>employee),
 'other_reviews',(select count(*) from public.report_requests where reviewed_by=employee and user_id<>employee),
 'other_tasks',(select count(*) from public.report_tasks where requested_by=employee and user_id<>employee),
 'other_deletions',(select count(*) from public.report_recycle_bin where deleted_by=employee and user_id<>employee));
end $$;
revoke all on function public.employee_removal_preview(uuid) from public,anon,authenticated;
grant execute on function public.employee_removal_preview(uuid) to authenticated;

-- Preflight must also expose dependencies that cannot safely be deleted.
create function public.employee_removal_check(employee uuid, expected jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare current_preview jsonb;
begin
 current_preview:=public.employee_removal_preview(employee);
 if expected is distinct from current_preview then
  raise exception '员工数据已变化，请重新检查并备份';
 end if;
 return current_preview;
end $$;
revoke all on function public.employee_removal_check(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.employee_removal_check(uuid,jsonb) to authenticated;

-- Candidate permanent removal for active identities without cross-employee references.
-- Retired identities remain protected until their dedicated removal path is implemented.
create table acf_private.employee_purge_guard(employee_id uuid primary key, transaction_id bigint not null);
alter table acf_private.employee_purge_guard enable row level security;
revoke all on acf_private.employee_purge_guard from public,anon,authenticated;
create or replace function acf_private.preserve_retired_profile()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.retired_at is not null then
  if tg_op='DELETE' and exists(select 1 from acf_private.employee_purge_guard g where g.employee_id=old.id and g.transaction_id=txid_current()) then return old; end if;
  raise exception '已注销员工档案不可修改或删除';
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;

-- Historical actor UUIDs are audit identifiers, not ownership relationships.
-- Keep ownership foreign keys; detach only historical actor references.
do $$
declare c record;
begin
 for c in select conrelid::regclass as relation,conname from pg_constraint
 where contype='f' and confrelid='public.profiles'::regclass
 and (conrelid,conkey) in (
 ('public.report_versions'::regclass,array[(select attnum from pg_attribute where attrelid='public.report_versions'::regclass and attname='recorded_by')]),
 ('public.report_requests'::regclass,array[(select attnum from pg_attribute where attrelid='public.report_requests'::regclass and attname='reviewed_by')]),
 ('public.report_tasks'::regclass,array[(select attnum from pg_attribute where attrelid='public.report_tasks'::regclass and attname='requested_by')]),
 ('public.report_recycle_bin'::regclass,array[(select attnum from pg_attribute where attrelid='public.report_recycle_bin'::regclass and attname='deleted_by')])
 ) loop
 execute format('alter table %s drop constraint %I',c.relation,c.conname);
 end loop;
end $$;

create function public.permanently_remove_employee(employee uuid, expected jsonb, confirmation text)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles; preview jsonb;
begin
 if not acf_private.allowed('admin') then raise exception '无权完全删除该员工'; end if;
 lock table public.profiles, public.report_versions, public.work_drafts,
 public.report_requests, public.report_tasks, public.report_recycle_bin,
 public.user_preferences, public.report_task_history, public.report_management_logs, acf_private.employee_identity_log, acf_private.operation_grants in share row exclusive mode;
 select * into target from public.profiles where id=employee for update;
 preview:=public.employee_removal_check(employee,expected);
 if target.retired_at is not null then
  if not exists(select 1 from acf_private.retired_account_confirmation c where c.employee_id=employee and c.account_digest=sha256(convert_to(confirmation,'UTF8'))) then raise exception '确认账号不匹配'; end if;
 elsif not exists(select 1 from auth.users u where u.id=employee
 and nullif(u.raw_app_meta_data->>'acf_account','')=confirmation)
 then raise exception '确认账号不匹配'; end if;
 -- Other employees retain their historical actor UUIDs and business records.
 update public.report_recycle_bin set deleted_by_name='已删除员工' where deleted_by=employee and user_id<>employee;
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
 delete from public.profiles where id=employee;
 if not found then raise exception '员工档案状态已变化'; end if;
 delete from acf_private.employee_purge_guard g where g.employee_id=employee;
 delete from acf_private.retired_account_confirmation c where c.employee_id=employee;
 if target.retired_at is null then
  delete from auth.users where id=employee;
  if not found then raise exception '登录账号状态已变化'; end if;
 end if;
end $$;
-- Candidate authenticated endpoint; the function independently checks administrator and target.
revoke all on function public.permanently_remove_employee(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.permanently_remove_employee(uuid,jsonb,text) to authenticated;

-- Export only the target employee's business data, never auth credentials.
create function public.employee_removal_backup(employee uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare preview jsonb;
begin
 preview:=public.employee_removal_preview(employee);
 return jsonb_build_object('format','openaa-employee-backup-v1','exported_at',statement_timestamp(),
 'preview',preview,'employee',(select jsonb_build_object('id',p.id,'display_name',p.display_name,'active',p.active,'is_leader',p.is_leader,'retired_at',p.retired_at) from public.profiles p where p.id=employee),
 'report_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_versions x where x.user_id=employee),
 'work_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.work_drafts x where x.user_id=employee),
 'report_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_requests x where x.user_id=employee),
 'report_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_tasks x where x.user_id=employee),
 'report_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_recycle_bin x where x.user_id=employee),
 'report_task_history',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_task_history x where x.user_id=employee),
 'operation_grants',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.operation_grants x where x.holder=employee),
 'user_preferences',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.user_preferences x where x.user_id=employee)
 );
end $$;
revoke all on function public.employee_removal_backup(uuid) from public,anon,authenticated;
grant execute on function public.employee_removal_backup(uuid) to authenticated;

-- ===== 源文件：supabase/design/personal-navigation.sql（原文） =====
alter table public.user_preferences add column show_personal_functions boolean not null default false;
alter table public.user_preferences drop column show_work_entry, drop column show_my_records;

commit;

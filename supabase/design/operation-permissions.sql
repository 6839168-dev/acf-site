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
 select case when role_name='admin' then coalesce(capability in ('can_write',
 'can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks',
 'can_manage_reports','can_restore_reports','can_read_logs','can_purge_reports',
 'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status',
 'can_retire_accounts','can_create_employees','can_set_deadline','can_edit_catalog','can_clean_test_data',
 'can_publish_arrangements','can_publish_notices'),false)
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

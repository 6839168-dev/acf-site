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

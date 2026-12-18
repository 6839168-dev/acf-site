-- Permission groups + audit fixes (20261217060000). Pure-function checks;
-- RPC behaviour needs an authenticated owner and is covered by the static
-- Node regression plus manual acceptance.
begin;
do $$ begin
 -- Administrator whitelist: every known capability, nothing misspelled.
 if not acf_private.fixed_operation('admin','can_clean_test_data') then raise exception 'admin clean right missing'; end if;
 if not acf_private.fixed_operation('admin','can_retire_accounts') then raise exception 'admin retire right missing'; end if;
 if acf_private.fixed_operation('admin','can_clean_test_dta') then raise exception 'admin typo capability allowed'; end if;
 if acf_private.fixed_operation('admin','') then raise exception 'admin empty capability allowed'; end if;
 if acf_private.fixed_operation('admin',null) then raise exception 'admin null capability allowed'; end if;
 -- Ten merged groups, exact capability packaging.
 if acf_private.operation_grant_group_capabilities('team_view_export')
    <> array['can_view_team_reports','can_export_reports','can_read_logs']
 then raise exception 'team_view_export group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('report_review')
    <> array['can_approve_reports','can_assign_tasks']
 then raise exception 'report_review group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('publish')
    <> array['can_publish_arrangements','can_publish_notices']
 then raise exception 'publish group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('employee_account')
    <> array['can_rename_accounts','can_rename_employees','can_reset_passwords']
 then raise exception 'employee_account group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('employee_status')
    <> array['can_set_employee_status']
 then raise exception 'employee_status group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('create_employee')
    <> array['can_create_employees']
 then raise exception 'create_employee group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('catalog')
    <> array['can_edit_catalog']
 then raise exception 'catalog group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('deadline')
    <> array['can_set_deadline']
 then raise exception 'deadline group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('report_delete_restore')
    <> array['can_manage_reports','can_restore_reports']
 then raise exception 'report_delete_restore group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('purge_recycle')
    <> array['can_purge_reports']
 then raise exception 'purge_recycle group mismatch'; end if;
 if acf_private.operation_grant_group_capabilities('can_clean_test_data') is not null
 then raise exception 'administrator-only capability became a group'; end if;
 if acf_private.operation_grant_group_capabilities('nope') is not null
 then raise exception 'unknown group accepted'; end if;
 -- Leaders hold the first five groups by role; identity groups are 4-5.
 if not acf_private.operation_grant_group_is_leader_fixed('employee_status')
 then raise exception 'employee_status must be leader-fixed'; end if;
 if acf_private.operation_grant_group_is_leader_fixed('create_employee')
 then raise exception 'create_employee must not be leader-fixed'; end if;
 if not acf_private.operation_grant_group_is_identity('employee_account')
 then raise exception 'employee_account must be identity'; end if;
 if acf_private.operation_grant_group_is_identity('publish')
 then raise exception 'publish must not be identity'; end if;
end $$;
rollback;

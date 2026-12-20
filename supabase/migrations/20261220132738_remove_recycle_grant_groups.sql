CREATE OR REPLACE FUNCTION acf_private.operation_grant_group_capabilities(grant_group text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select case grant_group
  when 'team_view_export' then array['can_view_team_reports','can_export_reports','can_read_logs']
  when 'report_review' then array['can_approve_reports','can_assign_tasks']
  when 'publish' then array['can_publish_arrangements','can_publish_notices']
  when 'employee_account' then array['can_rename_accounts','can_rename_employees','can_reset_passwords']
  when 'employee_status' then array['can_set_employee_status']
  when 'create_employee' then array['can_create_employees']
  when 'catalog' then array['can_edit_catalog']
  when 'deadline' then array['can_set_deadline']
  when 'report_delete_restore' then array['can_manage_reports']
 end
$function$;
with removed as (delete from acf_private.operation_grants where permission in ('can_purge_reports','can_restore_reports') returning holder,permission) insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled) select (select user_id from acf_private.system_owner limit 1),holder,permission,false from removed;
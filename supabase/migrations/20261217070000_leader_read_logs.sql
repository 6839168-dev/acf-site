-- 领导自带前 5 组含「团队查看及导出」（can_view_team_reports /
-- can_export_reports / can_read_logs），但 fixed_operation 的领导白名单
-- 漏了 can_read_logs，前后不一致：领导在管理下拉里看不到「操作日志」。
-- 补上后与 acf_private.operation_grant_group_capabilities 及前端
-- grantGroups 定义一致；管理员/员工分支不变。
begin;

create or replace function acf_private.fixed_operation(role_name text, capability text)
returns boolean language sql immutable set search_path='' as $$
 select case when role_name='admin' then capability in (
  'can_write','can_view_team_reports','can_export_reports','can_approve_reports',
  'can_assign_tasks','can_manage_reports','can_restore_reports','can_read_logs',
  'can_purge_reports','can_rename_accounts','can_rename_employees',
  'can_reset_passwords','can_set_employee_status','can_retire_accounts',
  'can_create_employees','can_set_deadline','can_edit_catalog',
  'can_clean_test_data','can_publish_arrangements','can_publish_notices')
 when role_name='leader' then capability in ('can_write','can_view_team_reports','can_export_reports','can_read_logs','can_approve_reports','can_assign_tasks','can_publish_arrangements','can_publish_notices','can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status')
 when role_name='employee' then capability='can_write' else false end
$$;
revoke all on function acf_private.fixed_operation(text,text) from public,anon,authenticated;

commit;

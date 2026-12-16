// UI capability helpers only. Database RPC/RLS remain authoritative.
export function accountRole(profile, owner = false) {
  if (owner || profile?.is_admin) return "管理员";
  return profile?.is_leader ? "领导" : "员工";
}
export function hasCapability(profile, capabilities, permission) {
  return Boolean(profile?.active && (profile.is_admin || capabilities.includes(permission)));
}
export function hasAnyCapability(profile, capabilities, permissions) {
  return permissions.some(permission => hasCapability(profile,capabilities,permission));
}
export const teamPermissions = Object.freeze(["can_view_team_reports","can_approve_reports","can_assign_tasks","can_manage_reports","can_restore_reports","can_read_logs","can_purge_reports"]);
export const administrationPermissions = Object.freeze(["can_rename_accounts","can_rename_employees","can_reset_passwords","can_set_employee_status","can_retire_accounts","can_clean_test_data","can_set_deadline","can_edit_catalog","can_create_employees"]);

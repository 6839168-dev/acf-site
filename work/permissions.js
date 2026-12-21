// UI capability helpers only. Database RPC/RLS remain authoritative.
export function accountRole(profile, owner = false) {
  if (owner || profile?.is_admin) return "管理员";
  return profile?.is_leader ? "领导" : "员工";
}
export function hasCapability(profile, capabilities, permission) {
  return Boolean(profile?.active && (profile.is_admin || (!["can_purge_reports","can_restore_reports"].includes(permission) && (permission!=="can_retire_accounts"||profile.is_leader) && capabilities.includes(permission))));
}
export function hasAnyCapability(profile, capabilities, permissions) {
  return permissions.some(permission => hasCapability(profile,capabilities,permission));
}
// Team tab entry: view OR export only (merged group 1 grants both; a legacy
// export-only grant must still reach the team page instead of no entry).
// Report-management actions live in the 管理 area, not on the report page.
export const teamPermissions = Object.freeze(["can_view_team_reports","can_export_reports"]);
export const managementPermissions = Object.freeze(["can_approve_reports","can_assign_tasks","can_manage_reports","can_read_logs"]);
// can_clean_test_data is administrator-only. Employee deletion is a separate leader grant; leaders already have employee status access.
export const administrationPermissions = Object.freeze(["can_rename_accounts","can_rename_employees","can_reset_passwords","can_set_employee_status","can_set_deadline","can_edit_catalog","can_create_employees"]);
// Extra grants are offered as ten merged groups, basic to high-risk. The
// underlying capabilities are unchanged; a group is only the packaging for
// the grant UI and its validation. Leaders hold the first five groups by
// role (mirrors acf_private.fixed_operation); groups 4-5 are identity
// powers, so they can never be extra-granted to an ordinary employee.
export const grantGroups = Object.freeze([
  {id:"team_view_export",label:"团队查看及导出",leaderFixed:true,capabilities:["can_view_team_reports","can_export_reports","can_read_logs"]},
  {id:"report_review",label:"报表审批及催办",leaderFixed:true,capabilities:["can_approve_reports","can_assign_tasks"]},
  {id:"publish",label:"发布安排及通知",leaderFixed:true,capabilities:["can_publish_arrangements","can_publish_notices"]},
  {id:"employee_account",label:"员工账号维护",leaderFixed:true,identity:true,capabilities:["can_rename_accounts","can_rename_employees","can_reset_passwords"]},
  {id:"employee_status",label:"启用或停用员工",leaderFixed:true,identity:true,capabilities:["can_set_employee_status"]},
  {id:"create_employee",label:"创建团队员工",capabilities:["can_create_employees"]},
  {id:"catalog",label:"维护全厂基础资料",capabilities:["can_edit_catalog"]},
  {id:"deadline",label:"设置全厂提交期限",capabilities:["can_set_deadline"]},
  {id:"report_delete_restore",label:"删除业务记录",capabilities:["can_manage_reports"]},
  {id:"employee_delete",label:"删除员工",identity:true,capabilities:["can_retire_accounts"]},
].map(group=>Object.freeze({...group,capabilities:Object.freeze(group.capabilities)})));
export const grantGroupByCapability = Object.freeze(Object.fromEntries(
  grantGroups.flatMap(group=>group.capabilities.map(capability=>[capability,group]))));
// A legacy partial grant shows the group checked; saving completes the
// whole group, unchecking revokes the whole group. Nothing is lost by
// merely opening the card.
export function grantGroupChecked(granted, group) {
  const held = granted instanceof Set ? granted : new Set(granted);
  return group.capabilities.some(capability=>held.has(capability));
}

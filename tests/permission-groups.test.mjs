import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
const [app,messagesSource,permissionsSource,migration]=await Promise.all([
 ["work/app.js","work/employee-permissions.js"],"work/messages.js","work/permissions.js",
 "supabase/migrations/20261217060000_permission_groups_and_audit_fixes.sql"].map(path=>Array.isArray(path)?Promise.all(path.map(read)).then(parts=>parts.join("\n")):read(path)));
const {messages}=await import("data:text/javascript;base64,"+Buffer.from(messagesSource).toString("base64"));
const {grantGroups,grantGroupChecked,teamPermissions,administrationPermissions}=
 await import("data:text/javascript;base64,"+Buffer.from(permissionsSource).toString("base64"));

// Ten merged groups in basic-to-high-risk order; leaders hold the first five.
assert.deepEqual(grantGroups.map(g=>g.id),[
 "team_view_export","report_review","publish","employee_account","employee_status",
 "create_employee","catalog","deadline","report_delete_restore","employee_delete"]);
assert.deepEqual(grantGroups.map(g=>Boolean(g.leaderFixed)),
 [true,true,true,true,true,false,false,false,false,false]);
assert.deepEqual(grantGroups.filter(g=>g.identity).map(g=>g.id),
 ["employee_account","employee_status","employee_delete"]);
const capabilities=grantGroups.flatMap(g=>g.capabilities);
assert.equal(capabilities.length,16);
assert.equal(new Set(capabilities).size,16,"group capabilities must not overlap");
for(const adminOnly of ["can_clean_test_data","can_purge_reports","can_restore_reports"]){
 assert.ok(!capabilities.includes(adminOnly),adminOnly+" must not be grantable");
 assert.ok(!administrationPermissions.includes(adminOnly),adminOnly+" must not open the admin tab");
}
// Legacy partial grant shows the group checked.
assert.equal(grantGroupChecked(new Set(["can_export_reports"]),grantGroups[0]),true);
assert.equal(grantGroupChecked(new Set(),grantGroups[0]),false);
// Team tab entry includes export as well as view.
assert.ok(teamPermissions.includes("can_view_team_reports"));
assert.ok(teamPermissions.includes("can_export_reports"));
// Group labels are trilingual.
for(const group of grantGroups){
 const value=messages[group.label];
 assert.ok(Array.isArray(value)&&value.length===2,"Missing translation: "+group.label);
}
// SQL group packaging matches the UI definition exactly.
const recycleMigration=await read("supabase/migrations/20261221014252_unified_business_and_employee_delete.sql");
for(const group of grantGroups){
 const expected="when '"+group.id+"' then array["+
  group.capabilities.map(c=>"'"+c+"'").join(",")+"]";
 assert.ok(recycleMigration.includes(expected),"SQL group mismatch: "+group.id);
}
assert.match(recycleMigration,/capability<>'can_retire_accounts' or p.is_leader/);
assert.match(recycleMigration,/p.retired_at is null and not p.active and not p.is_admin/);
assert.match(recycleMigration,/target.retired_at is null then raise exception '员工不在回收站'/);
assert.match(recycleMigration,/not acf_private.operation_allowed\('can_manage_reports'\)/);
assert.match(app,/if\(!u.active\)\{[\s\S]*?employeeStatusButton\(u.id,u.display_name,false\),retireButton\(u.id,u.display_name\)[\s\S]*?return a;/);
assert.match(app,/if\(item.status\?\.active===false \|\| item.retire\)\{[\s\S]*?return card;/);
assert.match(app,/isDisabled:\(\[,item\]\)=>item.status\?\.active===false\|\|Boolean\(item.retire\)/);
assert.doesNotMatch(app,/accountActions.append\(retireButton/);
// Atomic card save + group grant RPCs; no per-capability grant loop remains.
assert.match(app,/db\.rpc\("save_employee_permissions",\{/);
// Payload is captured before fields are disabled for the save, otherwise
// the locked-group filter would drop every group.
assert.ok(app.indexOf("const grantGroupIds")<app.indexOf("allFields.forEach(c => c.disabled = true)"));
assert.ok(!app.includes("editDelegations"), "Employee management is the sole authorization editor");
assert.doesNotMatch(app,/from\("profiles"\)\s*\.update\(/);
assert.match(migration,/create function public\.save_employee_permissions\(/);
assert.match(migration,/create function public\.set_operation_grant_group\(/);
// Administrator whitelist: a misspelled capability is not granted.
assert.doesNotMatch(migration,/length\(btrim\(capability\)\)>0/);
assert.match(migration,/when role_name='admin' then capability in \(/);
// Permanent removal clears own publication drafts and hands over grants given.
assert.match(migration,/delete from public\.publication_drafts where author_id=employee;/);
assert.match(migration,/'publication_drafts',\(select count\(\*\) from public\.publication_drafts/);
assert.match(migration,/update acf_private\.operation_grants set granted_by=auth\.uid\(\)/);
// Business backup restore no longer blocks on retired employees; full does.
assert.doesNotMatch(migration,/备份含已注销登录账号的员工，无法恢复业务数据/);
assert.match(migration,/kind='business' and missing_users=0/);
assert.match(app,/将按历史身份恢复业务数据，不会恢复其登录账号/);
// Management logs narrowed: destructive/grant records are admin-only,
// daily operations stay visible to leaders and group-1 grantees.
const logMigration=await read("supabase/migrations/20261218020000_narrow_management_logs.sql");
assert.match(logMigration,/create or replace function acf_private\.management_log_visible\(operation text\)/);
assert.match(logMigration,/acf_private\.allowed\('admin'\)/);
assert.match(logMigration,/\(delete\|purge\|restore\|clear\|expire\|cleanup\|reset\|grant\|revoke\)/);
assert.match(logMigration,/alter policy management_log_scope on public\.report_management_logs/);
assert.match(logMigration,/and acf_private\.management_log_visible\(operation\)/);
console.log("Permission groups, atomic save, purge drafts and retired business restore passed");

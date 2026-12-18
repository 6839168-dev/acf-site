import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
const [edge,management,messagesSource,migration]=await Promise.all([
 "supabase/functions/manage-employees/index.ts","work/management.js","work/messages.js",
 "supabase/migrations/20261218030000_session_revocation_and_audit.sql"].map(read));
const {messages}=await import("data:text/javascript;base64,"+Buffer.from(messagesSource).toString("base64"));

// Reset/rename finalize in the database: revoke sessions + audit, and a
// finalize failure is reported instead of a false success.
assert.match(edge,/caller\.rpc\("finalize_employee_account_action"/);
assert.match(edge,/action:b\.action==="reset"\?"reset_password":"rename_account"/);
assert.match(edge,/旧登录会话撤销失败，请重试同一操作/);
assert.ok(edge.indexOf("updateUserById")<edge.indexOf("finalize_employee_account_action"));
// Display-name rename keeps its existing RPC and does not revoke sessions.
assert.match(edge,/caller\.rpc\("rename_managed_employee"/);

// Audit operations and their leader visibility naming.
for(const operation of ["employee_create","employee_enable","employee_disable",
 "rename_account","reset_password","config_update"])
 assert.ok(migration.includes("'"+operation+"'"),"missing audit operation "+operation);
assert.match(migration,/delete from auth\.sessions where user_id=employee;/);
assert.match(migration,/delete from auth\.sessions where user_id=employee_id;/);
assert.match(migration,/\(delete\|purge\|restore\|clear\|expire\|cleanup\|reset\|grant\|revoke\|config\)/);
// Administrator-as-target caliber is preserved in the finalize RPC.
assert.match(migration,/not exists\(select 1 from public\.profiles p where p\.id=employee and not p\.is_admin\)/);
assert.match(migration,/acf_private\.report_access\(capability,employee\)/);

// Log page labels exist and are trilingual.
for(const [operation,label] of Object.entries({
 employee_create:"创建员工",employee_enable:"启用员工",employee_disable:"停用员工",
 rename_account:"修改登录账号",reset_password:"重置员工密码",config_update:"修改系统配置"})){
 assert.ok(management.includes(operation+': uiText("'+label+'")'),"missing log label "+operation);
 const value=messages[label];
 assert.ok(Array.isArray(value)&&value.length===2,"Missing translation: "+label);
}
console.log("session-audit ok");

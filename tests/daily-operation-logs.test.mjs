import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
const [management,messagesSource,migration,workflow,readme]=await Promise.all([
 "work/management.js","work/messages.js",
 "supabase/migrations/20261218060000_daily_operation_logs.sql",
 ".github/workflows/report-regression.yml","README.md"].map(read));
const {messages}=await import("data:text/javascript;base64,"+Buffer.from(messagesSource).toString("base64"));

// Narrowed daily-operation logging (Feng 2026-12-18): approval results,
// reminders incl. cancel, arrangement/notice publish and withdraw land
// in report_management_logs; draft saves and reads stay unlogged.
const labels={
 report_approve:"报表审批通过",report_return:"报表审批退回",
 plan_approve:"计划审批通过",plan_return:"计划审批退回",
 report_remind:"报表催办",report_remind_cancel:"取消报表催办",
 plan_remind:"计划催办",plan_remind_cancel:"取消计划催办",
 arrangement_publish:"发布工作安排",notice_publish:"发布通知公告",
 arrangement_withdraw:"撤销工作安排",notice_withdraw:"撤销通知公告"};
for(const [operation,label] of Object.entries(labels)){
 assert.ok(migration.includes("'"+operation+"'"),"missing log operation "+operation);
 // Leader visibility is name-based: no sensitive verb may sneak in.
 assert.ok(!/(delete|purge|restore|clear|expire|cleanup|reset|grant|revoke|config)/.test(operation),
  "daily operation would be hidden from leaders: "+operation);
 assert.ok(management.includes(operation+': uiText("'+label+'")'),"missing log label "+operation);
 const value=messages[label];
 assert.ok(Array.isArray(value)&&value.length===2,"Missing translation: "+label);
}
// Withdraw must not be named *_revoke or the sensitive-name filter hides it.
assert.ok(!migration.includes("'arrangement_revoke'")&&!migration.includes("'notice_revoke'"));
// Null-subject daily operations (publish/withdraw) are leader-visible
// through the scope helper; sensitive null-subject rows stay name-blocked.
assert.match(migration,/create function acf_private\.management_log_scope\(subject uuid\)/);
assert.match(migration,/subject is null and acf_private\.operation_allowed\('can_read_logs'\)/);
assert.match(migration,/alter policy management_log_scope on public\.report_management_logs\s+using\(acf_private\.management_log_scope\(user_id\)\s+and acf_private\.management_log_visible\(operation\)\)/);
// Reminders log only rows actually inserted; draft/read paths untouched.
assert.match(migration,/if inserted>0 then\s+perform acf_private\.log_management\(gen_random_uuid\(\),'report_remind'/);
assert.match(migration,/if added>0 then\s+perform acf_private\.log_management\(batch,'plan_remind'/);
assert.ok(!/create or replace function public\.(save_publication_draft|update_publication_draft|read_publication|update_publication)\b/.test(migration),
 "draft/read/update publication paths must stay unlogged in this batch");
// Count-line wording for the new operation kinds.
assert.match(management,/operation\.endsWith\("_publish"\) \|\| operation\.endsWith\("_withdraw"\)/);
assert.match(management,/uiText\("接收人："\) \+ \(row\.item_count \?\? 0\)/);
assert.match(management,/operation === "report_remind" \|\| operation === "report_remind_cancel"/);
// CI applies the migration and runs its SQL cases; README stays current.
assert.ok(workflow.includes("20261218060000_daily_operation_logs.sql")
 &&workflow.includes("daily-operation-logs-test.sql")
 &&workflow.includes("node tests/daily-operation-logs.test.mjs"),
 "CI must apply the daily-log migration and run its tests");
assert.ok(readme.includes("20261219020000_atomic_employee_credentials"),"README migration list stale");
console.log("daily-operation-logs ok");

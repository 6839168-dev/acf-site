import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {messages} from "../work/messages.js";
import {grantGroups} from "../work/permissions.js";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");
const [app, management, ui] = await Promise.all([
  Promise.all([read("work/app.js"),read("work/publications.js"),read("work/employees.js")]).then(parts=>parts.join("\n")), read("work/management.js"), read("work/ui.js"),
]);

// 1. my_plan_versions is paginated server-side: the personal list pages
// at 100 with load-more, export loops at 200, and the exact-period lookup
// loops at 100 until found. Nothing is silently capped anymore, so the
// old 1,000-row truncation warning (copy and translations) is gone.
assert.match(app, /db\.rpc\("my_plan_versions",\{from_date:from,to_date:to,page_size:100,page_offset:offset\}\)/);
assert.match(app, /personalPlanMore\.hidden=!page.hasMore;/);
assert.match(await read("work/plan-pages.js"), /hasMore:versions.length>=pageSize/);
assert.match(app, /for \(let offset = 0; ; offset \+= 200\) \{[\s\S]*?db\.rpc\("my_plan_versions", \{[\s\S]*?page_size: 200, page_offset: offset,/);
assert.match(app, /for\(let offset=0;!exact;offset\+=100\)\{[\s\S]*?page_size:100,page_offset:offset/);
assert.ok(!app.includes("PLAN_VERSION_ROW_LIMIT") && !app.includes("planTruncationWarning"),
  "truncation warning must be deleted, not bypassed");
for (const text of ["计划已达1000条上限", "导出文件可能不完整", "继续导出"])
  assert.ok(!app.includes(text) && !Object.hasOwn(messages, text),
    "dead truncation copy left behind: " + text);

// The removed truncation warning must not return as unused UI code.
assert.ok(!app.includes("createWarning") && !ui.includes("createWarning"));

// 2. Password change errors are never blank: the catch goes through the
// shared translateError, whose fallback is localized in all three languages.
assert.match(app, /\}catch\(e\)\{error\.textContent=translateError\(e\?\.message\);\}/);
assert.ok(!app.includes("error.textContent=errorText(e.message)"),
  "errorText alone can return null and blank the password error line");
assert.deepEqual(messages["操作失败，请稍后重试或联系管理员。"].map((v) => typeof v),
  ["string", "string"]);

// 3. Management recycle-bin/log timestamps use factory time, not device time.
assert.match(management, /const dateTime = \(value\) => usDateTime\(value, factoryTimeZone\?\.\(\) \|\| "America\/New_York"\);/);
// Recycle metadata uses the same factory-time formatter as log entries.
const recycleSource=await read("work/recycle.js");
assert.match(management,/recycleDeletionText\(row,dateTime\)/);
assert.match(management,/dateTime\(row\.occurred_at\)/);
assert.match(recycleSource,/dateTime\(row\.deleted_at\)/);
assert.match(app,/recycleDeletionText\(row,value=>usDateTime\(value,settings\.factory_timezone\)\)/);
{
 const {recycleDeletionText}=await import("../work/recycle.js");
 const row={deleted_by_name:"Test",deleted_at:"2026-12-21T15:00:00Z"};
 const calls=[];
 const label=recycleDeletionText(row,value=>{calls.push(value);return "12/21/2026 10:00";});
 assert.deepEqual(calls,[row.deleted_at]);
 assert.ok(label.startsWith("Test")&&label.endsWith("12/21/2026 10:00"));
}
assert.ok(!/usDateTime\(row\./.test(management), "device-zone timestamp left in management");
assert.match(app, /createReportManagement\(\{[\s\S]*?factoryTimeZone,/);
assert.ok(!management.includes("new Date(year"), "month bounds must use shared monthRange");
// Shared open flow serves report and plan lists: one monthRange site.
assert.equal((management.match(/businessMonthRange\(value\)/g) || []).length, 1);

// 4. Every Chinese string literal inside uiText(...) has an en/es entry,
// including the three that were missing; indirect label sets checked too.
for (const key of ["申请修改", "原因（选填）", "申请内容"]) {
  assert.ok(Array.isArray(messages[key]) && messages[key].length === 2
    && messages[key].every((v) => v.trim()), "missing trilingual entry: " + key);
}
const sources = [];
for (const name of await readdir(new URL("../work/", import.meta.url)))
  if (name.endsWith(".js") && !name.startsWith("vendor"))
    sources.push(["work/" + name, await read("work/" + name)]);
sources.push(["index.html", await read("index.html")],
  ["cloud-work.html", await read("cloud-work.html")],
  ["recover.html", await read("recover.html")]);
const missing = [];
for (const [file, source] of sources) {
  for (const match of source.matchAll(/\buiText\s*\(/g)) {
    let i = match.index + match[0].length, depth = 1, quote = null;
    for (; i < source.length && depth > 0; i++) {
      const c = source[i];
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; }
      else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    const expr = source.slice(match.index + match[0].length, i - 1);
    for (const literal of expr.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)) {
      const key = literal[1] !== undefined ? JSON.parse('"' + literal[1] + '"') : literal[2];
      // Comparison values (task_type, decision, error codes) are not copy.
      if (/[一-鿿]/.test(key) && !Object.hasOwn(messages, key))
        missing.push(file + ": " + key);
    }
  }
}
assert.deepEqual(missing, [], "uiText literals without messages entries");
for (const label of [...grantGroups.map((g) => g.label),
  ...[...management.matchAll(/add\("([^"]+)"/g)].map((m) => m[1]),
  "管理员", "领导", "员工"])
  assert.ok(Object.hasOwn(messages, label), "indirect uiText label missing: " + label);

// 5. Plan/report prompt batch: overdue plan badge+note, conflict
// auto-refresh (shared helper, 4 plan sites), plan edit date range via
// the shared createDateRange, overdue-save reminder, report next-step
// error copy, pending-duplicate copy, report delete conflict refresh,
// and the overdue date-lock explanation.
assert.match(app, /该计划已超过提交期限，不能直接提交，须申请审批，审批通过后生效。/);
assert.match(app,/const mutate=run=>withDraftConflictRefresh\(run,refresh,/);
for(const rpc of ["update_plan_draft","delete_plan_draft","request_plan_drafts","submit_plan_drafts"])
  assert.ok(app.includes(`await mutate(async()=>check(await db.rpc("${rpc}"`),rpc+" must use shared conflict refresh");
assert.match(app,/if\(seq!==planDraftSeq\|\|!current\(\)\)return;/);
assert.match(app,/if \(seq !== dailySeq \|\| !currentSession\(\)\) return;/);
assert.match(app,/if \(!ok\|\|!current\(\)\) return;\s*await withDraftConflictRefresh\(\s*async\(\)=>check\(await db.rpc\("submit_work_reports"/);
assert.match(app,/async function sendRequest[\s\S]*?await withDraftConflictRefresh\(async\(\)=>check\(\s*await db.rpc\("request_report_change"/);
assert.match(app,/if\(sent&&currentSession\(\)\)await applications\(false\)/);
assert.match(app, /createDateRange\(\{startLabel:planLabels\[0\],endLabel:planLabels\[1\],\s*startValue:d\.period_start,endValue:d\.period_end/);
assert.match(app, /item:\{period_start:bounds\.start,period_end:bounds\.end,content:field\.value\.trim\(\)\}/);
assert.match(app, /isWorkPlanOverdue\(item\.period_start,item\.period_end,today\(\)\)[\s\S]*?该计划已超期，保存后只能申请补交/);
assert.match(app, /t === "草稿已变动，请刷新后重试"[\s\S]*?请核对后重新提交/);
assert.match(app, /t === "日期已超出提交期限"[\s\S]*?请改用申请补交/);
assert.match(app, /pending_employee_date\|plan_requests_one_pending/);
assert.match(app, /已有待审批申请，请在“我的申请”查看，不要重复提交。/);
assert.match(app, /\.eq\("change_token", draft\.change_token\)\s*\.select\("id"\)\s*\.maybeSingle\(\)/);
assert.match(app, /dateLockHint/);
assert.match(await read("cloud-work.html"), /id="dateLockHint"/);
for (const key of ["该计划已超过提交期限，不能直接提交，须申请审批，审批通过后生效。",
  "该计划已超期，保存后只能申请补交，审批通过后生效。确定保存吗？",
  "草稿已在别处更新，列表已刷新，请核对后重试。",
  "草稿已在别处更新，列表已刷新，请核对后重新提交。",
  "该日期已超过提交期限，列表已刷新，请改用申请补交。",
  "已有待审批申请，请在“我的申请”查看，不要重复提交。",
  "该草稿已逾期，日期不能修改；保存内容后请申请补交。"])
  assert.ok(Array.isArray(messages[key]) && messages[key].length === 2
    && messages[key].every((v) => v.trim()), "missing trilingual entry: " + key);

console.log("Frontend fixes (plan pagination, password error, factory time, trilingual keys, plan/report prompts) passed");

// 2026-12-19 batch: return reason required, reminder dedupe notice,
// publication form reset, answered-reminder banner hidden, plan resubmit.
assert.ok(app.includes('decision==="returned"&&!reason.value.trim()'));
assert.match(app, /该催办已存在，未重复发送/);
assert.match(app, /部分催办已存在，未重复发送/);
assert.match(app, /added=check\(await db\.rpc\("assign_plan_tasks"/);
assert.match(app, /body\.value="";title\.value="";/); // Both publication kinds use one shared body, no item-list reset.
assert.match(app, /initialRecipients\.includes\(c\.value\)/);
assert.match(app, /pendingWorkDates\.has\(t\.work_date\)/);
assert.match(app, /pendingPlanPeriods\.has\(t\.period_start/);
assert.match(app, /!review&&q\.status==="returned"[\s\S]*?修改后重新申请[\s\S]*?request_plan_change/);
for (const key of ["该催办已存在，未重复发送","已通知员工，部分催办已存在，未重复发送"])
  assert.ok(messages[key]?.every((v) => v.trim()), "missing trilingual entry: " + key);

// 2026-12-19 admin findings: plan export busy clears on the plan actions
// (not reportActions), reminder send stays in 管理, duplicate reminder
// dates explain themselves, employee saves force a fresh list load.
assert.match(app, /personalPlanActions\.setBusy\(true\);\s*teamPlanActions\.setBusy\(true\);/);
assert.match(app, /planExporting = false;\s*personalPlanActions\.setBusy\(false\);\s*teamPlanActions\.setBusy\(false\);/);
assert.ok(!/planExporting = false;\s*reportActions\.setBusy/.test(app),
  "plan export must not clear report busy state");
assert.match(app, /sent = true;[\s\S]*?await assignTasks\(business\);/);
assert.ok(!app.includes("await openRecords(true);\n      msg(uiText(added===0"),
  "reminder send must not bounce to team reports");
assert.match(app, /duplicateHint\.textContent = duplicate \? uiText\("日期不能重复，请删除重复日期"\) : "";/);
assert.ok(messages["日期不能重复，请删除重复日期"]?.every((v) => v.trim()),
  "missing trilingual duplicate-date hint");
assert.match(app, /async function loadEmployeesOnDemand\(force=false\)/);
assert.match(app, /if\(!force\)return employeeLoadPromise;/);
assert.ok(!app.includes("if(adminLoadPromise)return adminLoadPromise;"),
  "loadAdmin must not skip the employee list while a load is in flight");
// Three direct refresh paths remain; the permission editor now receives
// the fourth as a callback. Verify both ends rather than counting it twice.
assert.ok((app.match(/await (?:loadAdmin|loadEmployeesOnDemand)\(true\)/g) || []).length >= 3,
  "direct employee save paths force a fresh list");
assert.match(app,/mountEmployeePermissionEditor\(\{[^\n]*refresh:\(\)=>loadAdmin\(true\)\}\)/,
  "permission editor must receive a forced employee refresh");
const permissionEditor=await read("work/employee-permissions.js");
assert.match(permissionEditor,/await db\.rpc\("save_employee_permissions",[\s\S]*?await refresh\(\)/,
  "permission save must await the injected refresh");
assert.match(app,/activeEmployeeActions\(u.id,u.display_name,\{[^}]*refresh:\(\)=>loadAdmin\(true\)/);
assert.match(app,/async function editEmployeeProfile[\s\S]*?canSubmit:changed[\s\S]*?await manage\(data\)[\s\S]*?await refresh\(\)/);
assert.match(app,/activeEmployeeActions\(id,item.name,\{[^}]*refresh:\(\)=>loadEmployeesOnDemand\(true\)/);
assert.match(app,/employeeStatusButton\(id,item.name,false,\(\)=>loadEmployeesOnDemand\(true\)\)/);
assert.match(app,/while\(employeeLoadPromise&&employeeLoadOwner===owner\)/);
assert.match(app,/if\(adminLoadPromise\)await adminLoadPromise;\s*if\(!canLoad\(\)\)return;/);
assert.match(app,/editEmployeeProfile\(id,name,account,canName,canAccount,refresh\)/);
assert.match(app,/employeePurgeButton\(row\.employee_id,row\.display_name,refresh,current\)/,
  "recycle purge must receive the refresh and original view guard");
assert.match(app,/const refresh=async\(\)=>\{\s*await loadEmployeesOnDemand\(true\);\s*await refreshRecycleCounts\(\);\s*if\(current\(\)\)await renderRecycledEmployees\(container\);/,
  "recycle refresh must reload employees, counts and the current bin");
assert.match(app,/if\(!stillCurrent\(\)\)return;\s*await refresh\(\);/,
  "employee purge refresh must be guarded by the original session");

// 2026-12-19 dialog unification: one fixed width, lg variant, submission
// confirm folded into confirmDialog, approval copy names the object.
const [uiCss, stylesCss, cloudHtml] = await Promise.all([
  read("work/ui.css"), read("work/styles.css"), read("cloud-work.html"),
]);
assert.match(uiCss, /\.uiDialog \{ width:min\(92vw,28rem\); box-sizing:border-box; padding:16px; max-height:90dvh; overflow:auto;/);
assert.match(uiCss, /\.uiDialog--lg \{ width:min\(94vw,36rem\); \}/);
assert.ok(!stylesCss.includes("submissionDialog") && !stylesCss.includes("width:min(92vw,420px)"),
  "dialog special-case widths must be deleted");
assert.ok(!cloudHtml.includes("<dialog") && !app.includes("submissionDialog"),
  "static submission dialog must be folded into confirmDialog");
assert.match(app, /confirmDialog\(uiText\("提交报表"\)/);
assert.match(ui, /size==="lg"\?" uiDialog--lg":""/);
assert.ok((app.match(/size:"lg"/g) || []).length >= 3,
  "history/backup/read dialogs use the lg variant");
assert.match(app, /verb\+" "\+name\+" "\+date\+" "\+kind\+uiText\("？"\)/);
assert.match(app, /confirmApprovalDecision\(decision,names\[application\.user_id\]\|\|me\.display_name,fmtDate\(application\.work_date\),kind\)/);
assert.match(app, /confirmApprovalDecision\(decision,names\[q\.user_id\]\|\|me\.display_name,planRangeLabel\(q\.period_start,q\.period_end\),uiText\(q\.base_revision\?"修改":"补交"\)\)/);
assert.ok(messages["？"]?.every((v) => v.trim()), "missing trilingual question mark");

// 2026-12-19 site-wide component unification.
assert.match(ui, /export function createActionRow/);
assert.match(ui, /export function createDialogActions/);
assert.ok(!app.includes('uiText("复制")'), "duplicate copy button must stay deleted");
assert.ok(!cloudHtml.includes("manageReports") && !cloudHtml.includes("manageClear"),
  "duplicate management entries must stay deleted");
assert.match(app, /container\.append\(reason,createActionRow\(controls\)\)/);
assert.match(uiCss, /button\[data-variant\]\.clearAction/);
assert.ok(!app.includes('"neutral"') && !ui.includes('"neutral"') && !cloudHtml.includes('data-variant="neutral"'));
assert.match(ui, /if\(busy\|\|disabled\)return;busy=true;sync\(\)/);
assert.match(app, /createDownloadAction\(uiText\("下载员工资料 Excel"\)/);
assert.ok(!uiCss.includes("uiActions--compact") && !uiCss.includes("uiRowActions"));

// 2026-12-19 equal-width action rows + dialog footers everywhere.
assert.match(uiCss, /\.uiActions > button \{ flex:1 1 0; min-width:0; margin:0; \}/);
assert.match(uiCss, /\.uiActions:has\(> button:nth-child\(6\)\) > button \{ flex-basis:30%; \}/);
assert.ok(!uiCss.includes("uiActions--start") && !uiCss.includes("uiActions--equal")
  && !app.includes("uiActions--start") && !app.includes("uiActions--equal"),
  "left-packed action rows must stay deleted");
assert.match(app, /accountActions\.className = "employeeAccountActions uiActions uiActionRow"/);
assert.match(ui, /footer: button\(s\)/);
assert.match(app, /footer:requestClose=>action\(uiText\("关闭"\),requestClose,"primary"\)/);
assert.match(app, /\{closeLabel:uiText\("关闭"\),canClose:\(\)=>!busy,size:"lg",footer:\[read\]\}/);
assert.match(app, /backupFooter=createDialogActions\(/);
assert.ok(!app.includes("createDialog(title,[body,read]"),
  "acknowledgment read button belongs in the dialog footer");

// Employee password reset is shared by both roles and uses the common field.
assert.match(app,/function employeeResetPasswordButton\(id\)[\s\S]*?createPasswordField\(null,[\s\S]*?onConfirm:async\(\)=>[\s\S]*?manage\(\{action:"reset",id,password:field.input.value\}\)/);
assert.match(app,/if\(canReset\)buttons.push\(employeeResetPasswordButton\(id\)\)/);
assert.match(app,/activeEmployeeActions\(u.id,u.display_name,\{[^}]*canReset:true/);

// Exercise the extracted account actions without a browser or live database.
{
  const {createEmployeeActions}=await import("../work/employees.js");
  const calls=[];
  let confirmed=false, typed=null;
  const actions=createEmployeeActions({
    db:{rpc:async(name,args)=>{calls.push([name,args]);return {data:true};}},
    action:(label,run)=>({label,run}),check:r=>r.data,
    askConfirm:async()=>confirmed,askInput:async()=>typed,
    loadAdmin:async(force)=>calls.push(["refresh",force]),
    refreshRecycleCounts:async()=>calls.push(["recycle"]),msg:()=>{}
  });
  // No unauthorized buttons, and the allowed actions retain their order.
  const labels=flags=>actions.activeEmployeeActions("employee","Test",flags).map(b=>b.label);
  assert.deepEqual(labels({}),[]);
  assert.deepEqual(labels({canStatus:true}),["停用"]);
  assert.deepEqual(labels({canName:true}),["修改资料"]);
  assert.deepEqual(labels({canAccount:true}),["修改资料"]);
  assert.deepEqual(labels({canReset:true}),["重置密码"]);
  assert.deepEqual(labels({canStatus:true,canName:true,canAccount:true,canReset:true}),["停用","修改资料","重置密码"]);
  const disable=actions.employeeStatusButton("employee","Test",true);
  await disable.run();assert.deepEqual(calls,[]);
  confirmed=true;await disable.run();
  assert.deepEqual(calls.splice(0),[["set_managed_employee_status",{employee:"employee",expected:true,enabled:false}],["refresh",true]]);
  await actions.employeeStatusButton("employee","Test",false).run();
  assert.deepEqual(calls.splice(0),[["set_managed_employee_status",{employee:"employee",expected:false,enabled:true}],["refresh",true]]);
  const retire=actions.retireButton("employee","Test");
  await retire.run();assert.deepEqual(calls,[]);
  typed="删除账号";await retire.run();
  assert.deepEqual(calls,[["retire_employee_account",{employee:"employee",confirmation:"删除账号"}],["refresh",true],["recycle"]]);
}

// Backup generation retains the original envelope, bytes and MIME type.
{
  const {jsonBackupFile,validSystemBackup}=await import("../work/backup.js");
  for(const kind of ["business","configuration","full"]){
    const data={format:"openaa-"+kind+"-backup-v1",schema_version:1,data:{name:"测试"},checksum:"a".repeat(64)};
    assert.equal(validSystemBackup(data,kind),true);
    for(const bad of [null,{...data,format:"wrong"},{...data,schema_version:2},{...data,data:null},{...data,checksum:"bad"}])
      assert.equal(validSystemBackup(bad,kind),false);
    const filename="acf-"+kind+"-backup.json";
    const file=jsonBackupFile(data,filename);
    assert.equal(file.name,filename);
    assert.equal(file.type,"application/json");
    assert.equal(await file.text(),JSON.stringify(data,null,2));
  }
  assert.match(app,/if\(!validSystemBackup\(data,kind\)\)throw Error/);
  assert.match(app,/if\(!stillCurrent\(\)\)return;\s*downloadFile\(jsonBackupFile\(data,"employee-"/);
}

// Preflight and restore eligibility: all three formats, missing identities,
// retired identities, current-shape checks, checksum tokens and malformed files.
{
 const {eligibleRestoreKind,validBackupPreview,readBackupFile}=await import("../work/backup.js");
 for(const kind of ["business","configuration","full"]){
  const business=Object.fromEntries(["report_versions","work_drafts","report_requests","report_tasks","report_recycle_bin","report_task_history","report_review_dismissals","plan_drafts","plan_versions","plan_requests","plan_tasks","plan_review_dismissals","draft_save_receipts","plan_recycle_bin","publication_drafts","publications","publication_versions","publication_recipients","publication_reads","publication_hides","publication_audit"].map(key=>[key,[]]));
  const config=Object.fromEntries(["submission_deadline_days","factory_timezone","areas","inactive_areas","area_translations","lines","inactive_lines","quick_words","inactive_quick_words","report_page_days","system_name_zh","system_name_en","system_name_es","unit_name_zh","unit_name_en","unit_name_es","print_title_zh","print_title_en","print_title_es","plan_print_title_zh","plan_print_title_en","plan_print_title_es","default_language"].map(key=>[key,null]));
  Object.assign(config,{area_translations:{},factory_timezone:"America/New_York",report_page_days:7,default_language:"zh-CN"});
  const fullData=Object.fromEntries(["business","configuration","employees","owner_id","user_preferences","operation_grants","operation_grant_audit","employee_identity_log","report_management_logs","owner_email_audit"].map(key=>[key,[]]));
  Object.assign(fullData,{business,configuration:config,owner_id:"owner"});
  const backup={format:"openaa-"+kind+"-backup-v1",schema_version:1,checksum:"b".repeat(64),
    data:kind==="business"?business:kind==="configuration"?config:fullData};
  const result={kind,checksum_valid:true,restore_enabled:true,missing_current_employees:0,retired_current_employees:0,["current_"+kind+"_checksum"]:"a".repeat(64)};
  assert.equal(validBackupPreview(result,backup),true);
  assert.equal(eligibleRestoreKind(result,backup),kind);
  assert.equal(eligibleRestoreKind({...result,["current_"+kind+"_checksum"]:"bad"},backup),null);
  assert.equal(eligibleRestoreKind(result,{...backup,format:"wrong"}),null);
  if(kind!=="configuration")assert.equal(eligibleRestoreKind({...result,missing_current_employees:1},backup),null);
  if(kind==="full"){
   assert.equal(eligibleRestoreKind({...result,retired_current_employees:1},backup),null);
   assert.equal(eligibleRestoreKind({...result,restore_enabled:false},backup),null);
  }
  assert.equal(validBackupPreview({...result,checksum_valid:false},backup),false);
   assert.equal(validBackupPreview({...result,configuration_legacy:true},backup),false);
   assert.equal(validBackupPreview(result,{...backup,data:{}}),false);
   assert.equal(validBackupPreview(result,{...backup,schema_version:0}),false);
   assert.equal(validBackupPreview(result,{...backup,checksum:"wrong"}),false);
   if(kind!=="configuration"){
     const incomplete=structuredClone(backup);
     delete (kind==="business"?incomplete.data:incomplete.data.business).draft_save_receipts;
     assert.equal(validBackupPreview(result,incomplete),false,"Missing current business partition accepted");
   }
   if(kind!=="business"){
     const incomplete=structuredClone(backup);
     delete (kind==="configuration"?incomplete.data:incomplete.data.configuration).print_title_es;
     assert.equal(validBackupPreview(result,incomplete),false,"Missing current configuration field accepted");
   }
   if(kind==="full"){
     const incomplete=structuredClone(backup);
     delete incomplete.data.owner_email_audit;
     assert.equal(validBackupPreview(result,incomplete),false,"Incomplete full backup accepted");
   }
 }
 assert.deepEqual(await readBackupFile(new File(['{"data":1}'],"test.json")),{data:1});
 for(const [name,body] of [["test.txt","{}"],["test.json","[]"],["test.json","null"],["test.json","broken"]])
  await assert.rejects(readBackupFile(new File([body],name)),/invalid/);
 await assert.rejects(readBackupFile({name:"test.json",size:10*1024*1024+1}),/too-large/);
 assert.ok(!app.includes("expiredRecycle"),"obsolete expiry reference must not block restore");
}

// Pending reminder suppression must use all plan request pages and retain the old panel on lookup errors.
assert.match(app,/collectPlanPages\("my_plan_requests",\{status_filter:"pending"\}\)/);
assert.match(app,/collectPlanPages\("my_unread_plan_results"\)/);
assert.match(app,/db\.rpc\(rpc,\{\.\.\.args,page_size:100,page_offset:offset\}\)/);
assert.match(app,/unreadPublications,pendingWork,pendingPlans\]\.find/);

// Reminder callbacks from a previous account or refresh cannot execute.
{
 const {guardReminderAction}=await import("../work/reminder-actions.js");
 let current=true,calls=0;
 const run=guardReminderAction(()=>current,async value=>{calls++;return value;});
 assert.equal(await run("ok"),"ok");
 current=false;
 assert.equal(await run("stale"),undefined);
 assert.equal(calls,1);
}

assert.match(app,/await onRead\(\);\s*dialog.close\(\);\s*if\(me\?\.id===owner\)\{\s*const results=await Promise.allSettled/);
assert.match(app,/onRefresh:\(\)=>refreshPublications\(kind\)/);
assert.match(app,/db.rpc\("my_publication_detail",\{kind,publication_id:id\}\)/);
{
 const open=app.slice(app.indexOf("async function openPublication(kind,id,version)"),app.indexOf("function discardPublicationEdits()"));
 assert.doesNotMatch(open,/db.rpc\("my_publications"/);
}

{
 const assign=app.slice(app.indexOf("async function assignTasks("),app.indexOf("let activeRecordAction"));
 assert.match(assign,/if \(sending \|\| sent \|\| !current\(\) \|\| !form.isConnected\) return;/);
 assert.match(assign,/if\(!current\(\)\|\|!form.isConnected\)return;\s*const existing/);
 assert.match(assign,/submit.disabled = sending \|\| sent \|\|/);
 assert.match(assign,/seq===assignRenderSeq&&me\?\.id===owner/);
}

{
 const history=app.slice(app.indexOf("async function sentTasks("),app.indexOf("let assignRenderSeq"));
 assert.match(history,/!panel.hidden&&teamPermission\("can_assign_tasks"\)/);
 assert.match(history,/if\(!visible\(\)\|\|!card.isConnected\|\|cancelled\|\|cancel.disabled\)return;/);
 assert.match(history,/cancelled=true;\s*if\(visible\(\)\)await sentTasks\(business\);\s*\}finally\{cancel.disabled=cancelled;\}/);
}

{
 const {createPublicationAction}=await import("../work/publication-actions.js");
 let current=true,writes=0;
 const run=createPublicationAction(()=>current);
 await assert.rejects(()=>run(async()=>{writes++;},async()=>{throw Error("refresh");}),/refresh/);
 await run(async()=>{writes++;},async()=>{});
 assert.equal(writes,1);
 current=false;
 await createPublicationAction(()=>current)(async()=>{writes++;},async()=>{});
 assert.equal(writes,1);
 const retry=createPublicationAction(()=>true);
 await assert.rejects(()=>retry(async()=>{throw Error("write");},async()=>{}),/write/);
 await retry(async()=>{writes++;},async()=>{});
 assert.equal(writes,2);
}

{
 const {createPublicationAction}=await import("../work/publication-actions.js");
 const run=createPublicationAction(()=>true);
 let writes=0,refreshes=0;
 await run(async()=>false,async()=>{refreshes++;});
 assert.equal(refreshes,0);
 await run(async()=>{writes++;},async()=>{refreshes++;});
 await run(async()=>{writes++;},async()=>{refreshes++;});
 assert.equal(writes,1);
 assert.equal(refreshes,1);
}

{
 const managed=app.slice(app.indexOf("function managedCard("));
 assert.match(managed,/const canEdit=\(\)=>current\(\)&&teamPermission\(publicationKinds\[kind\].capability\)/);
 assert.match(managed,/const canRemove=\(\)=>current\(\)&&teamPermission\("can_manage_reports"\)/);
 assert.match(managed,/if\(!ok\|\|!canEdit\(\)\)return false;/);
 assert.match(managed,/\|\|!canRemove\(\)\)return false;\s*check\(await db.rpc\("revoke_publication"/);
}

{
 const save=app.slice(app.indexOf("if(canPublish&&!state.editor)"),app.indexOf("if(!canPublish){state.editor"));
 assert.match(save,/state.editor===editor&&editor.root.isConnected&&teamPermission/);
 assert.match(save,/if\(!current\(\)\)return;\s*const snapshot=editor.snapshot\(\)/);
 assert.match(save,/attempt=null;\s*if\(!current\(\)\)return;\s*if\(editor.snapshot\(\)===snapshot\)\{editor.clearItems\(\);if\(state.editorFold\)state.editorFold.open=false;\}/);
}

assert.doesNotMatch(app,/db.rpc\("publication_history",\{publication_id:row.id\}\)/); // Detailed history remains in the database audit, not a duplicate card action.

assert.match(app,/function preparePublicationState\(kind\)\{[\s\S]*?if\(state.editorOwner!==owner\)\{[\s\S]*?state\.editorBox\][\s\S]*?box\.replaceChildren\(\)[\s\S]*?state\.editor=null;state\.editorFold=null;state\.editMode=false;[\s\S]*?state\.editorOwner=owner;state\.mode=null;/);
assert.match(app,/state.editor&&!state.editor.isSaving\(\)&&!state.editor.isDirty\(\)&&state.candidateKey!==candidateKey/);

assert.match(app,/const actionCurrent=\(\)=>pendingRenderedSeq===seq&&me\?\.id===owner/);
assert.match(app,/guardReminderAction\(actionCurrent,run\)/);
assert.match(app,/panel.replaceChildren\(\.\.\.next.childNodes\);\s*pendingRenderedSeq=seq;/);

assert.match(app,/async function refreshPublicationAndPending\(kind\)\{\s*const results=await Promise.allSettled\(\[refreshPublications\(kind\),pending\(\)\]\)/);
assert.doesNotMatch(app,/await refreshPublications\(kind\);await pending\(\);/);

assert.match(app,/function settingsSubmit\(fn\).*if\(settingsSaving\|\|!me\?\.active\)return/);
assert.match(app,/if\(!systemEditMode\.editing\|\|!settingsCurrent\(owner,\(\)=>me.is_admin\)\|\|\$\("admin"\).hidden\)return;\s*const saved=check\(await db.rpc\("save_system_configuration"/);
assert.match(app,/if\(unchanged\)syncSystemConfigForm\(\)/);
assert.match(app,/if\(!settingsCurrent\(owner,\(\)=>systemOwner\)\)return;\s*const result=await invokeAccountFunction\("change-owner-email"/);
assert.doesNotMatch(app,/execute_catalog_cleanup|preview_catalog_cleanup|cleanup_employees/);
assert.match(app,/\$\("manageReset"\)\.onclick/);
assert.match(management,/db\.rpc\("preview_business_reset"\)/);
assert.match(management,/ticket\?\.scope !== "business_v1"/);
assert.match(app,/verifier\.rpc\("reset_business_data"/);
assert.doesNotMatch(app+management,/rpc\("(preview_report_reset|reset_report_system)"/);
assert.match(app,/verified.user\?\.id!==owner/);

// Unsaved-settings guard names the dirty items, "keep editing" locates
// the first one, fold summaries carry an unsaved badge, and a hidden
// deadline form never blocks navigation.
assert.match(app,/function unsavedSettingsItems\(\)/);
assert.match(app,/settings&&!\$\("systemForm"\)\.hidden/);
assert.match(app,/unsavedItems\.map\(item=>"· "\+item\.label\)/);
assert.match(app,/locateUnsavedSetting\(unsavedItems\[0\]\)/);
assert.match(app,/function refreshUnsavedBadges\(\)/);
assert.deepEqual(messages["未保存"],["Unsaved","Sin guardar"]);
// Regression: the badge lookup must match the top fold card that
// contains the dirty field. The previous ancestor walk skipped cards
// directly under #admin/#preferences, so the badge never appeared.
assert.match(app,/items\.some\(\(\{element\}\)=>element===card\|\|card\.contains\(element\)\|\|element\.contains\?\.\(card\)\)/);
assert.doesNotMatch(app,/parentElement\?\.id!=="admin"/);


// Language switching checks actual unsaved form changes, not historical
// typing, and Keep Editing navigates without clearing the editor.
assert.doesNotMatch(app,/hasTypedInput/);
assert.match(app,/function workEntrySnapshot\(\)/);
assert.match(app,/function workEntryDirty\(\)/);
assert.match(app,/function markWorkEntrySaved\(\)/);
assert.match(app,/function reset\(\) \{[\s\S]*?markWorkEntrySaved\(\);/);
assert.match(app,/function editRecord\(r\) \{[\s\S]*?markWorkEntrySaved\(\);[\s\S]*?view\("entry"\);/);
assert.match(app,/if\(!workEntryDirty\(\)\)reset\(\);/);
assert.match(app,/function languageUnsavedTarget\(\)/);
assert.match(app,/return targets.find\(item=>!\$\(item.section\).hidden\)\|\|targets\[0\]\|\|null;/);
assert.match(app,/function resumeLanguageEditing\(target\)/);
assert.match(app,/if\(\$\(target.section\).hidden\)view\(target.section,false\);/);
assert.match(app,/resumeLanguageEditing\(unsaved\);/);
assert.match(app,/requestForm\?\.hasUnsavedChanges\?\.\(\)/);
assert.match(app,/function publicationUnsavedTarget\(\)/);
assert.match(app,/form.hasUnsavedChanges=\(\)=>snapshot\(\)!==initial;/);
assert.match(app,/form.hasUnsavedChanges=\(\)=>!sent/);

// Behavioral check: form snapshots must become clean after a confirmed save,
// and returning to the original value must not produce a phantom warning.
{
  const start=app.indexOf("let workEntryBaseline=");
  const end=app.indexOf("function reset()",start);
  assert.ok(start>0&&end>start);
  const addEvents=new Map();
  const fields=Object.fromEntries(["date","shift","area","line","job","hours","status","note"]
    .map(name=>[name,{value:""}]));
  const guard=new Function("document","$","me","edit",
    app.slice(start,end)+"\nreturn {markWorkEntrySaved,workEntryDirty};")(
      {addEventListener:(name,callback)=>addEvents.set(name,callback)},
      name=>fields[name],{id:"test-user"},null);
  const typing={target:{closest:()=>({}),matches:()=>true}};
  guard.markWorkEntrySaved();
  assert.equal(guard.workEntryDirty(),false,"fresh form should be clean");
  fields.job.value="已填写内容";
  addEvents.get("input")(typing);
  assert.equal(guard.workEntryDirty(),true,"typed form should be dirty");
  guard.markWorkEntrySaved();
  assert.equal(guard.workEntryDirty(),false,"saved form should be clean");
  fields.job.value="修改";
  addEvents.get("input")(typing);
  assert.equal(guard.workEntryDirty(),true,"new edits should trigger the guard");
  fields.job.value="已填写内容";
  assert.equal(guard.workEntryDirty(),false,"reverted edit should be clean");
}
assert.match(app,/if\(languageReload \|\| \(!languageUnsavedTarget\(\)&&!planSave.disabled&&!publicationSaving\(\)\)\) return;/);

// Navigation must guard an in-progress work request even when leaving via
// the top-level tabs; the four personal tabs own their single guard already.
assert.match(app,/const requestGuardForm=!guardedByHandler&&requestForm\?\.isConnected/);
assert.match(app,/#recordsTab,#adminTab/);
assert.match(app,/if\(requestGuardForm&&!await requestGuardForm\.canLeave\(\)\)return;/);
assert.match(app,/if\(!hasUnsavedSettings\(\)&&!dirtyPlan&&!dirtyPublication&&!requestGuardForm&&!planSave\.disabled\)return;/);
// Restore the exact active subtab after the page reloads in another language.
assert.match(app,/personalActive==="workRecordsSwitch"\?"recordsTab":personalActive/);
for(const id of ["personalPlanTab","personalRevisionTab","personalApplicationsTab"])
  assert.match(app.split("const allowedReturn=")[1].split(";")[0],new RegExp(id));
assert.doesNotMatch(app,/function systemConfigDirty\(\)/);

// Direct approval entry chooses the business with actual pending work,
// not the always-empty default work pane. Only pending counts are red.
assert.match(app,/const preferredApprovalBusiness=\(\)=>approvalCounts\.plan>approvalCounts\.work\?"plan":"work"/);
assert.match(app,/await applications\(true,"",null,preferredApprovalBusiness\(\)\)/);
assert.match(app,/approvalCounts=\{work:result\.count\|\|0,plan:planCount\}/);
assert.match(app,/businessSwitch=createBusinessSwitch\(\{[^\n]*pendingCounts:review\?approvalCounts:null/);
assert.match(app,/createApprovalGroup\(uiText\("待审批"\),list\.length,\{pending:true\}\)/);
const approvalCardsSource=await read("work/approval-cards.js");
assert.match(approvalCardsSource,/if\(!pending\)number\.className="";/);
const employeeHtml=await read("cloud-work.html");
for(const id of ["employeeEditToggle","catalogEditToggle","systemEditToggle"])
  assert.match(employeeHtml,new RegExp('id="'+id+'"[^>]*hidden>修改</button>'));
assert.equal((app.match(/=createDisclosureEditMode\(\{/g)||[]).length,3);
assert.match(app,/details\.hidden=!employeeEditMode\.editing;/);
assert.match(app,/opened\.some\(d=>d\.hasUnsavedChanges\?\.\(\)\)/);
assert.match(app,/if\(await mode\.finish\(\)\)target\.open=!target\.open/);
assert.match(app,/field\.disabled=!editing;/);
assert.match(app,/if\(field\.type==="submit"\)field\.hidden=!editing;/);
assert.match(app,/isEditing:\(\)=>catalogEditMode\.editing/);
assert.match(app,/if\(!systemEditMode\.editing\|\|!settingsCurrent\(owner,\(\)=>teamPermission\("can_set_deadline"\)\)/);
assert.match(app,/if\(!systemEditMode\.editing\|\|!settingsCurrent\(owner,\(\)=>me\.is_admin\)/);
const catalogSource=await read("work/catalog.js");
assert.match(catalogSource,/addRow\.hidden=!isEditing\(\)/);
assert.match(catalogSource,/buttons\.hidden=!isEditing\(\)/);
assert.match(catalogSource,/isSaving\(\)\|\|!current\(\)\|\|!isEditing\(\)/);

// Exercise the common controller with three independent disclosure instances.
// A rejected discard and a save in flight must keep editing state unchanged.
{
  const {createDisclosureEditMode}=await import("../work/ui.js");
  const make=()=>{
    let toggle,available=true,busy=false,allowFinish=true,dirty=false,guardCalls=0;
    const section={open:false,addEventListener:(name,fn)=>{assert.equal(name,"toggle");toggle=fn;}};
    const button={hidden:false,textContent:"",attributes:{},classList:{add(){}},setAttribute(k,v){this.attributes[k]=v;}};
    const modes=[];
    const mode=createDisclosureEditMode({section,button,safe:fn=>fn,available:()=>available,busy:()=>busy,
      beforeFinish:async()=>{if(dirty)guardCalls++;return !dirty||allowFinish;},onSync:value=>modes.push(value)});
    return {section,button,mode,modes,setOpen(value){section.open=value;toggle();},
      setAvailable(value){available=value;mode.sync();},setBusy(value){busy=value;},
      setDirty(value){dirty=value;},setAllowFinish(value){allowFinish=value;},get guardCalls(){return guardCalls;}};
  };
  const employee=make(),catalog=make(),system=make();
  for(const item of [employee,catalog,system]){
    assert.equal(item.button.hidden,true);
    item.setOpen(true);
    assert.equal(item.button.hidden,false);
    assert.equal(item.mode.editing,false);
    assert.equal(item.button.attributes["aria-pressed"],"false");
  }
  await catalog.button.onclick();
  assert.equal(catalog.mode.editing,true);
  assert.equal(employee.mode.editing,false);
  assert.equal(system.mode.editing,false);
  catalog.setBusy(true);
  assert.equal(await catalog.mode.finish(),false);
  assert.equal(catalog.mode.editing,true);
  catalog.setBusy(false);
  assert.equal(await catalog.mode.finish(),true);
  assert.equal(catalog.mode.editing,false);
  await system.button.onclick();
  system.setDirty(true);system.setAllowFinish(false);
  await system.button.onclick();
  assert.equal(system.mode.editing,true);
  assert.equal(system.guardCalls,1);
  system.setAllowFinish(true);
  assert.equal(await system.mode.finish(),true);
  assert.equal(system.mode.editing,false);
  await employee.button.onclick();
  employee.setOpen(false);
  assert.equal(employee.mode.editing,false);
  assert.equal(employee.button.hidden,true);
  employee.setOpen(true);employee.setAvailable(false);
  await employee.button.onclick();
  assert.equal(employee.mode.editing,false);
  assert.equal(employee.button.hidden,true);
  system.mode.reset();
  assert.equal(system.modes.at(-1),false);
}

// In-flight publication creation cannot be discarded or interrupted by navigation.
assert.match(app,/ownerEmailBusy\|\|settingsSaving\|\|publicationSaving\(\)/);
assert.match(app,/if\(!discardPublicationEdits\(\)\)return;/);
assert.match(app,/if\(editor.isSaving\(\)\)\{event.preventDefault\(\);return;\}/);

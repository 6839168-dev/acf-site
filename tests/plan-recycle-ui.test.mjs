import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read = name => readFile(new URL("../" + name, import.meta.url), "utf8");
const [html, app, management, source] = await Promise.all(
  ["cloud-work.html", "work/app.js", "work/management.js", "work/messages.js"].map(read));
const {messages} = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64"));

// Admin and record-action entries for plan management and the plan bin.
for (const id of ["managePlanReports", "managePlanRecycle"])
  assert.ok(!html.includes('id="' + id + '"'), "duplicate static entry must stay deleted: " + id);
assert.match(app, /management\.planRecycle\(\)/);
assert.match(app, /recycle_category_counts/);
assert.match(app, /employee_recycle_entries/);
assert.match(app, /restore_recycled_employee/);
// The shared list owns the inactive fold; both role views must use it.
const employees=await read("work/employees.js");
assert.match(employees, /createFoldCard\(uiText\("已停用账号"\)/);
assert.match(app,/renderEmployeeList\(panel,\[\.\.\.people\],\{/);
assert.match(app,/renderEmployeeList\(\$\("users"\),users,\{/);
assert.match(app, /openManagement\("openPlans"\)/);
assert.match(app, /uiText\("计划回收站"\)/);
assert.match(app, /uiText\("报表回收站"\)/);
// Management panels reuse the shared selection controls and the confirm
// dialog (top-right close) instead of building a second recycle UI.
assert.match(management, /confirmDialog\(title,description/);
for (const rpc of ["manageable_plan_versions", "delete_plan_reports",
  "restore_plan_reports", "restore_current_plan", "purge_plan_reports",
  "purgeable_plan_recycle_entries"])
  assert.match(management, new RegExp('"' + rpc + '"'), rpc);
assert.match(management, /from\("plan_recycle_bin"\)/);
assert.ok(!management.includes("function toolbar("),"inner management toolbar must be gone; top dropdown is the only entry");
assert.match(management, /plan_delete_item: uiText\("删除计划明细"\)/);
// Plan Excel export entry points fetch every page before building.
assert.match(app, /db\.rpc\("exportable_plan_versions"/);
assert.match(app, /page_size: 200, page_offset: offset/);
assert.match(app, /import\("\.\/export\.js"\)/);
assert.match(app,/plan_print_title_zh/);
assert.match(app,/planXlsx\(records, \{title: planTitle \|\| undefined, locale: language\}\)/);
assert.match(app, /teamPlanExport\.hidden=teamPlanShare\.hidden=!teamPermission\("can_export_reports"\)/);
// Backup preview labels cover the expanded sections.
for (const key of ["plan_recycle_bin", "publication_drafts", "publications",
  "publication_versions", "publication_recipients", "publication_reads",
  "publication_hides", "publication_audit"])
  assert.match(app, new RegExp(key + ':"'), key);
// Every new management label is translated.
const labels = new Set();
for (const match of management.matchAll(/uiText\("([^"\n]*[\u4e00-\u9fff][^"\n]*)"\)/g))
  labels.add(match[1]);
for (const key of labels) {
  const value = messages[key];
  assert.ok(Array.isArray(value) && value.length === 2, "Missing translation: " + key);
  for (const item of value)
    assert.ok(typeof item === "string" && item.trim() && !/[\u4e00-\u9fff]/.test(item),
      "Invalid translation: " + key);
}
console.log("Plan recycle UI entries, shared dialog and localization passed");

const {createRecycleExclusive,createRecycleCountRefresh}=await import("../work/recycle.js");
{
 let current=true,finish,calls=0;
 const exclusive=createRecycleExclusive(()=>current);
 const first=exclusive(()=>{calls++;return new Promise(resolve=>finish=resolve);});
 await exclusive(()=>calls++);assert.equal(calls,1);finish();await first;
 await assert.rejects(exclusive(async()=>{throw Error("network");}),/network/);
 await exclusive(()=>calls++);assert.equal(calls,2);
 current=false;await exclusive(()=>calls++);assert.equal(calls,2);
}
{
 let current=true;const pending=[],errors=[];const button={};
 const hub={items:[{key:"reports",title:"Reports"}],nav:{buttons:new Map([["reports",button]])}};
 const refresh=createRecycleCountRefresh({current:()=>current,read:()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),onError:e=>errors.push(e.message)});
 const first=refresh(hub),second=refresh(hub);
 pending[1].resolve({reports:2});await second;
 pending[0].resolve({reports:1});await first;assert.equal(button.textContent,"Reports (2)");
 const third=refresh(hub);current=false;pending[2].reject(Error("stale"));await third;assert.deepEqual(errors,[]);
}

// Destructive actions recheck the initiating administrator after confirmation.
const appSource=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
const purgeSource=appSource.slice(appSource.indexOf("function employeePurgeButton"),appSource.indexOf("function employeeBackupButton"));
assert.match(purgeSource,/backupBusy=true;[\s\S]*finally\{backupBusy=false;\}/);
assert.match(purgeSource,/if\(!stillCurrent\(\)\)return;\s*check\(await db\.rpc\("permanently_remove_employee"/);

assert.match(management,/const current=recycleViewGuard\(body\),exclusive=createRecycleExclusive\(current\)/);
assert.match(management,/const restoreRows=rows=>exclusive\(\(\)=>restore\(rows,current\)\)/);
assert.match(management,/const purgeRows=rows=>exclusive\(\(\)=>purge\(rows,false,current\)\)/);
assert.match(management,/if\(!currentView\(\)\|\|!container.isConnected\)return;/);
assert.match(management,/await refreshRecycleView\(currentView\)/);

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
assert.match(app,/renderEmployeeList\(panel,ordered,\{/);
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


 // The two plan application dialogs must use one content field rather than
 // the work-report/date multi-item editor.
 assert.doesNotMatch(app,/uiText\("新增一项"\)/);
 assert.equal((app.match(/await editPlanRequestContent\(/g)||[]).length,2);
 assert.match(app,/title:uiText\("申请修改计划"\),items:v.items,[\s\S]*?requireChange:true/);
 assert.match(app,/title:uiText\("修改后重新申请"\),[\s\S]*?items:q.proposed_items\|\|\[\]/);
 assert.match(app,/addLabel: uiText\("增加工作项"\)/);
 assert.match(app,/addLabel:uiText\("增加日期"\)/);
 // Execute the shared dialog against a lightweight DOM and simulate cancel,
 // validation, changed submission, and resubmission in all three languages.
 const helper=app.slice(app.indexOf("async function editPlanRequestContent("),app.indexOf("function createPersonalPlanBrowser("));
 function element(tag,text=""){
  return {tag,text,value:"",children:[],append(...children){this.children.push(...children);}};
 }
 function allElements(root){return [root,...root.children.flatMap(c=>allElements(c))];}
 for(const lang of ["zh","en","es"]){
  const translate=key=>lang==="zh"?key:messages[key]?.[lang==="en"?0:1]||key;
  const initial="Check motor\nReplace sensor",changed="Check motor\nReplace sensor\nTest line";
  let discarded=0,mode="cancel";
  const originalItems=[{content:initial}];
  const edit=new Function("node","uiText","createFoldCard","createTextarea","createField","createReasonField","confirmDialog","askDiscard",
    helper+"\nreturn editPlanRequestContent")(
    element,translate,title=>({...element("details",title),open:false}),
    (label,options)=>({...element("textarea"),label,options}),
    (label,field)=>{const root=element("label",label);root.append(field);return root;},
    label=>({...element("textarea"),label}),
    async(title,description,options)=>{
     const [editor,reason]=options.fields;
     const controls=allElements(editor);
     const textareas=controls.filter(c=>c.tag==="textarea");
     assert.equal(textareas.length,1);assert.equal(controls.filter(c=>c.tag==="button").length,0);
     const field=textareas[0];
     assert.equal(field.label,translate("计划内容"));assert.equal(field.value,initial);
     assert.equal(field.maxLength,10000);assert.equal(field.required,true);
     const original=controls.find(c=>c.tag==="details");
     assert.equal(original.open,false);assert.equal(original.children[0].text,initial);
     assert.equal(options.canClose(),true);
     field.value="   ";assert.equal(options.validate(),translate("计划内容不能为空"));
     field.value=initial;
     if(mode==="reapply"){
      assert.equal(options.validate(),true);return true;
     }
     assert.equal(options.validate(),translate("内容没有变化"));
     field.value="  "+changed+"  ";reason.value="  Reason  ";
     assert.equal(await options.canClose(),false);
     assert.equal(options.validate(),true);
     return mode==="save";
    },()=>{discarded++;return false;});
  const options={title:translate("申请修改计划"),items:originalItems,originalItems,
    reasonLabel:translate("修改原因（选填）"),requireChange:true};
  assert.equal(await edit(options),null);
  mode="save";assert.deepEqual(await edit(options),{proposed:[{content:changed}],reason:"Reason"});
  mode="reapply";assert.deepEqual(await edit({...options,requireChange:false,
    title:translate("修改后重新申请"),reviewNote:"Please review"}),{proposed:[{content:initial}],reason:null});
  assert.equal(discarded,2);
 }
 console.log("Single-content plan change and reapplication dialogs passed");


 // Plan list is a shared factory, with modification enabled only in the
 // revision panel. Independent queries must never share paginated state.
 {
  const {createPlanPageState}=await import("../work/plan-pages.js");
  const source=app.slice(app.indexOf("function createPersonalPlanBrowser("),app.indexOf("async function refreshPersonalPlans("));
  const node=(tag,text="")=>({tag,text,children:[],hidden:false,append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;}});
  const action=(text,run)=>({...node("button",text),run});
  const me={id:"employee",active:true,display_name:"Test"};
  const calls=[],changes=[];
  const db={rpc:async(name,args)=>{calls.push([name,args]);return [{period_start:args.from_date,period_end:args.to_date,revision:3,items:[{content:"plan"}]}];}};
  const createDateQuery=()=>{let bounds;return {root:node("query"),reset(start){bounds={start,end:start};},read:()=>bounds};};
  const createBrowser=new Function("node","createPlanPageState","createDateQuery","queryLabels","monthRange","validatePlanQuery","safe","action","uiText","me","showLoading","check","db","createPlanVersionCard","createActionRow","copyCard","planCopyText","today",source+"\nreturn createPersonalPlanBrowser")(
    node,createPlanPageState,createDateQuery,{},()=>{},()=>{},fn=>fn,action,s=>s,me,()=>{},x=>x,db,
    v=>({...node("card"),version:v}),button=>button,card=>{card.copy=true;},()=>{},()=>"2026-12-30");
  const view=createBrowser({actions:{root:node("exports")}});
  let active=true;
  const revision=createBrowser({onModify:v=>changes.push(v),isCurrent:()=>active});
  view.query.reset("2026-12-01");revision.query.reset("2026-12-23");
  await view.refresh();await revision.refresh();
  assert.equal(calls[0][1].from_date,"2026-12-01");
  assert.equal(calls[1][1].from_date,"2026-12-23");
  assert.equal(view.root.children[1].tag,"exports");
  const readCard=view.root.children[2].children[0],editCard=revision.root.children[1].children[0];
  assert.equal(readCard.children.length,0);assert.equal(readCard.copy,true);
  assert.equal(editCard.children[0].text,"申请修改");
  await editCard.children[0].run();assert.equal(changes[0].period_start,"2026-12-23");
  active=false;await editCard.children[0].run();await revision.refresh();
  assert.equal(changes.length,1);assert.equal(calls.length,2);
 }
 // The revision switch opens the plan browser, never the view-only list.
 // Switching work/plan while editing must respect the current form's guard.
 {
  const source=app.slice(app.indexOf("function createRevisionBusinessSwitch("),app.indexOf("function appendReport("));
  const panel={children:[],form:null,replaceChildren(...items){for(const c of this.children)c.isConnected=false;this.children=items;for(const c of items)c.isConnected=true;},append(...items){for(const c of items)c.isConnected=true;this.children.push(...items);},querySelector(){return this.form;}};
  const group={hidden:false},calls=[],planTab={hidden:false,click:()=>calls.push("supplement")};
  const chooser=new Function("$","draftSessionGuard","activeRecordAction","createBusinessSwitch","safe","uiText","createPersonalPlanBrowser","modifyPersonalPlan","action","planTab","today","dateField","createField","requestEditor","BUSINESS_START_DATE",source+"\nreturn selectRequestDate")(
    id=>id==="workflowPanel"?panel:group,()=>()=>true,"revision",
    ({onSelect})=>({root:{onSelect},select(key){this.root.selected=key;}}),fn=>fn,s=>s,
    ({onModify,isCurrent})=>({root:{type:"plan-browser"},query:{reset:date=>calls.push(date)},refresh:async()=>{assert.ok(onModify);assert.ok(isCurrent());calls.push("plan-load");}}),
    ()=>{},(label,run)=>({label,run}),planTab,()=>"2026-12-29",()=>({value:"2026-12-29",reportValidity:()=>true}),(_label,date)=>date,
    date=>calls.push(date),"2026-01-01");
  await chooser();assert.equal(panel.children[0].selected,"work");
  await panel.children[2].run();assert.equal(calls[0],"2026-12-29");
  panel.form={canLeave:async()=>false};
  await panel.children[0].onSelect("plan");assert.equal(panel.children[0].selected,"work");
  panel.form=null;await panel.children[0].onSelect("plan");
  assert.equal(panel.children[0].selected,"plan");assert.equal(panel.children[2].type,"plan-browser");assert.equal(calls.at(-1),"plan-load");
  panel.children[1].run();assert.equal(calls.at(-1),"supplement");
  await panel.children[0].onSelect("work");assert.equal(panel.children[0].selected,"work");
 }
 assert.match(app,/if\(current\(\)\)await applications\(false,"",null,"plan"\)/);
 assert.match(app,/const personalPlanBrowser=createPersonalPlanBrowser\(\{actions:personalPlanActions\}\)/);
 assert.match(app,/createPersonalPlanBrowser\(\{onModify:modifyPersonalPlan,isCurrent:current\}\)/);
 console.log("Read-only plan view, shared revision switch and independent plan filters passed");

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

// Pagination + request coalescing regression: real ui.js render behaviour
// (checkbox-list append/dedupe, coalesceAsync trailing rerun) plus source
// guards for the personal-plan and management paging wiring.
class El {
  constructor(tag="div"){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};
    this.attributes={};this.classes=new Set();this.hidden=false;this.parentElement=null;
    this.listeners={};
    this.classList={add:(...c)=>c.forEach(x=>this.classes.add(x)),
      toggle:(c,on)=>on?this.classes.add(c):this.classes.delete(c),
      contains:c=>this.classes.has(c)};}
  set className(v){this.classes=new Set(String(v).split(" ").filter(Boolean));}
  get className(){return [...this.classes].join(" ");}
  set textContent(v){this._text=v;this.children=[];}
  get textContent(){return this._text??this.children.map(c=>c.textContent).join("");}
  setAttribute(k,v){this.attributes[k]=String(v);}
  getAttribute(k){return this.attributes[k];}
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  append(...nodes){for(const n of nodes){n.parentElement=this;this.children.push(n);}}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  insertBefore(node,ref){const i=this.children.indexOf(ref);
    node.parentElement=this;
    if(i<0)this.children.push(node);else this.children.splice(i,0,node);}
  remove(){if(this.parentElement)this.parentElement.children=
    this.parentElement.children.filter(c=>c!==this);this.parentElement=null;}
  querySelectorAll(sel){const cls=sel.startsWith(".")?sel.slice(1):null;const out=[];
    const walk=el=>{for(const c of el.children){if(cls&&c.classes.has(cls))out.push(c);walk(c);}};
    walk(this);return out;}
}
globalThis.document={createElement:tag=>new El(tag),documentElement:{lang:"zh-CN"},body:new El("body")};
const {createCheckboxList,coalesceAsync}=await import("../work/ui.js");
const safe=fn=>fn;

// --- Checkbox list append: dedupe, checked state kept, count/select-all
// cover loaded rows only. ---
const rows=[{id:"a"},{id:"b"}];
const selection=createCheckboxList(rows,{
  variant:"cards",safe,
  selectAll:{mode:"checkbox",label:"全选已加载",
    commands:[["批量删除",()=>{},"danger"]]},
  count:(n,total)=>"已选 "+n+" / "+total,
  renderItem:(card,row)=>card.append(Object.assign(new El("strong"),{_text:row.id})),
  emptyText:"暂无记录",
});
assert.equal(selection.total,2);
assert.equal(selection.list.children.length,2);
selection.checks[0].checked=true;selection.sync();
assert.ok(selection.toolbar.textContent.includes("全选已加载"),
  "select-all must say it covers loaded rows only");
assert.ok(selection.toolbar.textContent.includes("已选 1 / 2"));
// Overlapping page (b again, c twice) adds only c, keeps a checked.
const added=selection.append([{id:"b"},{id:"c"},{id:"c"}]);
assert.deepEqual(added.map(r=>r.id),["c"],"append must deduplicate by id");
assert.equal(selection.total,3);
assert.equal(selection.list.children.length,3);
assert.equal(selection.checks[0].checked,true,"append must not reset checked rows");
assert.ok(selection.toolbar.textContent.includes("已选 1 / 3"));
// Select-all now covers all three loaded rows, appended one included.
const allField=selection.toolbar.children[0].children[0];
allField.checked=true;allField.onchange();
assert.deepEqual(selection.selectedItems().map(r=>r.id),["a","b","c"]);
assert.ok(selection.toolbar.textContent.includes("已选 3 / 3"));
// Custom keyOf (management report rows have no id).
const reports=createCheckboxList(
  [{user_id:"u1",work_date:"2026-12-01",revision:1}],{variant:"cards",safe,
   renderItem:()=>{},emptyText:"暂无记录"});
const keyOf=row=>[row.user_id,row.work_date,row.revision].join("|");
assert.equal(reports.append(
  [{user_id:"u1",work_date:"2026-12-01",revision:1},
   {user_id:"u1",work_date:"2026-12-02",revision:1}],keyOf).length,1,
  "append must deduplicate by the caller's keyOf");
// Empty placeholder is removed by the first appended page.
const empty=createCheckboxList([],{variant:"cards",safe,renderItem:()=>{},
  emptyText:"暂无记录"});
assert.equal(empty.list.children.length,1);
empty.append([{id:"x"}]);
assert.equal(empty.list.children.length,1);
assert.equal(empty.list.querySelectorAll(".uiEmpty").length,0,
  "first append must drop the empty placeholder");
// Grouped append lands under its own heading, new groups get a heading.
const grouped=createCheckboxList(
  [{label:"甲",group:"领导"},{label:"乙",group:"员工"}],
  {legend:"接收人",grouped:true,
   groups:[{key:"领导",label:"领导"},{key:"员工",label:"员工"}]});
grouped.append([{label:"丙",group:"领导"},{label:"丁",group:"访客"}]);
const order=grouped.list.children.map(el=>el.textContent);
assert.deepEqual(order,["接收人","领导","甲","丙","员工","乙","访客","丁"],
  "grouped append must keep rows under their heading");

// --- coalesceAsync: in-flight merge + one trailing rerun. ---
{
  let runs=0;const gates=[];
  const run=coalesceAsync(async()=>{runs++;await new Promise(r=>gates.push(r));return runs;});
  const first=run(),second=run(),third=run();
  assert.equal(runs,1,"concurrent calls must merge into one flight");
  gates.shift()(); // first run settles -> trailing rerun starts
  await new Promise(r=>setTimeout(r,0));
  assert.equal(runs,2,"calls during the flight must queue one trailing rerun");
  const fourth=run(); // during trailing run -> queues one more
  gates.shift()();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(runs,3);
  gates.shift()();
  await Promise.all([first,second,third,fourth]);
  // Idle again: a fresh call runs immediately, no stale queue.
  const fifth=run();assert.equal(runs,4);
  gates.shift()();await fifth;
}
{
  // A superseded run's error is dropped when the trailing run succeeds;
  // the trailing run's own error still throws to every awaiter.
  let attempt=0;
  const flaky=coalesceAsync(async()=>{
    attempt++;
    if(attempt===1)throw Error("stale failure");
  });
  const a=flaky(),b=flaky();
  await Promise.all([a,b]);
  assert.equal(attempt,2);
  const failing=coalesceAsync(async()=>{throw Error("still failing");});
  await assert.rejects(failing(),/still failing/);
}

// --- Source guards: wiring that render tests cannot reach. ---
const read=path=>readFile(new URL("../"+path,import.meta.url),"utf8");
const [app,management,ui,migration,storage,recycle,workflow]=await Promise.all([
  read("work/app.js"),read("work/management.js"),read("work/ui.js"),
  read("supabase/migrations/20261218040000_my_plan_versions_pagination.sql"),
  read("supabase/archive/design/plan-storage.sql"),
  read("supabase/archive/design/plan-recycle.sql"),
  read(".github/workflows/report-regression.yml"),
]);
// Migration: four-parameter replacement, outer order + limit/offset,
// revoke/grant, DB-first deployment note. Archived design snapshots check the historical signatures.
assert.match(migration,/drop function public\.my_plan_versions\(date,date\);/);
assert.match(migration,/create function public\.my_plan_versions\(from_date date, to_date date, page_size integer default 1000, page_offset integer default 0\)/);
assert.match(migration,/order by latest\.period_start desc,latest\.period_end desc\s+limit page_size offset page_offset;/);
assert.match(migration,/revoke all on function public\.my_plan_versions\(date,date,integer,integer\) from public,anon;/);
assert.match(migration,/grant execute on function public\.my_plan_versions\(date,date,integer,integer\) to authenticated;/);
assert.ok(migration.includes("DB 先行"),"migration must state the DB-first deployment order");
for(const [name,source] of [["plan-storage",storage],["plan-recycle",recycle]]){
  assert.match(source,/my_plan_versions\(from_date date, to_date date, page_size integer default 1000, page_offset integer default 0\)/,
    name+" design source out of sync");
  assert.match(source,/limit page_size offset page_offset;/,name+" missing outer paging");
  assert.ok(!/my_plan_versions\(date,date\)/.test(source),
    name+" still grants the two-parameter signature");
}
assert.ok(workflow.includes("20261218040000_my_plan_versions_pagination.sql")
  &&workflow.includes("plan-pagination-test.sql"),
  "CI must apply the pagination migration and run its SQL cases");
// Personal plans: 100-row list with dedupe, 200-row export loop,
// exact-period loop (asserted in frontend-fixes too).
assert.match(app,/personalPlanPages=createPlanPageState\(v=>v.period_start\+"\|"\+v.period_end\)/);
assert.ok(!app.includes('db.rpc("my_plan_versions",{from_date:from,to_date:to})'),
  "unpaginated personal plan call left behind");
// Management: every list pages at 100 through moreButton; scope actions
// fetch the full set at click time; select-all says loaded-only; names
// are injected, profiles is never queried here.
assert.match(management,/const PAGE_SIZE = 100;/);
// Report/plan flows share one parameterized factory (createFlow), so the
// source holds each call once and instantiates it for both flows; logs is
// the fourth moreButton. Behavior coverage lives in management-render.
assert.equal((management.match(/moreButton\(makeQuery, rows,/g)||[]).length,4,
  "logs plus shared open/recycle/purge flows must all load more at 100");
assert.equal((management.match(/const all = await pages\(makeQuery\);/g)||[]).length,2,
  "shared scope clear and bin empty must fetch full at click time");
assert.ok(management.includes('label: uiText("全选已加载")'));
assert.ok(!management.includes('from("profiles")'),
  "management must not query profiles itself");
assert.match(management,/for \(const person of await loadEmployeeNames\(\)\)/);
assert.match(app,/createReportManagement\(\{[\s\S]*?loadEmployeeNames,/,
  "app must inject the coalesced name loader into management");
assert.ok(!/await pages\(db/.test(management)&&!/await pages\(query\)/.test(management),
  "management lists must not fetch the whole table on open");
// Request coalescing wiring.
assert.match(app,/const pending = coalesceAsync\(pendingOnce\);/);
assert.match(app,/const refreshApprovalNotice = coalesceAsync\(refreshApprovalNoticeOnce\);/);
assert.match(app,/const key = owner \+ ":" \+ \(activeEmployeesOnly \? "active" : "all"\);/,
  "employee-name flights must be keyed by owner");
assert.match(ui,/export function coalesceAsync\(run\)/);
assert.match(ui,/function append\(newItems, keyOf/);
console.log("Pagination (checkbox append/dedupe, coalescing, personal + management paging) passed");

// Employee RPCs share one paging loop, including exact multiples and errors.
const {collectEmployeePages}=await import("../work/employees.js");
for(const size of [0,1,500,1000,1005]){
  const input=Array.from({length:size},(_,i)=>i);
  const calls=[];
  const result=await collectEmployeePages(async(start,end)=>{calls.push([start,end]);return input.slice(start,end+1);});
  assert.deepEqual(result,input);
  assert.equal(calls.length,Math.floor(size/500)+1);
}
await assert.rejects(collectEmployeePages(async()=>{throw Error("network");}),/network/);

const {renderEmployeeList}=await import("../work/employees.js");
const panel=new El("div");
const employees=Array.from({length:103},(_,id)=>({id,disabled:id>=51}));
renderEmployeeList(panel,employees,{isDisabled:r=>r.disabled,renderEmployee:r=>Object.assign(new El("article"),{_text:String(r.id)}),action:(label,fn)=>Object.assign(new El("button"),{_text:label,click:fn})});
assert.equal(panel.children.length,2);
const [active,disabled]=panel.children;
assert.equal(active.children.length,51);
assert.equal(disabled.open,false);
assert.equal(disabled.children[0].textContent,"已停用账号 (52)");
active.children.at(-1).click();
disabled.children.at(-1).click();
assert.equal(active.children.length,51);
assert.equal(active.children.at(-1).textContent,"50");
assert.equal(disabled.children.length,53);
assert.equal(disabled.children.at(-1).textContent,"102");

const {collectScopedEmployees}=await import("../work/employees.js");
const pending=new Map();
const scoped=collectScopedEmployees([["status","status"],["account","account"]],rpc=>new Promise(resolve=>pending.set(rpc,resolve)));
assert.equal(pending.size,2,"independent RPCs must start concurrently");
pending.get("account")([{employee_id:"b",display_name:"B"},{employee_id:"a",display_name:"A",login_account:"a"}]);
pending.get("status")([{employee_id:"a",display_name:"A",active:true}]);
const merged=await scoped;
assert.deepEqual([...merged.keys()],["a","b"]);
assert.equal(merged.get("a").status.active,true);
assert.equal(merged.get("a").account.login_account,"a");
assert.equal(merged.get("b").status,undefined);
await assert.rejects(collectScopedEmployees([["status","status"]],async()=>{throw Error("network");}),/network/);

{
 const {createOffsetPageLoader}=await import("../work/recycle.js");
 let current=true;const offsets=[];
 const load=createOffsetPageLoader({offset:50,current:()=>current,read:async offset=>{offsets.push(offset);return [1,2];}});
 assert.deepEqual(await load(),{rows:[1,2],first:false});
 assert.deepEqual(await load(),{rows:[1,2],first:false});
 current=false;assert.equal(await load(),null);assert.deepEqual(offsets,[50,52]);
 let resolve;current=true;
 const pending=createOffsetPageLoader({current:()=>current,read:()=>new Promise(r=>resolve=r)});
 const first=pending();current=false;resolve([1]);assert.equal(await first,null);
}

// Team pages deduplicate by employee AND period, not period alone.
assert.match(app,/teamPlanPages=createPlanPageState\(v=>v.user_id\+"\|"\+v.period_start\+"\|"\+v.period_end\)/);
assert.match(app,/teamPlanPages.accept\(request,me\?\.id,versions\)/);
assert.match(app,/if\(!append\)teamPlanList.replaceChildren\(\)/);
assert.match(app,/const card=createPlanVersionCard\(v\);/);
assert.match(app,/const card=createPlanVersionCard\(v,name\);/);

{
 const {createPlanPageState}=await import("../work/plan-pages.js");
 const state=createPlanPageState(v=>v.id,2);
 const first=state.begin("a","month");
 assert.deepEqual(state.accept(first,"a",[{id:1},{id:2}]),{rows:[{id:1},{id:2}],hasMore:true});
 const next=state.begin("a","month",true);assert.equal(next.offset,2);
 assert.deepEqual(state.accept(next,"a",[{id:2},{id:3}]),{rows:[{id:3}],hasMore:true});
 const old=state.begin("a","month",true);assert.equal(old.offset,4);
 const fresh=state.begin("a","day",true);assert.equal(fresh.offset,0);assert.equal(fresh.append,false);
 assert.equal(state.accept(old,"a",[{id:4}]),null);
 assert.equal(state.accept(fresh,"b",[{id:1}]),null);
 state.reset();assert.equal(state.accept(fresh,"a",[]),null);
 const newOwner=state.begin("b","day",true);assert.equal(newOwner.offset,0);
 assert.deepEqual(state.accept(newOwner,"b",[{id:1}]),{rows:[{id:1}],hasMore:false});
 assert.equal(state.accept(newOwner,"b",[]),null);
}

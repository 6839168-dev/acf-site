import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

// Minimal DOM stub exercising the real ui.js components (render behaviour,
// not source text): existing segmented buttons must be mounted, repeat
// selection must not re-fire, loading placeholders must clear.
class El {
  constructor(tag="div"){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};
    this.attributes={};this.classes=new Set();this.hidden=false;this.parentElement=null;
    this.classList={add:(...c)=>c.forEach(x=>this.classes.add(x)),
      toggle:(c,on)=>on?this.classes.add(c):this.classes.delete(c),
      contains:c=>this.classes.has(c)};}
  set className(v){this.classes=new Set(String(v).split(" ").filter(Boolean));}
  get className(){return [...this.classes].join(" ");}
  set textContent(v){this._text=v;this.children=[];}
  get textContent(){return this._text??this.children.map(c=>c.textContent).join("");}
  setAttribute(k,v){this.attributes[k]=String(v);}
  getAttribute(k){return this.attributes[k];}
  append(...nodes){for(const n of nodes){n.parentElement=this;this.children.push(n);}}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  remove(){if(this.parentElement)this.parentElement.children=
    this.parentElement.children.filter(c=>c!==this);this.parentElement=null;}
  replaceWith(node){const p=this.parentElement;if(!p)return;
    p.children[p.children.indexOf(this)]=node;node.parentElement=p;this.parentElement=null;}
  querySelectorAll(sel){const cls=sel.startsWith(".")?sel.slice(1):null;const out=[];
    const walk=el=>{for(const c of el.children){if(cls&&c.classes.has(cls))out.push(c);walk(c);}};
    walk(this);return out;}
  click(){this.onclick?.();}
  // Extra surface for driving the real management flows below.
  get isConnected(){return true;}
  addEventListener(type,fn){(this.listeners??={})[type]=[...(this.listeners[type]||[]),fn];}
  removeAttribute(k){delete this.attributes[k];}
  add(option){this.append(option);if(this.value===undefined)this.value=option.value;}
  before(node){const p=this.parentElement;if(!p)return;
    p.children.splice(p.children.indexOf(this),0,node);node.parentElement=p;}
  focus(){}
  showModal(){this.open=true;}
  close(value){this.returnValue=value;this.open=false;
    for(const fn of this.listeners?.close||[])fn();}
}
globalThis.Option=class extends El{constructor(text,value){
  super("option");this.text=text;this.value=value;this._text=text;}};
const panel=new El("section");
globalThis.document={createElement:tag=>new El(tag),documentElement:{lang:"zh-CN"},
  body:new El("body"),getElementById:()=>panel};
const {createSegmentedNav,showLoading,clearLoading,createLoading}=await import("../work/ui.js");

// Management toolbar pattern: pre-built action buttons passed as existing.
const existing=[new El("button"),new El("button")];
existing[0].textContent="正式报表";existing[1].textContent="计划回收站";
let selected=[];
const nav=createSegmentedNav(
  [{key:"reports",button:existing[0]},{key:"planRecycle",button:existing[1]}],
  {onSelect:key=>selected.push(key)});
assert.equal(nav.root.children.length,2,"existing toolbar buttons must be mounted in the track");
assert.ok(nav.root.children.includes(existing[0])&&nav.root.children.includes(existing[1]),
  "toolbar buttons must be the same elements, clickable in place");
nav.select("reports");
existing[0].click();
assert.deepEqual(selected,[],"repeat-selecting the current segment must not re-fire");
existing[1].click();
assert.deepEqual(selected,["planRecycle"],"selecting another segment fires once");

// Loading placeholder: shown, then replaced by content / cleared on error.
const body=new El("div");
const loading=showLoading(body,"加载中…");
assert.equal(body.children[0],loading);
body.replaceChildren(new El("div")); // management fill()
assert.equal(body.querySelectorAll(".uiLoading").length,0,"fill must drop the loading placeholder");
showLoading(body,"加载中…");
clearLoading(body,"加载失败，请重试");
assert.equal(body.querySelectorAll(".uiLoading").length,0,"error path must clear loading");
assert.equal(body.children[0].textContent,"加载失败，请重试");

// Silent refresh: existing content is preserved (no loading placeholder, no
// clearing) until fresh data replaces it; first load still shows loading.
const refreshBody=new El("div"),oldCard=new El("div");
oldCard.textContent="旧内容";refreshBody.append(oldCard);
assert.equal(showLoading(refreshBody,"加载中…",{preserveExisting:true}),null,
  "silent refresh must not insert a loading placeholder over existing content");
assert.deepEqual(refreshBody.children,[oldCard],"silent refresh must keep existing content");
assert.equal(refreshBody.querySelectorAll(".uiLoading").length,0);
const textOnly=new El("div");textOnly.textContent="暂无记录";
assert.equal(showLoading(textOnly,"加载中…",{preserveExisting:true}),null,
  "text-only empty state counts as existing content");
assert.equal(textOnly.textContent,"暂无记录");
const firstLoad=new El("div");
assert.ok(showLoading(firstLoad,"加载中…",{preserveExisting:true}),
  "first load must still show the loading placeholder");
assert.equal(firstLoad.querySelectorAll(".uiLoading").length,1);
assert.ok(showLoading(firstLoad,"加载中…",{preserveExisting:true}),
  "a lone loading placeholder is not content worth preserving");
assert.equal(firstLoad.querySelectorAll(".uiLoading").length,1,
  "repeated first-load calls keep a single placeholder");
// Default (navigation) loading still replaces the previous panel.
showLoading(refreshBody,"加载中…");
assert.equal(refreshBody.querySelectorAll(".uiLoading").length,1);
assert.ok(!refreshBody.children.includes(oldCard));

// Source-level guards for the rest of the batch.
const app=(await Promise.all(["app","publications"].map(name=>readFile(new URL("../work/"+name+".js",import.meta.url),"utf8")))).join("\n");
const management=await readFile(new URL("../work/management.js",import.meta.url),"utf8");
const migration=await readFile(new URL(
  "../supabase/migrations/20261218010000_preserve_locked_grants.sql",import.meta.url),"utf8");
assert.ok(!management.includes('body.append(toolbar('),"management pages must fill(), not append after loading");
assert.ok(app.includes("editor.snapshot()"),"editor dirty check must not throw");
assert.ok(app.includes("validate:()=>{try{editor.read()"),"editor submit must validate before closing");
assert.ok(!app.includes("afterprint")&&!app.includes("window.print"),"web print entry must not exist");
assert.ok(!app.includes("delegationSeq"),"Removed authorization panel must not remain");
assert.ok(!app.includes('can_purge_reports") && !teamPermission("can_restore_reports")'),
  "purge dropdown items must appear even with restore permission");
assert.ok(migration.includes("operation_grant_group_is_leader_fixed")
  &&migration.includes("operation_grant_group_is_identity"),
  "locked-group grants must be preserved server-side");
// Behaviour: the parameterized report/plan flows keep their RPC names,
// parameters, summary copy, toolbar keys and loading cleanup. A mock db
// records every call; confirm dialogs are submitted through the real ui.js.
{
  const calls=[];
  const rowsByName={
    manageable_work_reports:[{user_id:"u2",work_date:"2026-12-10",revision:3,
      items:[{job:"A",hours:2},{job:"B",hours:1.5}]}],
    manageable_plan_versions:[{user_id:"u2",period_start:"2026-12-07",
      period_end:"2026-12-13",revision:2,items:[{content:"P1"},{content:"P2"}]}],
    report_recycle_bin:[{id:"r1",user_id:"u2",work_date:"2026-12-09",
      deleted_at:"2026-12-15T12:00:00Z",deleted_by_name:"Boss",
      deletion_reason:"误报",items:[{job:"A",hours:2}]}],
    plan_recycle_bin:[{id:"p1",user_id:"u2",period_start:"2026-12-07",
      period_end:"2026-12-13",deleted_at:"2026-12-15T12:00:00Z",
      deleted_by_name:null,deletion_reason:null,items:[{content:"P1"}]}],
    purgeable_recycle_entries:[{id:"r1",user_id:"u2",employee_name:"小李",
      work_date:"2026-12-09",items:[{job:"A",hours:2}]}],
    purgeable_plan_recycle_entries:[{id:"p1",user_id:"u2",employee_name:"小李",
      period_start:"2026-12-07",period_end:"2026-12-13",items:[{content:"P1"}]}],
  };
  const currentByName={
    restore_current_report:{user_id:"u2",work_date:"2026-12-09",revision:5,
      items:[{job:"A",hours:2}]},
    restore_current_plan:{user_id:"u2",period_start:"2026-12-07",
      period_end:"2026-12-13",revision:4,items:[{content:"P1"}]},
  };
  const query=(name,params)=>{
    const q={name,params,chain:[],
      then(resolve){resolve({data:null,error:null});},
      range(a,b){calls.push([name,params,"range",a,b,q.chain]);
        return Promise.resolve({data:rowsByName[name]||[],error:null});},
      maybeSingle(){calls.push([name,params]);
        return Promise.resolve({data:currentByName[name]??null,error:null});}};
    for(const m of ["select","order","eq","neq","gte","lte"])
      q[m]=(...args)=>{q.chain.push([m,...args]);return q;};
    return q;
  };
  const db={rpc:(name,params)=>{if(params)calls.push([name,params]);
      return query(name,params);},
    from:name=>query(name)};
  const notices=[];let changed=0;
  const recordItems=(container,items,label)=>{
    for(const item of items){const el=new El("div");
      el.className="recordItem";el.textContent=label(item);container.append(el);}};
  const {createReportManagement}=await import("../work/management.js");
  const hubContent=new El("div"), hubNav=new El("div");
  let activeHubKey=null;
  const mgmt=createReportManagement({
    recycleContainer:key=>activeHubKey===null?panel:key===activeHubKey?hubContent:null,
    db,profile:()=>({id:"admin",is_admin:true}),
    teamPermission:()=>true,
    check:r=>{if(r.error)throw Error(r.error.message);return r.data;},
    safe:fn=>async(...args)=>fn(...args),
    today:()=>"2026-12-18",factoryTimeZone:()=>"America/New_York",
    renderReport:(c,row)=>recordItems(c,row.items,i=>i.job),
    renderPlan:(c,row)=>recordItems(c,row.items,i=>i.content),
    planRangeLabel:(s,e)=>s+"~"+e,
    reauthenticate:async()=>{},
    loadEmployeeNames:async()=>[{id:"u2",display_name:"小李"}],
    notify:m=>notices.push(m),onReset:()=>{},onChanged:async()=>{changed++;},
  });
  const walk=(el,out=[])=>{out.push(el);for(const c of el.children||[])walk(c,out);return out;};
  const buttons=label=>walk(panel).filter(el=>el.tagName==="BUTTON"&&el.textContent===label);
  const tick=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setTimeout(r,0));};
  const confirm=async(reason)=>{
    await tick();
    const dialog=walk(document.body).find(el=>el.tagName==="DIALOG"&&el.open);
    assert.ok(dialog,"confirm dialog must open");
    const text=dialog.textContent;
    if(reason!==undefined)
      walk(dialog).find(el=>el.tagName==="TEXTAREA").value=reason;
    walk(dialog).find(el=>el.tagName==="FORM")
      .onsubmit({preventDefault(){}});
    await tick();
    return text;
  };
  const assertCleanPage=()=>{
    assert.equal(walk(panel).filter(el=>el.tagName==="H3").length,0,
      "management panel must not render a section h3");
    assert.equal(panel.querySelectorAll(".uiLoading").length,0,
      "loading placeholder must clear on a finished page");
    for(const label of ["正式报表","计划管理","操作日志","报表回收站","计划回收站"])
      assert.equal(buttons(label).length,0,
        "inner toolbar entry must be gone: "+label);
  };

  // Report list -> delete one row (summary copy + RPC params).
  await mgmt.open();
  assertCleanPage();
  assert.ok(panel.textContent.includes("小李 · 12/10/2026"));
  assert.ok(panel.textContent.includes("2项，3.5小时"));
  assert.deepEqual(calls.find(c=>c[0]==="manageable_work_reports").slice(2),
    ["range",0,99,[["select","*"],["order","work_date",{ascending:false}],
     ["order","user_id"],["gte","work_date","2026-12-01"],
     ["lte","work_date","2026-12-31"]]],"report list query");
  let pending=buttons("删除")[0].onclick();
  const deleteText=await confirm("重复提交");
  assert.ok(deleteText.includes(
    "涉及 1 位员工，12/10/2026 至 12/10/2026，共 1 份报表、2 项、3.5 小时。已移入回收站"),
    "report delete summary: "+deleteText);
  await pending;
  assert.deepEqual(calls.find(c=>c[0]==="delete_work_reports"),
    ["delete_work_reports",{targets:[{user_id:"u2",work_date:"2026-12-10",
      revision:3,item_index:null}],reason:"重复提交",scope_action:"selection"}]);
  assert.ok(notices.includes("已移入回收站"));

  // Plan list -> delete one row.
  await mgmt.openPlans();
  assertCleanPage();
  assert.ok(panel.textContent.includes("小李 · 2026-12-07~2026-12-13"));
  assert.ok(panel.textContent.includes("2项"));
  assert.deepEqual(calls.find(c=>c[0]==="manageable_plan_versions")[5].slice(-2),
    [["lte","period_start","2026-12-31"],["gte","period_end","2026-12-01"]],
    "plan list intersects the filter range");
  pending=buttons("删除")[0].onclick();
  const planDeleteText=await confirm("作废");
  assert.ok(planDeleteText.includes(
    "涉及 1 位员工，12/07/2026 至 12/13/2026，共 1 份计划、2 项。已移入回收站"),
    "plan delete summary: "+planDeleteText);
  await pending;
  assert.deepEqual(calls.find(c=>c[0]==="delete_plan_reports"),
    ["delete_plan_reports",{targets:[{user_id:"u2",period_start:"2026-12-07",
      period_end:"2026-12-13",revision:2,item_index:null}],
      reason:"作废",scope_action:"selection"}]);

  // Report bin -> reconcile (existing item disabled) -> restore -> purge.
  await mgmt.recycle();
  assertCleanPage();
  assert.ok(panel.textContent.includes("Boss 删除于 "));
  assert.ok(panel.textContent.includes("删除原因：误报"));
  await buttons("核对冲突")[0].onclick();await tick();
  assert.deepEqual(calls.find(c=>c[0]==="restore_current_report"),
    ["restore_current_report",{entry_id:"r1"}]);
  assert.ok(panel.textContent.includes("当前有效报表"));
  assert.ok(panel.textContent.includes("1、A（已存在）"));
  pending=buttons("恢复")[0].onclick();
  const restoreText=await confirm();
  assert.ok(restoreText.includes("共 1 份报表、1 项、2 小时。"),
    "report restore summary: "+restoreText);
  await pending;
  assert.deepEqual(calls.find(c=>c[0]==="restore_work_reports"),
    ["restore_work_reports",{targets:[{id:"r1"}]}]);
  pending=buttons("永久删除")[0].onclick();
  const purgeText=await confirm();
  assert.ok(purgeText.includes("将永久移除 1 条回收记录，此操作不可恢复。"));
  await pending;
  assert.deepEqual(calls.find(c=>c[0]==="purge_work_reports"),
    ["purge_work_reports",{ids:["r1"],clear_bin:false}]);

  // Plan bin -> reconcile -> restore; plan purge panel renders its card.
  await mgmt.planRecycle();
  assertCleanPage();
  assert.ok(panel.textContent.includes("已删除员工 删除于 "));
  await buttons("核对冲突")[0].onclick();await tick();
  assert.deepEqual(calls.find(c=>c[0]==="restore_current_plan"),
    ["restore_current_plan",{entry_id:"p1"}]);
  assert.ok(panel.textContent.includes("当前有效计划"));
  assert.ok(panel.textContent.includes("1、P1（已存在）"));
  pending=buttons("恢复")[0].onclick();
  const planRestoreText=await confirm();
  assert.ok(planRestoreText.includes("共 1 份计划、1 项。"),
    "plan restore summary: "+planRestoreText);
  await pending;
  assert.deepEqual(calls.find(c=>c[0]==="restore_plan_reports"),
    ["restore_plan_reports",{targets:[{id:"p1"}]}]);
  await mgmt.planPurgePanel();
  assert.ok(panel.textContent.includes("小李 · 2026-12-07~2026-12-13"));
  assert.ok(calls.some(c=>c[0]==="purgeable_plan_recycle_entries"&&c[2]==="range"));
  await mgmt.purgePanel();
  assert.ok(calls.some(c=>c[0]==="purgeable_recycle_entries"&&c[2]==="range"));
  // Scope clear fetches the full filtered set at click time (500-page
  // loop), then deletes with scope_action "scope".
  await mgmt.open();
  pending=buttons("清空当前筛选范围")[0].onclick();
  const scopeText=await confirm("整月作废");
  assert.ok(scopeText.includes("清空当前筛选范围"));
  await pending;
  assert.ok(calls.some(c=>c[0]==="manageable_work_reports"&&c[3]===0&&c[4]===499),
    "scope clear must page the full set");
  assert.equal(calls.filter(c=>c[0]==="delete_work_reports").at(-1)[1].scope_action,
    "scope");

  // Recycle flows mount inside the hub without replacing its navigation.
  panel.replaceChildren(hubNav,hubContent);
  activeHubKey="reports";
  await mgmt.recycle();
  assert.equal(panel.children[0],hubNav);
  assert.ok(hubContent.textContent.includes("Boss 删除于 "));
  activeHubKey="plans";
  await mgmt.planRecycle();
  assert.equal(panel.children[0],hubNav);
  assert.ok(hubContent.textContent.includes("已删除员工 删除于 "));
  const prior=hubContent.children[0];
  await mgmt.recycle(); // late refresh from a different category
  assert.equal(hubContent.children[0],prior,"obsolete category must not replace active content");
  activeHubKey=null;

  // Non-admin with legacy purge permission: recycle panels are blocked, the
  // own row is excluded from list queries.
  const leader=createReportManagement({
    db,profile:()=>({id:"u9",is_admin:false}),teamPermission:()=>true,
    check:r=>{if(r.error)throw Error(r.error.message);return r.data;},
    safe:fn=>async(...args)=>fn(...args),
    today:()=>"2026-12-18",factoryTimeZone:()=>"America/New_York",
    renderReport:(c,row)=>recordItems(c,row.items,i=>i.job),
    renderPlan:(c,row)=>recordItems(c,row.items,i=>i.content),
    planRangeLabel:(s,e)=>s+"~"+e,reauthenticate:async()=>{},
    loadEmployeeNames:async()=>[{id:"u9",display_name:"我"},{id:"u2",display_name:"小李"}],
    notify:m=>notices.push(m),onReset:()=>{},onChanged:async()=>{changed++;},
  });
  await leader.open();
  assert.ok(calls.filter(c=>c[0]==="manageable_work_reports").at(-1)[5]
    .some(([m,col,val])=>m==="neq"&&col==="user_id"&&val==="u9"),
    "non-admin list excludes own rows");
  const before=calls.length;
  await leader.purgePanel();
  await leader.recycle();
  await leader.planPurgePanel();
  await leader.planRecycle();
  assert.equal(calls.length,before,"Non-admin cannot load any recycle panel");
  assert.ok(changed>=5,"onChanged after each mutation");
}
console.log("Segmented mount, no inner toolbar,, repeat-select, loading clear, report/plan flows and batch guards passed");

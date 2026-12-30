import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {compareEmployees, numberedItems, fmtHours, sumHours, expandReport, isDraftConflict, withDraftConflictRefresh}
  from "../work/app-helpers.js";

// compareEmployees: locale name order, numeric-aware, id breaks ties.
assert.ok(compareEmployees("张三","b","李四","a","zh-CN")!==0);
assert.ok(compareEmployees("员工2","a","员工10","b","zh-CN")<0);
assert.ok(compareEmployees("Same","a","Same","b","en")<0);
assert.ok(compareEmployees("Same","b","Same","a","en")>0);
assert.equal(compareEmployees("Same","a","Same","a","en"),0);

// numberedItems: strings and {content} rows, 1-based with 、 separator.
assert.deepEqual(numberedItems(["检查","维修"]),["1、检查","2、维修"]);
assert.deepEqual(numberedItems([{content:"检查"},{content:"维修"}]),["1、检查","2、维修"]);
assert.deepEqual(numberedItems([]),[]);

// fmtHours/sumHours: at most two decimals, numeric coercion.
assert.equal(fmtHours(8),"8");
assert.equal(fmtHours(8.5),"8.5");
assert.equal(fmtHours(8.254),"8.25");
assert.equal(fmtHours("8.10"),"8.1");
assert.equal(sumHours([{hours:8},{hours:0.5},{hours:"1.25"}]),"9.75");
assert.equal(sumHours([]),"0");

// expandReport: item fields kept, report fields stamped, effective
// timestamp falls back to submitted_at.
assert.deepEqual(
  expandReport({work_date:"2026-12-18",submitted_at:"s1",user_id:"u1",
    items:[{job:"检查",hours:8}]}),
  [{job:"检查",hours:8,work_date:"2026-12-18",effective_submitted_at:"s1",user_id:"u1"}]);
assert.equal(
  expandReport({work_date:"2026-12-18",submitted_at:"s1",effective_submitted_at:"s2",user_id:"u1",items:[{}]})[0].effective_submitted_at,
  "s2");

// app.js consumes the helpers through one top import and keeps no
// local copies or the dead localDate.
const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
const catalog=await readFile(new URL("../work/catalog.js",import.meta.url),"utf8");
assert.match(app,/from "\.\/app-helpers\.js";/);
assert.ok(!app.includes("localDate"),"dead localDate must stay deleted");
assert.ok(!/const presetAreas/.test(app),"presetAreas lives in app-helpers.js");
const importLines=app.split("\n").filter((line)=>line.startsWith("import "));
assert.deepEqual(importLines,app.split("\n").slice(0,importLines.length),
  "all imports consolidated at the top of app.js");
// Draft conflict helper: plan/report conflict wording refreshes then
// rethrows the refreshed-list message; other errors pass through
// untouched and a failed refresh never masks the conflict message.
assert.ok(isDraftConflict("草稿已变化，请刷新后重试"));
assert.ok(isDraftConflict("草稿已变动，请刷新后重试"));
assert.ok(!isDraftConflict("计划已超期，请申请补交或修改"));
assert.equal(await withDraftConflictRefresh(async () => 7, async () => {}, "x"), 7);
let refreshed = 0;
await assert.rejects(
  withDraftConflictRefresh(
    async () => { throw Error("草稿已变化，请刷新后重试"); },
    async () => { refreshed++; }, "列表已刷新"),
  /列表已刷新/);
assert.equal(refreshed, 1);
await assert.rejects(
  withDraftConflictRefresh(
    async () => { throw Error("草稿已变动，请刷新后重试"); },
    async () => { throw Error("offline"); }, "列表已刷新"),
  /列表已刷新/);
await assert.rejects(
  withDraftConflictRefresh(
    async () => { throw Error("没有权限"); },
    async () => { refreshed++; }, "列表已刷新"),
  /没有权限/);
assert.equal(refreshed, 1, "non-conflict errors must not refresh");

console.log("App helpers regression passed");

{
 const {createDraftSaver}=await import("../work/draft-save.js");
 const data=new Map(),calls=[];let n=0,fail=true,allow=false;
 const saver=createDraftSaver({digest:async item=>JSON.stringify(item),newId:()=>String(++n),storage:()=>({getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}),confirmNew:async()=>allow,cancelled:()=>Error("cancelled"),save:async(kind,id,item)=>{calls.push([kind,id,item]);if(fail)throw Error("network");return id;}});
 const item={content:"a"},current=()=>true;
 await assert.rejects(saver("plan","a",1,item,current),/network/);
 await assert.rejects(saver("plan","a",1,{content:"b"},current),/cancelled/);
 fail=false;assert.equal(await saver("plan","a",1,item,current),"1");
 assert.equal(await saver("work","a",1,item,current),"2");
 assert.equal(await saver("plan","b",1,item,current),"3");
 await assert.rejects(saver("plan","a",1,item,()=>false),/cancelled/);
 assert.equal(calls.length,4);assert.equal(data.size,0);
}

// Shared approval presentation behaviour is exercised by the existing CI entry.
await import("./approval-cards.test.mjs");

// Exercise approval confirmation, identity and retry states in the existing CI entry.
await import("./approval-operations.test.mjs");


// Business text remains unchanged, but editable catalog aliases display in
// the selected interface language. Personal shortcuts remain literal.
assert.ok(!app.includes("createAreaLabel")&&!app.includes("presetWords"));
assert.match(app,/o\.textContent = \(id==="area"\?displayArea\(v\):id==="line"\?displayLine\(v\):v\) \|\| uiText\("不填写"\);/);
assert.match(app,/\$\("quick"\)\.append\(action\(label, \(\) => \{/);
assert.match(app,/\$\("job"\)\.value \+= \(\$\("job"\)\.value \? " " : ""\) \+ label;/);
assert.match(app,/const label=customWords\?w:displayCatalog\("quick",w\);/);

// The approved 2026-12-29 production catalog is the immutable initial
// installation baseline, not an instruction to overwrite a running system.
const seed=await readFile(new URL("../supabase/migrations/20261211184518_work_preferences_settings.sql",import.meta.url),"utf8");
const resetSeed=await readFile(new URL("../supabase/migrations/20261217010000_clear_legacy_data.sql",import.meta.url),"utf8");
const expectedCatalog={"quick_words":["维修","保养","更换","检查","调整","清理"],"areas":["混料","磨粉","挤出","挤出养生区","贴合下基材","贴合上基材","贴合码垛","贴合冷压","贴合养生区","多片锯","开槽","IXPE","包装","空压机","RGV","其它"],"lines":["1","2","3","4","1A","1B","2A","2B","5","6","7","8","9","10"]};
for(const [kind,values] of Object.entries(expectedCatalog)){
 const sql="array["+values.map(v=>"'"+v.replaceAll("'","''")+"'").join(",")+"]";
 assert.ok(seed.includes(sql),"initial seed mismatch: "+kind);
 assert.ok(resetSeed.includes(sql),"cutover seed mismatch: "+kind);
}
assert.match(resetSeed,/inactive_quick_words,inactive_areas,inactive_lines/);

// All three catalogs use a single atomic RPC and one trilingual editor.
assert.match(catalog,/db\.rpc\("save_multilingual_catalog",\{/);
assert.match(catalog,/kind:key,\.\.\.args,previous_translations:settings\[translationField\]/);
assert.match(catalog,/async function editCatalogValue\(initial=""\)/);
assert.match(app,/const displayArea=value=>displayCatalog\("area",value\);/);
assert.match(app,/const displayLine=value=>displayCatalog\("line",value\);/);
assert.match(catalog,/translations\[result\.name\]=\{en:result\.en,es:result\.es\};/);
assert.match(app,/renderCatalogPanel\(\{/);
const {renderCatalogPanel}=await import("../work/catalog.js");
assert.equal(typeof renderCatalogPanel,"function");
assert.match(catalog,/onSaved\(saved\);/);
assert.doesNotMatch(app,/function editArea\(/);

// Employee management has a persistent order distinct from Excel/report
// ordering, with stable fallback for unranked entries.
{
  const {compareEmployeeManagement}=await import("../work/employees.js");
  const users=[{id:"b",display_name:"员工B",display_order:20},
    {id:"a",display_name:"员工A",display_order:10},
    {id:"c",display_name:"员工C",display_order:30}];
  assert.deepEqual(users.sort((a,b)=>compareEmployeeManagement(a,b,"zh-CN")).map(x=>x.id),["a","b","c"]);
  assert.ok(compareEmployeeManagement({id:"a",display_name:"A",display_order:null},
    {id:"b",display_name:"B",display_order:1})>0);
  const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
  assert.match(app,/db\.rpc\("move_employee_order",\{/);
  assert.match(app,/employeeOrderSaving=true;/);
  assert.match(app,/employeeEditMode/);
  assert.match(app,/sortButton\(action\(uiText\("上移"\)/);
  assert.match(app,/compareEmployeeManagement\(a,b,language\)/);
}

assert.match(catalog,/if\(current\(\)\)onSaved\(settings\);/);
assert.doesNotMatch(catalog,/renderCatalog\(\)/);

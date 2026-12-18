import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {compareEmployees, numberedItems, presetAreas, createAreaLabel, fmtHours, sumHours, expandReport}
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

// presetAreas/areaLabel: only preset values go through the injected
// uiText; custom names (and empty) pass through untouched.
assert.equal(presetAreas.size,13);
const seen=[];
const areaLabel=createAreaLabel((v)=>{seen.push(v);return "T:"+v;});
assert.equal(areaLabel("包装"),"T:包装");
assert.equal(areaLabel("自定义区"),"自定义区");
assert.equal(areaLabel(""),"");
assert.deepEqual(seen,["包装"]);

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
assert.match(app,/from "\.\/app-helpers\.js";/);
assert.ok(!app.includes("localDate"),"dead localDate must stay deleted");
assert.ok(!/const presetAreas/.test(app),"presetAreas lives in app-helpers.js");
const importLines=app.split("\n").filter((line)=>line.startsWith("import "));
assert.deepEqual(importLines,app.split("\n").slice(0,importLines.length),
  "all imports consolidated at the top of app.js");
console.log("App helpers regression passed");

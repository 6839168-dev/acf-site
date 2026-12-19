import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
const [html,app,messagesSource,displaySource,exportSource]=await Promise.all(
 ["cloud-work.html","work/app.js","work/messages.js","work/display-config.js","work/export.js"].map(read));
const {messages}=await import("data:text/javascript;base64,"+Buffer.from(messagesSource).toString("base64"));

// Pagination applies only to the whole team over more than one date.
// Personal, single-employee and single-day queries keep the complete path.
assert.match(app,/if \(isTeam && !\$\("teamEmployeeFilter"\)\?\.value && from && to && from!==to\)/);
assert.match(app,/db\.rpc\("team_work_reports_page",\{from_date:from,to_date:to,before_date:null\}\)/);
assert.match(app,/before_date:state\.nextBefore/);
// The complete path still reads work_reports directly for one employee.
assert.match(app,/else if \(\$\("teamEmployeeFilter"\)\?\.value\) q = q\.eq\("user_id", \$\("teamEmployeeFilter"\)\.value\)/);
assert.match(app,/if \(!isTeam\) q = q\.eq\("user_id", me\.id\)/);
// 查看更多 appends without replacing existing cards or moving scroll.
assert.match(html,/<button id="reportMore" type="button" data-variant="secondary" hidden>查看更多<\/button>/);
const more=app.slice(app.indexOf("async function loadMoreTeamPage"),app.indexOf('$("reportMore").onclick'));
assert.ok(more.includes('renderDays($("items"),more,true,()=>teamPage===state&&seq===loadSeq,true)'));
assert.doesNotMatch(more,/replaceChildren|scrollTo|scrollIntoView/);
assert.match(app,/function renderDays\(target, list, showTeam = false, current = null, append = false\)/);
// Summary comes from the server whole-range summary, not loaded rows.
assert.match(app,/renderTeamSummary\(page\.summary\)/);
// Export is not paginated: it re-reads the whole range.
const makeReport=app.slice(app.indexOf("async function makeReport"),app.indexOf("function downloadReport"));
assert.match(makeReport,/exportable_work_reports/);
assert.doesNotMatch(makeReport,/team_work_reports_page|teamPage/);

// System configuration form: five settings plus page size, admin only,
// time-zone change needs a second confirmation.
for(const id of ["cfgTimezone","cfgPageDays","cfgDefaultLanguage","cfgSystemNameZh","cfgUnitNameZh",
  "cfgPrintTitleZh","cfgPlanPrintTitleZh","systemConfigForm"])
 assert.ok(html.includes('id="'+id+'"'),"missing config field "+id);
assert.match(html,/<option value="3">3<\/option><option value="7">7<\/option><option value="15">15<\/option><option value="31">31<\/option>/);
assert.match(app,/\$\("systemConfigForm"\)\.hidden=!me\.is_admin/);
assert.match(app,/values\.factory_timezone!==settings\.factory_timezone[\s\S]*?askConfirm\(uiText\("修改时区/);
assert.match(app,/db\.rpc\("save_system_configuration",\{config:values\}\)/);
assert.match(app,/applyDisplayConfig\(settings,language\)/);
// Legacy backup warning is shown in the restore preview.
assert.match(app,/result\.configuration_legacy/);

// Display configuration helpers: configured names and default language.
const display=await import("data:text/javascript;base64,"+Buffer.from(
 displaySource.replace(/from "\.\/brand\.js"/,'from "data:text/javascript,export const deploymentDefaults={names:{}};export function applyBrand(){}"')
  .replace(/from "\.\/config\.js"/,'from "data:text/javascript,export const projectUrl=\\"\\";export const publishableKey=\\"\\""')
 ).toString("base64"));
assert.deepEqual(display.configuredNames({system_name_zh:" 测试 ",system_name_en:"Test"},"system_name"),
 {"zh-CN":"测试",en:"Test"});
const store=()=>{const map=new Map();return{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};};
globalThis.localStorage=store();globalThis.sessionStorage=store();
let reloaded=0;globalThis.location={reload:()=>reloaded++};
assert.equal(display.maybeApplyDefaultLanguage({default_language:"en"},"zh-CN"),true);
assert.equal(reloaded,1);
assert.equal(globalThis.sessionStorage.getItem("acf.defaultLanguage"),"en");
// Already applied for this session: no reload loop.
assert.equal(display.maybeApplyDefaultLanguage({default_language:"en"},"zh-CN"),false);
// An explicit user choice always wins over the system default.
globalThis.localStorage.setItem("acf.interfaceLanguage","es");
assert.equal(display.maybeApplyDefaultLanguage({default_language:"en"},"es"),false);
assert.equal(reloaded,1);

// Excel table title comes from configuration; default stays when unset.
const {reportXlsx}=await import("data:text/javascript;base64,"+Buffer.from(
 exportSource.replace(/from "\.\/dates\.js"/,'from "data:text/javascript,export const usDate=d=>[d.slice(5,7),d.slice(8,10),d.slice(0,4)].join(String.fromCharCode(47))"')
).toString("base64"));
const record={date:"2026-11-20",person:"A",shift:"日班",area:"",line:"1",job:"work",hours:2,
 status:"完成",notes:"",user_id:"u1",effective_submitted_at:"2026-11-20T12:00:00Z"};
const custom=await reportXlsx([record],"2026-11-20","2026-11-20","zh-CN",
 {daily:["自定义日报","Custom Daily","Diario"]}).text();
assert.ok(custom.includes("自定义日报"),"configured table title missing from Excel");
const fallback=await reportXlsx([record],"2026-11-20","2026-11-20","zh-CN").text();
assert.ok(fallback.includes("机电工工作日报表"),"default table title missing from Excel");

// Every new user-facing string is translated.
for(const key of ["查看更多","时区","报表每次加载天数","默认语言","系统名称","单位名称",
  "日报表标题","计划表标题","保存系统配置","无权修改系统配置","系统配置无效","时区无效",
  "没有查看权限","查询日期范围无效",
  "修改时区将改变全厂日期、提交期限、计划截止和催办日期的计算，确定继续吗？",
  "这是旧版备份，不含系统名称、时区等新配置，恢复后新配置将恢复为默认值。"]){
 const value=messages[key];
 assert.ok(Array.isArray(value)&&value.length===2,"Missing translation: "+key);
 for(const item of value)assert.ok(item.trim()&&!/[一-鿿]/.test(item),"Invalid translation: "+key);
}
console.log("Team pagination scope, append behaviour, system configuration and table title passed");

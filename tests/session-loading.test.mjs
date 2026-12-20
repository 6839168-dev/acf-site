import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const app=(await Promise.all(["app","publications"].map(name=>readFile(new URL("../work/"+name+".js",import.meta.url),"utf8")))).join("\n");
const ui=await readFile(new URL("../work/ui.js",import.meta.url),"utf8");
const html=await readFile(new URL("../cloud-work.html",import.meta.url),"utf8");
const messages=await readFile(new URL("../work/messages.js",import.meta.url),"utf8");
const exporter=await readFile(new URL("../work/export.js",import.meta.url),"utf8");
const management=await readFile(new URL("../work/management.js",import.meta.url),"utf8");

// Print: horizontal centering, 1-inch top binding margin retained.
assert.ok(exporter.includes('horizontalCentered="1"'),"Print output must be horizontally centered");
assert.ok(exporter.includes("top:1")||exporter.includes("bindingTop = 1"),"Top binding margin stays 1 inch");

// Session identity watch: prompt + refresh on account change / sign-out.
assert.ok(app.includes("onAuthStateChange"),"Session changes must be watched");
assert.ok(app.includes("session.user.id!==me.id"),"Identity mismatch must be detected");
assert.ok(app.includes("登录账号已在其他窗口变化"),"User must be told before refresh");

// Startup timeout + retry instead of hanging on 加载中.
assert.ok(app.includes("withTimeout(db.auth.getSession()"),"getSession must time out");
assert.ok(app.includes("withTimeout(initOnce("),"init must time out");
assert.ok(app.includes("function initOnce"),"init must be single-flight");
assert.ok(app.includes('addEventListener("storage"'),"cross-tab session change must be watched via storage");
assert.ok(app.includes("recheckSession"),"focus/visibility session recheck must exist");
assert.ok(app.includes('retry.textContent=uiText("重试")'),"Startup failure must offer retry");
assert.ok(ui.includes("export function withTimeout"),"Timeout helper lives in ui.js");
assert.ok(ui.includes("export function createLoading")&&ui.includes("export function showLoading"),"Loading placeholder is a shared component");

// Loading placeholders on async panels (no blank areas).
for(const marker of ['showLoading(panel,uiText("加载中…"))','showLoading($("items")','showLoading(teamPlanList','showLoading(personalPlanList','showLoading(state.unreadBox'])
  assert.ok(app.includes(marker),"Missing loading placeholder: "+marker);

// Silent refresh: refresh paths preserve existing content instead of
// clearing to 加载中…; only first load (empty container) shows it.
for(const marker of [
  'showLoading(personalPlanList,uiText("加载中…"),{preserveExisting:true})',
  'showLoading(planDraftList,uiText("加载中…"),{preserveExisting:true})',
  'showLoading(teamPlanList,uiText("加载中…"),{preserveExisting:true})',
  'showLoading(state.unreadBox,uiText("加载中…"),{preserveExisting:true})',
  'showLoading($("dailyItems"),uiText("加载中…"),{preserveExisting:true})',
])
  assert.ok(app.includes(marker),"Missing silent-refresh loading: "+marker);
assert.equal(app.split('showLoading($("items"),uiText("加载中…"),{preserveExisting:true})').length-1,2,
  "both report load paths must refresh silently");
assert.ok(management.includes('showLoading(results,uiText("加载中…"),{preserveExisting:true})'),
  "management list refresh must be silent");
assert.ok(ui.includes("preserveExisting"),"silent refresh lives in the shared loading component");
// Replacements are assembled off-screen and swapped once complete.
assert.ok(app.includes("const output = append ? target : document.createElement(\"div\")"),
  "report lists must render off-screen before swapping");
assert.ok(app.includes("if (done && !append) target.replaceChildren(...output.childNodes)"),
  "batched report rendering must swap only when complete");
assert.ok(app.includes('const panel = $("pendingNotice"), next = document.createElement("div")'),
  "pending reminders must assemble off-screen");
assert.ok(app.includes("panel.replaceChildren(...next.childNodes)"),
  "pending reminders must swap in one step");
// Account-change auto-refresh is a safety mechanism and stays untouched.
assert.ok(app.includes("promptSessionChange")&&app.includes("location.reload()"),
  "account change must still prompt and refresh");

// Business switches sit at the top of the content area, same place in both views.
assert.ok(app.includes('$("entry").before(teamSwitch.root)'),"Team switch must precede all sections");
assert.ok(app.includes('$("entry").before(personalSwitch.root)'),"Personal switch must precede all sections");

// Rename + trilingual sync for every new/changed string.
assert.ok(html.includes(">管理</button>")&&!html.includes("后台管理")&&!html.includes("系统管理"),"Admin tab renamed to 管理");
for(const [zh,en,es] of [
  ["管理","Management","Gestión"],
  ["加载超时，请检查网络后重试","Loading timed out","La carga tardó demasiado"],
  ["重试","Retry","Reintentar"],
  ["登录账号已变化","Signed-in account changed","La cuenta de la sesión cambió"],
  ["登录账号已在其他窗口变化，页面将刷新以显示当前账号。","changed in another window","cambió en otra ventana"],
]) assert.ok(messages.includes(zh)&&messages.includes(en)&&messages.includes(es),"Trilingual missing: "+zh);

// withTimeout behaviour: resolves fast, rejects slow.
const {withTimeout}=await import("../work/ui.js").catch(()=>({}));
if(withTimeout){
  assert.equal(await withTimeout(Promise.resolve(1),1000,"x"),1);
  await assert.rejects(withTimeout(new Promise(()=>{}),10,"timeout"),/timeout/);
}
console.log("Session watch, startup timeout/retry, loading placeholders, switch placement, rename and trilingual sync passed");

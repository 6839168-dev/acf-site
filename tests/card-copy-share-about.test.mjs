import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read = name => readFile(new URL("../" + name, import.meta.url), "utf8");
const [app, ui, uiCss, management, exportSource, messagesSource] = await Promise.all(
  ["work/app.js", "work/ui.js", "work/ui.css", "work/management.js",
   "work/export.js", "work/messages.js"].map(async p=>p==="work/app.js"?(await read(p))+"\n"+(await read("work/publications.js")):read(p)));
const {messages} = await import(
  "data:text/javascript;base64," + Buffer.from(messagesSource).toString("base64"));

// bindCopy behaviour with a stub card and clipboard.
let copied = [];
Object.defineProperty(globalThis, "navigator", {
  value: {clipboard: {writeText: async value => { copied.push(value); }}},
  configurable: true,
});
// ui.js imports uiText from i18n.js, so import it by path (Node-safe).
const {bindCopy, copyText} = await import("../work/ui.js");
assert.equal(await copyText("x"), true);
assert.deepEqual(copied, ["x"]);

function stubCard() {
  const handlers = {};
  const card = {
    handlers,
    classList: {add() {}},
    setAttribute() {},
    addEventListener(name, fn) { handlers[name] = fn; },
  };
  card.closest = () => card;
  return card;
}
const target = (card, interactive = false) => ({
  closest: selector => interactive && selector.includes("button") ? {} :
    selector === ".copyCard" ? card : null,
});
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

copied = [];
let successes = 0;
const card = stubCard();
bindCopy(card, () => "card text", {holdMs: 20, onSuccess: () => successes++});
card.handlers.pointerdown({target: target(card), button: 0, clientX: 0, clientY: 0});
await wait(50);
assert.deepEqual(copied, ["card text"], "long press copies");
assert.equal(successes, 1);

// Sliding cancels; interactive children never trigger; right-click copies.
copied = [];
card.handlers.pointerdown({target: target(card), button: 0, clientX: 0, clientY: 0});
card.handlers.pointermove({clientX: 30, clientY: 0});
await wait(50);
assert.deepEqual(copied, [], "slide cancels the hold");
card.handlers.pointerdown({target: target(card, true), button: 0, clientX: 0, clientY: 0});
await wait(50);
assert.deepEqual(copied, [], "buttons do not trigger copy");
let prevented = false;
card.handlers.contextmenu({target: target(card), preventDefault: () => prevented = true});
await wait(10);
assert.equal(prevented, true);
assert.deepEqual(copied, ["card text"], "right-click copies");
card.handlers.keydown({target: card, key: "Enter", preventDefault() {}});
await wait(10);
assert.equal(copied.length, 2, "Enter copies");

// Every card family wires the shared copy with a header text builder.
for (const needle of ["planCopyText(me.display_name,v.period_start",
  "copyCard(card,planCopyText(name,v.period_start,v.period_end,v.items))",
  "publicationExportText(kind,row)", "workRequestCopyText(application",
  "planRequestCopyText(q,", "uiText(\"催办\")",
  "copyCard(card, reportText(group, name)"])
  assert.ok(app.includes(needle), "missing copy wiring: " + needle);
assert.match(app,/const name=teamPlanNames\.get\(v\.user_id\)\|\|uiText\("员工"\);\s*const card=createPlanVersionCard\(v,name\);\s*copyCard\(card,planCopyText\(name,v\.period_start,v\.period_end,v\.items\)\);/,"team plan copy and card must use the same employee name and complete plan data");
assert.doesNotMatch(app, /function bindCopy|function copyDay|window\.alert|style\.color/);
assert.match(ui, /export function bindCopy/);
assert.match(ui, /export function messageDialog/);
assert.match(app, /await messageDialog\(uiText\("确认"\),uiText\("邮箱及密码已更换，请重新登录。"\)/);

// Publications use download/share only; no web print entry or print CSS.
assert.doesNotMatch(app, /uiText\("打印"\)|window\.print|afterprint|printArea/);
assert.doesNotMatch(uiCss, /@media print|printArea/);
assert.match(app, /publicationDownloadShare\(kind,row\)/);
assert.match(ui, /export function createDownloadShareActions/);
assert.match(ui, /export function downloadFile/);
assert.match(ui, /export async function shareFile/);
assert.ok((app.match(/createDownloadShareActions\(/g)||[]).length>=4,
  "reports/plans/publications must share the generic component");
assert.doesNotMatch(app, /createExportActions|navigator\.share|URL\.createObjectURL/);
assert.deepEqual(messages["下载"], ["Download", "Descargar"]);
assert.deepEqual(messages["分享"], ["Share", "Compartir"]);
assert.match(app, /阅读情况：已读 /);
assert.match(app, /接收范围：/);

// About card with brand version, in personal settings.
assert.match(app, /about\.id="aboutPanel"/);
assert.match(app, /brand\.version/);
assert.match(app, /fmtDate\(brand\.released\)/);

// Backup warnings: legacy sections remain; automatic expiry was removed.
assert.match(app, /legacySections/);
assert.doesNotMatch(app, /expiredRecycle|超期回收站记录恢复后可能被定时清理/);
assert.match(app, /旧版备份恢复将清空当前安排\/通知与计划回收站/);
assert.doesNotMatch(management, /expiredWarning|可在30天内恢复/);

// US dates everywhere display-facing; no locale-dependent short dates left.
assert.doesNotMatch(app + management, /toLocaleString\(language\)|dateStyle: ?"short"/);
assert.match(management, /usDate\(row\.work_date\)/);
// Period detail dates are real Excel serials shown as mm/dd/yyyy (numFmt
// 164, style index 7); daily headers and plan ranges stay usDate text.
assert.match(exportSource, /excelDate\(r\.date\) \?\? usDate\(r\.date\)/);
assert.match(exportSource, /\[7, 4, 1, 1, 1, 4, 1, 1, 4\]/);
assert.match(exportSource, /numFmtId="164" formatCode="mm\/dd\/yyyy"/);
assert.match(exportSource, /const formatted = usDate\(date\)/);
assert.match(exportSource, /const formatDate = usDate;/);
for (const key of ["状态：", "催办", "催办人"])
  assert.ok(Array.isArray(messages[key]) && messages[key].length === 2,
    "missing translation: " + key);
console.log("Card copy, publication download/share, about card, backup warnings and US dates passed");

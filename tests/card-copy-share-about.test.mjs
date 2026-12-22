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
assert.doesNotMatch(app, /阅读情况：已读 /); // External copy and Excel never include employee read statistics.
assert.match(app, /接收范围：/);

// About card: actual DOM output for each supported locale, closed by default
// in the existing Personal Settings fold group.
assert.match(app,/\.before\(createSoftwareAbout\(\)\)/);
const {createSoftwareAbout}=await import("../work/about.js");
const {brand}=await import("../work/brand.js");
class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.textContent="";}
  append(...children){this.children.push(...children);}
  setAttribute(key,value){this.attributes[key]=value;}
}
const priorDocument=globalThis.document;
globalThis.document={createElement:tag=>new Element(tag)};
try {
  for(const [locale,title,version,date,website] of [
    ["zh-CN","关于软件","版本：v1.0.0","发布日期：12/17/2026","官方网站："],
    ["en","About the software","Version: v1.0.0","Release date: 12/17/2026","Official website: "],
    ["es","Acerca del software","Versión: v1.0.0","Fecha de publicación: 12/17/2026","Sitio web oficial: "]
  ]){
    const panel=createSoftwareAbout(locale);
    assert.equal(panel.id,"aboutPanel");
    assert.equal(panel.tagName,"details");
    assert.equal(panel.open,false);
    assert.equal(panel.attributes.name,"personal-settings");
    assert.equal(panel.children.length,7);
    assert.equal(panel.children[0].textContent,title);
    assert.equal(panel.children[1].children[0].textContent,brand.names[locale]);
    assert.equal(panel.children[2].textContent,version);
    assert.equal(panel.children[3].textContent,date);
    const langIndex=locale==="en"?0:1;
    for(const [index,key] of [[4,"面向企业及团队的日常工作管理软件，支持工作记录、工作计划、工作安排、通知公告、审批与催办、报表统计及数据备份。各角色按相应权限使用功能。"],[5,"支持语言：简体中文、英语、西班牙语。"]]){
      assert.equal(panel.children[index].textContent,locale==="zh-CN"?key:messages[key][langIndex]);
    }
    assert.equal(panel.children[6].textContent,website);
    assert.equal(panel.children[6].children[0].tagName,"a");
    assert.equal(panel.children[6].children[0].href,brand.website);
    assert.equal(panel.children[6].children[0].textContent,"openaa.com");
  }
}finally{
  if(priorDocument===undefined)delete globalThis.document;
  else globalThis.document=priorDocument;
}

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

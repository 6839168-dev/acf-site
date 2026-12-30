import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

const publications=await readFile(new URL("../work/publications.js",import.meta.url),"utf8");
const app = publications+"\n"+await readFile(new URL("../work/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../cloud-work.html", import.meta.url), "utf8");
const messages = await readFile(new URL("../work/messages.js", import.meta.url), "utf8");
const sql = await readFile(new URL("../supabase/archive/design/arrangements-notices.sql", import.meta.url), "utf8");
const workflow = await readFile(new URL("../.github/workflows/report-regression.yml", import.meta.url), "utf8");
const migration = await readFile(new URL("../supabase/migrations/20261217040000_owner_and_publications.sql", import.meta.url), "utf8");
const kindFix = await readFile(new URL("../supabase/migrations/20261218070000_fix_publication_kind_filter.sql", import.meta.url), "utf8");

// First-level navigation order: entry, records, team, arrangements, notices, admin.
const navOrder = ["entryTab","recordsTab","teamTab","arrangementsTab","noticesTab","adminTab"]
  .map(id => html.indexOf(`id="${id}"`));
assert.ok(navOrder.every((pos, i) => pos >= 0 && (i === 0 || pos > navOrder[i-1])),
  "arrangement/notice tabs must sit between team reports and admin");

// Shared publishing module wired to the server RPCs.
for (const rpc of ["publication_recipient_candidates","save_publication_draft","my_publication_drafts",
  "update_publication_draft","delete_publication_draft","publish_publication_draft","update_publication",
  "revoke_publication","my_publications","my_unread_publications","read_publication",
  "hide_publication"]) {
  assert.ok(app.includes(`"${rpc}"`), `app.js must call ${rpc}`);
  assert.ok(sql.includes(`function public.${rpc}`), `SQL must define ${rpc}`);
}
const paginationSql=await readFile(new URL("../supabase/migrations/20261230140000_managed_publication_pagination.sql",import.meta.url),"utf8");
assert.ok(paginationSql.includes("function public.managed_publications_page"),"paginated RPC exists");
assert.ok(app.includes('db.rpc("managed_publications_page"'),"published listing uses paginated RPC");
assert.ok(sql.includes("function public.publication_history"),"server-side publication history must remain after removing the redundant UI button");
assert.ok(!app.includes('db.rpc("publication_history"'),"redundant publication card action must stay removed");
assert.ok(app.includes('can_publish_arrangements') && app.includes('can_publish_notices'),
  "publish capabilities must gate the editor");

// Default tomorrow range, recipient select-all/clear, updated banner, clear action.
assert.ok(app.includes("defaultWorkPlanRange(today())"), "arrangement dates default to tomorrow");
assert.ok(app.includes('uiText("全选")') && app.includes('uiText("取消全选")'),
  "recipient picker needs select-all and clear-all");
assert.ok(app.includes("请注意：本工作安排已更新，请以以下内容为准。"), "arrangement update banner");
assert.ok(app.includes("请注意：本通知已更新，请以以下内容为准。"), "notice update banner");
assert.ok(app.includes('styleClearAction(clear)'), "dismiss uses the shared clear-action style");
assert.ok(app.includes("showAcknowledgmentDialog"), "home reminder reuses the acknowledgment dialog");

// Home reminders append to pendingNotice without replacing task reminders.
assert.ok(app.includes("unreadPublications.value"), "pending() must render unread publications");
assert.ok(app.indexOf("for(const task of list)") < app.indexOf("for(const item of unreadPublications.value)"),
  "publication reminders must not overwrite task reminders");

// Trilingual labels and server-error translations.
for (const key of ["工作安排","通知公告","发布工作安排","发布通知公告","没有发布权限",
  "请选择接收人","接收人包含停用或不存在的账号","未读内容不能清除","内容已更新，请查看最新内容"]) {
  assert.ok(messages.includes(`"${key}"`), `messages.js missing ${key}`);
}
assert.ok(!app.includes("planWord"), "module strings use the single uiText/messages track");
for (const key of ["未读", "已读", "已阅读", "已阅读|done", "发布|published"])
  assert.ok(messages.includes(`"${key}"`), `messages.js missing ${key}`);

// Server-side enforcement, not hidden buttons.
assert.ok(sql.includes("enable row level security"), "publication tables need RLS");
assert.ok(sql.includes("revoke all on public.publication_drafts"), "no direct client table grants");
assert.ok(sql.includes("check_generation()"), "write paths need the generation check");
for (const statement of sql.replace(/\s+/g, " ").split(";")) {
  if (/\b(delete from|update) public\.publication_\w+/.test(statement)) {
    assert.ok(statement.includes(" where "),
      `write without WHERE (safeupdate): ${statement.slice(0, 80)}`);
  }
}

// CI runs the migration (which embeds the design SQL verbatim, so the two
// cannot drift) plus the SQL regression and this static test.
assert.ok(migration.includes(sql.trim()),
  "migration must embed arrangements-notices.sql verbatim");
assert.ok(workflow.includes("20261217040000_owner_and_publications.sql") &&
  workflow.includes("-f supabase/tests/current/arrangements-notices-test.sql"),
  "workflow must run the arrangement/notice SQL regression");
assert.ok(workflow.includes("node tests/arrangements-notices.test.mjs"),
  "workflow must run the arrangement/notice static test");


const ui=await readFile(new URL("../work/ui.js",import.meta.url),"utf8");
const uiCss=await readFile(new URL("../work/ui.css",import.meta.url),"utf8");
// Arrangements and notices share report date chrome without changing the
// report-specific day mode or the existing server-side range query.
assert.match(ui,/secondaryMode="day"/);
assert.match(ui,/for\(const key of \["month",secondaryMode,"range"\]\)/);
assert.match(ui,/else if\(mode==="year"\)/);
assert.match(publications,/createDateQuery\(\{/);
assert.match(publications,/secondaryMode:"year"/);
assert.match(publications,/query\.select\(state\.filterMode\)/);
assert.match(publications,/publishedPageArgs\(kind,state/);
assert.match(publications,/downloadLabel:uiText\("下载 Excel"\),shareLabel:uiText\("分享 Excel"\)/);
assert.doesNotMatch(publications,/publicationBatchActions|publicationFilters/);
assert.match(publications,/\.\.\.receivedFiles\.children/);
assert.match(publications,/\.\.\.\(fileActions\?\[/);
assert.match(publications,/syncEditModeButton\(toggle,state\.editMode\)/);
assert.match(ui,/export function syncEditModeButton/);
assert.match(uiCss,/\.uiEditModeToggle/);

console.log("Arrangement/notice navigation, publishing module, reminders and trilingual coverage passed");

// Kind filter must qualify the parameter: unqualified `kind` resolves to
// the table column, leaking arrangements/notices into each other's lists
// (editing from the wrong list then failed with 发布内容无效).
for (const fn of ["my_publication_drafts", "my_publications", "managed_publications"]) {
  assert.ok(sql.includes(`.${"kind"}=${fn}.kind`) || sql.includes(`kind=${fn}.kind`),
    `${fn} must qualify its kind parameter in design SQL`);
  assert.ok(kindFix.includes(`create or replace function public.${fn}(kind text)`),
    `kind-filter migration must replace ${fn}`);
  assert.ok(kindFix.includes(`${fn}.kind`), `kind-filter migration must qualify ${fn}.kind`);
}
assert.ok(!/\.kind=kind\b/.test(sql), "unqualified kind filter must not return");
assert.ok(workflow.includes("20261218070000_fix_publication_kind_filter.sql")
  && workflow.includes("publication-kind-filter-test.sql"),
  "CI must apply the kind-filter migration and its regression test");

// Recycle pagination and clear use server-confirmed category snapshots.
const recyclePagination=await readFile(new URL("../supabase/migrations/20261221015712_publication_recycle_pagination.sql",import.meta.url),"utf8");
assert.match(publications,/rpc\("publication_recycle_page",\{kind,before_at:cursor\?\.revoked_at/);
assert.match(publications,/rows\.slice\(0,pageSize\)/);
assert.match(publications,/rpc\("clear_publication_recycle",\{kind,expected\}\)/);
assert.match(recyclePagination,/actual is distinct from expected/);
assert.match(recyclePagination,/order by p\.revoked_at desc,p\.id limit 51/);
assert.match(recyclePagination,/public\.purge_publications\(kind,ids,tokens\)/);
assert.ok(workflow.includes("publication-recycle-pagination-test.sql"));


// Exercise the real shared date-query component instead of merely checking
// that its source contains a year branch (which missed the malformed regex).
{
 const savedDocument=globalThis.document,savedOption=globalThis.Option;
 class FakeElement {
  constructor(tag){this.tagName=tag;this.children=[];this.hidden=false;this.value="";this.dataset={};this.classList={add:()=>{}};}
  append(...items){this.children.push(...items);}
  setAttribute(name,value){this[name]=value;}
  add(option){this.children.push(option);if(this.children.length===1)this.value=option.value;}
 }
 globalThis.document={createElement:tag=>new FakeElement(tag)};
 globalThis.Option=class {constructor(text,value){this.text=text;this.value=value;}};
 try{
  const {createDateQuery}=await import("../work/ui.js");
  const monthRange=value=>({start:value+"-01",end:value+"-31"});
  const validateRange=(start,end)=>{
   if(!start||!end||start>end)throw Error("Invalid range");
   return {start,end};
  };
  const labels={month:"按月查看",day:"指定日期",year:"按年查看",range:"日期范围",
   start:"开始日期",end:"结束日期",invalid:"请选择有效日期范围"};
  const publicationQuery=createDateQuery({labels,monthRange,validateRange,
   secondaryMode:"year",yearMax:2029,onChange(){}});
  assert.equal(publicationQuery.year.tagName,"select","iPhone year picker must be a native select");
  assert.equal(publicationQuery.year.children[0].value,"2029");
  assert.equal(publicationQuery.year.children.at(-1).value,"2026");
  for(const y of ["2026","2027","2028"]){
   publicationQuery.year.value=y;publicationQuery.select("year");
   assert.deepEqual(publicationQuery.read(),{start:y+"-01-01",end:y+"-12-31"});
  }
  publicationQuery.year.value="2025";
  assert.equal(publicationQuery.read(),null,"years before ACF launch must be rejected");
  publicationQuery.year.value="bad";
  assert.equal(publicationQuery.read(),null,"bad years must be rejected");
  publicationQuery.select("month");publicationQuery.month.value="2025-12";
  assert.equal(publicationQuery.read(),null,"prelaunch months are rejected");
  publicationQuery.month.value="2026-12";
  assert.deepEqual(publicationQuery.read(),{start:"2026-12-01",end:"2026-12-31"});
  publicationQuery.select("range");publicationQuery.start.value="2025-12-31";
  publicationQuery.end.value="2026-01-01";
  assert.equal(publicationQuery.read(),null,"cross-epoch ranges must be rejected");
  publicationQuery.start.value="2026-12-01";
  publicationQuery.end.value="2026-12-30";
  assert.deepEqual(publicationQuery.read(),{start:"2026-12-01",end:"2026-12-30"});
  const reportQuery=createDateQuery({labels,monthRange,validateRange,defaultDate:"2026-12-30",onChange(){}});
  assert.equal(reportQuery.month.type,"month");
  assert.equal(reportQuery.day.type,"date");
  assert.equal(reportQuery.month.lang||"","");
  assert.equal(reportQuery.day.lang||"","");
  reportQuery.select("day");
  assert.equal(reportQuery.day.value,"2026-12-30","switching day mode must prefill a visible native date");
  assert.deepEqual(reportQuery.read(),{start:"2026-12-30",end:"2026-12-30"});
  reportQuery.select("range");
  assert.equal(reportQuery.start.value,"2026-12-30","range starts with a valid date");
  assert.equal(reportQuery.end.value,"2026-12-30","range ends with a valid date");
  assert.deepEqual(reportQuery.read(),{start:"2026-12-30",end:"2026-12-30"});
  assert.equal(reportQuery.day.min,"2026-01-01");
  assert.equal(reportQuery.month.min,"2026-01");
  reportQuery.select("day");reportQuery.day.value="2026-12-30";
  assert.deepEqual(reportQuery.read(),{start:"2026-12-30",end:"2026-12-30"},
   "team report's specific-day mode must remain unchanged");
 }finally{globalThis.document=savedDocument;globalThis.Option=savedOption;}
}

// Stateless helpers extracted from app.js: no DOM, account state, or
// network access. Anything needing translation receives uiText from the
// caller, so this module stays importable (and testable) on its own and
// never pulls in the message table.

// Keep sorting lightweight; the Excel writer is loaded only on demand,
// so app.js must not import compareEmployees from export.js (which
// carries its own identical copy for its internal sorts).
export const compareEmployees=(nameA,idA,nameB,idB,locale)=>nameA.localeCompare(nameB,locale,{numeric:true})||String(idA).localeCompare(String(idB));

// Plan/arrangement items render as a numbered list in copy text; items
// arrive either as plain strings or as {content} rows.
export const numberedItems=items=>items.map((item,i)=>(i+1)+"、"+(typeof item==="string"?item:item.content));

// Preset areas are stored data values with message-table entries; only
// they go through uiText, custom area names display as entered.
export const presetAreas = new Set(["混料","磨粉","挤出","挤出养生区","贴合下基材","贴合上基材","贴合码垛","贴合冷压","贴合养生区","开槽","包装","空压机","其它"]);
export const createAreaLabel=(uiText)=>(v)=>presetAreas.has(v)?uiText(v):v;

// Hours display trims to at most two decimals ("8", "8.5", "8.25").
export const fmtHours=(n)=>String(Math.round(Number(n)*100)/100);
export const sumHours=(list)=>fmtHours(list.reduce((n,r)=>n+Number(r.hours),0));

// Flatten a report's items, stamping each with the report-level fields
// the day/team renderers group and sort by.
export function expandReport(report) {
  return report.items.map((item) => ({
    ...item,
    work_date: report.work_date,
    effective_submitted_at: report.effective_submitted_at ?? report.submitted_at,
    user_id: report.user_id,
  }));
}

// Draft version conflicts (plan 草稿已变化 / report 草稿已变动) mean the
// card on screen is stale: refresh the list first, then surface the
// caller's refreshed-list message instead of leaving the old card to
// fail the same way on every retry. Other errors pass through.
export const isDraftConflict=(message)=>/草稿已(变化|变动)/.test(String(message??""));
export async function withDraftConflictRefresh(run,refresh,conflictMessage){
 try{return await run();}
 catch(error){
  if(!isDraftConflict(error?.message))throw error;
  await refresh().catch(()=>{});
  throw Error(conflictMessage);
 }
}

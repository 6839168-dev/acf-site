// Stateless helpers extracted from app.js: no DOM, account state, or
// network access. Business/catalog values remain exactly as stored.

// Keep sorting lightweight; the Excel writer is loaded only on demand,
// so app.js must not import compareEmployees from export.js (which
// carries its own identical copy for its internal sorts).
export const compareEmployees=(nameA,idA,nameB,idB,locale)=>nameA.localeCompare(nameB,locale,{numeric:true})||String(idA).localeCompare(String(idB));

// Plan/arrangement items render as a numbered list in copy text; items
// arrive either as plain strings or as {content} rows.
export const numberedItems=items=>items.map((item,i)=>(i+1)+"、"+(typeof item==="string"?item:item.content));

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

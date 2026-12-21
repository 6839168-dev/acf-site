import {uiText} from "./i18n.js";
// Shared guards for the administrator's recycle views.
export function createRecycleExclusive(current){
 let busy=false;
 return async function exclusive(handler){
  if(busy||!current())return;
  busy=true;
  try{return await handler();}finally{busy=false;}
 };
}
export function createRecycleCountRefresh({current,read,onError}){
 return async function refresh(hub){
  if(!current(hub))return;
  const request=(hub.countRequest||0)+1;hub.countRequest=request;
  const latest=()=>current(hub)&&request===hub.countRequest;
  try{
   const counts=await read();
   if(!latest())return;
   for(const item of hub.items)hub.nav.buttons.get(item.key).textContent=item.title+" ("+(counts?.[item.key]??"?")+")";
  }catch(error){if(latest())onError(error);}
 };
}

// Offset pagination for employee and report/plan lists. Publication lists
// retain their server cursor and lookahead contract.
export function createOffsetPageLoader({offset=0,current,read}){
 return async function loadPage(){
  if(!current())return null;
  const start=offset;
  const rows=await read(start);
  if(!current())return null;
  offset+=rows.length;
  return {rows,first:start===0};
 };
}
export function recycleDeletionText(row,dateTime){
 const name=!row.deleted_by_name||row.deleted_by_name==="已删除员工"?uiText("已删除员工"):row.deleted_by_name;
 return name+uiText(" 删除于 ")+dateTime(row.deleted_at);
}

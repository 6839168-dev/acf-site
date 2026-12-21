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

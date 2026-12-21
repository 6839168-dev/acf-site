// One state machine for personal and team plan pagination.
// Offsets count raw server rows, not deduplicated visible cards.
export function createPlanPageState(keyOf,pageSize=100){
 let sequence=0,offset=0,owner=null,scope=null,loaded=new Set();
 function reset(){sequence++;offset=0;owner=null;scope=null;loaded.clear();}
 function begin(nextOwner,nextScope,append=false){
  append=Boolean(append&&owner===nextOwner&&scope===nextScope&&offset>0);
  if(!append){offset=0;loaded.clear();}
  owner=nextOwner;scope=nextScope;
  return {sequence:++sequence,owner,offset,append};
 }
 function accept(request,currentOwner,versions){
  if(request.sequence!==sequence||request.owner!==currentOwner)return null;
  sequence++;
  offset=request.offset+versions.length;
  const rows=versions.filter(row=>{
   const key=keyOf(row);
   if(loaded.has(key))return false;
   loaded.add(key);return true;
  });
  return {rows,hasMore:versions.length>=pageSize};
 }
 return {reset,begin,accept};
}

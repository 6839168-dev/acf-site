// Shared confirmation, operation lock and current-session check.
// Callers retain their business RPCs and refresh sequence.
export function createApprovalOperation({current,confirm,commit,refresh,controls=()=>[]}){
  let busy=false,committed=false;
  const run=async (...args)=>{
    if(busy||committed||!current())return false;
    busy=true;
    const enabled=Array.from(controls()).filter(button=>!button.disabled);
    enabled.forEach(button=>button.disabled=true);
    try{
      if(!await confirm(...args)||!current())return false;
      await commit(...args);
      committed=true;
      if(current())await refresh(...args);
      return true;
    }finally{
      busy=false;
      if(!committed)enabled.forEach(button=>button.disabled=false);
    }
  };
  run.isCommitted=()=>committed;
  return run;
}

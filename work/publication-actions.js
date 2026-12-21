// A successful mutation must not be repeated when a refresh fails.
export function createPublicationAction(current){
 let busy=false,done=false;
 return async (mutate,refresh)=>{
  if(busy||done||!current())return;
  busy=true;
  try{await mutate();done=true;if(current())await refresh();}
  finally{busy=false;}
 };
}

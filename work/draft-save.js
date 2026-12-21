// Keep retry IDs scoped to business, account and report generation.
export function createDraftSaver({digest,newId,storage,confirmNew,cancelled,save}){
 const attempts=new Map();
 return async function saveDraft(kind,owner,generation,item,current){
  const key=(kind==="work"?"acf.pendingDraft.":"acf.pendingPlanDraft.")+owner+"."+generation;
  const hash=await digest(item);
  if(!current())throw cancelled();
  let attempt=attempts.get(key);
  if(!attempt){try{attempt=JSON.parse(storage().getItem(key));}catch{}}
  if(attempt&&attempt.digest!==hash&&!await confirmNew())throw cancelled();
  if(!current())throw cancelled();
  if(!attempt||attempt.digest!==hash)attempt={key,digest:hash,id:newId()};
  attempts.set(key,attempt);
  try{storage().setItem(key,JSON.stringify(attempt));}catch{}
  const result=await save(kind,attempt.id,item);
  if(attempts.get(key)===attempt){
   attempts.delete(key);
   try{storage().removeItem(key);}catch{}
  }
  return result;
 };
}

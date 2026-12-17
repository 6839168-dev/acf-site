import {createClient} from "npm:@supabase/supabase-js@2.49.4";
import {cleanAccount, headers, reply} from "../_shared/account.ts";

const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
function email(value:unknown) {
  const address=cleanAccount(value).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw Error("请输入有效邮箱");
  return address;
}
function sessionId(token:string) {
  // Read only after Auth has verified the token, never trust an unsigned claim.
  try {
    const payload=token.split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
    const claim=JSON.parse(atob(payload.padEnd(Math.ceil(payload.length/4)*4,"=")));
    return typeof claim.session_id==="string" && /^[0-9a-f-]{36}$/i.test(claim.session_id)?claim.session_id:null;
  } catch {return null;}
}
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{headers});
  if(req.method!=="POST")return reply({error:"Method not allowed"},405);
  try {
    const authorization=req.headers.get("Authorization")??"";
    const token=authorization.match(/^Bearer (.+)$/i)?.[1];
    if(!token)return reply({error:"请重新登录"},401);
    const url=Deno.env.get("SUPABASE_URL")!;
    const key=Deno.env.get("SUPABASE_ANON_KEY")!;
    const caller=createClient(url,key,options);
    const admin=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,options);
    const {data:{user},error}=await caller.auth.getUser(token);
    const sid=sessionId(token);
    if(error||!user||!sid)return reply({error:"请重新登录"},401);
    const valid=await admin.rpc("acf_owner_session_valid",{owner_id:user.id,session_id:sid});
    if(valid.error||valid.data!==true)return reply({error:"没有权限或登录已失效"},403);
    const b=await req.json();
    const oldEmail=email(b.oldEmail),newEmail=email(b.newEmail);
    if(oldEmail!==user.email?.toLowerCase())return reply({error:"原邮箱或密码错误"},400);
    if(newEmail!==email(b.confirmEmail)||newEmail===oldEmail)return reply({error:"请检查新邮箱及确认邮箱"},400);
    if(typeof b.oldPassword!=="string"||!b.oldPassword||typeof b.newPassword!=="string"||b.newPassword.length<6||b.newPassword!==b.confirmPassword||b.newPassword===b.oldPassword)
      return reply({error:"请检查原密码及两次新密码，新密码至少6位且不同于原密码"},400);
    const verifier=createClient(url,key,options);
    const verified=await verifier.auth.signInWithPassword({email:oldEmail,password:b.oldPassword});
    if(verified.error||verified.data.user?.id!==user.id||!verified.data.session)return reply({error:"原邮箱或密码错误"},401);
    // Serialize requests across Edge Function instances. Keep the lock if the
    // Auth write outcome is uncertain; maintenance must reconcile it first.
    const requestId=crypto.randomUUID();
    let claimed=false,writeStarted=false,writeResolved=false;
    try {
      const lock=await admin.rpc("acf_claim_owner_email_change",{p_owner:user.id,p_session:sid,p_request:requestId});
      if(lock.error)return reply({error:"暂时无法更换邮箱，请联系管理员"},503);
      if(lock.data!==true)return reply({error:"正在更换邮箱或登录已失效，请重新登录后检查"},409);
      claimed=true;
      const again=await admin.rpc("acf_owner_session_valid",{owner_id:user.id,session_id:sid});
      if(again.error||again.data!==true)return reply({error:"没有权限或登录已失效"},403);
      const current=await admin.auth.admin.getUserById(user.id);
      if(current.error||current.data.user?.email?.toLowerCase()!==oldEmail)return reply({error:"账号已变化，请重新登录"},409);
      const available=await admin.rpc("acf_owner_email_available",{p_owner:user.id,p_session:sid,p_email:newEmail});
      if(available.error)return reply({error:"暂时无法更换邮箱，请联系管理员"},503);
      if(available.data!==true)return reply({error:"更换失败，请检查邮箱是否已使用或密码是否符合要求"},400);
      writeStarted=true;
      const changed=await admin.auth.admin.updateUserById(user.id,{email:newEmail,password:b.newPassword,email_confirm:true,app_metadata:{acf_auth_address:newEmail,acf_account:newEmail,acf_account_actor:user.id}});
      if(changed.error){
        const status=changed.error.status;
        // A confirmed 4xx rejection is safe to retry, but a timeout, conflict
        // with unknown outcome, or 5xx requires maintenance reconciliation.
        writeResolved=typeof status==="number" && [400,401,403,404,422,429].includes(status);
        return reply({error:writeResolved?"更换失败，请检查邮箱是否已使用或密码是否符合要求":"更换结果暂不明确，请重新登录检查或联系维护人员"},writeResolved?400:503);
      }
      writeResolved=changed.data.user?.id===user.id && changed.data.user?.email?.toLowerCase()===newEmail;
      if(!writeResolved)return reply({error:"更换结果暂不明确，请联系维护人员"},503);
      return reply({ok:true});
    } catch {
      console.error("owner-email: unexpected exception",writeStarted?"auth-write":"pre-write");
      return reply({error:writeStarted?"更换结果暂不明确，请联系维护人员":"操作失败，请检查输入或重新登录"},writeStarted?503:400);
    } finally {
      if(claimed && (!writeStarted || writeResolved)) {
        // PostgREST builders are PromiseLike, not native Promises with .catch().
        // Cleanup must never replace the already determined credential outcome.
        try {
          const released=await admin.rpc("acf_release_owner_email_change",{p_owner:user.id,p_request:requestId});
          if(released.error)console.error("owner-email: lock release failed");
        } catch {
          console.error("owner-email: lock release exception");
        }
      }
      try { await verifier.auth.signOut({scope:"local"}); } catch { console.error("owner-email: verifier cleanup failed"); }
    }
  } catch {
    return reply({error:"操作失败，请检查输入或重新登录"},400);
  }
});

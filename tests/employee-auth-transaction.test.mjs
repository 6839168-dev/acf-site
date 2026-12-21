import assert from "node:assert/strict";
const origin="http://127.0.0.1:54321";
const anon=process.env.ACF_TEST_ANON_KEY, service=process.env.ACF_TEST_SERVICE_KEY;
const owner=process.env.ACF_TEST_OWNER_ID;
let reportGeneration;
async function request(path,method,body,key,token=key){
 const headers={apikey:key,Authorization:"Bearer "+token,"Content-Type":"application/json"};
 if(reportGeneration&&path.startsWith("/rest/"))headers["x-report-generation"]=reportGeneration;
 const response=await fetch(origin+path,{method,headers,body:JSON.stringify(body)});
 if(!response.ok){
  // Only log the local REST error code/message, never Auth responses or credentials.
  const details=path.startsWith("/rest/")?await response.json().catch(()=>({})):{};
  const error=new Error(method+" "+path+" failed ("+response.status+")"+(details.code?" "+details.code:"")+(details.message?" "+details.message:""));
  error.status=response.status;
  throw error;
 }
 return response.status===204 ? null : response.json();
}
const initial="Test-Transaction-2026!",next="Changed-Transaction-2026!";
const account="credential-check-"+crypto.randomUUID();
import {createHash} from "node:crypto";
const address=name=>createHash("sha256").update(name).digest("hex")+"@login.acf.invalid";
const email=address(account);
const user=await request("/auth/v1/admin/users","POST",{email,password:initial,email_confirm:true,
 app_metadata:{acf_account:account,acf_auth_address:email,acf_provision:{actor:owner,name:account}}},service);
const login=(email,password)=>request("/auth/v1/token?grant_type=password","POST",{email,password},anon);
const admin=await login("acf-owner-integration@example.invalid","AcfLocalTest-Old-2026!");
const ticket=operation=>request("/rest/v1/rpc/prepare_employee_auth_change","POST",{employee:user.id,operation},anon,admin.access_token);
const update=body=>request("/auth/v1/admin/users/"+user.id,"PUT",body,service);
let session=await login(email,initial);
await update({password:next,app_metadata:{acf_change_id:await ticket("reset_password")}});
const refresh=t=>request("/auth/v1/token?grant_type=refresh_token","POST",{refresh_token:t},anon);
await assert.rejects(refresh(session.refresh_token));
session=await login(email,next);
const renamed=account+"-new",newEmail=address(renamed);
await update({email:newEmail,email_confirm:true,app_metadata:{acf_change_id:await ticket("rename_account"),acf_account:renamed,acf_account_actor:owner,acf_auth_address:newEmail}});
await assert.rejects(refresh(session.refresh_token));
assert.equal((await login(newEmail,next)).user.id,user.id);
console.log("Real local Auth credential transaction passed for password and login rename");

const rpc=(name,body,token=admin.access_token)=>request("/rest/v1/rpc/"+name,"POST",body,anon,token);
const profile=async()=> (await request("/rest/v1/profiles?id=eq."+user.id+"&select=id,active,retired_at","GET",undefined,anon,admin.access_token))[0];
const beforeRetire=await login(newEmail,next);
await rpc("retire_employee_account",{employee:user.id,confirmation:"删除账号"});
assert.equal((await profile()).active,false);
assert.ok((await profile()).retired_at);
await assert.rejects(login(newEmail,next));
await assert.rejects(refresh(beforeRetire.refresh_token));
const recycled=(await rpc("employee_recycle_entries",{})).find(row=>row.employee_id===user.id);
assert.equal(recycled.can_restore,true);
assert.equal(recycled.login_account,renamed);
await assert.rejects(rpc("restore_recycled_employee",{employee:user.id},beforeRetire.access_token));
await rpc("restore_recycled_employee",{employee:user.id});
assert.equal((await profile()).active,false);
assert.equal((await profile()).retired_at,null);
assert.equal((await rpc("employee_recycle_entries",{})).some(row=>row.employee_id===user.id),false);
await rpc("set_managed_employee_status",{employee:user.id,expected:false,enabled:true});
const staleCapabilities=await rpc("my_report_capabilities",{},beforeRetire.access_token).catch(error=>{
 if(error.status===401||error.status===403)return [];
 throw error;
});
assert.deepEqual(staleCapabilities,[]);
const restored=await login(newEmail,next);
assert.equal(restored.user.id,user.id);
assert.ok((await rpc("my_report_capabilities",{},restored.access_token)).includes("can_write"));
await assert.rejects(rpc("restore_recycled_employee",{employee:user.id},restored.access_token));
await rpc("retire_employee_account",{employee:user.id,confirmation:"删除账号"});
const preview=await rpc("employee_removal_preview",{employee:user.id});
const purgeArgs={employee:user.id,expected:preview,confirmation:"永久删除"};
// The browser supplies this generation header for destructive report writes.
// Missing generation must reject the entire transaction, even when drafts are empty.
await assert.rejects(rpc("permanently_remove_employee",purgeArgs),/报表系统已重置或页面版本已更新/);
assert.ok((await profile()).retired_at);
reportGeneration=await rpc("report_generation",{});
assert.match(reportGeneration,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
await rpc("permanently_remove_employee",purgeArgs);
assert.equal(await profile(),undefined);
await assert.rejects(login(newEmail,next));
await assert.rejects(rpc("restore_recycled_employee",{employee:user.id}));
console.log("Real local Auth recoverable retirement, inactive restore, stale-session rejection and permanent purge passed");

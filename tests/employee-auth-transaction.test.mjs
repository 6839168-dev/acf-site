import assert from "node:assert/strict";
const origin="http://127.0.0.1:54321";
const anon=process.env.ACF_TEST_ANON_KEY, service=process.env.ACF_TEST_SERVICE_KEY;
const owner=process.env.ACF_TEST_OWNER_ID;
async function request(path,method,body,key,token=key){
 const response=await fetch(origin+path,{method,headers:{apikey:key,Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body)});
 if(!response.ok)throw Error(method+" "+path+" failed ("+response.status+")");
 return response.json();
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

// Real local Auth + Edge Function integration, never use a hosted project.
import assert from "node:assert/strict";
const base="http://127.0.0.1:54321";
const anon=process.env.ACF_TEST_ANON_KEY,service=process.env.ACF_TEST_SERVICE_KEY;
assert.ok(anon&&service,"Missing local-only test keys");
const uid=process.env.ACF_TEST_OWNER_ID;
assert.ok(uid,"Missing isolated owner UUID");
const oldEmail="acf-owner-integration@example.invalid",newEmail="acf-owner-changed@example.invalid";
const oldPassword="AcfLocalTest-Old-2026!",newPassword="AcfLocalTest-New-2026!";
async function request(path,key,token,body,method="POST"){
 const r=await fetch(base+path,{method,headers:{apikey:key,Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const data=await r.json().catch(()=>null);
 return {status:r.status,ok:r.ok,data};
}
const login=(email,password)=>request("/auth/v1/token?grant_type=password",anon,anon,{email,password});
const change=(token,body)=>request("/functions/v1/change-owner-email",anon,token,body);
const profile=token=>request("/rest/v1/profiles?select=*&id=eq."+uid,anon,token,undefined,"GET");
const body={oldEmail,oldPassword,newEmail,confirmEmail:newEmail,newPassword,confirmPassword:newPassword};
const initial=await login(oldEmail,oldPassword);
assert.ok(initial.ok,"Initial owner login failed: "+initial.status);
const token=initial.data.access_token;
assert.equal(initial.data.user.id,uid);
const jwtHeader=JSON.parse(Buffer.from(token.split(".")[0],"base64url").toString("utf8"));
console.log("Local Auth JWT algorithm:",jwtHeader.alg);
const identity=await request("/auth/v1/user",anon,token,undefined,"GET");
assert.ok(identity.ok&&identity.data?.id===uid,"Valid token rejected by Auth: "+identity.status);
const before=await profile(token);
assert.equal(before.data?.length,1,"Owner profile missing");
const unauthorized=await change("invalid-test-token",body);
assert.equal(unauthorized.status,401,"Invalid token must be rejected");
// The public contract is HTTP 401; gateway error text varies by runtime.
// Valid-token tests below must still reach the application and match its errors.
assert.notEqual(unauthorized.data?.ok,true,"Invalid token must never report success");
console.log("Malformed token rejected with HTTP 401");
console.log("Checking wrong password with a valid owner JWT");
const wrong=await change(token,{...body,oldPassword:"Incorrect-Password!"});
assert.equal(wrong.status,401,"Incorrect password must be rejected");
assert.equal(wrong.data?.error,"原邮箱或密码错误","Wrong password test did not reach credential validation: "+JSON.stringify(wrong.data));
const mismatch=await change(token,{...body,confirmEmail:"mismatch@example.invalid"});
assert.equal(mismatch.status,400,"Mismatched email must be rejected");
assert.equal(mismatch.data?.error,"请检查新邮箱及确认邮箱","Mismatched email test did not reach validation: "+JSON.stringify(mismatch.data));
assert.ok(!(await login(newEmail,newPassword)).ok,"New account unexpectedly exists");
assert.ok((await login(oldEmail,oldPassword)).ok,"Failed change damaged original login");
// Create managed accounts using the same server-controlled metadata as production.
import {createHash} from "node:crypto";
const employeePassword="AcfLocalTest-Employee-2026!";
const occupiedEmail="acf-occupied@example.invalid";
async function createEmployee(account,name){
 const address=createHash("sha256").update(account.toLowerCase()).digest("hex")+"@login.acf.invalid";
 const created=await request("/auth/v1/admin/users",service,service,{
  email:address,password:employeePassword,email_confirm:true,
  app_metadata:{acf_account:account,acf_auth_address:address,acf_provision:{actor:uid,name}}
 });
 assert.ok(created.ok,"Managed fixture creation failed: "+created.status+" "+JSON.stringify(created.data));
 const signed=await login(address,employeePassword);
 assert.ok(signed.ok,"Managed fixture login failed: "+signed.status);
 return signed.data;
}
const employee=await createEmployee(occupiedEmail,"Integration employee");
const employeeDenied=await change(employee.access_token,body);
assert.equal(employeeDenied.status,403,"Employee must not change owner credentials");
assert.equal(employeeDenied.data?.error,"没有权限或登录已失效","Employee denial must come from owner authorization");
// Elevate the isolated fixture through the database maintenance connection,
// preserving the same authorization rules used by the deployed application.
import {execFileSync} from "node:child_process";
const leader=await createEmployee("acf-integration-leader","Integration leader");
assert.match(leader.user.id,/^[0-9a-f-]{36}$/i);
execFileSync("psql",["postgresql://postgres:postgres@127.0.0.1:54322/postgres","-X","-v","ON_ERROR_STOP=1","-c","update public.profiles set is_leader=true where id='"+leader.user.id+"'::uuid"],{stdio:"pipe"});
const leaderProfile=await request("/rest/v1/profiles?select=is_leader,is_admin,active&id=eq."+leader.user.id,anon,leader.access_token,undefined,"GET");
assert.ok(leaderProfile.ok&&leaderProfile.data?.[0]?.is_leader===true&&leaderProfile.data?.[0]?.is_admin===false&&leaderProfile.data?.[0]?.active===true,"Leader fixture does not have the intended role");
const leaderDenied=await change(leader.access_token,body);
assert.equal(leaderDenied.status,403,"Leader must not change owner credentials");
assert.equal(leaderDenied.data?.error,"没有权限或登录已失效","Leader denial must come from owner authorization");
const ownerStatus=tok=>request("/rest/v1/rpc/is_system_owner",anon,tok,{});
const ownerBefore=await ownerStatus(token);
assert.ok(ownerBefore.ok&&ownerBefore.data===true,"Owner authority missing before change");
const secondDevice=await login(oldEmail,oldPassword);
assert.ok(secondDevice.ok,"Second owner device login failed");
const occupied=await change(token,{...body,newEmail:occupiedEmail,confirmEmail:occupiedEmail});
assert.equal(occupied.status,400,"Occupied employee login must be rejected without an ambiguous outcome");
assert.ok((await login(oldEmail,oldPassword)).ok,"Occupied email failure damaged original login");
assert.ok((await profile(secondDevice.data.access_token)).data?.length===1,"Failed change revoked another owner device");
// Generate a real recovery token in the disposable Auth service, without
// sending any mail or logging the token. It must not survive the change.
const recovery=await request("/auth/v1/admin/generate_link",service,service,{type:"recovery",email:oldEmail});
assert.ok(recovery.ok,"Local recovery fixture creation failed: "+recovery.status);
const oldRecoveryHash=recovery.data?.hashed_token??recovery.data?.properties?.hashed_token;
assert.ok(typeof oldRecoveryHash==="string"&&oldRecoveryHash.length>0,"Missing recovery token fixture");
console.log("Checking successful credential change");
const changed=await change(token,body);
assert.ok(changed.ok&&changed.data?.ok===true,"Email change failed: "+changed.status+" "+JSON.stringify(changed.data));
assert.ok(!(await login(oldEmail,oldPassword)).ok,"Old credentials still valid");
assert.ok(!(await login(newEmail,oldPassword)).ok,"Old password still valid");
assert.ok(!(await change(token,body)).ok,"Revoked token can change email");
const stale=await profile(token);
assert.ok(!stale.ok||stale.data?.length===0,"Revoked token can read profile");
const secondStale=await profile(secondDevice.data.access_token);
assert.ok(!secondStale.ok||secondStale.data?.length===0,"Second device retained owner access");
const refreshed=await request("/auth/v1/token?grant_type=refresh_token",anon,anon,{refresh_token:secondDevice.data.refresh_token});
assert.ok(!refreshed.ok,"Old device refresh token survived email change");
const employeeStillValid=await request("/auth/v1/user",anon,employee.access_token,undefined,"GET");
assert.ok(employeeStillValid.ok&&employeeStillValid.data?.id===employee.user.id,"Unrelated employee session was affected");
const oldRecovery=await request("/auth/v1/verify",anon,anon,{type:"recovery",token_hash:oldRecoveryHash});
assert.ok([400,401,403,422].includes(oldRecovery.status),"Old recovery token was not definitively rejected: "+oldRecovery.status);
assert.ok(!oldRecovery.data?.access_token,"Old recovery token created a session");
const fresh=await login(newEmail,newPassword);
assert.ok(fresh.ok,"New login failed");
assert.equal(fresh.data.user.id,uid,"Owner UUID changed");
const ownerAfter=await ownerStatus(fresh.data.access_token);
assert.ok(ownerAfter.ok&&ownerAfter.data===true,"Owner authority lost after change");
const staleOwner=await ownerStatus(token);
assert.ok(!staleOwner.ok||staleOwner.data===false,"Revoked JWT retains owner authority");
const leaderAfter=await request("/rest/v1/profiles?select=is_leader,is_admin,active&id=eq."+leader.user.id,anon,leader.access_token,undefined,"GET");
assert.deepEqual(leaderAfter.data,leaderProfile.data,"Leader role or session affected by owner change");
const after=await profile(fresh.data.access_token);
assert.deepEqual(after.data,before.data,"Owner profile changed");
console.log("Local owner email Auth and Edge Function integration passed");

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
  const details=(path.startsWith("/rest/")||path==="/functions/v1/manage-employees")?await response.json().catch(()=>({})):{};
  const error=new Error(method+" "+path+" failed ("+response.status+")"+(details.code?" "+details.code:"")+(details.message?" "+details.message:details.error?" "+details.error:""));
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
let renamed=account+"-new",newEmail=address(renamed);
await update({email:newEmail,email_confirm:true,app_metadata:{acf_change_id:await ticket("rename_account"),acf_account:renamed,acf_account_actor:owner,acf_auth_address:newEmail}});
await assert.rejects(refresh(session.refresh_token));
assert.equal((await login(newEmail,next)).user.id,user.id);
console.log("Real local Auth credential transaction passed for password and login rename");

const rpc=(name,body,token=admin.access_token)=>request("/rest/v1/rpc/"+name,"POST",body,anon,token);
const profile=async()=> (await request("/rest/v1/profiles?id=eq."+user.id+"&select=id,active,retired_at","GET",undefined,anon,admin.access_token))[0];
// New two-level deletion policy: no automatic business deletion for publishers,
// employee retirement is an explicit leader-only permission.
const leaderAccount="delete-leader-"+crypto.randomUUID(), leaderEmail=address(leaderAccount);
const leaderUser=await request("/auth/v1/admin/users","POST",{email:leaderEmail,password:initial,email_confirm:true,
 app_metadata:{acf_account:leaderAccount,acf_auth_address:leaderEmail,acf_provision:{actor:owner,name:leaderAccount}}},service);
await rpc("save_employee_permissions",{employee_id:leaderUser.id,employee_active:true,employee_leader:true,grant_groups:[]});
const leader=await login(leaderEmail,initial);
// Exercise the actual shared employee editor Edge Function and the
// Auth transaction. Name-only edits retain sessions; a combined edit
// keeps the same user UUID and password.
const editProfile=(body,token=admin.access_token)=>request("/functions/v1/manage-employees","POST",{action:"edit_profile",id:user.id,...body},anon,token);
const getIdentity=async()=>(await rpc("employee_admin_targets",{})).find(row=>row.employee_id===user.id);
let actual=await getIdentity();
assert.equal(actual.display_name,account);
const nameOnly=account+"-display";
const retained=await login(newEmail,next);
await editProfile({expected_name:account,expected_account:renamed,name:nameOnly,account:null},leader.access_token);
assert.equal((await getIdentity()).display_name,nameOnly);
await refresh(retained.refresh_token);
await assert.rejects(editProfile({expected_name:nameOnly,expected_account:renamed,name:leaderAccount,account:renamed+"-duplicate-name"}),/姓名已被使用/);
assert.equal((await getIdentity()).login_account,renamed);
assert.equal((await getIdentity()).display_name,nameOnly);
await assert.rejects(editProfile({expected_name:nameOnly,expected_account:renamed,name:nameOnly+"-duplicate-account",account:leaderAccount}),/登录账号已被使用/);
assert.equal((await getIdentity()).display_name,nameOnly);
await assert.rejects(editProfile({expected_name:nameOnly,expected_account:renamed,name:nameOnly+"-unauthorized",account:null},(await login(newEmail,next)).access_token));
const proposedAccount=renamed+"-combined",proposedName=nameOnly+"-combined";
const combinedArgs={employee:user.id,expected_name:nameOnly,expected_account:renamed,new_name:proposedName,new_account:proposedAccount};
const pendingEdit=await rpc("prepare_employee_profile_edit",combinedArgs,leader.access_token);
// Cause a duplicate after ticket creation, not just at preflight.
await rpc("rename_managed_employee",{employee:leaderUser.id,new_name:proposedName});
await assert.rejects(update({email:address(proposedAccount),email_confirm:true,
 app_metadata:{acf_change_id:pendingEdit,acf_account:proposedAccount,acf_account_actor:leaderUser.id,acf_auth_address:address(proposedAccount)}}));
assert.equal((await login(newEmail,next)).user.id,user.id);
assert.equal((await getIdentity()).display_name,nameOnly);
assert.equal((await getIdentity()).login_account,renamed);
await assert.rejects(login(address(proposedAccount),next));
await rpc("rename_managed_employee",{employee:leaderUser.id,new_name:leaderAccount});
const priorCombined=await login(newEmail,next);
await editProfile({expected_name:nameOnly,expected_account:renamed,name:proposedName,account:proposedAccount},leader.access_token);
assert.equal((await getIdentity()).display_name,proposedName);
assert.equal((await getIdentity()).login_account,proposedAccount);
await assert.rejects(refresh(priorCombined.refresh_token));
await assert.rejects(login(newEmail,next));
renamed=proposedAccount;newEmail=address(renamed);
assert.equal((await login(newEmail,next)).user.id,user.id);
await assert.rejects(editProfile({expected_name:nameOnly,expected_account:renamed,name:nameOnly,account:null},leader.access_token));
assert.equal((await getIdentity()).display_name,proposedName);
console.log("Real employee details editor: name-only, combined, stale, duplicate and atomic rollback passed");
await assert.rejects(rpc("set_operation_grant_group",{recipient:user.id,grant_group:"employee_delete",enabled:true}));
await assert.rejects(rpc("set_operation_grant",{recipient:user.id,capability:"can_retire_accounts",enabled:true}));
assert.ok(!(await rpc("my_report_capabilities",{},leader.access_token)).includes("can_retire_accounts"));
await rpc("set_operation_grant_group",{recipient:user.id,grant_group:"report_delete_restore",enabled:true});
const business=await login(newEmail,next);
reportGeneration=await rpc("report_generation",{});
const futureDate=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
for(const [kind,payload] of [
 ["notice",{title:"QA delete permissions",items:[{content:"QA notice"}]}],
 ["arrangement",{period_start:futureDate,period_end:futureDate,items:[{content:"QA arrangement"}]}]
]){
 const draft=await rpc("save_publication_draft",{kind,payload,recipients:[user.id],request_id:crypto.randomUUID()},leader.access_token);
 const d=(await rpc("my_publication_drafts",{kind},leader.access_token)).find(row=>row.id===draft);
 assert.ok(d);
 const pub=await rpc("publish_publication_draft",{draft_id:draft,expected_token:d.change_token},leader.access_token);
 const row=(await rpc("managed_publications",{kind},business.access_token)).find(row=>row.id===pub);
 assert.ok(row,"Business delete grant can list published content");
 assert.deepEqual(row.recipients,[],"Delete-only role must not read recipient lists");
 await assert.rejects(rpc("revoke_publication",{publication_id:pub,expected_token:row.change_token},leader.access_token));
 await assert.rejects(rpc("update_publication",{publication_id:pub,expected_token:row.change_token,payload,recipients:[user.id]},business.access_token));
 await rpc("revoke_publication",{publication_id:pub,expected_token:row.change_token},business.access_token);
 assert.equal((await rpc("managed_publications",{kind},business.access_token)).some(r=>r.id===pub),false);
}
reportGeneration=undefined;
const beforeRetire=await login(newEmail,next);
await assert.rejects(rpc("retire_employee_account",{employee:user.id,confirmation:"删除账号"}));
await assert.rejects(rpc("permanently_remove_employee",{employee:user.id,expected:{},confirmation:"永久删除"}),/员工不在回收站/);
const pendingReset=await ticket("reset_password");
await rpc("set_managed_employee_status",{employee:user.id,expected:true,enabled:false});
const disabledIdentity=await getIdentity();
assert.equal(disabledIdentity.login_account,renamed);
assert.equal(disabledIdentity.display_name,proposedName);
assert.equal(disabledIdentity.rename_account,false);
assert.equal(disabledIdentity.rename_name,false);
assert.equal(disabledIdentity.reset_password,false);
const leaderDisabled=(await rpc("employee_admin_targets",{},leader.access_token)).find(row=>row.employee_id===user.id);
assert.deepEqual(leaderDisabled,disabledIdentity);
await assert.rejects(ticket("reset_password"));
await assert.rejects(update({password:initial,app_metadata:{acf_change_id:pendingReset}}));
await assert.rejects(editProfile({expected_name:proposedName,expected_account:renamed,name:nameOnly,account:null}));
await assert.rejects(editProfile({expected_name:proposedName,expected_account:renamed,name:null,account:renamed+"-disabled"},leader.access_token));
await assert.rejects(rpc("rename_managed_employee",{employee:user.id,new_name:nameOnly}));
await assert.rejects(rpc("save_employee_permissions",{employee_id:user.id,employee_active:true,employee_leader:true,grant_groups:[]}));
for(const enabled of [true,false]){
 await assert.rejects(rpc("set_operation_grant_group",{recipient:user.id,grant_group:"report_delete_restore",enabled}));
 await assert.rejects(rpc("set_operation_grant",{recipient:user.id,capability:"can_manage_reports",enabled}));
}
await assert.rejects(request("/rest/v1/profiles?id=eq."+user.id,"PATCH",{display_name:nameOnly},anon,admin.access_token));
await rpc("set_managed_employee_status",{employee:leaderUser.id,expected:true,enabled:false});
await assert.rejects(rpc("set_managed_employee_status",{employee:leaderUser.id,expected:false,enabled:true},leader.access_token));
await rpc("set_managed_employee_status",{employee:leaderUser.id,expected:false,enabled:true});
// Disabling a leader revoked its session; obtain a fresh one for later checks.
leader.access_token=(await login(leaderEmail,initial)).access_token;
await rpc("set_managed_employee_status",{employee:user.id,expected:false,enabled:true},leader.access_token);
const reenabled=await login(newEmail,next);
assert.ok((await rpc("my_report_capabilities",{},reenabled.access_token)).includes("can_manage_reports"));
await assert.rejects(update({password:initial,app_metadata:{acf_change_id:pendingReset}}));
await rpc("set_managed_employee_status",{employee:user.id,expected:true,enabled:false},leader.access_token);
console.log("Inactive employee identity, grant, stale ticket and admin-only leader enable guards passed");

await assert.rejects(rpc("retire_employee_account",{employee:user.id,confirmation:"删除账号"},leader.access_token));
await rpc("set_operation_grant_group",{recipient:leaderUser.id,grant_group:"employee_delete",enabled:true});
assert.ok((await rpc("retirable_accounts",{},leader.access_token)).some(row=>row.employee_id===user.id));
await rpc("retire_employee_account",{employee:user.id,confirmation:"删除账号"},leader.access_token);
await assert.rejects(rpc("restore_recycled_employee",{employee:user.id},leader.access_token));
assert.equal((await profile()).active,false);
assert.ok((await profile()).retired_at);
await assert.rejects(login(newEmail,next));
await assert.rejects(refresh(beforeRetire.refresh_token));
const recycled=(await rpc("employee_recycle_entries",{})).find(row=>row.employee_id===user.id);
assert.equal(recycled.can_restore,true);
assert.equal(recycled.login_account,renamed);
await assert.rejects(rpc("restore_recycled_employee",{employee:user.id},beforeRetire.access_token));
await rpc("restore_recycled_employee",{employee:user.id});
await rpc("save_employee_permissions",{employee_id:leaderUser.id,employee_active:true,employee_leader:false,grant_groups:[]});
assert.ok(!(await rpc("my_report_capabilities",{},leader.access_token)).includes("can_retire_accounts"));
await rpc("save_employee_permissions",{employee_id:leaderUser.id,employee_active:true,employee_leader:true,grant_groups:[]});
assert.ok(!(await rpc("my_report_capabilities",{},leader.access_token)).includes("can_retire_accounts"));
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
assert.equal((await getIdentity()).rename_account,true);

assert.equal(restored.user.id,user.id);
assert.ok((await rpc("my_report_capabilities",{},restored.access_token)).includes("can_write"));
await assert.rejects(rpc("restore_recycled_employee",{employee:user.id},restored.access_token));
await rpc("set_managed_employee_status",{employee:user.id,expected:true,enabled:false});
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

// Real local Auth + Edge Function integration, never use a hosted project.
import assert from "node:assert/strict";
const base="http://127.0.0.1:54321";
const anon=process.env.ACF_TEST_ANON_KEY,service=process.env.ACF_TEST_SERVICE_KEY;
assert.ok(anon&&service,"Missing local-only test keys");
const uid=process.env.ACF_TEST_OWNER_ID;
assert.ok(uid,"Missing isolated owner UUID");
const oldEmail="acf-owner-integration@example.invalid",newEmail="acf-owner-changed@example.invalid";
const oldPassword="AcfLocalTest-Old-2026!",newPassword="AcfLocalTest-New-2026!";
async function request(path,key,token,body,method="POST",extraHeaders={}){
 const r=await fetch(base+path,{method,headers:{apikey:key,Authorization:"Bearer "+token,"Content-Type":"application/json",...extraHeaders},...(body===undefined?{}:{body:JSON.stringify(body)})});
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
// Verify the actual REST contract on the fresh local database. The catalog
// audit separately checks all five service-only helpers and every app grant.
// Successful service-role access proves the function exists; an arbitrary
// 404 or a database connection failure is not an authorization success.
const display=await request("/rest/v1/rpc/system_display_config",anon,anon,{});
assert.ok(display.ok&&display.data&&typeof display.data==="object","Anonymous display configuration failed: "+display.status);
assert.deepEqual(Object.keys(display.data).sort(),[
 "default_language","system_name_en","system_name_es","system_name_zh",
 "unit_name_en","unit_name_es","unit_name_zh"
],"Public display configuration exposes unexpected fields");
const ownerLookup="/rest/v1/rpc/acf_owner_auth_address";
const lookupBody={login_name:oldEmail};
const allowedLookup=await request(ownerLookup,service,service,lookupBody);
assert.ok(allowedLookup.ok&&allowedLookup.data===oldEmail,"Service-only owner lookup failed: "+allowedLookup.status);
const deniedService=await request("/rest/v1/rpc/system_display_config",service,service,{});
assert.equal(deniedService.status,403,"Service role must not inherit arbitrary app RPC grants");
assert.equal(deniedService.data?.code,"42501","Service-role RPC must reject with insufficient privilege");
async function assertOwnerLookupDenied(actor,expectedStatus){
 const denied=await request(ownerLookup,anon,actor,lookupBody);
 assert.equal(denied.status,expectedStatus,"Owner lookup must reject this database role");
 assert.equal(denied.data?.code,"42501","Owner lookup must fail due to insufficient privilege");
}
await assertOwnerLookupDenied(anon,401);
await assertOwnerLookupDenied(token,403);
console.log("Public display configuration and protected RPC access verified through local REST");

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
await assertOwnerLookupDenied(employee.access_token,403);
const employeeDenied=await change(employee.access_token,body);
assert.equal(employeeDenied.status,403,"Employee must not change owner credentials");
assert.equal(employeeDenied.data?.error,"没有权限或登录已失效","Employee denial must come from owner authorization");
// Elevate the isolated fixture through the database maintenance connection,
// preserving the same authorization rules used by the deployed application.
import {execFileSync} from "node:child_process";
const leader=await createEmployee("acf-integration-leader","Integration leader");
await assertOwnerLookupDenied(leader.access_token,403);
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
// Seed real business records through the existing application RPCs in the
// disposable database, using the verified owner session and generation.
assert.match(uid,/^[0-9a-f-]{36}$/i);
const session=JSON.parse(Buffer.from(token.split(".")[1],"base64url").toString()).session_id;
assert.match(session,/^[0-9a-f-]{36}$/i);
function sql(query){
 return execFileSync("psql",["postgresql://postgres:postgres@127.0.0.1:54322/postgres","-X","-qAt","-v","ON_ERROR_STOP=1","-c",query],{encoding:"utf8"}).trim();
}
sql(`begin;
select set_config('request.jwt.claim.sub','${uid}',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','${uid}','session_id','${session}','role','authenticated')::text,true);
select set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
do $fixture$
declare d date:=acf_private.factory_today(); draft uuid; t uuid; req uuid;
item jsonb:=jsonb_build_object('work_date',acf_private.factory_today(),'shift','日班','job','owner integration report','hours',1.5,'status','完成','note','preserve note','area','','line','');
begin
 draft:=public.save_new_work_draft(gen_random_uuid(),item);
 select change_token into strict t from public.work_drafts where id=draft;
 perform public.submit_work_reports(array[t]);
 perform public.save_new_work_draft(gen_random_uuid(),item||'{"job":"owner unsent draft"}'::jsonb);
 draft:=public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',d+1,'period_end',d+2,'content','owner submitted plan'));
 select change_token into strict t from public.plan_drafts where id=draft;
 perform public.submit_plan_drafts(array[t]);
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',d+3,'period_end',d+4,'content','owner unsent plan'));
 req:=public.request_plan_change(d+1,d+2,1,'[{"content":"owner revised plan"}]'::jsonb,'integration review');
 perform public.decide_plan_request(req,'approved');
end $fixture$;
commit;`);
function businessSnapshot(){
 return JSON.parse(sql(`select jsonb_build_object(
 'work_drafts',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]') from public.work_drafts t where user_id='${uid}'),
 'report_versions',(select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]') from public.report_versions t where user_id='${uid}'),
 'plan_drafts',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]') from public.plan_drafts t where user_id='${uid}'),
 'plan_versions',(select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]') from public.plan_versions t where user_id='${uid}'),
 'plan_requests',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]') from public.plan_requests t where user_id='${uid}'),
 'save_receipts',(select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]') from acf_private.draft_save_receipts t where employee='${uid}')
 );`));
}
// Exercise actual report request rows too, rather than an empty request section.
sql(`begin;
select set_config('request.jwt.claim.sub','${uid}',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','${uid}','session_id','${session}','role','authenticated')::text,true);
select set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
do $report_fixture$
declare d date:=acf_private.factory_today(); previous jsonb; next_items jsonb;
begin
 select items into strict previous from public.report_versions where user_id='${uid}' and work_date=d and revision=1;
 next_items:=jsonb_set(previous,'{0,job}',to_jsonb('owner report revision'::text));
 perform public.request_report_change(d,1,next_items,null,'{}'::uuid[]);
end $report_fixture$;
commit;`);
const businessBefore=businessSnapshot();
const exportConfig=tok=>request("/rest/v1/rpc/export_configuration_backup",anon,tok,{});
const configurationBefore=await exportConfig(token);
assert.ok(configurationBefore.ok,"Owner configuration backup failed: "+configurationBefore.status);
const configKeys=["submission_deadline_days","factory_timezone","areas","inactive_areas","area_translations","lines","inactive_lines","line_translations","quick_words","inactive_quick_words","quick_word_translations","report_page_days","system_name_zh","system_name_en","system_name_es","unit_name_zh","unit_name_en","unit_name_es","print_title_zh","print_title_en","print_title_es","plan_print_title_zh","plan_print_title_en","plan_print_title_es","default_language"];
assert.equal(configurationBefore.data.format,"openaa-configuration-backup-v1");
assert.deepEqual(Object.keys(configurationBefore.data.data).sort(),configKeys.sort());
assert.match(configurationBefore.data.checksum,/^[0-9a-f]{64}$/);
const configExpected=JSON.parse(sql("select to_jsonb(s) from public.system_settings s where id=1"));
for(const key of configKeys)assert.deepEqual(configurationBefore.data.data[key],configExpected[key],"Configuration mismatch: "+key);
for(const actor of [employee.access_token,leader.access_token])assert.equal((await exportConfig(actor)).status,403,"Non-owner configuration export allowed");

const exportBusiness=tok=>request("/rest/v1/rpc/export_business_backup",anon,tok,{});
const exportedBefore=await exportBusiness(token);
assert.ok(exportedBefore.ok,"Owner business backup failed: "+exportedBefore.status);
const backupData=exportedBefore.data;
assert.equal(backupData.format,"openaa-business-backup-v1");
assert.match(backupData.checksum,/^[0-9a-f]{64}$/);
const expectedSections=["report_versions","work_drafts","report_requests","report_tasks","report_recycle_bin","report_task_history","report_review_dismissals","plan_drafts","plan_versions","plan_requests","plan_tasks","plan_review_dismissals","draft_save_receipts","plan_recycle_bin","publication_drafts","publications","publication_versions","publication_recipients","publication_reads","publication_hides","publication_audit"];
assert.deepEqual(Object.keys(backupData.data).sort(),expectedSections.sort());
for(const name of expectedSections){
 assert.ok(Array.isArray(backupData.data[name]),"Missing backup section: "+name);
 assert.equal(backupData.counts[name],backupData.data[name].length,"Backup count mismatch: "+name);
}
for(const name of ["work_drafts","report_versions","plan_drafts","plan_versions","plan_requests","draft_save_receipts"]){
 assert.deepEqual(backupData.data[name].filter(row=>(row.user_id??row.employee)===uid).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),businessBefore[name==="draft_save_receipts"?"save_receipts":name].slice().sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),"Business backup fixture mismatch: "+name);
}
for(const actor of [employee.access_token,leader.access_token]){
 const denied=await exportBusiness(actor);
 assert.equal(denied.status,403,"Non-owner must not export business data");
}

for(const name of ["work_drafts","report_versions","plan_drafts","plan_versions","plan_requests","save_receipts"]){
 assert.ok(businessBefore[name].length>0,"Missing business fixture: "+name);
}
// Seed real preference and grant rows before exporting the full backup.
sql(`begin;
select set_config('request.jwt.claim.sub','${uid}',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','${uid}','session_id','${session}','role','authenticated')::text,true);
select set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
select public.set_operation_grant('${employee.user.id}','can_view_team_reports',true);
insert into public.user_preferences(user_id,default_shift,show_personal_functions) values ('${employee.user.id}','日班',false) on conflict(user_id) do update set default_shift=excluded.default_shift;
commit;`);
const exportFull=tok=>request("/rest/v1/rpc/export_full_backup",anon,tok,{});
const fullBefore=await exportFull(token);
assert.ok(fullBefore.ok,"Owner full backup failed: "+fullBefore.status);
assert.equal(fullBefore.data.format,"openaa-full-backup-v1");
assert.equal(fullBefore.data.authentication_included,false);
assert.match(fullBefore.data.checksum,/^[0-9a-f]{64}$/);
const full=fullBefore.data.data;
assert.equal(full.owner_id,uid);
assert.deepEqual(full.business,backupData.data);
assert.deepEqual(full.configuration,configurationBefore.data.data);
assert.deepEqual(Object.keys(full).sort(),["business","configuration","employees","owner_id","user_preferences","operation_grants","operation_grant_audit","employee_identity_log","report_management_logs","owner_email_audit"].sort());
assert.equal(full.employees.filter(p=>p.is_admin).length,1);
for(const id of [uid,employee.user.id,leader.user.id]){
 const p=full.employees.find(p=>p.id===id);
 assert.ok(p,"Employee missing from full backup");
 assert.deepEqual(Object.keys(p).sort(),["id","display_name","active","is_leader","is_admin","retired_at","login_account"].sort());
}
for(const actor of [employee.access_token,leader.access_token])assert.equal((await exportFull(actor)).status,403,"Non-owner full export allowed");
for(const secret of [oldPassword,newPassword,employeePassword,token,service,initial.data.refresh_token])assert.ok(!JSON.stringify(full).includes(secret),"Credential appeared in full backup");
// Equivalent decimal representations must have identical checksums; genuine
// numeric changes and changes to array ordering must still be detected.
assert.equal(sql("select acf_private.backup_checksum('{ \"hours\": [1.50, 2.00, 0.010] }'::jsonb)"),sql("select acf_private.backup_checksum('{ \"hours\": [1.5, 2, 0.01] }'::jsonb)"));
assert.notEqual(sql("select acf_private.backup_checksum('[1.5,2]'::jsonb)"),sql("select acf_private.backup_checksum('[1.6,2]'::jsonb)"));
assert.notEqual(sql("select acf_private.backup_checksum('[1.5,2]'::jsonb)"),sql("select acf_private.backup_checksum('[2,1.5]'::jsonb)"));
// Exercise exported JSON through the same REST preflight used by the browser.
const previewRestore=(tok,backup)=>request("/rest/v1/rpc/preview_backup_restore",anon,tok,{backup});
for(const [kind,backup] of [["business",backupData],["configuration",configurationBefore.data],["full",fullBefore.data]]){
 const preview=await previewRestore(token,JSON.parse(JSON.stringify(backup)));
 assert.ok(preview.ok,"Valid "+kind+" backup preflight failed: "+preview.status+" "+JSON.stringify(preview.data));
 assert.equal(preview.data.kind,kind);
 assert.equal(preview.data.checksum_valid,true);
 assert.equal(preview.data.restore_enabled,true);
 if(kind!=="configuration")assert.match(preview.data.current_business_checksum,/^[a-f0-9]{64}$/);
 if(kind==="full")assert.match(preview.data.current_full_checksum,/^[a-f0-9]{64}$/);
 assert.equal(preview.data.missing_current_employees,0);
 assert.equal(preview.data.retired_current_employees,0);
 if(kind!=="configuration"){
  assert.deepEqual(preview.data.counts,backupData.counts);
  assert.deepEqual(preview.data.current_counts,backupData.counts);
 }
}
async function expectPreviewError(backup,message){
 const result=await previewRestore(token,backup);
 assert.equal(result.status,400,"Invalid backup not rejected: "+message);
 assert.equal(result.data?.message,message,"Unexpected validation error");
}
// Recompute the checksum in PostgreSQL for intentionally malformed but
// checksum-consistent fixtures. A checksum is not an authorization signature.
function rechecksum(backup){
 const copy=structuredClone(backup);
 const hex=Buffer.from(JSON.stringify(copy.data),"utf8").toString("hex");
 copy.checksum=sql("select acf_private.backup_checksum(convert_from(decode('"+hex+"','hex'),'UTF8')::jsonb)");
 return copy;
}
await expectPreviewError({...backupData,schema_version:2},"备份格式无效");
await expectPreviewError({...backupData,format:"unknown"},"备份格式无效");
await expectPreviewError({...backupData,checksum:"0".repeat(64)},"备份校验失败");
const corrupt=structuredClone(backupData);corrupt.data.work_drafts[0].job="changed without checksum";
await expectPreviewError(corrupt,"备份校验失败");
const missingSection=structuredClone(backupData);delete missingSection.data.plan_drafts;
await expectPreviewError(rechecksum(missingSection),"备份数据结构无效");
const wrongCount=structuredClone(backupData);wrongCount.counts.plan_drafts+=1;
await expectPreviewError(wrongCount,"备份记录数量不匹配");
const wrongOwner=structuredClone(fullBefore.data);wrongOwner.data.owner_id=employee.user.id;
await expectPreviewError(rechecksum(wrongOwner),"备份管理员身份不匹配");
const secondAdmin=structuredClone(fullBefore.data);secondAdmin.data.employees.find(p=>p.id===employee.user.id).is_admin=true;
await expectPreviewError(rechecksum(secondAdmin),"备份管理员身份不匹配");
for(const [section,field,value] of [
 ["employees","id","invalid-uuid"],["employees","display_name",""],["employees","active","true"],
 ["user_preferences","user_id","00000000-0000-4000-8000-000000000001"],
 ["user_preferences","show_personal_functions","false"],["operation_grants","permission","can_become_admin"],
 ["operation_grants","holder",uid],["operation_grants","granted_by",employee.user.id]
]){
 const invalid=structuredClone(fullBefore.data);
 assert.ok(invalid.data[section].length,"Missing identity fixture "+section);
 // Select a non-owner employee for employee corruption to isolate structural checks.
 const target=section==="employees"?invalid.data.employees.find(p=>p.id===employee.user.id):invalid.data[section][0];
 target[field]=value;
 await expectPreviewError(rechecksum(invalid),"备份数据结构无效");
}
for(const section of ["employees","user_preferences","operation_grants","operation_grant_audit"]){
 const invalid=structuredClone(fullBefore.data);
 const target=section==="employees"?invalid.data.employees.find(p=>p.id===employee.user.id):invalid.data[section][0];
 assert.ok(target,"Missing duplicate fixture "+section);
 invalid.data[section].push(structuredClone(target));
 await expectPreviewError(rechecksum(invalid),"备份数据结构无效");
}

const wrongZone=structuredClone(configurationBefore.data);wrongZone.data.factory_timezone="Invalid/Timezone";
await expectPreviewError(rechecksum(wrongZone),"备份时区无效");
const wrongType=structuredClone(configurationBefore.data);wrongType.data.areas=[42];
await expectPreviewError(rechecksum(wrongType),"备份数据结构无效");
for(const [field,value] of [
 ["submission_deadline_days",0],["submission_deadline_days",2.5],
 ["submission_deadline_days",31],["submission_deadline_days","3"],
 ["areas",[""]],["areas",["   "]],["areas",["Duplicate","Duplicate"]],
 ["lines",["x".repeat(101)]],["quick_words",Array.from({length:61},(_,i)=>"word"+i)]
]){
 const invalid=structuredClone(configurationBefore.data);invalid.data[field]=value;
 await expectPreviewError(rechecksum(invalid),"备份数据结构无效");
}
const overlap=structuredClone(configurationBefore.data);
overlap.data.areas=["same"];overlap.data.inactive_areas=["same"];
await expectPreviewError(rechecksum(overlap),"备份数据结构无效");
const invalidNested=structuredClone(fullBefore.data);
invalidNested.data.configuration.submission_deadline_days=-1;
await expectPreviewError(rechecksum(invalidNested),"备份数据结构无效");
for(const days of [null,1,2,3,5,7,15,30]){
 const valid=structuredClone(configurationBefore.data);valid.data.submission_deadline_days=days;
 const result=await previewRestore(token,rechecksum(valid));
 assert.ok(result.ok,"Valid configuration deadline rejected: "+days+" "+JSON.stringify(result.data));
 assert.equal(result.data.restore_enabled,true);
}

// Plan row checks use genuine exported records and checksum-consistent corruption.
for(const [section,field,value] of [
 ["plan_drafts","user_id","not-a-uuid"],["plan_drafts","period_start","2026-02-30"],
 ["plan_drafts","period_end","0001-01-01"],["plan_drafts","content",""],
 ["plan_drafts","change_token",null],["plan_versions","revision",0],
 ["plan_versions","items",[{content:""}]],["plan_requests","status","unknown"],
 ["plan_requests","base_revision",-1],["plan_requests","proposed_items",[{}]]
]){
 const invalid=structuredClone(backupData);
 assert.ok(invalid.data[section].length,"Missing fixture for "+section);
 invalid.data[section][0][field]=value;
 await expectPreviewError(rechecksum(invalid),"备份数据结构无效");
}
// Work report checks use real exported drafts and versions.
for(const [section,field,value] of [
 ["work_drafts","hours",0],["work_drafts","hours",24.01],["work_drafts","hours",0.001],
 ["work_drafts","hours","1.5"],["work_drafts","job",""],["work_drafts","status","unknown"],
 ["work_drafts","work_date","2026-02-30"],["work_drafts","change_token",null],
 ["report_versions","revision",0],["report_versions","items",[{shift:"日班",job:"test",hours:-1,status:"完成"}]],
 ["report_requests","base_revision",-1],["report_requests","status","unknown"],["report_requests","items",[{shift:"日班",job:"test",hours:0,status:"完成"}]]
]){
 const invalid=structuredClone(backupData);
 assert.ok(invalid.data[section].length,"Missing fixture for "+section);
 invalid.data[section][0][field]=value;
 await expectPreviewError(rechecksum(invalid),"备份数据结构无效");
}
// Duplicate primary/unique keys must fail even when count and checksum agree.
for(const section of ["work_drafts","report_versions","report_requests","plan_drafts","plan_versions","plan_requests","draft_save_receipts"]){
 const invalid=structuredClone(backupData);
 assert.ok(invalid.data[section].length,"Missing fixture for "+section);
 invalid.data[section].push(structuredClone(invalid.data[section][0]));
 invalid.counts[section]++;
 await expectPreviewError(rechecksum(invalid),"备份数据结构无效");
}
for(const section of ["report_review_dismissals","plan_review_dismissals"]){
 const invalid=structuredClone(backupData);
 invalid.data[section].push({reviewer_id:uid,request_id:"00000000-0000-4000-8000-000000000001"});
 invalid.counts[section]++;
 await expectPreviewError(rechecksum(invalid),"备份数据结构无效");
}
const orphan=structuredClone(backupData);orphan.data.plan_drafts[0].user_id="00000000-0000-4000-8000-000000000001";
const orphanPreview=await previewRestore(token,rechecksum(orphan));
assert.ok(orphanPreview.ok,"Missing employee preview must identify impact");
assert.equal(orphanPreview.data.missing_current_employees,1);
assert.equal(orphanPreview.data.retired_current_employees,0);
assert.equal(orphanPreview.data.restore_enabled,false);
for(const actor of [employee.access_token,leader.access_token])assert.equal((await previewRestore(actor,backupData)).status,403,"Non-owner restore preflight allowed");
const afterPreview=await exportFull(token);
assert.ok(afterPreview.ok);
assert.equal(afterPreview.data.checksum,fullBefore.data.checksum,"Preflight modified persisted data");
// Configuration-only restore: exercise actual REST RPC with optimistic concurrency.
const restoreConfig=(tok,backup,expected)=>request("/rest/v1/rpc/restore_configuration_backup",anon,tok,{backup,expected_current_checksum:expected});
const originalConfig=configurationBefore.data;
const modifiedConfig=structuredClone(originalConfig);
modifiedConfig.data.submission_deadline_days=originalConfig.data.submission_deadline_days===7?5:7;
// Any valid IANA timezone is configurable; exercise an invalid zone separately.
const utcConfig=structuredClone(originalConfig);utcConfig.data.factory_timezone="Not/AZone";
await expectPreviewError(rechecksum(utcConfig),"备份时区无效");
assert.equal((await restoreConfig(token,rechecksum(utcConfig),originalConfig.checksum)).status,400);
modifiedConfig.data.quick_words=[...originalConfig.data.quick_words];
if(modifiedConfig.data.quick_words.length>1)modifiedConfig.data.quick_words.reverse();
const desiredConfig=rechecksum(modifiedConfig);
const configPreview=await previewRestore(token,desiredConfig);
assert.ok(configPreview.ok);
assert.equal(configPreview.data.current_configuration_checksum,originalConfig.checksum);
const historyCount=()=>Number(sql("select count(*) from acf_private.configuration_restore_history"));
assert.equal(historyCount(),0);
for(const actor of [employee.access_token,leader.access_token])assert.equal((await restoreConfig(actor,desiredConfig,originalConfig.checksum)).status,403);
assert.equal((await restoreConfig(token,desiredConfig,"0".repeat(64))).status,400);
assert.equal((await restoreConfig(token,backupData,originalConfig.checksum)).status,400);
assert.equal((await restoreConfig(token,{...desiredConfig,checksum:"0".repeat(64)},originalConfig.checksum)).status,400);
assert.equal(historyCount(),0);
assert.equal((await exportConfig(token)).data.checksum,originalConfig.checksum);
const restored=await restoreConfig(token,desiredConfig,originalConfig.checksum);
assert.ok(restored.ok&&restored.data.restored===true,"Configuration restore failed: "+JSON.stringify(restored.data));
assert.equal(restored.data.restored_checksum,desiredConfig.checksum);
assert.equal((await exportConfig(token)).data.checksum,desiredConfig.checksum);
assert.equal(historyCount(),1);
const beforeImage=JSON.parse(sql("select previous_backup from acf_private.configuration_restore_history"));
assert.deepEqual(beforeImage.data,originalConfig.data);
assert.equal(beforeImage.checksum,originalConfig.checksum);
assert.equal((await restoreConfig(token,originalConfig,originalConfig.checksum)).status,400,"Stale preview allowed");
assert.equal(historyCount(),1);
// Return all application configuration to its exact starting values.
const reversed=await restoreConfig(token,originalConfig,desiredConfig.checksum);
assert.ok(reversed.ok,"Restore original configuration failed: "+JSON.stringify(reversed.data));
assert.equal(historyCount(),2);
assert.equal((await exportFull(token)).data.checksum,fullBefore.data.checksum,"Configuration restore changed unrelated exported data");


// Business restore: whole-batch overwrite with snapshot, concurrency and rollback guards.
// The product client attaches x-report-generation to every request
// (work/app.js global fetch); business/full restore verify it through
// check_generation() like every other writer, so restore calls must fetch
// the current generation and send the same header.
const generationHeader=async tok=>{
 const gen=await request("/rest/v1/rpc/report_generation",anon,tok,{});
 assert.ok(gen.ok&&typeof gen.data==="string"&&gen.data,"report_generation failed: "+JSON.stringify(gen.data));
 return {"x-report-generation":gen.data};
};
const restoreBusiness=async(tok,backup,expected)=>request("/rest/v1/rpc/restore_business_backup",anon,tok,{backup,expected_current_checksum:expected},"POST",await generationHeader(tok));
const bizHistoryCount=()=>Number(sql("select count(*) from acf_private.business_restore_history"));
const bizToken=async()=>(await previewRestore(token,backupData)).data.current_business_checksum;
const bizExpected=await bizToken();
assert.equal(bizHistoryCount(),0);
const noGeneration=await request("/rest/v1/rpc/restore_business_backup",anon,token,{backup:backupData,expected_current_checksum:bizExpected});
assert.equal(noGeneration.status,400,"Business restore without generation header allowed");
assert.match(noGeneration.data.message,/页面版本已更新/);
for(const actor of [employee.access_token,leader.access_token])assert.equal((await restoreBusiness(actor,backupData,bizExpected)).status,403,"Non-owner business restore allowed");
assert.equal((await restoreBusiness(token,configurationBefore.data,bizExpected)).status,400);
assert.equal((await restoreBusiness(token,fullBefore.data,bizExpected)).status,400);
assert.equal((await restoreBusiness(token,{...backupData,checksum:"0".repeat(64)},bizExpected)).status,400);
assert.equal((await restoreBusiness(token,rechecksum(orphan),bizExpected)).status,400,"Missing-employee business restore allowed");
assert.equal(bizHistoryCount(),0);
assert.equal((await exportBusiness(token)).data.checksum,backupData.checksum,"Rejected business restore changed data");
// Dirty state after the backup: change, delete and add rows. The draft
// update must run as the signed-in owner in one transaction:
// report_generation() returns null without an active identity, so a bare
// maintenance session would build a null generation header and the draft
// guard would rightly reject the write.
sql(`begin;
select set_config('request.jwt.claim.sub','${uid}',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','${uid}','session_id','${session}','role','authenticated')::text,true);
select set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
update public.work_drafts set job='mutated after backup' where user_id='${uid}';
commit;`);
sql(`delete from public.plan_drafts where id=(select id from public.plan_drafts limit 1)`);
sql(`insert into public.report_recycle_bin(user_id,work_date,deletion_revision,items,deleted_by,deleted_by_name) values('${uid}','2026-01-05',99,'[]','${uid}','sentinel')`);
const mutatedExport=(await exportBusiness(token)).data;
const mutatedChecksum=mutatedExport.checksum;
const mutatedToken=await bizToken();
assert.notEqual(mutatedToken,bizExpected);
assert.notEqual(mutatedChecksum,backupData.checksum);
assert.equal((await restoreBusiness(token,backupData,"0".repeat(64))).status,400);
assert.equal((await restoreBusiness(token,backupData,bizExpected)).status,400,"Stale business preview allowed");
assert.equal((await exportBusiness(token)).data.checksum,mutatedChecksum);
// Injected mid-restore failure must roll the whole batch back.
sql(`create function public.acf_test_fail_restore() returns trigger language plpgsql as $$ begin raise exception 'injected restore failure'; end $$`);
sql(`create trigger acf_test_fail_restore before insert on public.plan_versions for each row execute function public.acf_test_fail_restore()`);
const failedRestore=await restoreBusiness(token,backupData,mutatedToken);
assert.ok(!failedRestore.ok,"Injected restore failure was not surfaced");
sql(`drop trigger acf_test_fail_restore on public.plan_versions`);
sql(`drop function public.acf_test_fail_restore()`);
assert.equal((await exportBusiness(token)).data.checksum,mutatedChecksum,"Failed business restore left partial data");
assert.deepEqual((await exportBusiness(token)).data.data,mutatedExport.data);
assert.equal(bizHistoryCount(),0);
const bizRestored=await restoreBusiness(token,backupData,mutatedToken);
assert.ok(bizRestored.ok&&bizRestored.data.restored===true,"Business restore failed: "+JSON.stringify(bizRestored.data));
assert.equal(bizRestored.data.restored_checksum,backupData.checksum);
assert.equal(bizRestored.data.previous_checksum,mutatedChecksum);
assert.match(bizRestored.data.receipt_id,/^[0-9a-f-]{36}$/);
const bizAfter=(await exportBusiness(token)).data;
assert.equal(bizAfter.checksum,backupData.checksum);
assert.deepEqual(bizAfter.data,backupData.data);
assert.deepEqual(bizAfter.counts,backupData.counts);
assert.deepEqual(businessSnapshot(),businessBefore);
assert.equal((await exportConfig(token)).data.checksum,originalConfig.checksum,"Business restore changed configuration");
// The restore appends its own management audit entry, which the full
// export includes, so compare every other full section exactly instead.
const fullAfterBusiness=(await exportFull(token)).data.data;
for(const key of Object.keys(fullBefore.data.data)){
 if(key==="report_management_logs")continue;
 assert.deepEqual(fullAfterBusiness[key],fullBefore.data.data[key],"Business restore changed unrelated exported data: "+key);
}
const priorLogIds=new Set(fullBefore.data.data.report_management_logs.map(row=>row.id));
assert.deepEqual(fullAfterBusiness.report_management_logs.filter(row=>priorLogIds.has(row.id)),fullBefore.data.data.report_management_logs,"Business restore rewound management audit");
assert.deepEqual(fullAfterBusiness.report_management_logs.filter(row=>!priorLogIds.has(row.id)).map(row=>row.operation),["business_restore"],"Business restore audit entry missing");
assert.equal(bizHistoryCount(),1);
const bizBeforeImage=JSON.parse(sql("select previous_backup from acf_private.business_restore_history"));
assert.equal(bizBeforeImage.checksum,mutatedChecksum);
assert.deepEqual(bizBeforeImage.data,mutatedExport.data);
assert.equal(sql("select actor from acf_private.business_restore_history"),uid);
assert.equal(sql("select restored_checksum from acf_private.business_restore_history"),backupData.checksum);
assert.equal((await restoreBusiness(token,backupData,mutatedToken)).status,400,"Business restore replay allowed");
assert.equal(bizHistoryCount(),1);
assert.equal((await exportBusiness(token)).data.checksum,backupData.checksum);

// Full-system restore: business + configuration + employee identities +
// preferences + extra grants as one batch, owner and Auth untouched.
const restoreFull=async(tok,backup,expected)=>request("/rest/v1/rpc/restore_full_backup",anon,tok,{backup,expected_current_checksum:expected},"POST",await generationHeader(tok));
const fullHistoryCount=()=>Number(sql("select count(*) from acf_private.full_restore_history"));
const fullBackup2=(await exportFull(token)).data;
assert.deepEqual(fullBackup2.data.business,backupData.data);
const fullPreview=await previewRestore(token,fullBackup2);
assert.ok(fullPreview.ok,"Full backup preflight failed: "+JSON.stringify(fullPreview.data));
assert.equal(fullPreview.data.restore_enabled,true);
assert.equal(fullPreview.data.missing_current_employees,0);
const fullToken=fullPreview.data.current_full_checksum;
assert.match(fullToken,/^[a-f0-9]{64}$/);
assert.equal(fullHistoryCount(),0);
for(const actor of [employee.access_token,leader.access_token])assert.equal((await restoreFull(actor,fullBackup2,fullToken)).status,403,"Non-owner full restore allowed");
assert.equal((await restoreFull(token,backupData,fullToken)).status,400);
assert.equal((await restoreFull(token,configurationBefore.data,fullToken)).status,400);
assert.equal((await restoreFull(token,{...fullBackup2,checksum:"0".repeat(64)},fullToken)).status,400);
assert.equal((await restoreFull(token,fullBackup2,"0".repeat(64))).status,400);
const ghostFull=structuredClone(fullBackup2);
ghostFull.data.employees.push({id:"99999999-9999-4999-8999-999999999999",display_name:"Ghost employee",active:true,is_leader:false,is_admin:false,retired_at:null,login_account:null});
const ghostPreview=await previewRestore(token,rechecksum(ghostFull));
assert.ok(ghostPreview.ok,"Missing-employee full preview failed: "+JSON.stringify(ghostPreview.data));
assert.equal(ghostPreview.data.missing_current_employees,1);
assert.equal(ghostPreview.data.retired_current_employees,0);
assert.equal(ghostPreview.data.restore_enabled,false);
assert.equal((await restoreFull(token,rechecksum(ghostFull),fullToken)).status,400,"Missing-employee full restore allowed");
assert.equal(fullHistoryCount(),0);
assert.equal((await exportFull(token)).data.checksum,fullBackup2.checksum,"Rejected full restore changed data");
// Dirty every in-scope section after the backup.
sql(`begin;
select set_config('request.jwt.claim.sub','${uid}',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','${uid}','session_id','${session}','role','authenticated')::text,true);
select set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
update public.work_drafts set job='mutated before full restore' where user_id='${uid}';
commit;`);
sql(`delete from public.plan_drafts where id=(select id from public.plan_drafts limit 1)`);
sql(`insert into public.report_recycle_bin(user_id,work_date,deletion_revision,items,deleted_by,deleted_by_name) values('${uid}','2026-01-05',99,'[]','${uid}','sentinel')`);
sql(`update public.system_settings set submission_deadline_days=case when submission_deadline_days=7 then 5 else 7 end,quick_words=array['dirty-word'] where id=1`);
sql(`update public.profiles set display_name='Renamed employee',active=false where id='${employee.user.id}'`);
sql(`update public.profiles set is_leader=false where id='${leader.user.id}'`);
sql(`update public.user_preferences set default_shift='夜班',show_personal_functions=true where user_id='${employee.user.id}'`);
sql(`insert into public.user_preferences(user_id,default_shift) values('${uid}','夜班') on conflict(user_id) do update set default_shift=excluded.default_shift`);
sql(`delete from acf_private.operation_grants where holder='${employee.user.id}'`);
sql(`insert into acf_private.operation_grants(holder,permission,granted_by) values('${leader.user.id}','can_export_reports','${uid}')`);
const mutatedFull=(await exportFull(token)).data;
const mutatedFullToken=(await previewRestore(token,fullBackup2)).data.current_full_checksum;
assert.notEqual(mutatedFull.checksum,fullBackup2.checksum);
assert.notEqual(mutatedFullToken,fullToken);
assert.equal((await restoreFull(token,fullBackup2,fullToken)).status,400,"Stale full preview allowed");
assert.equal((await exportFull(token)).data.checksum,mutatedFull.checksum);
// Injected mid-restore failure must roll the whole batch back.
sql(`create function public.acf_test_fail_restore() returns trigger language plpgsql as $$ begin raise exception 'injected restore failure'; end $$`);
sql(`create trigger acf_test_fail_restore before insert on public.plan_versions for each row execute function public.acf_test_fail_restore()`);
const failedFullRestore=await restoreFull(token,fullBackup2,mutatedFullToken);
assert.ok(!failedFullRestore.ok,"Injected full restore failure was not surfaced");
sql(`drop trigger acf_test_fail_restore on public.plan_versions`);
sql(`drop function public.acf_test_fail_restore()`);
assert.equal((await exportFull(token)).data.checksum,mutatedFull.checksum,"Failed full restore left partial data");
assert.equal(sql(`select display_name from public.profiles where id='${employee.user.id}'`),"Renamed employee","Failed full restore changed identity");
assert.equal(fullHistoryCount(),0);
const fullRestored=await restoreFull(token,fullBackup2,mutatedFullToken);
assert.ok(fullRestored.ok&&fullRestored.data.restored===true,"Full restore failed: "+JSON.stringify(fullRestored.data));
assert.equal(fullRestored.data.kind,"full");
assert.equal(fullRestored.data.restored_checksum,fullBackup2.checksum);
assert.equal(fullRestored.data.previous_checksum,mutatedFull.checksum);
assert.match(fullRestored.data.receipt_id,/^[0-9a-f-]{36}$/);
assert.match(fullRestored.data.current_full_checksum,/^[a-f0-9]{64}$/);
const fullAfterRestore=(await exportFull(token)).data.data;
assert.deepEqual(fullAfterRestore.business,fullBackup2.data.business,"Full restore business mismatch");
assert.deepEqual(fullAfterRestore.configuration,fullBackup2.data.configuration,"Full restore configuration mismatch");
assert.deepEqual(fullAfterRestore.employees,fullBackup2.data.employees,"Full restore employees mismatch");
assert.deepEqual(fullAfterRestore.user_preferences,fullBackup2.data.user_preferences,"Full restore preferences mismatch");
assert.deepEqual(fullAfterRestore.operation_grants,fullBackup2.data.operation_grants,"Full restore grants mismatch");
assert.deepEqual(businessSnapshot(),businessBefore);
assert.equal((await exportConfig(token)).data.checksum,originalConfig.checksum);
// Audit history is append-only: prior rows preserved, restore entries added.
for(const key of ["operation_grant_audit","employee_identity_log","report_management_logs","owner_email_audit"]){
 const priorIds=new Set(fullBackup2.data[key].map(row=>row.id));
 assert.deepEqual(fullAfterRestore[key].filter(row=>priorIds.has(row.id)),fullBackup2.data[key],"Full restore rewound audit: "+key);
}
const appendedGrantAudit=fullAfterRestore.operation_grant_audit.filter(row=>!new Set(fullBackup2.data.operation_grant_audit.map(r=>r.id)).has(row.id));
assert.deepEqual(appendedGrantAudit.map(row=>[row.actor,row.recipient,row.permission,row.enabled]).sort(),[
 [uid,employee.user.id,"can_view_team_reports",true],
 [uid,leader.user.id,"can_export_reports",false]
].sort(),"Full restore grant audit mismatch");
const appendedFullLogs=fullAfterRestore.report_management_logs.filter(row=>!new Set(fullBackup2.data.report_management_logs.map(r=>r.id)).has(row.id));
assert.deepEqual(appendedFullLogs.map(row=>row.operation),["full_restore"],"Full restore management audit missing");
// Owner identity, credentials and sole-admin state are untouched.
assert.deepEqual((await profile(token)).data,before.data,"Full restore changed owner profile");
assert.equal(sql(`select email from auth.users where id='${uid}'`),oldEmail,"Full restore changed owner login");
assert.equal(sql("select count(*) from public.profiles where is_admin"),"1","Full restore changed administrator count");
assert.equal(sql(`select count(*) from acf_private.operation_grants where holder='${uid}'`),"0","Full restore changed owner grants");
const employeeAfterFull=await request("/auth/v1/user",anon,employee.access_token,undefined,"GET");
assert.ok(employeeAfterFull.ok&&employeeAfterFull.data?.id===employee.user.id,"Employee session broken by full restore");
const leaderAfterFull=await request("/rest/v1/profiles?select=is_leader,is_admin,active&id=eq."+leader.user.id,anon,leader.access_token,undefined,"GET");
assert.deepEqual(leaderAfterFull.data,leaderProfile.data,"Leader identity not restored");
assert.equal(fullHistoryCount(),1);
const fullBeforeImage=JSON.parse(sql("select previous_backup from acf_private.full_restore_history"));
assert.equal(fullBeforeImage.checksum,mutatedFull.checksum);
assert.deepEqual(fullBeforeImage.data,mutatedFull.data);
assert.equal(sql("select actor from acf_private.full_restore_history"),uid);
assert.equal(sql("select restored_checksum from acf_private.full_restore_history"),fullBackup2.checksum);
assert.equal((await restoreFull(token,fullBackup2,mutatedFullToken)).status,400,"Full restore replay allowed");
assert.equal(fullHistoryCount(),1);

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
assert.deepEqual(businessSnapshot(),businessBefore,"Credential change altered stored business data");
const oldBackup=await exportBusiness(token);
assert.ok(!oldBackup.ok,"Revoked owner session could export backup");
const newBackup=await exportBusiness(fresh.data.access_token);
assert.ok(newBackup.ok,"New owner session cannot export backup");
assert.deepEqual(newBackup.data.data,backupData.data,"Business backup changed after credential change");
assert.equal(newBackup.data.checksum,backupData.checksum,"Backup checksum changed despite identical data");
assert.ok(!(await exportConfig(token)).ok,"Revoked owner session exported configuration");
const configurationAfter=await exportConfig(fresh.data.access_token);
assert.ok(configurationAfter.ok,"New owner configuration export failed");
assert.deepEqual(configurationAfter.data.data,configurationBefore.data.data);
assert.equal(configurationAfter.data.checksum,configurationBefore.data.checksum);


assert.ok(!(await exportFull(token)).ok,"Revoked owner session exported full backup");
assert.ok(!(await previewRestore(token,backupData)).ok,"Revoked owner session accessed restore preflight");
assert.ok((await previewRestore(fresh.data.access_token,fullBefore.data)).ok,"Same owner could not preview older backup after email change");
const fullAfter=await exportFull(fresh.data.access_token);
assert.ok(fullAfter.ok,"New owner full backup failed");
assert.equal(fullAfter.data.data.owner_id,uid);
assert.deepEqual(fullAfter.data.data.business,full.business);
assert.deepEqual(fullAfter.data.data.configuration,full.configuration);
assert.equal(fullAfter.data.data.employees.find(p=>p.id===uid).login_account,newEmail);
assert.ok(fullAfter.data.data.owner_email_audit.length>full.owner_email_audit.length,"Email audit missing from full backup");
for(const key of ["user_preferences","operation_grants"])assert.deepEqual(fullAfter.data.data[key],full[key]);
// Business and full restores appended audit entries; history is never rewound.
for(const key of ["operation_grant_audit","report_management_logs"]){
 const priorIds=new Set(full[key].map(row=>row.id));
 assert.deepEqual(fullAfter.data.data[key].filter(row=>priorIds.has(row.id)),full[key],"Audit history rewound: "+key);
}
assert.deepEqual(fullAfter.data.data.report_management_logs.filter(row=>!new Set(full.report_management_logs.map(r=>r.id)).has(row.id)).map(row=>row.operation).sort(),["business_restore","full_restore"],"Restore audit entries missing");
// Changing the owner's email intentionally appends a login-account identity audit.
// Verify all historical entries remain unchanged and exactly one expected entry is added.
const priorIdentity=full.employee_identity_log;
const nextIdentity=fullAfter.data.data.employee_identity_log;
const priorIds=new Set(priorIdentity.map(row=>row.id));
assert.deepEqual(nextIdentity.filter(row=>priorIds.has(row.id)),priorIdentity,"Existing identity audit entries changed");
const appendedIdentity=nextIdentity.filter(row=>!priorIds.has(row.id));
// The full-restore fixture renamed the employee and the restore renamed
// them back; both are audited. Exactly one entry is the email change.
const appendedLogin=appendedIdentity.filter(row=>row.field==="login_account");
assert.equal(appendedLogin.length,1,"Unexpected login-account audit additions");
assert.equal(appendedLogin[0].employee_id,uid);
assert.equal(appendedLogin[0].actor_id,uid);
assert.equal(appendedLogin[0].old_value,oldEmail);
assert.equal(appendedLogin[0].new_value,newEmail);
assert.deepEqual(appendedIdentity.filter(row=>row.field!=="login_account").map(row=>[row.employee_id,row.field,row.old_value,row.new_value]).sort(),[
 [employee.user.id,"display_name","Integration employee","Renamed employee"],
 [employee.user.id,"display_name","Renamed employee","Integration employee"]
].sort(),"Unexpected identity audit additions");
// Retired-employee preflight: after the employee's login account is deleted,
// older full backups must report the block in preview, while business
// backups restore records under the historical identity (no login revival).
sql(`update public.profiles set active=false,retired_at=now() where id='${employee.user.id}'`);
const retiredFullPreview=await previewRestore(fresh.data.access_token,fullBefore.data);
assert.ok(retiredFullPreview.ok,"Retired-employee full preview failed: "+JSON.stringify(retiredFullPreview.data));
assert.equal(retiredFullPreview.data.missing_current_employees,0);
assert.equal(retiredFullPreview.data.retired_current_employees,1);
assert.equal(retiredFullPreview.data.restore_enabled,false);
const retiredBusiness=structuredClone(backupData);
retiredBusiness.data.plan_drafts[0].user_id=employee.user.id;
const retiredBusinessPreview=await previewRestore(fresh.data.access_token,rechecksum(retiredBusiness));
assert.ok(retiredBusinessPreview.ok,"Retired-employee business preview failed: "+JSON.stringify(retiredBusinessPreview.data));
assert.equal(retiredBusinessPreview.data.missing_current_employees,0);
assert.equal(retiredBusinessPreview.data.retired_current_employees,1);
assert.equal(retiredBusinessPreview.data.restore_enabled,true);
// Direct restore calls stay rejected server-side even without the UI.
const retiredFullRestore=await restoreFull(fresh.data.access_token,fullBefore.data,retiredFullPreview.data.current_full_checksum);
assert.equal(retiredFullRestore.status,400,"Retired-employee full restore allowed");
assert.equal(retiredFullRestore.data?.message,"备份员工已注销登录账号，无法恢复其身份");
const retiredBusinessRestore=await restoreBusiness(fresh.data.access_token,rechecksum(retiredBusiness),retiredBusinessPreview.data.current_business_checksum);
assert.ok(retiredBusinessRestore.ok&&retiredBusinessRestore.data.restored===true,"Retired-employee business restore failed: "+JSON.stringify(retiredBusinessRestore.data));
assert.equal(sql(`select user_id from public.plan_drafts where id='${retiredBusiness.data.plan_drafts[0].id}'`),employee.user.id,"Retired-employee business record not restored under historical identity");
assert.equal(sql(`select active::text||'|'||(retired_at is not null)::text from public.profiles where id='${employee.user.id}'`),"false|true","Business restore revived retired login");
// A backup exported after the retirement records the retired state and
// remains restorable in preflight.
const afterRetireFull=(await exportFull(fresh.data.access_token)).data;
const afterRetirePreview=await previewRestore(fresh.data.access_token,afterRetireFull);
assert.ok(afterRetirePreview.ok,"Post-retirement full preview failed: "+JSON.stringify(afterRetirePreview.data));
assert.equal(afterRetirePreview.data.retired_current_employees,0);
assert.equal(afterRetirePreview.data.restore_enabled,true);
console.log("Retired-employee business restore keeps history without login; full restore blocked");
console.log("Report, plan, draft, approval and save receipt records preserved");
console.log("Local owner email Auth and Edge Function integration passed");

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
const [html,app,source,backupModule]=await Promise.all(["cloud-work.html","work/app.js","work/messages.js","work/backup.js"].map(read));
const {messages}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const panel=html.match(/<details\b[^>]*id="backupPanel"[^>]*>/)?.[0]??"";
assert.match(panel,/\bhidden\b/);
assert.doesNotMatch(panel,/\bopen\b/);
assert.match(html,/<input id="backupFile" type="file" accept="\.json,application\/json" hidden>/);
assert.match(html,/id="backupChoose"/);
assert.match(app,/\$\("backupPanel"\)\.hidden\s*=\s*!owner/);
const section=app.slice(app.indexOf("// Backup preflight;"),app.indexOf("let exporting = false;"));
assert.ok(section.length>1500);
assert.match(section,/createDialog\(uiText\("备份文件检查结果"\)/);
assert.match(section,/backupFile\.value=""/);
assert.match(section,/backup=await readBackupFile\(file\)/);
assert.match(backupModule,/file\.size>10\*1024\*1024/);
assert.match(backupModule,/JSON\.parse\(await file\.text\(\)\)/);
assert.match(section,/db\.rpc\("preview_backup_restore",\{backup\}\)/);
assert.match(section,/db\.rpc\("is_system_owner"\)/);
assert.match(section,/if\(!validBackupPreview\(result\)\)/);
assert.match(backupModule,/typeof result\.restore_enabled==="boolean"/);
assert.match(section,/showBackupDialog\(\)/);
assert.match(section,/const restoreKind=eligibleRestoreKind\(result,backup\)/);
assert.match(section,/const legacySections=hasLegacyBusinessSections\(result,backup\)/);
assert.doesNotMatch(section,/localStorage|sessionStorage|\.insert\(|\.update\(|\.delete\(/);
assert.match(backupModule,/restoreRpc=\{business:"restore_business_backup",configuration:"restore_configuration_backup",full:"restore_full_backup"\}/);
assert.deepEqual([...section.matchAll(/db\.rpc\("([^"]+)"/g)].map(x=>x[1]),["is_system_owner","report_generation","preview_backup_restore","is_system_owner"]);
assert.match(backupModule,/result.kind==="configuration"&&backup.format==="openaa-configuration-backup-v1"/);
assert.match(backupModule,/result.kind==="business"&&backup.format==="openaa-business-backup-v1"&&result.missing_current_employees===0&&/);
assert.match(backupModule,/result.kind==="full"&&backup.format==="openaa-full-backup-v1"&&result.restore_enabled===true&&result.missing_current_employees===0&&result\.retired_current_employees===0&&\/\^\[a-f0-9\]\{64\}\$\/\.test\(result\.current_full_checksum\|\|""\)/);
assert.match(section,/result\.kind==="full"&&result\.missing_current_employees>0/);
assert.match(section,/缺少对应员工，无法恢复完整系统/);
// Retired (deleted login) employees restore as historical identity in a
// business backup (login not recreated); full restore still blocks.
assert.match(backupModule,/typeof result\.retired_current_employees==="number"/);
assert.match(section,/result\.kind==="business"&&result\.retired_current_employees>0/);
assert.match(section,/备份含已注销登录账号的员工记录，将按历史身份恢复业务数据，不会恢复其登录账号。/);
assert.match(section,/result\.kind==="full"&&result\.retired_current_employees>0/);
assert.match(section,/备份员工已注销登录账号，无法恢复完整系统。已删除的登录账号不能通过恢复找回。/);
assert.match(section,/已注销登录账号的员工数量/);
assert.match(section,/完整系统恢复暂未启用/);
assert.match(backupModule,/expectedChecksum=\{business:result\.current_business_checksum,configuration:result\.current_configuration_checksum,full:result\.current_full_checksum\}/);
assert.match(backupModule,/rpc\(restoreRpc,\{backup,expected_current_checksum:expectedChecksum\}\)/);
assert.match(section,/await executeBackupRestore\(\{kind:restoreKind,result,backup,/);
assert.match(section,/full:\{button:"恢复完整系统",confirm:"[^"]*业务数据、系统配置、员工身份设置与授权将一并恢复[^"]*总管理员身份及登录账号密码不变。"/);
assert.match(section,/await refreshAfterRestore\(restoreKind,\{/);
assert.match(backupModule,/if\(kind!=="configuration"\)await refreshGeneration\(\)/);
assert.match(backupModule,/if\(kind!=="configuration"\)await refreshApprovalNotice\(\)/);
assert.match(section,/await askConfirm/);
assert.match(section,/canClose:\(\)=>!restoring/);
assert.match(section,/if\(restoring\|\|restoreBusy\|\|backupBusy\|\|preflightBusy\|\|!stillCurrent\(\)\)return;/);
assert.match(section,/restoring=true;restoreBusy=true;restore\.disabled=true;/);
assert.match(backupModule,/receipt\.restored_checksum!==backup\.checksum/);
assert.match(section,/restore\.remove\(\)/);
assert.match(section,/No blind retry/);
const labels=new Set(["恢复文件检查","选择备份文件","选择文件后自动检查，业务、系统配置与完整系统备份支持确认恢复。","备份校验失败","备份数据结构无效","备份管理员身份不匹配","备份记录数量不匹配","备份时区无效","完整系统数据已变化，请重新检查备份","备份员工已注销登录账号，无法恢复其身份"]);
for(const match of section.matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g))labels.add(match[1]);
for(const key of labels){
 const value=messages[key];
 assert.ok(Array.isArray(value)&&value.length===2,"Missing translation: "+key);
 for(const item of value)assert.ok(typeof item==="string"&&item.trim()&&!/[\u4e00-\u9fff]/.test(item),"Invalid translation: "+key);
}
console.log("Backup preflight and business/configuration/full restore UI guards, close control and localization passed");

const {executeBackupRestore,refreshAfterRestore}=await import("../work/backup.js");
for(const kind of ["business","configuration","full"]){
 const backup={format:"openaa-"+kind+"-backup-v1",checksum:"b".repeat(64)};
 const result={kind,restore_enabled:true,missing_current_employees:0,retired_current_employees:0,["current_"+kind+"_checksum"]:"a".repeat(64)};
 const calls=[];
 const rpc=async(name,args)=>{calls.push([name,args]);return {restored:true,restored_checksum:backup.checksum};};
 await executeBackupRestore({kind,result,backup,rpc,unconfirmed:"unconfirmed"});
 assert.deepEqual(calls,[["restore_"+kind+"_backup",{backup,expected_current_checksum:"a".repeat(64)}]]);
 await assert.rejects(executeBackupRestore({kind,result,backup,rpc:async()=>({restored:true,restored_checksum:"wrong"}),unconfirmed:"unconfirmed"}),/unconfirmed/);
 await assert.rejects(executeBackupRestore({kind,result,backup,rpc:async()=>{throw Error("network");},unconfirmed:"unconfirmed"}),/network/);
 const steps=[];
 await refreshAfterRestore(kind,{refreshGeneration:async()=>steps.push("generation"),loadAdmin:async()=>steps.push("admin"),refreshApprovalNotice:async()=>steps.push("approval"),stillCurrent:()=>true,refreshOptions:()=>steps.push("options")});
 assert.deepEqual(steps,kind==="business"?["generation","admin","approval"]:kind==="full"?["generation","admin","approval","options"]:["admin","options"]);
}
{
 let current=true;const steps=[];
 await refreshAfterRestore("full",{refreshGeneration:async()=>{steps.push("generation");current=false;},loadAdmin:async()=>steps.push("admin"),refreshApprovalNotice:async()=>steps.push("approval"),stillCurrent:()=>current,refreshOptions:()=>steps.push("options")});
 assert.deepEqual(steps,["generation"]);
}

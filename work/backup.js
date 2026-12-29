// Preserve the existing JSON format and filenames across backup callers.
export function jsonBackupFile(data,filename){
  return new File([JSON.stringify(data,null,2)],filename,{type:"application/json"});
}
export function validSystemBackup(data,kind){
  return Boolean(data?.format==="openaa-"+kind+"-backup-v1"&&data.schema_version===1&&data.data&&/^[a-f0-9]{64}$/.test(data.checksum||""));
}

export function eligibleRestoreKind(result,backup){
 const restoreKind=result.kind==="configuration"&&backup.format==="openaa-configuration-backup-v1"&&/^[a-f0-9]{64}$/.test(result.current_configuration_checksum||"")?"configuration":
  result.kind==="business"&&backup.format==="openaa-business-backup-v1"&&result.missing_current_employees===0&&/^[a-f0-9]{64}$/.test(result.current_business_checksum||"")?"business":
  result.kind==="full"&&backup.format==="openaa-full-backup-v1"&&result.restore_enabled===true&&result.missing_current_employees===0&&result.retired_current_employees===0&&/^[a-f0-9]{64}$/.test(result.current_full_checksum||"")?"full":null;
 return restoreKind;
}
// Only restore complete backups produced by the current system. Incomplete
// sections are rejected rather than silently populated with old defaults.
const requiredBusinessSections=["report_versions","work_drafts","report_requests","report_tasks","report_recycle_bin","report_task_history","report_review_dismissals","plan_drafts","plan_versions","plan_requests","plan_tasks","plan_review_dismissals","draft_save_receipts","plan_recycle_bin","publication_drafts","publications","publication_versions","publication_recipients","publication_reads","publication_hides","publication_audit"];
const requiredConfigurationFields=["submission_deadline_days","factory_timezone","areas","inactive_areas","area_translations","lines","inactive_lines","quick_words","inactive_quick_words","report_page_days","system_name_zh","system_name_en","system_name_es","unit_name_zh","unit_name_en","unit_name_es","print_title_zh","print_title_en","print_title_es","plan_print_title_zh","plan_print_title_en","plan_print_title_es","default_language"];
const requiredFullSections=["business","configuration","employees","owner_id","user_preferences","operation_grants","operation_grant_audit","employee_identity_log","report_management_logs","owner_email_audit"];
export function validBackupPreview(result,backup){
 if(!(result?.checksum_valid===true&&typeof result.restore_enabled==="boolean"
   &&typeof result.missing_current_employees==="number"
   &&typeof result.retired_current_employees==="number"
   &&["business","configuration","full"].includes(result.kind))
   ||result.configuration_legacy===true
   ||!validSystemBackup(backup,result.kind))return false;
 const payload=backup?.data;
 const business=result.kind==="business"?payload:result.kind==="full"?payload?.business:null;
 const config=result.kind==="configuration"?payload:result.kind==="full"?payload?.configuration:null;
 if(result.kind==="full"&&(!payload||typeof payload!=="object"
   ||!requiredFullSections.every(key=>Object.hasOwn(payload,key))))return false;
 if(result.kind!=="configuration"&&(!business||typeof business!=="object"
   ||!requiredBusinessSections.every(key=>Array.isArray(business[key]))))return false;
 if(result.kind!=="business"&&(!config||typeof config!=="object"
   ||!requiredConfigurationFields.every(key=>Object.hasOwn(config,key))))return false;
 return true;
}
export async function readBackupFile(file){
 if(!/\.json$/i.test(file.name))throw Error("invalid");
 if(file.size>10*1024*1024)throw Error("too-large");
 let backup;
 try{backup=JSON.parse(await file.text());}catch{throw Error("invalid");}
 if(!backup||typeof backup!=="object"||Array.isArray(backup))throw Error("invalid");
 return backup;
}

// One restore request, with the checksum from the same preflight snapshot.
export async function executeBackupRestore({kind,result,backup,rpc,unconfirmed}){
 const restoreRpc={business:"restore_business_backup",configuration:"restore_configuration_backup",full:"restore_full_backup"}[kind];
 const expectedChecksum={business:result.current_business_checksum,configuration:result.current_configuration_checksum,full:result.current_full_checksum}[kind];
 if(!restoreRpc||eligibleRestoreKind(result,backup)!==kind)throw Error(unconfirmed);
 const receipt=await rpc(restoreRpc,{backup,expected_current_checksum:expectedChecksum});
 if(receipt?.restored!==true||receipt.restored_checksum!==backup.checksum)throw Error(unconfirmed);
 return receipt;
}
// Stop refreshing if the original administrator or dialog is no longer current.
export async function refreshAfterRestore(kind,{refreshGeneration,loadAdmin,refreshApprovalNotice,stillCurrent,refreshOptions}){
 if(!stillCurrent())return;
 if(kind!=="configuration")await refreshGeneration();
 if(!stillCurrent())return;
 await loadAdmin();
 if(!stillCurrent())return;
 if(kind!=="configuration")await refreshApprovalNotice();
 if(kind!=="business"&&stillCurrent())refreshOptions();
}

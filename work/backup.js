// Preserve the existing JSON format and filenames across backup callers.
export function jsonBackupFile(data,filename){
  return new File([JSON.stringify(data,null,2)],filename,{type:"application/json"});
}
export function validSystemBackup(data,kind){
  return Boolean(data?.format==="openaa-"+kind+"-backup-v1"&&data.schema_version===1&&data.data&&/^[a-f0-9]{64}$/.test(data.checksum||""));
}

export function hasLegacyBusinessSections(result,backup){
 const businessData=result.kind==="full"?backup.data?.business
  :result.kind==="business"?backup.data:null;
 const legacySections=businessData&&["plan_recycle_bin","publication_drafts","publications",
  "publication_versions","publication_recipients","publication_reads",
  "publication_hides","publication_audit"].some(key=>!(key in businessData));
 return Boolean(legacySections);
}
export function eligibleRestoreKind(result,backup){
 const restoreKind=result.kind==="configuration"&&backup.format==="openaa-configuration-backup-v1"&&/^[a-f0-9]{64}$/.test(result.current_configuration_checksum||"")?"configuration":
  result.kind==="business"&&backup.format==="openaa-business-backup-v1"&&result.missing_current_employees===0&&/^[a-f0-9]{64}$/.test(result.current_business_checksum||"")?"business":
  result.kind==="full"&&backup.format==="openaa-full-backup-v1"&&result.restore_enabled===true&&result.missing_current_employees===0&&result.retired_current_employees===0&&/^[a-f0-9]{64}$/.test(result.current_full_checksum||"")?"full":null;
 return restoreKind;
}
export function validBackupPreview(result){
 return result?.checksum_valid===true&&typeof result.restore_enabled==="boolean"&&typeof result.missing_current_employees==="number"&&typeof result.retired_current_employees==="number"&&["business","configuration","full"].includes(result.kind);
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

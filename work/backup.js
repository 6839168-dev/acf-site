// Preserve the existing JSON format and filenames across backup callers.
export function jsonBackupFile(data,filename){
  return new File([JSON.stringify(data,null,2)],filename,{type:"application/json"});
}
export function validSystemBackup(data,kind){
  return Boolean(data?.format==="openaa-"+kind+"-backup-v1"&&data.schema_version===1&&data.data&&/^[a-f0-9]{64}$/.test(data.checksum||""));
}

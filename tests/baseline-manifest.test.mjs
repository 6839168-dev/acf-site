import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createManifest,verifyManifest} from "../scripts/baseline-manifest.mjs";

const root=await mkdtemp(join(tmpdir(),"acf-baseline-manifest-test-"));
const artifact=join(root,"artifact");
const sqlName="acf-baseline-candidate.sql";
const sha=value=>createHash("sha256").update(value).digest("hex");
const meta={
  source_commit:"a".repeat(40),postgres_version:"17.6",
  pg_dump_version:"pg_dump (PostgreSQL) 17.6",supabase_cli_version:"2.90.0"
};
const file=async(path,content)=>{
  await mkdir(join(root,path,".."),{recursive:true});
  await writeFile(join(root,path),content);
};
const candidate=async sql=>{
  await writeFile(join(artifact,sqlName),sql);
  await writeFile(join(artifact,"acf-baseline-candidate.sha256"),sha(sql)+"  "+sqlName+"\n");
};
try{
  await mkdir(artifact);
  for(const path of [
    "scripts/initialization-baseline.sh","scripts/baseline-public-acl.sql",
    "scripts/baseline-manifest.mjs","supabase/tests/current/initialization-inventory.sql"
  ])await file(path,path);
  await file("supabase/migrations/20260101000000_initial.sql","create table demo(id integer);");
  await file("supabase/migrations/README.md","not a migration");
  await candidate("-- dump random key A\ncreate table demo(id integer);\n");
  const inventory='{"kind":"relation","object":"public.demo","details":{}}\n';
  await writeFile(join(artifact,"acf-baseline-inventory.jsonl"),inventory);
  const original=await createManifest(root,artifact,meta);
  assert.equal(original.migration_count,1);
  assert.equal(original.inventory_records,1);
  assert.equal(original.candidate_lines,2);
  assert.deepEqual(await verifyManifest(root,artifact,meta.source_commit),original);
  await assert.rejects(verifyManifest(root,artifact,"b".repeat(40)),/source commit mismatch/);

  // Frontend-only changes and incidental pg_dump bytes do not duplicate archives.
  await file("work/app.js","frontend changes");
  await candidate("-- dump random key B\ncreate table demo(id integer);\n");
  const regenerated=await createManifest(root,artifact,{...meta,source_commit:"b".repeat(40)});
  assert.equal(regenerated.archive_id,original.archive_id);
  assert.notEqual(regenerated.candidate_sha256,original.candidate_sha256);

  await writeFile(join(artifact,sqlName),"tampered SQL");
  await assert.rejects(verifyManifest(root,artifact),/checksum mismatch/);
  await candidate("-- dump random key B\ncreate table demo(id integer);\n");
  await writeFile(join(artifact,"acf-baseline-inventory.jsonl"),inventory+inventory);
  await assert.rejects(verifyManifest(root,artifact),/manifest mismatch/);
  await writeFile(join(artifact,"acf-baseline-inventory.jsonl"),inventory);
  await verifyManifest(root,artifact);

  // A real migration or generator change invalidates an old archive.
  await file("supabase/migrations/20260102000000_next.sql","alter table demo add column label text;");
  await assert.rejects(verifyManifest(root,artifact),/manifest mismatch/);
  const changed=await createManifest(root,artifact,meta);
  assert.equal(changed.migration_count,2);
  assert.notEqual(changed.archive_id,original.archive_id);
  await file("scripts/baseline-public-acl.sql","new generation logic");
  const revised=await createManifest(root,artifact,meta);
  assert.notEqual(revised.archive_id,changed.archive_id);

  // The manifest itself cannot claim a different count or archive ID.
  const manifestPath=join(artifact,"acf-baseline-manifest.json");
  const forged=JSON.parse(await readFile(manifestPath,"utf8"));
  forged.inventory_records=9;
  await writeFile(manifestPath,JSON.stringify(forged));
  await assert.rejects(verifyManifest(root,artifact),/manifest mismatch/);
  console.log("Baseline archive manifest integrity, deduplication and change detection passed");
}finally{
  await rm(root,{recursive:true,force:true});
}

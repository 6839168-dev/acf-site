import {createHash} from "node:crypto";
import {readFile,readdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";

const names={
  sql:"acf-baseline-candidate.sql",
  checksum:"acf-baseline-candidate.sha256",
  inventory:"acf-baseline-inventory.jsonl",
  manifest:"acf-baseline-manifest.json"
};
const sha=value=>createHash("sha256").update(value).digest("hex");
// Keep one source of truth: the actual migrations, generator, ACL replay and
// inventory definition. A frontend-only edit cannot create another archive.
const generationFiles=[
  "scripts/initialization-baseline.sh",
  "scripts/baseline-public-acl.sql",
  "scripts/baseline-manifest.mjs",
  "supabase/tests/current/initialization-inventory.sql"
];

async function inputFingerprint(root){
  const migrations=(await readdir(join(root,"supabase/migrations")))
    .filter(name=>name.endsWith(".sql")).sort();
  assert.ok(migrations.length,"no migration SQL files");
  const files=[...migrations.map(name=>"supabase/migrations/"+name),...generationFiles].sort();
  const hashes=await Promise.all(files.map(async path=>[path,sha(await readFile(join(root,path)))]));
  return {
    migration_count:migrations.length,
    latest_migration:migrations.at(-1),
    generation_input_sha256:sha(JSON.stringify(hashes))
  };
}

function checkedVersion(value,label){
  assert.equal(typeof value,"string",label+" must be text");
  assert.ok(value.length>0&&value.length<=160&&!/[\r\n\x00]/.test(value),label+" is invalid");
  return value;
}

async function calculate(root,dir,{source_commit,postgres_version,pg_dump_version,supabase_cli_version}){
  assert.match(source_commit,/^[0-9a-f]{40}$/,"invalid source commit");
  const versions={
    postgres_version:checkedVersion(postgres_version,"PostgreSQL version"),
    pg_dump_version:checkedVersion(pg_dump_version,"pg_dump version"),
    supabase_cli_version:checkedVersion(supabase_cli_version,"Supabase CLI version")
  };
  const input=await inputFingerprint(root);
  const sql=await readFile(join(dir,names.sql));
  assert.ok(sql.length,"empty SQL candidate");
  const candidate_sha256=sha(sql);
  const checksum=(await readFile(join(dir,names.checksum),"utf8")).trim();
  assert.equal(checksum,candidate_sha256+"  "+names.sql,"candidate checksum mismatch");
  const inventory=await readFile(join(dir,names.inventory),"utf8");
  const rows=inventory.trim().split("\n");
  assert.ok(inventory.trim().length>0,"empty initialization inventory");
  for(const line of rows){
    const row=JSON.parse(line);
    assert.ok(typeof row.kind==="string"&&typeof row.object==="string","invalid inventory row");
  }
  const inventory_sha256=sha(inventory);
  // pg_dump can generate a random restrict key; version the archive by
  // source inputs and verified schema, not incidental dump bytes.
  const archive_id=sha(JSON.stringify({format_version:1,...input,...versions,inventory_sha256}));
  return {
    format_version:1,archive_id,source_commit,...input,...versions,
    inventory_sha256,inventory_records:rows.length,
    candidate_sha256,candidate_bytes:sql.length,
    candidate_lines:sql.toString("utf8").split("\n").length-(sql.toString("utf8").endsWith("\n")?1:0)
  };
}

export async function createManifest(root,dir,metadata){
  const manifest=await calculate(root,dir,metadata);
  await writeFile(join(dir,names.manifest),JSON.stringify(manifest,null,2)+"\n");
  return manifest;
}

export async function verifyManifest(root,dir,expectedCommit){
  const supplied=JSON.parse(await readFile(join(dir,names.manifest),"utf8"));
  if(expectedCommit)assert.equal(supplied.source_commit,expectedCommit,"candidate source commit mismatch");
  const expected=await calculate(root,dir,supplied);
  assert.deepEqual(supplied,expected,"baseline manifest mismatch");
  return expected;
}

async function main(){
  const [mode,dir,commit]=process.argv.slice(2);
  assert.ok(dir,"Usage: baseline-manifest.mjs create|verify ARTIFACT_DIR [EXPECTED_COMMIT]");
  const root=process.cwd();
  let manifest;
  if(mode==="create"){
    const version=async name=>(await readFile(join(dir,name),"utf8")).trim();
    manifest=await createManifest(root,dir,{
      source_commit:process.env.GITHUB_SHA,
      postgres_version:await version("acf-baseline-postgres-version.txt"),
      pg_dump_version:await version("acf-baseline-pg-dump-version.txt"),
      supabase_cli_version:await version("acf-baseline-supabase-version.txt")
    });
  }else if(mode==="verify"){
    manifest=await verifyManifest(root,dir,commit);
  }else throw Error("Unknown baseline manifest command");
  console.log(manifest.archive_id);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  await main();
}

import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,mkdir,writeFile,readFile,copyFile,rm,chmod} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createManifest} from "../scripts/baseline-manifest.mjs";

const run=promisify(execFile);
const root=await mkdtemp(join(tmpdir(),"acf-baseline-archive-test-"));
const artifact=join(root,"artifact");
const version={postgres_version:"17.6",pg_dump_version:"pg_dump 17.6",supabase_cli_version:"2.90.0"};
const sha=s=>createHash("sha256").update(s).digest("hex");
const file=async(path,content)=>{
  await mkdir(join(root,path,".."),{recursive:true});
  await writeFile(join(root,path),content);
};
const source=path=>new URL("../"+path,import.meta.url);
const mock=`#!/usr/bin/env node
const {existsSync,mkdirSync,readFileSync,writeFileSync,readdirSync,copyFileSync}=require("node:fs");
const {join,basename}=require("node:path");
const args=process.argv.slice(2);
const state=process.env.MOCK_GH_STATE;
const op=args.slice(0,2).join(" ");
const tag=args[2];
const dir=join(state,tag||"");
const tagFile=join(state,"tag.json");
const counter=join(state,"create-count");
if(op==="release view"){
  if(!existsSync(dir))process.exit(1);
  console.log(JSON.stringify({isDraft:false,isPrerelease:true}));
}else if(op==="release create"){
  if(existsSync(dir)||existsSync(tagFile))process.exit(1);
  mkdirSync(dir,{recursive:true});
  for(const path of args.slice(3,args.indexOf("--target")))copyFileSync(path,join(dir,basename(path)));
  writeFileSync(tagFile,JSON.stringify({object:{type:"commit",sha:args[args.indexOf("--target")+1]}}));
  writeFileSync(counter,"1");
  console.log("created");
}else if(op==="release download"){
  for(const name of readdirSync(dir))copyFileSync(join(dir,name),join(args[args.indexOf("--dir")+1],name));
}else if(args[0]==="api"){
  if(!existsSync(tagFile))process.exit(1);
  console.log(readFileSync(tagFile,"utf8"));
}else process.exit(2);
`;

try{
  await mkdir(artifact);
  await mkdir(join(root,"bin"));
  await mkdir(join(root,"state"));
  await file("bin/gh",mock);
  await chmod(join(root,"bin/gh"),0o755);
  // A real manifest calculation uses the actual module in the fixture checkout.
  for(const path of ["scripts/baseline-manifest.mjs","scripts/archive-initialization-baseline.sh"]){
    await mkdir(join(root,path,".."),{recursive:true});
    await copyFile(source(path),join(root,path));
  }
  for(const path of ["scripts/initialization-baseline.sh","scripts/baseline-public-acl.sql","supabase/tests/current/initialization-inventory.sql"])
    await file(path,path);
  await file("supabase/migrations/20260101000000_initial.sql","create table demo(id integer);");
  await writeFile(join(artifact,"acf-baseline-inventory.jsonl"),'{"kind":"relation","object":"public.demo","details":{}}\n');

  async function makeArtifact(sql,source_commit){
    await writeFile(join(artifact,"acf-baseline-candidate.sql"),sql);
    await writeFile(join(artifact,"acf-baseline-candidate.sha256"),sha(sql)+"  acf-baseline-candidate.sql\n");
    return createManifest(root,artifact,{...version,source_commit});
  }
  function publish(commit,ref="refs/heads/main"){
    return run("bash",["scripts/archive-initialization-baseline.sh",artifact],{
      cwd:root,env:{...process.env,PATH:join(root,"bin")+":"+process.env.PATH,
        GH_REPO:"example/acf",GH_TOKEN:"mock-only",MOCK_GH_STATE:join(root,"state"),
        GITHUB_ACTIONS:"true",GITHUB_EVENT_NAME:"push",GITHUB_REF:ref,GITHUB_SHA:commit}
    });
  }
  const firstCommit="a".repeat(40),secondCommit="b".repeat(40);
  const first=await makeArtifact("original SQL\n",firstCommit);
  await assert.rejects(publish(firstCommit,"refs/heads/topic"),/requires main CI/);
  const result=await publish(firstCommit);
  assert.match(result.stdout,/Verified durable database archive/);
  const saved=join(root,"state","acf-db-baseline-"+first.archive_id);
  const second=await makeArtifact("same schema, different dump bytes\n",secondCommit);
  assert.equal(second.archive_id,first.archive_id);
  const existing=await publish(secondCommit);
  assert.match(existing.stdout,/already archived/);
  assert.equal(await readFile(join(saved,"acf-baseline-candidate.sql"),"utf8"),"original SQL\n");
  assert.equal(await readFile(join(root,"state/create-count"),"utf8"),"1");

  // A corrupted durable copy or mismatched tag must never silently pass.
  await writeFile(join(saved,"acf-baseline-candidate.sql"),"corrupt");
  await assert.rejects(publish(secondCommit),/checksum mismatch/);
  await writeFile(join(saved,"acf-baseline-candidate.sql"),"original SQL\n");
  await writeFile(join(root,"state/tag.json"),JSON.stringify({object:{type:"commit",sha:secondCommit}}));
  await assert.rejects(publish(secondCommit));
  console.log("Baseline archive create, reuse, tamper rejection and main-only guard passed");
}finally{
  await rm(root,{recursive:true,force:true});
}

// Fetch the exact official browser distribution at build time; no runtime CDN.
import {execFileSync} from "node:child_process";
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {Script} from "node:vm";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
const version="2.49.4";
const integrity="sha512-jUF0uRUmS8BKt37t01qaZ88H9yV1mbGYnqLeuFWLcdV+x1P4fl0yP9DGtaEhFPZcwSom7u16GkLEH9QJZOqOkw==";
const temp=mkdtempSync(join(tmpdir(),"acf-supabase-"));
try{
  const [pkg]=JSON.parse(execFileSync("npm",["pack","--ignore-scripts","--json","--registry=https://registry.npmjs.org","@supabase/supabase-js@"+version],{cwd:temp,encoding:"utf8"}));
  if(pkg.name!=="@supabase/supabase-js"||pkg.version!==version||!pkg.integrity)throw Error("Unexpected SDK package");
  const archive=join(temp,pkg.filename);
  if(pkg.integrity!==integrity||"sha512-"+createHash("sha512").update(readFileSync(archive)).digest("base64")!==integrity)throw Error("Pinned SDK archive integrity mismatch");
  const extract=name=>execFileSync("tar",["-xOf",archive,"package/"+name],{maxBuffer:8*1024*1024});
  const metadata=JSON.parse(extract("package.json").toString("utf8"));
  if(metadata.version!==version||metadata.name!==pkg.name)throw Error("SDK metadata mismatch");
  const bundle=extract("dist/umd/supabase.js");
  // Validate syntax during static builds; real browser execution is tested in CI.
  try{new Script(bundle.toString("utf8"),{filename:"supabase-"+version+".js"});}
  catch(error){throw Error("SDK syntax check failed: "+error.name+": "+error.message);}
  const out=resolve("work/vendor");
  mkdirSync(out,{recursive:true});
  writeFileSync(join(out,"supabase-"+version+".js"),bundle);
  writeFileSync(join(out,"supabase-"+version+".LICENSE"),extract("LICENSE"));
  console.log("Prepared browser SDK "+version+" ("+bundle.length+" bytes); "+pkg.integrity);
}finally{rmSync(temp,{recursive:true,force:true});}

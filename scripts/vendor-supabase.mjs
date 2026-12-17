// Fetch the exact official browser distribution at build time; no runtime CDN.
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {runInNewContext} from "node:vm";
const version="2.49.4";
const temp=mkdtempSync(join(tmpdir(),"acf-supabase-"));
try{
  const [pkg]=JSON.parse(execFileSync("npm",["pack","--ignore-scripts","--json","--registry=https://registry.npmjs.org","@supabase/supabase-js@"+version],{cwd:temp,encoding:"utf8"}));
  if(pkg.name!=="@supabase/supabase-js"||pkg.version!==version||!pkg.integrity)throw Error("Unexpected SDK package");
  const archive=join(temp,pkg.filename);
  const extract=name=>execFileSync("tar",["-xOf",archive,"package/"+name],{maxBuffer:8*1024*1024});
  const metadata=JSON.parse(extract("package.json").toString("utf8"));
  if(metadata.version!==version||metadata.name!==pkg.name)throw Error("SDK metadata mismatch");
  const bundle=extract("dist/umd/supabase.js");
  // Execute the actual UMD bundle in a browser-like global, without network access.
  const context={console,URL,URLSearchParams,Headers,Request,Response,TextEncoder,TextDecoder,setTimeout,clearTimeout,setInterval,clearInterval,fetch:()=>{throw Error("Unexpected network during SDK smoke test");}};
  context.self=context;context.window=context;
  runInNewContext(bundle.toString("utf8"),context,{timeout:5000});
  if(typeof context.supabase?.createClient!=="function")throw Error("Browser SDK missing createClient");
  const out=resolve("work/vendor");
  mkdirSync(out,{recursive:true});
  writeFileSync(join(out,"supabase-"+version+".js"),bundle);
  writeFileSync(join(out,"supabase-"+version+".LICENSE"),extract("LICENSE"));
  console.log("Verified browser SDK "+version+" ("+bundle.length+" bytes); "+pkg.integrity);
}finally{rmSync(temp,{recursive:true,force:true});}

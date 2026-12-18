// Build the deployable static site into dist/ from an explicit whitelist.
//
// The repository root also contains supabase/ (migrations, Edge Function
// source), tests/ and scripts/; serving the root made all of those publicly
// downloadable. Only the files listed below may reach dist/ — everything
// else in the repo stays out of the deployment by construction.
import {execFileSync} from "node:child_process";
import {copyFileSync,existsSync,mkdirSync,readdirSync,rmSync,statSync} from "node:fs";
import {dirname,join,relative,resolve,sep} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

const ROOT_FILES=["index.html","cloud-work.html","recover.html","manifest.webmanifest"];
const WHOLE_DIRS=["icons","work/vendor"];
// Top level of work/ only: scripts and stylesheets. Subdirectories other
// than work/vendor (handled above) are not shipped.
const WORK_EXTENSIONS=new Set([".js",".css"]);
// Defense in depth: even if the whitelist above is edited carelessly,
// refuse to finish a build that contains any of these.
const FORBIDDEN_TOP_LEVEL=new Set(["supabase","tests","scripts",".git",".github"]);

function listFiles(dir,base=dir){
  const out=[];
  for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    const path=join(dir,entry.name);
    if(entry.isDirectory())out.push(...listFiles(path,base));
    else if(entry.isFile())out.push(relative(base,path));
    else throw Error("Refusing to ship non-regular file: "+relative(base,path));
  }
  return out;
}

export function buildStatic({root,outDir,runVendor=true}={}){
  root=resolve(root??join(dirname(fileURLToPath(import.meta.url)),".."));
  outDir=resolve(outDir??join(root,"dist"));
  if(outDir===root||root.startsWith(outDir+sep))throw Error("Output directory must not be the repository root or its parent: "+outDir);

  // The pinned Supabase browser SDK is generated, never committed; it must
  // exist before work/vendor is copied into dist/.
  if(runVendor)execFileSync(process.execPath,[join(root,"scripts","vendor-supabase.mjs")],{cwd:root,stdio:"inherit"});

  const planned=[];
  for(const file of ROOT_FILES){
    if(!existsSync(join(root,file)))throw Error("Whitelisted file is missing: "+file);
    planned.push(file);
  }
  for(const dir of WHOLE_DIRS){
    const abs=join(root,dir);
    if(!existsSync(abs)||!statSync(abs).isDirectory())throw Error("Whitelisted directory is missing: "+dir+(dir==="work/vendor"?" (vendor step did not produce it)":""));
    const files=listFiles(abs,root);
    if(files.length===0)throw Error("Whitelisted directory is empty: "+dir);
    planned.push(...files);
  }
  const workFiles=readdirSync(join(root,"work"),{withFileTypes:true})
    .filter(entry=>entry.isFile()&&WORK_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf("."))))
    .map(entry=>join("work",entry.name))
    .sort();
  if(workFiles.length===0)throw Error("No work/*.js or work/*.css files found");
  planned.push(...workFiles);

  rmSync(outDir,{recursive:true,force:true});
  for(const file of planned){
    const dest=join(outDir,file);
    mkdirSync(dirname(dest),{recursive:true});
    copyFileSync(join(root,file),dest);
  }

  const shipped=listFiles(outDir);
  for(const file of shipped){
    const top=file.split(sep)[0];
    if(FORBIDDEN_TOP_LEVEL.has(top))throw Error("Forbidden path reached dist/: "+file);
  }
  return shipped;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const shipped=buildStatic();
  console.log("Built dist/ from whitelist ("+shipped.length+" files):");
  for(const file of shipped)console.log("  "+file.split(sep).join("/"));
}

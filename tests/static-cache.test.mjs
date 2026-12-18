import assert from "node:assert/strict";
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {buildStatic} from "../scripts/build-static.mjs";
const config=JSON.parse(readFileSync("vercel.json","utf8"));
const cache=source=>config.headers.find(rule=>rule.source===source)?.headers.find(h=>h.key==="Cache-Control")?.value;
for(const source of ["/","/(.*\\.html)","/manifest.webmanifest"])assert.equal(cache(source),"no-cache, must-revalidate");
assert.equal(cache("/work/:path((?!vendor/).*)"),"public, max-age=0, must-revalidate");
assert.equal(cache("/icons/:path*"),"public, max-age=0, must-revalidate");
assert.equal(cache("/work/vendor/supabase-2.49.4.js"),"public, max-age=31536000, immutable");
assert.equal(config.headers.filter(rule=>rule.headers.some(h=>h.value.includes("immutable"))).length,1);
assert.equal(config.git.deploymentEnabled.main,true);
assert.equal(config.git.deploymentEnabled["**"],false);

// The deployment is built into dist/ from a whitelist; the repository root
// (with supabase/, tests/ and scripts/) must never be the output directory.
assert.equal(config.buildCommand,"node scripts/build-static.mjs");
assert.equal(config.outputDirectory,"dist");
const buildSource=readFileSync("scripts/build-static.mjs","utf8");
assert.ok(buildSource.indexOf("vendor-supabase.mjs")>-1&&buildSource.indexOf("vendor-supabase.mjs")<buildSource.indexOf("rmSync(outDir"),"vendor step must run before dist/ is assembled");

// Fixture build: only whitelisted files ship, everything else stays out.
const fixture=mkdtempSync(join(tmpdir(),"acf-build-static-"));
try{
  const root=join(fixture,"repo"),outDir=join(fixture,"dist");
  const put=(path,content="x")=>{mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),content);};
  for(const file of ["index.html","cloud-work.html","recover.html","manifest.webmanifest"])put(file);
  put("icons/aa-192.png");put("work/app.js");put("work/styles.css");
  put("work/vendor/supabase-2.49.4.js");put("work/vendor/supabase-2.49.4.LICENSE");
  // None of these may reach dist/.
  put("supabase/migrations/20261218010000_secret.sql");put("supabase/functions/acf-login/index.ts");
  put("tests/static-cache.test.mjs");put("scripts/vendor-supabase.mjs");put("scripts/build-static.mjs");
  put("README.md");put("vercel.json");put("work/notes.txt");put("work/sub/evil.js");put(".github/workflows/ci.yml");
  const shipped=buildStatic({root,outDir,runVendor:false}).map(file=>file.split("\\").join("/")).sort();
  assert.deepEqual(shipped,[
    "cloud-work.html","icons/aa-192.png","index.html","manifest.webmanifest","recover.html",
    "work/app.js","work/styles.css","work/vendor/supabase-2.49.4.LICENSE","work/vendor/supabase-2.49.4.js",
  ]);
  for(const forbidden of ["supabase","tests","scripts","README.md","vercel.json","work/notes.txt","work/sub"])
    assert.ok(!existsSync(join(outDir,forbidden)),forbidden+" must not be in dist/");
}finally{rmSync(fixture,{recursive:true,force:true});}

// Security headers apply site-wide; the blanket rule carries no cache policy.
const blanket=config.headers.filter(rule=>rule.source==="/(.*)"||rule.source==="/:path*");
assert.equal(blanket.length,1);
assert.equal(blanket[0].source,"/(.*)");
assert.ok(!blanket[0].headers.some(h=>h.key==="Cache-Control"));
const security=Object.fromEntries(blanket[0].headers.map(h=>[h.key,h.value]));
assert.equal(security["X-Frame-Options"],"DENY");
assert.equal(security["X-Content-Type-Options"],"nosniff");
assert.equal(security["Referrer-Policy"],"no-referrer");
const csp=Object.fromEntries(security["Content-Security-Policy"].split(";").map(part=>part.trim()).filter(Boolean)
  .map(directive=>{const [name,...values]=directive.split(/\s+/);return [name,values];}));
const projectUrl=readFileSync("work/config.js","utf8").match(/projectUrl\s*=\s*"(https:\/\/[^"]+)"/)[1];
assert.deepEqual(csp["default-src"],["'self'"]);
assert.deepEqual(csp["script-src"],["'self'"]);
// index.html/recover.html carry inline <style> and cloud-work.html an inline
// style attribute, so style-src needs 'unsafe-inline' until those move out.
assert.deepEqual(csp["style-src"],["'self'","'unsafe-inline'"]);
assert.deepEqual(csp["connect-src"],["'self'",projectUrl]);
assert.deepEqual(csp["frame-ancestors"],["'none'"]);
assert.deepEqual(csp["object-src"],["'none'"]);
assert.ok(!security["Content-Security-Policy"].includes("unsafe-eval"));
assert.ok(!security["Content-Security-Policy"].includes("*"));

// script-src 'self' only holds while no page grows an inline <script>.
for(const page of ["index.html","cloud-work.html","recover.html"]){
  const html=readFileSync(page,"utf8");
  for(const tag of html.match(/<script\b[^>]*>/gi)??[])assert.ok(/\bsrc\s*=/.test(tag),page+" has an inline script: "+tag);
}
console.log("Static cache, build whitelist and security header regression passed; only pinned SDK is immutable.");

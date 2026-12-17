import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {spawn} from "node:child_process";
import {once} from "node:events";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

const html=`<!doctype html><html><body><p id="result">PENDING</p><script type="module" src="/smoke.js"></script></body></html>`;
const smoke=`
const result=document.getElementById("result");
let outcome;
const report=async(value)=>{result.textContent=value;await fetch("/result",{method:"POST",body:value});};
try{
  const {createClient}=await import("/work/supabase-client.js");
  if(typeof createClient!=="function")throw Error("Missing createClient");
  let calls=0;
  const client=createClient(location.origin,"test-only-key",{
    auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{fetch:async(input,init)=>{
      const url=new URL(typeof input==="string"?input:input.url??String(input));
      if(url.origin!==location.origin||url.pathname!=="/rest/v1/sdk_smoke")throw Error("Unexpected SDK request: "+url.pathname);
      calls++;
      return new Response(JSON.stringify([{id:1}]),{status:200,headers:{"Content-Type":"application/json"}});
    }}
  });
  const response=await client.from("sdk_smoke").select("id");
  if(response.error||response.data?.[0]?.id!==1||calls!==1)throw Error("SDK query smoke test failed");
  outcome="ACF_SDK_BROWSER_PASS";
}catch(error){outcome="ACF_SDK_BROWSER_FAIL: "+error.name+": "+error.message;}
await report(outcome);
`;
const assets=new Map([
 ["/work/supabase-client.js","work/supabase-client.js"],
 ["/work/vendor/supabase-2.49.4.js","work/vendor/supabase-2.49.4.js"]
]);
let finish;
const completion=new Promise(resolve=>{finish=resolve;});
const requests=[];
const server=createServer(async(req,res)=>{
 try{
   const path=new URL(req.url,"http://localhost").pathname;
   requests.push(path);
   res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; connect-src 'self'");
   if(path==="/result"&&req.method==="POST"){let body="";for await(const chunk of req){body+=chunk;if(body.length>4096){res.writeHead(413).end();return;}}res.writeHead(204).end();finish(body);return;}
   if(path==="/"){res.setHeader("Content-Type","text/html");return res.end(html);}
   if(path==="/smoke.js"){res.setHeader("Content-Type","text/javascript");return res.end(smoke);}
   if(assets.has(path)){res.setHeader("Content-Type","text/javascript");return res.end(await readFile(assets.get(path)));}
   res.writeHead(404).end();
 }catch(error){res.writeHead(500).end(String(error));}
});
server.listen(0,"127.0.0.1");await once(server,"listening");
const profile=await mkdtemp(join(tmpdir(),"acf-chrome-"));
let browser,timer,errors="";
try{
 browser=spawn(process.env.ACF_CHROME||"google-chrome",["--headless","--no-sandbox","--disable-gpu","--disable-background-networking","--disable-dev-shm-usage","--no-first-run","--user-data-dir="+profile,"http://127.0.0.1:"+server.address().port+"/"],{stdio:["ignore","ignore","pipe"]});
 browser.stderr.on("data",chunk=>errors=(errors+chunk).slice(-3000));
 const result=await Promise.race([
   completion,
   new Promise((_,reject)=>{browser.once("error",reject);browser.once("exit",(code,signal)=>reject(Error("Chrome exited before reporting: "+code+" "+signal)));}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Browser result timeout; requested: "+requests.join(", "))),45000);})
 ]);
 assert.equal(result,"ACF_SDK_BROWSER_PASS");
 assert.ok(requests.includes("/work/vendor/supabase-2.49.4.js"),"Local SDK was not requested");
 console.log("Local Supabase SDK imported, initialized and queried successfully in Chrome.");
}catch(error){throw Error(error.message+"\nRequests: "+requests.join(", ")+"\nChrome diagnostics: "+errors);}
finally{
 clearTimeout(timer);
 if(browser&&browser.exitCode===null&&browser.signalCode===null){const closed=once(browser,"close");browser.kill("SIGKILL");await closed;}
 server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});
}

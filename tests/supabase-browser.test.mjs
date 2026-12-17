import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {spawn} from "node:child_process";
import {once} from "node:events";
import assert from "node:assert/strict";

const html=`<!doctype html><html><body><p id="result">PENDING</p><script type="module" src="/smoke.js"></script></body></html>`;
const smoke=`
const result=document.getElementById("result");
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
  result.textContent="ACF_SDK_BROWSER_PASS";
}catch(error){result.textContent="ACF_SDK_BROWSER_FAIL: "+error.name+": "+error.message;}
`;
const assets=new Map([
 ["/work/supabase-client.js","work/supabase-client.js"],
 ["/work/vendor/supabase-2.49.4.js","work/vendor/supabase-2.49.4.js"]
]);
const server=createServer(async(req,res)=>{
 try{
   const path=new URL(req.url,"http://localhost").pathname;
   res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; connect-src 'none'");
   if(path==="/"){res.setHeader("Content-Type","text/html");return res.end(html);}
   if(path==="/smoke.js"){res.setHeader("Content-Type","text/javascript");return res.end(smoke);}
   if(assets.has(path)){res.setHeader("Content-Type","text/javascript");return res.end(await readFile(assets.get(path)));}
   res.writeHead(404).end();
 }catch(error){res.writeHead(500).end(String(error));}
});
server.listen(0,"127.0.0.1");await once(server,"listening");
try{
 const browser=spawn(process.env.ACF_CHROME||"google-chrome",["--headless","--no-sandbox","--disable-gpu","--disable-background-networking","--disable-dev-shm-usage","--virtual-time-budget=10000","--dump-dom","http://127.0.0.1:"+server.address().port+"/"],{stdio:["ignore","pipe","pipe"]});
 let output="",errors="";
 browser.stdout.on("data",chunk=>output+=chunk);browser.stderr.on("data",chunk=>errors=(errors+chunk).slice(-4000));
 const timer=setTimeout(()=>browser.kill("SIGKILL"),45000);
 try{
   const [code]=await once(browser,"close");
   assert.equal(code,0,errors);
   assert.ok(output.includes('<p id="result">ACF_SDK_BROWSER_PASS</p>'),"SDK browser verification failed: "+output.slice(-2000)+"\n"+errors);
   console.log("Local Supabase SDK imported, initialized and queried successfully in Chrome.");
 }finally{clearTimeout(timer);}
}finally{server.close();}

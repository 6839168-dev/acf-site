import {createServer} from "node:http";
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import assert from "node:assert/strict";

const html='<!doctype html><html><head><title>ACF isolated performance</title></head><body><script type="module" src="/benchmark.js"></script></body></html>';
const benchmark=`
const round=n=>Math.round(n*10)/10;
async function openLogin(){
  const start=performance.now();
  const frame=document.createElement("iframe");
  frame.width="390";frame.height="844";
  frame.src="/cloud-work.html";
  document.body.append(frame);
  try{
    const deadline=performance.now()+15000;
    while(performance.now()<deadline){
      const doc=frame.contentDocument;
      const login=doc?.getElementById("login"),startup=doc?.getElementById("startupStatus");
      if(login&&!login.hidden&&startup?.hidden){
        const perf=frame.contentWindow.performance;
        const sdk=perf.getEntriesByName(location.origin+"/work/vendor/supabase-2.49.4.js")[0];
        if(!sdk)throw Error("SDK resource timing missing");
        return {readyMs:round(performance.now()-start),sdkTransferBytes:sdk.transferSize,viewportWidth:frame.contentWindow.innerWidth};
      }
      await new Promise(r=>setTimeout(r,25));
    }
    throw Error("Login shell did not become ready");
  }finally{frame.remove();}
}
async function renderBenchmark(){
  const {renderInBatches}=await import("/work/render-batches.js");
  const {createRecordCard}=await import("/work/ui.js");
  const groups=Array.from({length:300},(_,i)=>i);
  const target=document.createElement("main");document.body.append(target);
  const render=i=>{
    const card=createRecordCard(String(i),"20 items");
    for(let n=0;n<20;n++){const item=document.createElement("div");item.textContent="Synthetic work item "+n;card.append(item);}
    target.append(card);
  };
  const start=performance.now();
  for(const i of groups)render(i);
  const synchronousMs=round(performance.now()-start);
  if(target.childElementCount!==groups.length)throw Error("Baseline missing cards");
  target.replaceChildren();
  let firstYieldMs=null,yields=0;
  const began=performance.now();
  const result=await renderInBatches(groups,render,()=>true,{weight:()=>20,yieldFrame:()=>new Promise(resolve=>{
    if(firstYieldMs===null)firstYieldMs=round(performance.now()-began);
    yields++;
    requestAnimationFrame(()=>resolve());
  })});
  if(!result||target.childElementCount!==groups.length||!yields)throw Error("Batched cards missing or no yield");
  if(yields>=149)throw Error("Adaptive scheduling did not reduce excess frame waits");
  const batchedMs=round(performance.now()-began);
  target.remove();
  return {syntheticCards:groups.length,syntheticItems:groups.length*20,synchronousMs,firstYieldMs,batchedMs,yields};
}
async function verifyPersonalNav(){
  const layouts=[];
  for(const [locale,labels] of [
    ["zh-CN",["我的报表","我的计划","修改补交","我的申请"]],
    ["en",["Reports","Plans","Edit/Late","Requests"]],
    ["es",["Informes","Planes","Corregir","Solicitudes"]]
  ]){
    localStorage.setItem("acf.interfaceLanguage",locale);
    const frame=document.createElement("iframe");
    frame.width="390";frame.height="1600";frame.src="/cloud-work.html";
    document.body.append(frame);
    try{
      const deadline=performance.now()+15000;
      let doc;
      while(performance.now()<deadline){
        doc=frame.contentDocument;
        if(doc?.getElementById("personalApplicationsTab")&&doc.getElementById("startupStatus")?.hidden)break;
        await new Promise(r=>setTimeout(r,25));
      }
      const buttons=["workRecordsSwitch","personalPlanTab","personalRevisionTab","personalApplicationsTab"].map(id=>doc?.getElementById(id));
      if(buttons.some(b=>!b))throw Error("Missing personal navigation buttons");
      // Isolated visual test, no test or production user login. Reveal only
      // the actual app-generated navigation to measure the rendered layout.
      doc.getElementById("login").hidden=true;
      doc.getElementById("app").hidden=false;
      const nav=buttons[0].parentElement;nav.hidden=false;
      for(const b of buttons)b.hidden=false;
      if(JSON.stringify(buttons.map(b=>b.textContent))!==JSON.stringify(labels))throw Error("Wrong navigation labels/order: "+locale);
      for(const width of [320,375,390,760]){
        frame.width=String(width);
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const rects=buttons.map(b=>b.getBoundingClientRect());
        if(rects.some(r=>Math.abs(r.top-rects[0].top)>1||r.height<44))throw Error("Navigation wraps or touch target too small: "+locale+" "+width);
        if(buttons.some(b=>b.scrollWidth>b.clientWidth+1))throw Error("Navigation label overflows: "+locale+" "+width+" "+JSON.stringify(buttons.map(b=>[b.textContent,b.scrollWidth,b.clientWidth])));
        if(Math.max(...rects.map(r=>r.width))-Math.min(...rects.map(r=>r.width))>1)throw Error("Unequal navigation widths: "+locale+" "+width);
        layouts.push(locale+" "+width);
      }
    }finally{frame.remove();}
  }
  localStorage.removeItem("acf.interfaceLanguage");
  return layouts;
}
async function verifyDateLayout(){
  const {createDateQuery}=await import("/work/ui.js");
  const {monthRange,workPlanRange}=await import("/work/dates.js");
  for(const href of ["/work/styles.css","/work/ui.css"]){
    const link=document.createElement("link");link.rel="stylesheet";link.href=href;
    await new Promise((resolve,reject)=>{link.onload=resolve;link.onerror=reject;document.head.append(link);});
  }
  const host=document.createElement("div");host.style.boxSizing="border-box";
  const top=document.createElement("div");top.style.height="250px";
  const nav=document.createElement("nav");nav.className="uiNavPrimary";nav.append(document.createElement("button"));nav.firstChild.textContent="Navigation";
  const section=document.createElement("section");
  const q=createDateQuery({labels:{month:"Month",day:"Day",range:"Range",start:"Start",end:"End",invalid:"Invalid"},
    monthRange,validateRange:workPlanRange,defaultDate:"2026-12-30",onChange(){}});
  section.append(q.root);const tail=document.createElement("div");tail.style.height="1600px";
  host.append(top,nav,section,tail);document.body.append(host);
  const results=[];
  try{
    q.reset("2026-12-30");
    if(q.month.parentElement.firstElementChild.textContent!=="12/2026")throw Error("Numeric month caption missing");
    for(const locale of ["zh-CN","en-US","es"]){
      document.documentElement.lang=locale;
      for(const width of [320,375,390,430]){
        host.style.width=width+"px";
        q.select("range");q.start.value="2026-12-01";q.end.value="2026-12-30";
        const a=q.start.parentElement.getBoundingClientRect(),b=q.end.parentElement.getBoundingClientRect(),r=section.getBoundingClientRect();
        if(Math.abs(a.top-b.top)>1||a.right>b.left||a.left<r.left||b.right>r.right||a.height!==44||b.height!==44)throw Error("Date range geometry "+locale+" "+width);
        if(q.start.parentElement.firstElementChild.textContent!=="12/01/2026"||q.end.parentElement.firstElementChild.textContent!=="12/30/2026")throw Error("Incorrect date captions "+locale);
        if(q.start.parentElement.firstElementChild.scrollWidth>a.width||q.end.parentElement.firstElementChild.scrollWidth>b.width)throw Error("Date text overflow "+width);
        if(q.start.getBoundingClientRect().width>a.width||q.end.getBoundingClientRect().width>b.width)throw Error("Native control overflow "+width);
        results.push(locale+" "+width);
      }
    }
    window.scrollTo(0,400);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    if(Math.abs(nav.getBoundingClientRect().top)>1)throw Error("Primary navigation is not sticky");
    return results;
  }finally{host.remove();window.scrollTo(0,0);}
}
let result;
try{result={ok:true,cold:await openLogin(),warm:await openLogin(),render:await renderBenchmark(),personalNav:await verifyPersonalNav(),dateLayout:await verifyDateLayout()};}
catch(error){result={ok:false,error:String(error.stack||error)};}
await fetch("/result",{method:"POST",body:JSON.stringify(result)});
`;
let finish;
const completion=new Promise(resolve=>{finish=resolve;});
const paths=[];
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,"http://localhost").pathname;paths.push(path);
    res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; worker-src 'none'");
    res.setHeader("Cache-Control","no-cache, must-revalidate");
    if(path==="/result"&&req.method==="POST"){let body="";for await(const chunk of req){body+=chunk;if(body.length>12000){res.writeHead(413).end();return;}}res.writeHead(204).end();finish(JSON.parse(body));return;}
    if(path==="/"){res.setHeader("Content-Type","text/html");return res.end(html);}
    if(path==="/benchmark.js"){res.setHeader("Content-Type","text/javascript");return res.end(benchmark);}
    // Never use real project configuration or access production data in this test.
    if(path==="/work/config.js"){res.setHeader("Content-Type","text/javascript");return res.end('export const projectUrl=location.origin; export const publishableKey="isolated-test-key";');}
    if(path==="/cloud-work.html"||path==="/manifest.webmanifest"||/^\/work\/[a-zA-Z0-9_.-]+\.(js|css)$/.test(path)||path==="/work/vendor/supabase-2.49.4.js"||/^\/icons\/[a-zA-Z0-9_.-]+\.png$/.test(path)){
      const types={html:"text/html",js:"text/javascript",css:"text/css",png:"image/png",webmanifest:"application/manifest+json"};
      res.setHeader("Content-Type",types[path.split(".").at(-1)]);
      if(path==="/work/vendor/supabase-2.49.4.js")res.setHeader("Cache-Control","public, max-age=31536000, immutable");
      return res.end(await readFile("."+path));
    }
    res.writeHead(404).end();
  }catch(error){res.writeHead(500).end(String(error));}
});
server.listen(0,"127.0.0.1");await once(server,"listening");
const profile=await mkdtemp(join(tmpdir(),"acf-perf-"));
let browser,timer,errors="";
try{
  browser=spawn(process.env.ACF_CHROME||"google-chrome",["--headless","--no-sandbox","--disable-gpu","--disable-background-networking","--disable-dev-shm-usage","--no-first-run","--user-data-dir="+profile,"http://127.0.0.1:"+server.address().port+"/"],{stdio:["ignore","ignore","pipe"]});
  browser.stderr.on("data",chunk=>errors=(errors+chunk).slice(-3000));
  const result=await Promise.race([completion,new Promise((_,reject)=>{browser.once("error",reject);browser.once("exit",(code,signal)=>reject(Error("Chrome exited: "+code+" "+signal)));}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Performance test timeout")),60000);})]);
  assert.equal(result.ok,true,result.error);
  assert.ok(result.cold.readyMs>=0&&result.warm.readyMs>=0);
  console.log("ACF isolated browser performance (not production timings): "+JSON.stringify(result));
}catch(error){throw Error(error.message+"\nRequests: "+paths.join(", ")+"\nChrome: "+errors);}
finally{
  clearTimeout(timer);
  if(browser&&browser.exitCode===null&&browser.signalCode===null){const closed=once(browser,"close");browser.kill("SIGKILL");await closed;}
  server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});
}

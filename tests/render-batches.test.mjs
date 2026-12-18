import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const source=await readFile(new URL("../work/render-batches.js",import.meta.url),"utf8");
const {renderInBatches}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const groups=Array.from({length:35},(_,i)=>({id:i,length:i===10?70:7}));
let drawn=[],frames=0;
assert.equal(await renderInBatches(groups,g=>drawn.push(g.id),()=>true,{weight:g=>g.length,budget:40,maxCards:8,yieldFrame:async()=>{frames++;}}),true);
assert.deepEqual(drawn,groups.map(g=>g.id));
assert.ok(frames>1);
let active=true;drawn=[];
assert.equal(await renderInBatches(groups,g=>drawn.push(g.id),()=>active,{maxCards:3,yieldFrame:async()=>{active=false;}}),false);
assert.deepEqual(drawn,[0,1,2]);
drawn=[];
assert.equal(await renderInBatches(groups,g=>drawn.push(g.id),()=>false),false);
assert.equal(drawn.length,0);
// Fast small lists should complete without a forced frame wait.
let tick=0;frames=0;drawn=[];
assert.equal(await renderInBatches(groups.slice(0,10),g=>drawn.push(g.id),()=>true,{now:()=>tick,yieldFrame:async()=>{frames++;}}),true);
assert.equal(frames,0);
assert.equal(drawn.length,10);
// Slow devices yield based on measured work, even before reaching the count limits.
drawn=[];frames=0;tick=0;
assert.equal(await renderInBatches(groups,g=>{drawn.push(g.id);tick+=3;},()=>true,{now:()=>tick,timeBudgetMs:8,yieldFrame:async()=>{frames++;}}),true);
assert.deepEqual(drawn,groups.map(g=>g.id));
assert.equal(frames,11);

const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
assert.ok(app.includes('await renderDays($("items"), rows, isTeam, current)'));
assert.ok(app.includes('renderDays(target, list);'));
assert.ok(app.includes('for (const group of groups.values()) renderGroup(group);'));
// Silent refresh: batched rendering builds off-screen and swaps once done,
// so the previous list stays visible while frames yield.
assert.ok(app.includes('const output = append ? target : document.createElement("div")'));
assert.ok(app.includes('.then(done => { if (done && !append) target.replaceChildren(...output.childNodes); return done; })'));
assert.ok(!app.includes('if (!append) target.replaceChildren();'),
  "renderDays must not blank the previous list before rendering");
console.log("Report batch rendering: order, completeness, cancellation and synchronous callers passed.");

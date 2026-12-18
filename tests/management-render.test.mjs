import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

// Minimal DOM stub exercising the real ui.js components (render behaviour,
// not source text): existing segmented buttons must be mounted, repeat
// selection must not re-fire, loading placeholders must clear.
class El {
  constructor(tag="div"){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};
    this.attributes={};this.classes=new Set();this.hidden=false;this.parentElement=null;
    this.classList={add:(...c)=>c.forEach(x=>this.classes.add(x)),
      toggle:(c,on)=>on?this.classes.add(c):this.classes.delete(c),
      contains:c=>this.classes.has(c)};}
  set className(v){this.classes=new Set(String(v).split(" ").filter(Boolean));}
  get className(){return [...this.classes].join(" ");}
  set textContent(v){this._text=v;this.children=[];}
  get textContent(){return this._text??this.children.map(c=>c.textContent).join("");}
  setAttribute(k,v){this.attributes[k]=String(v);}
  getAttribute(k){return this.attributes[k];}
  append(...nodes){for(const n of nodes){n.parentElement=this;this.children.push(n);}}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  remove(){if(this.parentElement)this.parentElement.children=
    this.parentElement.children.filter(c=>c!==this);this.parentElement=null;}
  replaceWith(node){const p=this.parentElement;if(!p)return;
    p.children[p.children.indexOf(this)]=node;node.parentElement=p;this.parentElement=null;}
  querySelectorAll(sel){const cls=sel.startsWith(".")?sel.slice(1):null;const out=[];
    const walk=el=>{for(const c of el.children){if(cls&&c.classes.has(cls))out.push(c);walk(c);}};
    walk(this);return out;}
  click(){this.onclick?.();}
}
globalThis.document={createElement:tag=>new El(tag),documentElement:{lang:"zh-CN"},body:new El("body")};
const {createSegmentedNav,showLoading,clearLoading,createLoading}=await import("../work/ui.js");

// Management toolbar pattern: pre-built action buttons passed as existing.
const existing=[new El("button"),new El("button")];
existing[0].textContent="正式报表";existing[1].textContent="计划回收站";
let selected=[];
const nav=createSegmentedNav(
  [{key:"reports",button:existing[0]},{key:"planRecycle",button:existing[1]}],
  {onSelect:key=>selected.push(key)});
assert.equal(nav.root.children.length,2,"existing toolbar buttons must be mounted in the track");
assert.ok(nav.root.children.includes(existing[0])&&nav.root.children.includes(existing[1]),
  "toolbar buttons must be the same elements, clickable in place");
nav.select("reports");
existing[0].click();
assert.deepEqual(selected,[],"repeat-selecting the current segment must not re-fire");
existing[1].click();
assert.deepEqual(selected,["planRecycle"],"selecting another segment fires once");

// Loading placeholder: shown, then replaced by content / cleared on error.
const body=new El("div");
const loading=showLoading(body,"加载中…");
assert.equal(body.children[0],loading);
body.replaceChildren(new El("div")); // management fill()
assert.equal(body.querySelectorAll(".uiLoading").length,0,"fill must drop the loading placeholder");
showLoading(body,"加载中…");
clearLoading(body,"加载失败，请重试");
assert.equal(body.querySelectorAll(".uiLoading").length,0,"error path must clear loading");
assert.equal(body.children[0].textContent,"加载失败，请重试");

// Source-level guards for the rest of the batch.
const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
const management=await readFile(new URL("../work/management.js",import.meta.url),"utf8");
const migration=await readFile(new URL(
  "../supabase/migrations/20261218010000_preserve_locked_grants.sql",import.meta.url),"utf8");
assert.ok(!management.includes('body.append(toolbar('),"management pages must fill(), not append after loading");
assert.ok(app.includes("editor.snapshot()"),"editor dirty check must not throw");
assert.ok(app.includes("validate:()=>{try{editor.read()"),"editor submit must validate before closing");
assert.ok(app.includes('addEventListener("afterprint"'),"print area must be removed after printing");
assert.ok(app.includes("delegationSeq"),"delegation panel needs a race guard");
assert.ok(!app.includes('can_purge_reports") && !teamPermission("can_restore_reports")'),
  "purge dropdown items must appear even with restore permission");
assert.ok(migration.includes("operation_grant_group_is_leader_fixed")
  &&migration.includes("operation_grant_group_is_identity"),
  "locked-group grants must be preserved server-side");
console.log("Management toolbar mount, repeat-select, loading clear and batch guards passed");

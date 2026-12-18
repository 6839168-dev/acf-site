import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
const html=await readFile(new URL("../cloud-work.html",import.meta.url),"utf8");

// Management actions are a second navigation row under the main nav, not a
// disclosure inside the report list.
assert.ok(html.indexOf('id="recordActionGroup"')>html.indexOf("</nav>"),"Action row must sit under the main nav");
assert.ok(html.indexOf('id="recordActionGroup"')<html.indexOf('id="records"'),"Action row must sit outside the records section");
assert.ok(!html.includes("teamActionToggle"),"Management disclosure toggle must be gone");

// Exercise the real syncRecordActionBar/showRecordActions code with a stub
// DOM so permission combinations are checked by behaviour, not text matching.
const bar=app.slice(app.indexOf("function hasTeamDisclosureActions"),app.indexOf("function setRecordAction"));
const actions=app.slice(app.indexOf("async function showRecordActions"),app.indexOf("function showApprovalPanel"));
assert.ok(bar.length>200&&actions.length>500,"Team action-row code not found");

class Element{
 constructor(){this.hidden=false;this.children=[];this.dataset={};this.attributes={};this.classes=new Set();
  this.classList={toggle:(name,force)=>{if(force)this.classes.add(name);else this.classes.delete(name);},
   remove:name=>this.classes.delete(name),contains:name=>this.classes.has(name)};}
 setAttribute(name,value){this.attributes[name]=value;}
 getAttribute(name){return this.attributes[name];}
 append(...children){this.children.push(...children);}
 replaceChildren(...children){this.children=[...children];}
 querySelectorAll(){return this.children.filter(child=>child.dataset.recordAction);}
}

async function scenario(permissions){
 const elements={recordActionGroup:new Element(),recordActions:new Element()};
 const me={id:"me",active:true,is_admin:false};
 const noop=()=>{};
 const run=new Function("$","team","me","teamPermission","recordAction","uiText",
  "openRecords","editDelegations","assignTasks","sentTasks","openManagement","showApprovalPanel",
  "applications","selectRequestDate","refreshApprovalNotice","approvalOwner","approvalCount",
  bar+actions+";return showRecordActions();");
 await run(id=>elements[id],true,me,permission=>permissions.includes(permission),
  key=>{const button=new Element();button.dataset.recordAction=key;return button;},
  text=>text,
  noop,noop,noop,noop,noop,noop,noop,noop,async()=>{},"me",3);
 return elements;
}

let elements=await scenario(["can_view_team_reports"]);
assert.deepEqual(elements.recordActions.children.map(child=>child.dataset.recordAction),["team"]);
assert.equal(elements.recordActions.hidden,true,"View-only employee must not see the management row");

elements=await scenario(["can_view_team_reports","can_approve_reports"]);
assert.equal(elements.recordActions.hidden,false,"View+approve must keep the management row");
assert.ok(elements.recordActions.children.some(child=>child.dataset.recordAction==="approval"));

elements=await scenario(["can_approve_reports"]);
assert.equal(elements.recordActions.hidden,false,"Approve-only must keep the management row");

elements=await scenario(["can_view_team_reports","can_manage_reports"]);
assert.equal(elements.recordActions.hidden,false,"View+manage must keep the management row");

elements=await scenario(["can_export_reports"]);
assert.deepEqual(elements.recordActions.children.map(child=>child.dataset.recordAction),[]);
assert.equal(elements.recordActions.hidden,true,"Export-only must not see the management row");

console.log("Team action-row visibility for view-only, view+approve, approve-only, view+manage and export-only passed");

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
const html=await readFile(new URL("../cloud-work.html",import.meta.url),"utf8");

// Management actions live in the 管理 area; the report page keeps only the
// work/plan switch, filters and export. No duplicate 团队报表 button.
assert.ok(app.includes('$("admin").prepend(group)'),"Management actions must move into the admin section");
assert.ok(!app.includes('recordAction("team"'),"Duplicate team-reports button must be gone");
assert.ok(html.includes('>管理</button>'),"Admin tab is 管理");
assert.ok(!html.includes("teamActionToggle"),"Management disclosure toggle must be gone");

// Exercise the real syncRecordActionBar/showRecordActions code with a stub
// DOM so permission combinations are checked by behaviour, not text matching.
const bar=app.slice(app.indexOf("function placeRecordActions"),app.indexOf("function setRecordAction"));
const actions=app.slice(app.indexOf("async function showRecordActions"),app.indexOf("function showApprovalPanel"));
assert.ok(bar.length>200&&actions.length>500,"Team action-row code not found");

class Element{
 prepend(...children){this.children.unshift(...children);}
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
 const elements={recordActionGroup:new Element(),recordActions:new Element(),admin:new Element()};
 const me={id:"me",active:true,is_admin:false};
 const noop=()=>{};
 const run=new Function("$","document","team","me","teamPermission","recordAction","uiText",
  "openRecords","editDelegations","assignTasks","sentTasks","openManagement","showApprovalPanel",
  "applications","selectRequestDate","refreshApprovalNotice","approvalOwner","approvalCount",
  bar+actions+";return showRecordActions();");
 await run(id=>elements[id],{querySelector:()=>({after(){}})},true,me,permission=>permissions.includes(permission),
  key=>{const button=new Element();button.dataset.recordAction=key;return button;},
  text=>text,
  noop,noop,noop,noop,noop,noop,noop,noop,async()=>{},"me",3);
 return elements;
}

let elements=await scenario(["can_view_team_reports"]);
assert.deepEqual(elements.recordActions.children.map(child=>child.dataset.recordAction),[]);
assert.equal(elements.recordActions.hidden,true,"View-only employee must not see the management row");
assert.ok(elements.admin.children.includes(elements.recordActionGroup),"Management group must sit in admin");

elements=await scenario(["can_view_team_reports","can_approve_reports"]);
assert.equal(elements.recordActions.hidden,false,"View+approve must keep management actions");
assert.ok(elements.recordActions.children.some(child=>child.dataset.recordAction==="approval"));

elements=await scenario(["can_approve_reports"]);
assert.equal(elements.recordActions.hidden,false,"Approve-only must keep management actions");

elements=await scenario(["can_view_team_reports","can_manage_reports"]);
assert.equal(elements.recordActions.hidden,false,"View+manage must keep management actions");

elements=await scenario(["can_export_reports"]);
assert.deepEqual(elements.recordActions.children.map(child=>child.dataset.recordAction),[]);
assert.equal(elements.recordActions.hidden,true,"Export-only must not see management actions");

console.log("Management action visibility for view-only, view+approve, approve-only, view+manage and export-only passed");

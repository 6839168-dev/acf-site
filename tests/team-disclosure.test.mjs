import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");

// Exercise the real setTeamDisclosure/showRecordActions code with a stub DOM so
// permission combinations are checked by behaviour, not by text matching.
const disclosure=app.slice(app.indexOf("function hasTeamDisclosureActions"),app.indexOf('$("teamActionToggle").onclick'));
const actions=app.slice(app.indexOf("async function showRecordActions"),app.indexOf("function showApprovalPanel"));
assert.ok(disclosure.length>200&&actions.length>500,"Team disclosure code not found");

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
 const elements={teamActionToggle:new Element(),recordActionGroup:new Element(),recordActions:new Element(),teamActionCount:new Element()};
 elements.teamActionCount.hidden=true;
 const me={id:"me",active:true,is_admin:false};
 const noop=()=>{};
 const run=new Function("$","team","me","teamPermission","recordAction","uiText","setDisclosure",
  "openRecords","editDelegations","assignTasks","sentTasks","openManagement","showApprovalPanel",
  "applications","selectRequestDate","refreshApprovalNotice","approvalOwner","approvalCount",
  disclosure+actions+";return showRecordActions();");
 await run(id=>elements[id],true,me,permission=>permissions.includes(permission),
  key=>{const button=new Element();button.dataset.recordAction=key;return button;},
  text=>text,
  // Mirror work/ui.js setDisclosure.
  (button,content,expanded)=>{button.setAttribute("aria-expanded",String(expanded));content.hidden=!expanded;},
  noop,noop,noop,noop,noop,noop,noop,noop,async()=>{},"me",3);
 return elements;
}

// View-only: the disclosure would hold only the current-page team button.
let elements=await scenario(["can_view_team_reports"]);
assert.deepEqual(elements.recordActions.children.map(child=>child.dataset.recordAction),["team"]);
assert.equal(elements.teamActionToggle.hidden,true,"View-only employee must not see the management disclosure");
assert.equal(elements.recordActions.hidden,true,"View-only disclosure contents must stay hidden");

// View + approve: disclosure stays, collapsed, with the pending badge visible.
elements=await scenario(["can_view_team_reports","can_approve_reports"]);
assert.equal(elements.teamActionToggle.hidden,false,"View+approve must keep the management disclosure");
assert.equal(elements.recordActions.hidden,true,"View+approve disclosure starts collapsed");
assert.equal(elements.teamActionCount.hidden,false,"Approval badge must not be hidden with the disclosure");

// Approve-only: disclosure stays and starts expanded so approval is reachable.
elements=await scenario(["can_approve_reports"]);
assert.equal(elements.teamActionToggle.hidden,false,"Approve-only must keep the management disclosure");
assert.equal(elements.recordActions.hidden,false,"Approve-only disclosure starts expanded");
assert.equal(elements.teamActionCount.hidden,false,"Approval badge must stay visible for approve-only");

// View + manage (non-approval exit): disclosure stays for the manage action.
elements=await scenario(["can_view_team_reports","can_manage_reports"]);
assert.equal(elements.teamActionToggle.hidden,false,"View+manage must keep the management disclosure");

// Export-only (legacy partial grant): no management actions, no disclosure;
// the team tab itself is reachable via teamPermissions (see permissions test).
elements=await scenario(["can_export_reports"]);
assert.deepEqual(elements.recordActions.children.map(child=>child.dataset.recordAction),[]);
assert.equal(elements.teamActionToggle.hidden,true,"Export-only must not see the management disclosure");

console.log("Team disclosure visibility for view-only, view+approve, approve-only, view+manage and export-only passed");

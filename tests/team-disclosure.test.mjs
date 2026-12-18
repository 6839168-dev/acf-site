import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
const html=await readFile(new URL("../cloud-work.html",import.meta.url),"utf8");
const ui=await readFile(new URL("../work/ui.js",import.meta.url),"utf8");
const uiCss=await readFile(new URL("../work/ui.css",import.meta.url),"utf8");
const messages=await readFile(new URL("../work/messages.js",import.meta.url),"utf8");

// Management actions live in the 管理 area in one dropdown row; the report
// page keeps only the work/plan switch, filters and export.
assert.ok(app.includes('$("admin").prepend(group)'),"Management actions must move into the admin section");
assert.ok(!app.includes('recordAction("team"'),"Duplicate team-reports button must be gone");
assert.ok(html.includes('>管理</button>'),"Admin tab is 管理");
assert.ok(!html.includes("teamActionToggle"),"Management disclosure toggle must be gone");
assert.ok(ui.includes("export function createActionDropdown"),"Shared action dropdown component must exist");
assert.ok(uiCss.includes(".uiActionCount { color:var(--ui-red)"),"Dropdown count must be red");
assert.ok(messages.includes('"选择管理功能"'),"Dropdown label needs trilingual text");
assert.ok(app.includes('typeof e?.preventDefault === "function"'),"safe() must accept non-event arguments from the dropdown");
assert.ok(app.includes('closeRecordAction();\n  await loadAdmin();'),"Entering 管理 must start with no content expanded");

// Two navigation levels: only the main nav is primary (blue selected fill);
// every second-level switch defaults to the light segmented track.
assert.ok(app.includes('level:"primary"'),"Main nav must opt into the primary level");
assert.equal((app.match(/level:"primary"/g)||[]).length,1,"Only the main nav may be primary");
assert.ok(ui.includes('level="secondary"'),"Segmented nav must default to secondary");
assert.ok(ui.includes('"uiSegmented uiSegmented--date"'),"Date-mode switch must use the segmented track");
assert.ok(uiCss.includes(".uiSegmented {"),"Segmented track style must exist");
assert.ok(uiCss.includes('.uiSegmented > button[data-variant="navigation"][aria-pressed="true"]'),
 "Segmented selected pill style must exist");
assert.ok(uiCss.includes(".uiNavPrimary { margin-bottom:12px; }"),"Primary nav needs clearance below");

// Exercise the real syncRecordActionBar/showRecordActions code with a stub
// DOM so permission combinations and dropdown order are checked by behaviour.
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

async function scenario(permissions,{isAdmin=false}={}){
 const elements={recordActionGroup:new Element(),recordActions:new Element(),admin:new Element()};
 const me={id:"me",active:true,is_admin:isAdmin};
 const noop=()=>{};
 let dropdown=null;
 const createActionDropdown=(items,options)=>{
  dropdown={items,options,root:new Element(),selected:null,
   select(key){this.selected=key;},update(){},close(){}};
  dropdown.root.dropdown=dropdown;
  return dropdown;
 };
 const run=new Function("$","document","team","me","teamPermission","recordAction","uiText",
  "editDelegations","assignTasks","sentTasks","openManagement","showApprovalPanel",
  "applications","selectRequestDate","refreshApprovalNotice","approvalOwner","approvalCount",
  "createActionDropdown","safe","setRecordAction",
  "let managementDropdown=null,recordActionItems=[],activeRecordAction='';"
  +bar+actions+";return showRecordActions();");
 await run(id=>elements[id],{querySelector:()=>({after(){}})},true,me,permission=>permissions.includes(permission),
  item=>{const button=new Element();button.dataset.recordAction=item.key;return button;},
  text=>text,
  noop,noop,noop,noop,noop,noop,noop,async()=>{},"me",3,
  createActionDropdown,fn=>fn,noop);
 return {elements,dropdown,items:dropdown?.items??[]};
}

let result=await scenario(["can_view_team_reports"]);
assert.deepEqual(result.items,[]);
assert.equal(result.dropdown,null,"View-only employee must not get a management dropdown");
assert.equal(result.elements.recordActions.hidden,true,"View-only employee must not see the management row");
assert.ok(result.elements.admin.children.includes(result.elements.recordActionGroup),"Management group must sit in admin");

result=await scenario(["can_view_team_reports","can_approve_reports"]);
assert.equal(result.elements.recordActions.hidden,false,"View+approve must keep management actions");
assert.deepEqual(result.items.map(item=>item.key),["approval"]);
assert.equal(result.items[0].title,"报表审批","Approval is the first dropdown item");
assert.equal(result.items[0].count,3,"Approval carries its pending count");

result=await scenario(["can_approve_reports"]);
assert.deepEqual(result.items.map(item=>item.key),["approval"],"Approve-only must keep management actions");

result=await scenario(["can_view_team_reports","can_manage_reports"]);
assert.deepEqual(result.items.map(item=>item.key),["open","openPlans"],"View+manage must keep management actions");

result=await scenario(["can_export_reports"]);
assert.deepEqual(result.items,[]);
assert.equal(result.elements.recordActions.hidden,true,"Export-only must not see management actions");

result=await scenario(["can_assign_tasks"]);
assert.deepEqual(result.items.map(item=>item.key),["assign","sent"],"Assign-only keeps 催办 and 催办记录");

result=await scenario(["can_purge_reports"]);
assert.deepEqual(result.items.map(item=>item.key),["purgePanel","planPurgePanel"],"Purge-only keeps permanent-delete panels");

result=await scenario(
 ["can_approve_reports","can_assign_tasks","can_restore_reports","can_read_logs","can_manage_reports","can_purge_reports"],
 {isAdmin:true});
assert.deepEqual(result.items.map(item=>item.key),
 ["approval","assign","sent","delegations","recycle","planRecycle","logs","open","openPlans"],
 "Full management dropdown order: approval first, then 催办/记录/授权/回收站/日志/报表管理/计划管理");

// Behaviour of the shared dropdown itself: collapsed shows the first item
// with its red count and no menu; choosing an item reports it; clearing the
// selection returns to the first item; a zero count still shows, uncoloured.
class DomElement{
 constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};
  this.className="";this.hidden=false;this.textContent="";this.isConnected=true;this.listeners={};}
 setAttribute(name,value){this.attributes[name]=value;}
 getAttribute(name){return this.attributes[name];}
 append(...children){this.children.push(...children);}
 replaceChildren(...children){this.children=[...children];}
 addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
 contains(target){return target===this||this.children.some(child=>child.contains?.(target));}
 focus(){this.focused=true;}
 get firstElementChild(){return this.children[0]??null;}
}
globalThis.document={
 createElement:tag=>new DomElement(tag),
 addEventListener(){},removeEventListener(){},
};
const {createActionDropdown}=await import("../work/ui.js");
const chosen=[];
const dropdown=createActionDropdown(
 [{key:"approval",title:"报表审批",count:2},{key:"assign",title:"报表催办"}],
 {label:"选择管理功能",onSelect:key=>chosen.push(key)});
const [button,menu]=dropdown.root.children;
const caption=button.children[0];
assert.equal(menu.hidden,true,"Dropdown menu starts collapsed");
assert.equal(caption.children[0].textContent,"报表审批","Collapsed dropdown shows approval first");
assert.equal(caption.children[1].textContent,"（2）","Pending count shows in parentheses");
assert.equal(caption.children[1].className,"uiActionCount","Pending count uses the red count style");
button.onclick();
assert.equal(menu.hidden,false,"Clicking opens the dropdown");
menu.children[1].onclick();
assert.deepEqual(chosen,["assign"],"Choosing an item reports it");
assert.equal(menu.hidden,true,"Menu closes after choosing");
dropdown.select("assign");
assert.equal(caption.children[0].textContent,"报表催办","Selected item becomes the displayed item");
dropdown.select("");
assert.equal(caption.children[0].textContent,"报表审批","Clearing selection returns to approval");
dropdown.update("approval",{count:0});
assert.equal(caption.children[1].textContent,"（0）","Zero pending still shows the count");
assert.equal(caption.children[1].className,"","Zero count uses the plain colour, red only when positive");

console.log("Management dropdown order, permissions, red approval count and collapsed default passed");

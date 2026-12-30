import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../work/app.js",import.meta.url),"utf8");
const html=await readFile(new URL("../cloud-work.html",import.meta.url),"utf8");
const ui=await readFile(new URL("../work/ui.js",import.meta.url),"utf8");
const uiCss=await readFile(new URL("../work/ui.css",import.meta.url),"utf8");
const messages=await readFile(new URL("../work/messages.js",import.meta.url),"utf8");

// Admin disclosure order follows daily operations before system maintenance.
const adminOrder=["员工管理","基础资料管理","系统设置","备份与恢复","数据管理"].map(label=>html.indexOf("<summary>"+label+"</summary>"));
assert.ok(adminOrder.every((pos,i)=>pos>=0&&(i===0||pos>adminOrder[i-1])),"Admin disclosure order must put catalog before system settings");

// Management actions live in the 管理 area in one dropdown row; the report
// page keeps only the work/plan switch, filters and export.
assert.ok(app.includes('$("admin").prepend(group)'),"Management actions must move into the admin section");
assert.ok(!app.includes('recordAction("team"'),"Duplicate team-reports button must be gone");
assert.ok(html.includes('>管理</button>'),"Admin tab is 管理");
assert.ok(!html.includes("teamActionToggle"),"Management disclosure toggle must be gone");
assert.ok(ui.includes("export function createActionDropdown"),"Shared action dropdown component must exist");
assert.ok(uiCss.includes(".uiActionCount { color:var(--ui-red)"),"Dropdown count must be red");
assert.ok(app.includes("managementDropdown?.destroy(); bar.replaceChildren();"),
 "Replacing the management row must destroy the old dropdown first");
assert.match(uiCss,/\.uiActionDropdownMenu \{[^}]*max-height:min\(440px,70dvh\); overflow-y:auto;/,
 "Dropdown menu must cap its height and scroll");
assert.match(uiCss,/@media \(max-width:600px\) \{\s*\.uiActionDropdownMenu \{ max-height:min\(440px,70dvh\); \}/,
 "Small screens get a shorter scrolling menu");
assert.match(uiCss,/\.uiActionDropdownOption\[data-variant\] \{[^}]*min-height:44px;/,
 "Dropdown options need 44px touch targets");
assert.match(uiCss,/\.uiActionDropdownOption\[data-variant\]:focus-visible \{[^}]*outline:2px solid var\(--ui-blue\);/,
 "Focused dropdown option needs a visible outline");
assert.ok(uiCss.includes('.uiActionDropdownOption[aria-checked="true"]'),
 "Checked menuitemradio keeps the selected styling");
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
assert.ok(/\.uiNavPrimary \{[^}]*position:sticky;[^}]*margin-bottom:12px;/.test(uiCss),"Primary nav needs clearance below");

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
  dropdown={items,options,root:new Element(),selected:null,destroyed:false,
   select(key){this.selected=key;},update(){},close(){},destroy(){this.destroyed=true;}};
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
assert.deepEqual(result.items.map(item=>item.key),[],"Legacy purge grant must not expose recycle panels");

result=await scenario(["can_restore_reports","can_publish_arrangements","can_publish_notices"]);
assert.deepEqual(result.items.map(item=>item.key),[],"Non-admin must not see any recycle panels");

result=await scenario(
 ["can_approve_reports","can_assign_tasks","can_restore_reports","can_read_logs","can_manage_reports","can_purge_reports","can_publish_arrangements","can_publish_notices"],
 {isAdmin:true});
assert.deepEqual(result.items.map(item=>item.key),
 ["approval","recycleHub","assign","sent","logs","open","openPlans"],
 "Full management dropdown order: approval first, then recycle/催办/记录/日志/报表管理/计划管理");

// Behaviour of the shared dropdown itself: collapsed shows the first item
// with its red count and no menu; choosing an item reports it; clearing the
// selection returns to the first item; a zero count still shows, uncoloured.
// Menu semantics and keyboard/focus behaviour are exercised on the same
// fake DOM (bubbling events, listener registry, tracked focus).
class DomElement{
 constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};
  this.className="";this.hidden=false;this.textContent="";this.isConnected=true;this.listeners={};
  this.parentElement=null;this.tabIndex=0;this.id="";}
 setAttribute(name,value){this.attributes[name]=String(value);}
 getAttribute(name){return this.attributes[name]??null;}
 removeAttribute(name){delete this.attributes[name];}
 append(...children){for(const child of children){child.parentElement=this;this.children.push(child);}}
 replaceChildren(...children){this.children=[];this.append(...children);}
 addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
 removeEventListener(name,fn){this.listeners[name]=(this.listeners[name]??[]).filter(f=>f!==fn);}
 emit(name,event={}){
  event.target??=this;event.currentTarget=this;
  event.preventDefault??=()=>{event.defaultPrevented=true;};
  for(const fn of [...(this.listeners[name]??[])])fn(event);
  if(event.bubbles!==false&&this.parentElement)this.parentElement.emit(name,event);
  return event;
 }
 contains(target){return target===this||this.children.some(child=>child.contains?.(target));}
 focus(){this.focused=true;globalThis.document.activeElement=this;}
 get firstElementChild(){return this.children[0]??null;}
}
const documentListeners={};
globalThis.document={
 createElement:tag=>new DomElement(tag),
 activeElement:null,
 addEventListener(name,fn){(documentListeners[name]??=[]).push(fn);},
 removeEventListener(name,fn){
  documentListeners[name]=(documentListeners[name]??[]).filter(f=>f!==fn);},
 emit(name,event={}){for(const fn of [...(documentListeners[name]??[])])fn(event);return event;},
};
const {createActionDropdown}=await import("../work/ui.js");
const chosen=[];
const dropdown=createActionDropdown(
 [{key:"approval",title:"报表审批",count:2},{key:"assign",title:"报表催办"},
  {key:"logs",title:"操作日志"}],
 {label:"选择管理功能",onSelect:key=>chosen.push(key)});
const [button,menu]=dropdown.root.children;
const caption=button.children[0];
const options=menu.children;
const key=(target,name)=>target.emit("keydown",{key:name,target});
assert.equal(menu.hidden,true,"Dropdown menu starts collapsed");
assert.equal(caption.children[0].textContent,"报表审批","Collapsed dropdown shows approval first");
assert.equal(caption.children[1].textContent,"（2）","Pending count shows in parentheses");
assert.equal(caption.children[1].className,"uiActionCount","Pending count uses the red count style");
// Menu-button semantics; the button label names the current item and count.
assert.equal(button.getAttribute("aria-haspopup"),"menu");
assert.equal(button.getAttribute("aria-expanded"),"false");
assert.ok(menu.id,"Menu needs an id for aria-controls");
assert.equal(button.getAttribute("aria-controls"),menu.id);
assert.equal(menu.getAttribute("role"),"menu");
assert.equal(menu.getAttribute("aria-label"),"选择管理功能");
assert.deepEqual(options.map(o=>o.getAttribute("role")),
 ["menuitemradio","menuitemradio","menuitemradio"]);
assert.deepEqual(options.map(o=>o.getAttribute("aria-checked")),["false","false","false"]);
assert.equal(button.getAttribute("aria-label"),"选择管理功能: 报表审批（2）",
 "Button aria-label must include the current item and its count");
assert.deepEqual(options.map(o=>o.tabIndex),[0,-1,-1],"Roving tabindex starts on the displayed item");
// ArrowDown on the button opens and focuses the first item; arrows wrap,
// Home/End jump, and the roving tabindex follows focus.
let event=key(button,"ArrowDown");
assert.equal(event.defaultPrevented,true);
assert.equal(menu.hidden,false,"ArrowDown opens the dropdown");
assert.equal(button.getAttribute("aria-expanded"),"true");
assert.equal(document.activeElement,options[0]);
key(options[0],"ArrowDown");
assert.equal(document.activeElement,options[1],"ArrowDown moves to the next item");
assert.deepEqual(options.map(o=>o.tabIndex),[-1,0,-1],"Roving tabindex follows focus");
key(options[1],"ArrowUp");
assert.equal(document.activeElement,options[0],"ArrowUp moves back");
key(options[0],"ArrowUp");
assert.equal(document.activeElement,options[2],"ArrowUp wraps to the last item");
key(options[2],"Home");
assert.equal(document.activeElement,options[0],"Home jumps to the first item");
key(options[0],"End");
assert.equal(document.activeElement,options[2],"End jumps to the last item");
key(options[2],"ArrowDown");
assert.equal(document.activeElement,options[0],"ArrowDown wraps to the first item");
// Escape closes and returns focus to the button.
key(options[0],"Escape");
assert.equal(menu.hidden,true,"Escape closes the dropdown");
assert.equal(document.activeElement,button,"Escape returns focus to the button");
// ArrowUp on the closed button opens on the last item.
key(button,"ArrowUp");
assert.equal(menu.hidden,false);
assert.equal(document.activeElement,options[2],"ArrowUp opens on the last item");
// Tab closes without trapping focus.
event=key(options[2],"Tab");
assert.equal(menu.hidden,true,"Tab closes the dropdown");
assert.notEqual(event.defaultPrevented,true,"Tab must not be prevented");
// Focus leaving the root closes; focus moving inside does not.
button.onclick();
assert.equal(menu.hidden,false,"Clicking opens the dropdown");
button.emit("focusout",{target:button,relatedTarget:options[0]});
assert.equal(menu.hidden,false,"Focus moving into the menu keeps it open");
options[0].emit("focusout",{target:options[0],relatedTarget:new DomElement("button")});
assert.equal(menu.hidden,true,"Focus leaving the root closes the dropdown");
// Outside pointerdown closes; pointerdown inside does not.
button.onclick();
document.emit("pointerdown",{target:options[1]});
assert.equal(menu.hidden,false,"Pointerdown inside keeps the dropdown open");
document.emit("pointerdown",{target:new DomElement("div")});
assert.equal(menu.hidden,true,"Outside pointerdown closes the dropdown");
// Choosing an item reports it, closes, and returns focus to the button.
button.onclick();
options[1].onclick();
assert.deepEqual(chosen,["assign"],"Choosing an item reports it");
assert.equal(menu.hidden,true,"Menu closes after choosing");
assert.equal(document.activeElement,button,"Choosing returns focus to the button");
dropdown.select("assign");
assert.equal(caption.children[0].textContent,"报表催办","Selected item becomes the displayed item");
assert.deepEqual(options.map(o=>o.getAttribute("aria-checked")),["false","true","false"],
 "Selected item is the checked menuitemradio");
assert.deepEqual(options.map(o=>o.tabIndex),[-1,0,-1],"Roving tabindex follows the selection");
assert.equal(button.getAttribute("aria-label"),"选择管理功能: 报表催办");
dropdown.select("");
assert.equal(caption.children[0].textContent,"报表审批","Clearing selection returns to approval");
assert.deepEqual(options.map(o=>o.getAttribute("aria-checked")),["false","false","false"]);
dropdown.update("approval",{count:0});
assert.equal(caption.children[1].textContent,"（0）","Zero pending still shows the count");
assert.equal(caption.children[1].className,"","Zero count uses the plain colour, red only when positive");
assert.equal(button.getAttribute("aria-label"),"选择管理功能: 报表审批（0）",
 "Count updates reach the button aria-label");
// ArrowDown reopens on the selected item.
dropdown.select("logs");
key(button,"ArrowDown");
assert.equal(document.activeElement,options[2],"ArrowDown opens on the selected item");
key(options[2],"Escape");
// A second dropdown gets its own menu id; destroy removes every listener
// it registered (document pointerdown included) and is idempotent.
const other=createActionDropdown([{key:"x",title:"X"}],{label:"其它"});
assert.notEqual(other.root.children[1].id,menu.id,"Menu ids are unique per dropdown");
assert.equal(documentListeners.pointerdown.length,2);
other.destroy();
assert.equal(documentListeners.pointerdown.length,1,"destroy removes the document listener");
other.destroy();
assert.equal(documentListeners.pointerdown.length,1,"destroy is idempotent");
dropdown.destroy();
assert.equal(documentListeners.pointerdown.length,0,"No document listeners leak");
assert.deepEqual(dropdown.root.listeners.keydown,[],"destroy removes root keydown");
assert.deepEqual(dropdown.root.listeners.focusout,[],"destroy removes root focusout");
assert.equal(button.onclick,null,"destroy clears the button handler");
assert.deepEqual(options.map(o=>o.onclick),[null,null,null],"destroy clears option handlers");
document.emit("pointerdown",{target:new DomElement("div")});
assert.equal(menu.hidden,true,"Destroyed dropdown stays closed");

console.log("Management dropdown order, permissions, red approval count and collapsed default passed");

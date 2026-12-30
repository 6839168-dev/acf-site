import assert from "node:assert/strict";
import {createApprovalGroup,createFoldedApprovalCard,appendApprovalReasons,appendApprovalClear} from "../work/approval-cards.js";
import {uiText} from "../work/i18n.js";

// Exercise the real UI factories in a minimal DOM, without a server or mutations.
class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.classes=new Set();this._textContent="";this.classList={add:x=>this.classes.add(x)};}
  get textContent(){return this._textContent+this.children.map(c=>c.textContent||"").join("");}
  set textContent(value){this._textContent=String(value);this.children=[];}
  append(...children){this.children.push(...children);}
}
globalThis.document={createElement:tag=>new Element(tag)};
const empty=createApprovalGroup(uiText("待审批"),0);
assert.equal(empty.open,false);
assert.equal(empty.children[0].textContent,uiText("待审批")+"（0）");
assert.equal(empty.children[1].textContent,uiText("暂无申请"));

// Pending numbers use the shared red count style; reviewed history stays neutral.
const pending=createApprovalGroup(uiText("待审批"),2,{pending:true});
assert.equal(pending.children[0].textContent,uiText("待审批")+"（2）");
assert.ok(pending.children[0].children[0].classes?.has("uiActionCount")||
  pending.children[0].children[0].className==="uiActionCount");
assert.equal(empty.children[0].children[0].className,undefined);
const done=createApprovalGroup(uiText("已审批"),2);
assert.equal(done.children[0].textContent,uiText("已审批")+"（2）");
assert.equal(done.children[0].children[0].className,"");

const history=createApprovalGroup(uiText("已审批"),2,{showCount:false});
assert.equal(history.children[0].textContent,uiText("已审批"));
assert.equal(history.children.length,1);
const work=createFoldedApprovalCard(["12/21/2026","修改","待审批"],{open:true,innerCard:true});
assert.equal(work.details.open,true);
assert.equal(work.details.children[0].textContent,"12/21/2026 · 修改 · 待审批");
assert.equal(work.card.children[0],work.details);
assert.equal(work.details.children[1],work.content);
assert.equal(work.content.className,"uiCard uiCard--workflow");
const plan=createFoldedApprovalCard(["员工","12/21/2026","已退回"]);
assert.equal(plan.details.open,false);
assert.equal(plan.content,plan.details);
appendApprovalReasons(plan.content,[["原因：","first"],["取消原因：",null],["退回原因：","second"]]);
assert.deepEqual(plan.details.children.slice(1).map(x=>x.textContent),[uiText("原因：")+"first",uiText("退回原因：")+"second"]);
const calls=[];
const makeAction=(label,handler)=>{const el=new Element("button");el.textContent=label;el.onclick=handler;return el;};
const clear=appendApprovalClear(plan.card,makeAction,async()=>calls.push("single"));
const all=appendApprovalClear(history,makeAction,async()=>calls.push("all"),{all:true});
assert.ok(clear.classes.has("clearAction")&&all.classes.has("clearAction"));
assert.equal(clear.textContent,uiText("清除这条信息"));
assert.equal(all.textContent,uiText("一键清除显示"));
assert.equal(plan.card.children[1],clear);
assert.equal(history.children[1],all);
assert.deepEqual(calls,[]);
await clear.onclick();await all.onclick();
assert.deepEqual(calls,["single","all"]);
console.log("Approval card behaviour passed");

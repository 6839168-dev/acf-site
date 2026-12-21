import {createPublicationAction} from "./publication-actions.js";
import {createRecycleExclusive} from "./recycle.js";
import {uiText} from "./i18n.js";
import {defaultWorkPlanRange,workPlanRange,planRangeDays,usDateTime} from "./dates.js";
import {numberedItems} from "./app-helpers.js";
import {node,createDraftActions,createDialog,createCheckboxList,createDateRange,createField,createTextarea,createItemListEditor,styleDraftSave,createDownloadShareActions,downloadFile,showLoading,createFoldCard,createEmpty,createRecordCard,confirmDialog,createActionRow,styleClearAction} from "./ui.js";

export function createPublications({db,$,safe,action,check,msg,today,factoryTimeZone,teamPermission,view,planRangeLabel,planLabels,planRecordItem,planItemCount,copyCard,askConfirm,askDiscard,translateError,shareFile,showAcknowledgmentDialog,currentUser,pending}){
// Stage 04: work arrangements and notices share one publishing module.
// Recipients only ever see the latest published version; read confirmation
// is an explicit action and closing a dialog never marks anything read.
const publicationKinds={
 arrangement:{tab:"arrangementsTab",section:"arrangements",capability:"can_publish_arrangements",
  title:()=>uiText("工作安排"),itemLabel:()=>uiText("安排内容"),
  updated:()=>uiText("请注意：本工作安排已更新，请以以下内容为准。")},
 notice:{tab:"noticesTab",section:"notices",capability:"can_publish_notices",
  title:()=>uiText("通知公告"),itemLabel:()=>uiText("通知正文"),
  updated:()=>uiText("请注意：本通知已更新，请以以下内容为准。")}
};
const publicationState={};
function publicationTime(value){
 return usDateTime(value,factoryTimeZone());
}
function publicationSummary(kind,row){
 return kind==="arrangement"?planRangeLabel(row.period_start,row.period_end):(row.title?.trim()||uiText("（无标题通知）"));
}
function publicationUpdatedBanner(kind){
 const banner=node("p",publicationKinds[kind].updated());
 banner.className="uiSoftDanger";
 return banner;
}
function publicationItems(kind,items){
 const box=node("div");
 if(kind==="notice"){
  const body=node("p",items[0]?.content||"");body.className="preWrap";box.append(body);
 }else items.forEach((item,i)=>box.append(planRecordItem(item.content,i)));
 return box;
}
function publicationDialog(title,body){
 const {dialog,show}=createDialog(title,body,{closeLabel:uiText("关闭"),size:"lg",
  footer:requestClose=>action(uiText("关闭"),requestClose,"primary")});
 show();
 return dialog;
}
// Recipient picker: enabled employees are pre-selected by the server flag;
// leaders and admins are listed but not selected by default. Current
// recipients who have since been disabled stay visible (checked, marked)
// so an edit does not silently drop them.
function recipientPicker(candidates,selected=null,extra=[]){
 const known=new Set(candidates.map(c=>c.employee_id));
 const entries=[...candidates,...extra.filter(e=>!known.has(e.employee_id))];
 const roleLabel=role=>role==="admin"?uiText("管理员")
  :role==="leader"?uiText("领导"):uiText("员工");
 return createCheckboxList(entries.map(person=>({
   value:person.employee_id, group:person.role||"employee",
   label:person.display_name+(person.active===false?uiText("（已停用）"):""),
   checked:selected?selected.includes(person.employee_id):Boolean(person.default_selected),
 })),{legend:uiText("接收人"),grouped:true,
  groups:["employee","leader","admin"].map(role=>({key:role,label:roleLabel(role)})),
  selectAll:{mode:"buttons",label:uiText("全选"),noneLabel:uiText("取消全选")},safe,
  count:n=>uiText("已选 ")+n+uiText(" 人")});
}
// Shared editor for drafts and formal publications of both kinds.
function publicationEditor(kind,{initial={},candidates=[],extraRecipients=[],submitLabel=null,onSubmit=null}={}){
 const form=node("div");form.className="requestForm publicationEditor";
 let start=null,end=null,title=null,days=null;
 if(kind==="arrangement"){
  const range=initial.period_start?{start:initial.period_start,end:initial.period_end}:defaultWorkPlanRange(today());
  const dateRange=createDateRange({startLabel:planLabels[0],endLabel:planLabels[1],
   startValue:range.start,endValue:range.end,required:true,span:true,fieldClassName:"inline",
   formatDays:(a,b)=>a&&b&&b>a?uiText("共","count")+planRangeDays(workPlanRange(a,b))+uiText("天"):""});
  start=dateRange.start;end=dateRange.end;days=dateRange.days;
  form.append(dateRange.root,days);
 }else{
  title=node("input");title.required=true;title.maxLength=200;title.value=initial.title||"";
  title.setAttribute("aria-label",uiText("通知标题"));
  form.append(createField(uiText("通知标题"),title,{span:true}));
 }
 const itemEditor=createItemListEditor({
  createField:(value="")=>{
   const field=createTextarea(publicationKinds[kind].itemLabel(),{ariaOnly:true});
   field.required=true;field.maxLength=10000;field.value=value;
   const wrapper=createField(publicationKinds[kind].itemLabel(),field,{span:true});
   return {root:wrapper,field};
  },
  minItems:1,safe,
  removeLabel:kind==="arrangement"?uiText("删除此项"):null,
  addLabel:kind==="arrangement"?uiText("新增一项"):null,
  renumber:kind==="arrangement"?entries=>entries.forEach((entry,i)=>{
   entry.root.querySelector("span").textContent=publicationKinds[kind].itemLabel()+" "+(i+1);
  }):null,
  initial:(initial.items?.length?initial.items:[{content:""}]).map(item=>item.content),
 });
 form.append(itemEditor.root);
 if(itemEditor.addButton)form.append(itemEditor.addButton);
 const picker=recipientPicker(candidates,initial.recipients||null,extraRecipients);
 form.append(picker.root);
 function read(){
  const contents=itemEditor.entries.map(e=>e.data.field.value.trim());
  if(contents.some(c=>!c))throw Error(uiText("内容不能为空"));
  const payload={items:contents.map(content=>({content}))};
  if(kind==="arrangement"){
   const range=workPlanRange(start.value,end.value);
   payload.period_start=range.start;payload.period_end=range.end;
  }else{
   payload.title=title.value.trim();
   if(!payload.title)throw Error(uiText("通知标题不能为空"));
  }
  return {payload,recipients:picker.values()};
 }
 if(submitLabel){
  const submit=action(submitLabel,async()=>{
   if(submit.disabled)return;
   submit.disabled=true;
   try{await onSubmit(read());}finally{submit.disabled=false;}
  },"primary");
  styleDraftSave(submit);
  form.append(submit);
 }
 // Raw snapshot for dirty checks: read() throws on empty content, which
 // must not trap the dialog open with no way to close it.
 function snapshot(){
  return JSON.stringify({items:itemEditor.entries.map(e=>e.data.field.value),
   title:title?title.value:null,
   start:start?start.value:null,end:end?end.value:null,
   recipients:picker.values()});
 }
 const initialRecipients=picker.values();
 let baseline=snapshot();
 return {root:form,read,snapshot,isDirty:()=>baseline!==snapshot(),get fields(){return itemEditor.entries.map(e=>e.data.field);},
  clearItems(){
   while(itemEditor.entries.length>1)itemEditor.remove(itemEditor.entries[itemEditor.entries.length-1]);
   itemEditor.entries.forEach(e=>e.data.field.value="");
   if(title)title.value="";
   if(start&&end){const range=defaultWorkPlanRange(today());start.value=range.start;end.value=range.end;
    start.dispatchEvent(new Event("input",{bubbles:true}));}
   picker.checks.forEach(c=>{c.checked=initialRecipients.includes(c.value);c.dispatchEvent(new Event("change",{bubbles:true}));});
   baseline=snapshot();
  }};
}
function publicationExportText(kind,row,recipientNames=null){
 const recipients=(row.recipients||[]).filter(r=>r&&typeof r==="object");
 const read=recipients.filter(r=>r.read_at),unread=recipients.filter(r=>!r.read_at&&r.active);
 const inactive=recipients.filter(r=>!r.read_at&&!r.active);
 const scope=recipientNames?recipientNames.join("、")
  :recipients.length?recipients.map(r=>r.display_name).join("、")
  :currentUser().display_name;
 const lines=[(row.publisher_name||currentUser().display_name)+" · "+publicationKinds[kind].title()
   +(kind==="notice"&&row.title?" · "+row.title:""),
  kind==="arrangement"?planRangeLabel(row.period_start,row.period_end)
   :uiText("发布时间：")+(row.published_at?publicationTime(row.published_at):uiText("未发布")),
  uiText("发布人：")+(row.publisher_name||currentUser().display_name),
  ...(kind==="arrangement"&&row.published_at
   ?[uiText("发布时间：")+publicationTime(row.published_at)]:[]),
  ...(row.version?[uiText("版本：")+row.version]:[]),
  uiText("接收范围：")+scope,
  recipients.length
   ?uiText("阅读情况：已读 ")
     +read.length+"/"+(read.length+unread.length)
   :uiText("阅读情况：")
     +(row.read_at?uiText("已读 ")+publicationTime(row.read_at)
       :row.published_at?uiText("未读")
       :uiText("未发布")),
  ""];
 if(kind==="arrangement")lines.push(...numberedItems(row.items));
 else lines.push(row.items[0]?.content||"");
 if(recipients.length){
  lines.push("",uiText("已读（")+read.length+uiText("人）：")
   +read.map(r=>r.display_name+" "+publicationTime(r.read_at)).join("；"),
   uiText("未读（")+unread.length+uiText("人）：")
   +unread.map(r=>r.display_name).join("、"));
  if(inactive.length)lines.push(uiText("已停用（不计待阅读）：")
   +inactive.map(r=>r.display_name).join("、"));
 }
 return lines.join("\n");
}
// Arrangements/notices use the same download/share pair as reports/plans.
function publicationFile(kind,row,recipientNames=null){
 return new File([publicationExportText(kind,row,recipientNames)],
  publicationKinds[kind].title()+"-"+today()+".txt",
  {type:"text/plain;charset=utf-8"});
}
function publicationDownloadShare(kind,row,recipientNames=null){
 return createDownloadShareActions({downloadLabel:uiText("下载"),shareLabel:uiText("分享"),
  onDownload:async()=>downloadFile(publicationFile(kind,row,recipientNames)),
  onShare:async()=>shareFile(publicationFile(kind,row,recipientNames),
   uiText("当前浏览器不支持直接分享，已下载文件，可在微信中发送。")),safe}).root;
}
async function refreshPublicationAndPending(kind){
 const results=await Promise.allSettled([refreshPublications(kind),pending()]);
 const failure=results.find(r=>r.status==="rejected");
 if(failure)throw failure.reason;
}
async function refreshPublications(kind){
 const state=publicationState[kind],owner=currentUser()?.id;
 if(!owner||$(publicationKinds[kind].tab).hidden)return;
 const seq=++state.seq;
 showLoading(state.unreadBox,uiText("加载中…"),{preserveExisting:true});
 const canPublish=teamPermission(publicationKinds[kind].capability);
 const canDelete=teamPermission("can_manage_reports");
 const [mine,drafts,managed,candidates]=await Promise.all([
  db.rpc("my_publications",{kind}).then(check),
  canPublish?db.rpc("my_publication_drafts",{kind}).then(check):Promise.resolve([]),
  (canPublish||canDelete)?db.rpc("managed_publications",{kind}).then(check):Promise.resolve([]),
  canPublish?db.rpc("publication_recipient_candidates").then(check):Promise.resolve([])
 ]);
 if(seq!==state.seq||currentUser()?.id!==owner)return;
 if(state.editorOwner!==owner){state.editor=null;state.editorBox.replaceChildren();state.editorOwner=owner;}
 const candidateKey=JSON.stringify(candidates);
 if(state.editor&&!state.editor.isDirty()&&state.candidateKey!==candidateKey){state.editor=null;state.editorBox.replaceChildren();}
 state.candidates=candidates;
 const names=new Map(candidates.map(c=>[c.employee_id,c.display_name]));
 // Editor (publishers only); rebuilt only when absent so typing survives.
 if(canPublish&&!state.editor){
  let attempt=null;
  const current=()=>currentUser()?.id===owner&&state.editor===editor&&editor.root.isConnected&&teamPermission(publicationKinds[kind].capability);
  const editor=publicationEditor(kind,{candidates,submitLabel:uiText("保存草稿"),
   onSubmit:async({payload,recipients})=>{
    if(!current())return;
    const snapshot=editor.snapshot();
    const body=JSON.stringify([payload,recipients]);
    if(attempt?.body!==body)attempt={body,id:crypto.randomUUID()};
    check(await db.rpc("save_publication_draft",{kind,payload,recipients,request_id:attempt.id}));
    attempt=null;
    if(!current())return;
    if(editor.snapshot()===snapshot)editor.clearItems();
    msg(uiText("草稿已保存"));
    await refreshPublications(kind);
   }});
  state.editor=editor;
  state.candidateKey=candidateKey;
  state.editorBox.replaceChildren(node("h3",uiText(kind==="notice"?"写通知":"写工作安排")),state.editor.root);
 }
 if(!canPublish){state.editor=null;state.editorBox.replaceChildren();}
 // Received: unread expanded, read collapsed, hidden omitted.
 const visible=mine.filter(r=>!r.hidden);
 const unread=visible.filter(r=>!r.read_at),read=visible.filter(r=>r.read_at);
 state.unreadBox.replaceChildren();
 if(unread.length)state.unreadBox.append(node("h3",uiText("未读")));
 for(const row of unread)state.unreadBox.append(receivedCard(kind,row));
 state.readBox.replaceChildren();
 if(read.length){
  const details=createFoldCard(uiText("已读")+"（"+read.length+"）");
  for(const row of read)details.append(receivedCard(kind,row));
  state.readBox.append(details);
 }
 if(!visible.length&&!canPublish&&!managed.some(row=>row.status==="published"))
  state.unreadBox.append(createEmpty(uiText("暂无内容")));
 // Private drafts.
 state.draftBox.replaceChildren();
 if(drafts.length){
  const hint=node("p",uiText(kind==="notice"?"您有 {n} 份通知尚未发布。":"您有 {n} 份工作安排尚未发布。").replace("{n}",drafts.length));
  hint.className="uiCaution";
  state.draftBox.append(hint);
 }
 for(const draft of drafts){
  const card=createRecordCard(publicationSummary(kind,draft),kind==="notice"?"":planItemCount(draft.items.length));
  const recipients=createFoldCard(uiText("接收人 ")+draft.recipients.length+uiText(" 人"));
  recipients.append(node("p",draft.recipients.map(id=>names.get(id)||uiText("已停用账号")).join("、")));
  card.append(recipients);
  card.append(publicationItems(kind,draft.items));
  const current=()=>currentUser()?.id===owner&&card.isConnected&&teamPermission(publicationKinds[kind].capability);
  const exclusive=createPublicationAction(current);
  const draftActions=createDraftActions(action,()=>exclusive(async()=>{
    const editor=publicationEditor(kind,{candidates,initial:{...draft,recipients:draft.recipients},
     extraRecipients:draft.recipients.filter(id=>!names.has(id))
      .map(id=>({employee_id:id,display_name:uiText("已停用账号"),role:"employee",active:false}))});
    const initial=editor.snapshot();
    const ok=await confirmDialog(uiText("修改草稿"),"",
     {fields:[editor.root],cancelLabel:uiText("取消"),confirmLabel:uiText("保存修改"),
      validate:()=>{try{editor.read();return true;}catch(e){return translateError(e.message);}},
      canClose:()=>editor.snapshot()===initial
       ||askDiscard()});
    if(!ok||!current())return false;
    const {payload,recipients}=editor.read();
    check(await db.rpc("update_publication_draft",
     {draft_id:draft.id,expected_token:draft.change_token,payload,recipients}));
    },()=>refreshPublications(kind)),()=>exclusive(async()=>{
    if(!await askConfirm(uiText("删除这条草稿？"),{cancelLabel:uiText("保留草稿"),confirmLabel:uiText("删除草稿"),variant:"danger"})||!current())return false;
    check(await db.rpc("delete_publication_draft",{draft_id:draft.id,expected_token:draft.change_token}));
    },()=>refreshPublications(kind)));
  const publishLabel=uiText(kind==="notice"?"发布通知":"发布工作安排");
  const publish=action(publishLabel,()=>exclusive(async()=>{
    if(!draft.recipients.length){msg(uiText("请选择接收人"));return false;}
    if(!await askConfirm(uiText("将「{title}」发布给 {n} 位接收人？").replace("{n}",draft.recipients.length).replace("{title}",()=>publicationSummary(kind,draft)),{cancelLabel:uiText("暂不发布"),confirmLabel:publishLabel})||!current())return false;
    check(await db.rpc("publish_publication_draft",{draft_id:draft.id,expected_token:draft.change_token}));
    },async()=>{
    msg(uiText("已发布"));
    await refreshPublicationAndPending(kind);
   }),"primary");
  publish.classList.add("draftPrimary");
  card.append(draftActions,createActionRow(publish));
  copyCard(card,publicationExportText(kind,
   {...draft,publisher_name:currentUser().display_name},
   draft.recipients.map(id=>names.get(id)||uiText("已停用账号"))));
  state.draftBox.append(card);
 }
 // Formal publications managed by any capability holder.
 state.managedBox.replaceChildren();
 const published=managed.filter(row=>row.status==="published");
 if(published.length)state.managedBox.append(node("h3",uiText("已发布")));
 for(const row of published)state.managedBox.append(managedCard(kind,row,candidates));
 return mine;
}
function receivedCard(kind,row){
 const card=createRecordCard(publicationSummary(kind,row),
  row.read_at?uiText("已读"):uiText("未读"));
 if(row.is_updated)card.append(publicationUpdatedBanner(kind));
 card.append(node("small",(row.publisher_name||"")+" · "+publicationTime(row.published_at)));
 card.append(publicationItems(kind,row.items));
 const owner=currentUser()?.id;
 const current=()=>Boolean(owner&&currentUser()?.id===owner&&card.isConnected);
 const receivedActions=[];
 const exclusive=createPublicationAction(current);
 if(!row.read_at){
  receivedActions.push(action(uiText("已阅读"),()=>exclusive(async()=>{
   check(await db.rpc("read_publication",{publication_id:row.id,version:row.version}));
  },async()=>{
   await refreshPublicationAndPending(kind);
  }),"primary"));
 }else{
  const done=node("p",uiText("已阅读","done")+" · "+publicationTime(row.read_at));
  done.className="uiSuccess";card.append(done);
  const clear=action(uiText("清除这条信息"),()=>exclusive(async()=>{
   check(await db.rpc("hide_publication",{publication_id:row.id,version:row.version}));
  },()=>refreshPublications(kind)));
  styleClearAction(clear);receivedActions.clear=clear;
 }
 card.append(createActionRow(receivedActions,publicationDownloadShare(kind,row)));
 if(receivedActions.clear)card.append(receivedActions.clear);
 copyCard(card,publicationExportText(kind,row));
 return card;
}
function managedCard(kind,row,candidates){
 const canPublish=teamPermission(publicationKinds[kind].capability);
 const canDelete=teamPermission("can_manage_reports");
 const card=createRecordCard(publicationSummary(kind,row),
  uiText("第","version")+row.version+uiText("版"));
 card.append(node("small",uiText("发布人：")+(row.publisher_name||"")
  +" · "+publicationTime(row.published_at)));
 card.append(publicationItems(kind,row.items));
 const recipients=row.recipients||[];
 const read=recipients.filter(r=>r.read_at);
 const unread=recipients.filter(r=>!r.read_at&&r.active);
 const inactive=recipients.filter(r=>!r.read_at&&!r.active);
 const summary=node("div");
 const readLine=node("span",uiText("已读 ")+read.length+uiText(" 人")
  +(read.length?"："+read.map(r=>r.display_name).join("、"):""));
 readLine.className="uiSuccess";
 const unreadLine=node("span",uiText("未读 ")+unread.length+uiText(" 人")
  +(unread.length?"："+unread.map(r=>r.display_name).join("、"):""));
 unreadLine.className="uiWarning";
 summary.append(readLine,node("br"),unreadLine);
 if(inactive.length)summary.append(node("br"),node("small",
  uiText("已停用（不计待阅读）：")
  +inactive.map(r=>r.display_name).join("、")));
 const details=createFoldCard(uiText("阅读名单"));
 details.append(summary);
 if(read.length){
  const times=node("div");
  for(const r of read)times.append(node("small",r.display_name+" · "+publicationTime(r.read_at)));
  details.append(times);
 }
 if(canPublish)card.append(details);
 const owner=currentUser()?.id;
 const current=()=>Boolean(owner&&currentUser()?.id===owner&&card.isConnected);
 const canEdit=()=>current()&&teamPermission(publicationKinds[kind].capability);
 const canRemove=()=>current()&&teamPermission("can_manage_reports");
 const exclusive=createPublicationAction(current);
 const managedActions=[];
 if(row.status==="published"&&canPublish){
  managedActions.push(
   action(uiText("修改"),()=>exclusive(async()=>{
    if(!canEdit())return false;
    const editor=publicationEditor(kind,{candidates,
     initial:{...row,recipients:recipients.map(r=>r.employee_id)},
     extraRecipients:recipients.filter(r=>!r.active)
      .map(r=>({employee_id:r.employee_id,display_name:r.display_name,role:r.role,active:false}))});
    const initial=editor.snapshot();
    const ok=await confirmDialog(uiText("修改")+" · "+publicationKinds[kind].title(),
     uiText("内容变更后，全部接收人需要重新阅读确认；仅修改名单不影响已读状态。"),
     {fields:[editor.root],cancelLabel:uiText("取消"),confirmLabel:uiText("保存修改"),
      validate:()=>{try{editor.read();return true;}catch(e){return translateError(e.message);}},
      canClose:()=>editor.snapshot()===initial
       ||askDiscard()});
    if(!ok||!canEdit())return false;
    const {payload,recipients:chosen}=editor.read();
    check(await db.rpc("update_publication",
     {publication_id:row.id,expected_token:row.change_token,payload,recipients:chosen}));
    },async()=>{
    msg(uiText("已保存"));
    await refreshPublicationAndPending(kind);
   })));
 }
 if(row.status==="published"&&canDelete){
  managedActions.push(action(uiText("删除"),()=>exclusive(async()=>{
    if(!canRemove())return false;
    if(!await askConfirm(uiText("删除后接收人不再看到此内容，并移入回收站。"),{cancelLabel:uiText("保留"),confirmLabel:uiText("删除"),variant:"danger"})||!canRemove())return false;
    check(await db.rpc("revoke_publication",{publication_id:row.id,expected_token:row.change_token}));
    },async()=>{
    msg(uiText("已移入回收站"));
    await refreshPublicationAndPending(kind);
   }),"danger"));
 }
 card.append(createActionRow(managedActions,canPublish?publicationDownloadShare(kind,row):null,
  canPublish?action(uiText("历史"),async()=>{
   if(!canEdit())return;
   const history=check(await db.rpc("publication_history",{publication_id:row.id}));
   if(!canEdit())return;
   const body=node("div");
   const actionLabel=a=>({publish:uiText("发布","published"),
    update_content:uiText("修改内容"),
    update_recipients:uiText("修改名单"),
    revoke:uiText("撤销","revoked")}[a]||a);
   for(const h of history)
    body.append(node("p",[publicationTime(h.created_at),actionLabel(h.action),
     uiText("第","version")+h.version+uiText("版"),
     uiText("操作人：")+(h.actor_name||""),
     uiText("原发布人：")+(h.publisher_name||"")].join(" · ")));
   publicationDialog(uiText("历史")+" · "+publicationSummary(kind,row),body);
  }):null));
 if(canPublish)copyCard(card,publicationExportText(kind,row));
 return card;
}
for(const kind of Object.keys(publicationKinds)){
 const config=publicationKinds[kind];
 const section=node("section");section.id=config.section;section.hidden=true;
 const state=publicationState[kind]={seq:0,editor:null,candidates:[],
  unreadBox:node("div"),editorBox:node("div"),draftBox:node("div"),
  managedBox:node("div"),readBox:node("div")};
 section.append(state.unreadBox,state.editorBox,
  state.draftBox,state.managedBox,state.readBox);
 $("preferences").before(section);
 $(config.tab).onclick=safe(async()=>{
  if(!currentUser()?.active||$(config.tab).hidden)return;
  view(config.section,false);
  await refreshPublications(kind);
 });
}
async function openPublicationRecycle(kind,container=null,onChanged=()=>{}){
 const owner=currentUser()?.id;
 if(!owner||!currentUser()?.is_admin)return;
 const body=node("div");
 if(container){container.replaceChildren(body);showLoading(body,uiText("加载中…"));}
 const current=()=>currentUser()?.id===owner&&currentUser()?.is_admin&&(!container||body.isConnected);
 const pageSize=50;
 let cursor=null, more=null;
 const exclusive=createRecycleExclusive(current);
 async function page(){
  const rows=check(await db.rpc("publication_recycle_page",{kind,before_at:cursor?.revoked_at??null,before_id:cursor?.id??null}));
  if(!current())return;
  more?.remove();more=null;
  const visible=rows.slice(0,pageSize);
  for(const row of visible){
   const card=createRecordCard(publicationSummary(kind,row),"");
   card.append(node("small",uiText("发布人：")+row.publisher_name+" · "+publicationTime(row.revoked_at)),publicationItems(kind,row.items));
   card.append(createActionRow(action(uiText("永久删除"),()=>exclusive(async()=>{
    if(!await askConfirm(uiText("永久删除所选")+" 1"+uiText(" 条回收记录，此操作不可恢复。"),{cancelLabel:uiText("取消"),confirmLabel:uiText("永久删除"),variant:"danger"})||!current())return;
    check(await db.rpc("purge_publications",{kind,publication_ids:[row.id],expected_tokens:[row.change_token]}));
    await onChanged();await render();
   }),"danger")));
   body.append(card);
  }
  if(visible.length)cursor=visible.at(-1);
  if(rows.length>pageSize){
   more=createActionRow(action(uiText("查看更多"),()=>exclusive(page)));
   body.append(more);
  }
 }
 async function render(){
  const preview=check(await db.rpc("publication_recycle_preview",{kind}));
  if(!current())return;
  body.replaceChildren();cursor=null;more=null;
  if(!preview?.count){body.append(createEmpty(uiText("暂无内容")));return;}
  body.append(createActionRow(action(uiText("清空回收站"),()=>exclusive(async()=>{
   // Preview the whole current category, not the rows already loaded.
   const expected=check(await db.rpc("publication_recycle_preview",{kind}));
   if(!current())return;
   if(!expected?.count){await onChanged();await render();return;}
   const label=publicationKinds[kind].title();
   if(!await askConfirm(label+" · "+uiText("永久删除所选")+" "+expected.count+uiText(" 条回收记录，此操作不可恢复。"),{cancelLabel:uiText("取消"),confirmLabel:uiText("永久删除"),variant:"danger"})||!current())return;
   try{check(await db.rpc("clear_publication_recycle",{kind,expected}));}
   catch(error){if(current()){await onChanged();await render();}throw error;}
   await onChanged();await render();
  }),"danger")));
  await page();
 }
 try{await render();}catch(error){if(container&&current())body.textContent=translateError(error.message);throw error;}
 if(!container&&current())publicationDialog(uiText(kind==="arrangement"?"工作安排回收站":"通知回收站"),body);
}
function publicationDirty(){
 return Object.values(publicationState).some(s=>s.editor?.isDirty());
}
async function openPublication(kind,id,version){
 const config=publicationKinds[kind];
 if(!currentUser()?.active||$(config.tab).hidden)return;
 const owner=currentUser().id;
 view(config.section,false);
 const rows=await refreshPublications(kind);
 if(currentUser()?.id!==owner||!rows)return;
 const row=rows.find(r=>r.id===id&&!r.hidden);
 if(!row||row.read_at)return;
 const body=node("div");
 if(row.is_updated)body.append(publicationUpdatedBanner(kind));
 body.append(node("small",(row.publisher_name||"")+" · "+publicationTime(row.published_at)),
  publicationItems(kind,row.items));
 showAcknowledgmentDialog({title:publicationSummary(kind,row),body,owner,
  onRead:async()=>{
   check(await db.rpc("read_publication",{publication_id:row.id,version:row.version}));
  },onRefresh:()=>refreshPublications(kind)});
}


function discardPublicationEdits(){
 for(const state of Object.values(publicationState))state.editor?.clearItems();
}
return {publicationKinds,publicationSummary,publicationDirty,openPublication,discardPublicationEdits,openPublicationRecycle};
}

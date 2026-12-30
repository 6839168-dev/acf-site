import {uniquePageRows} from "./plan-pages.js";
import {createPublicationAction} from "./publication-actions.js";
import {createRecycleExclusive} from "./recycle.js";
import {uiText} from "./i18n.js";
import {publicationXlsx,publicationBatchXlsx} from "./export.js";
import {defaultWorkPlanRange,workPlanRange,planRangeDays,usDateTime,BUSINESS_START_YEAR,businessDateRange,businessMonthRange} from "./dates.js";
import {node,createDraftActions,createDialog,createCheckboxList,createDateRange,createField,createTextarea,styleDraftSave,createDownloadShareActions,createDateQuery,syncEditModeButton,downloadFile,showLoading,createFoldCard,createEmpty,createRecordCard,confirmDialog,createActionRow,createSegmentedNav,appendPendingCount} from "./ui.js";

export function createPublications({db,$,safe,action,check,msg,today,factoryTimeZone,teamPermission,view,planRangeLabel,planLabels,copyCard,askConfirm,askDiscard,translateError,shareFile,showAcknowledgmentDialog,currentUser,pending}){
// Stage 04: work arrangements and notices share one publishing module.
// Recipients only ever see the latest published version; read confirmation
// is an explicit action and closing a dialog never marks anything read.
const publicationKinds={
 arrangement:{tab:"arrangementsTab",section:"arrangements",capability:"can_publish_arrangements",
  title:()=>uiText("工作安排"),itemLabel:()=>uiText("工作内容"),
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
 return kind==="arrangement" ? (row.title?.trim()||uiText("工作安排"))+" · "+planRangeLabel(row.period_start,row.period_end)
  : (row.title?.trim()||uiText("（无标题通知）"));
}
// Only publication cards use a two-line heading; other report cards keep
// their existing compact shared styling.
function publicationRecordCard(kind,row,total=""){
 const title=kind==="arrangement"
  ? (row.title?.trim()||uiText("工作安排")) : publicationSummary(kind,row);
 const card=createRecordCard(title,total);
 card.classList.add("publicationCard");
 if(kind==="arrangement"&&row.period_start&&row.period_end){
  const dates=node("small",planRangeLabel(row.period_start,row.period_end));
  dates.className="publicationCardDates";
  const head=card.querySelector(".dailyHead");
  head.insertBefore(dates,head.children[1]||null);
 }
 return card;
}
function publicationUpdatedBanner(kind){
 const banner=node("p",publicationKinds[kind].updated());
 banner.className="uiSoftDanger";
 return banner;
}
function publicationBody(items){
 return (items||[]).map(item=>item?.content||"").filter(Boolean).join("\n\n");
}
function publicationItems(items){
 const box=node("div"),body=node("p",publicationBody(items));
 body.className="preWrap";
 box.append(body);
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
 const title=node("input");title.required=true;title.maxLength=200;
 title.value=initial.title||(kind==="arrangement"&&initial.items?.length?uiText("工作安排"):"");
 const titleLabel=kind==="arrangement"?"工作安排标题":"通知标题";
 title.setAttribute("aria-label",uiText(titleLabel));
 form.append(createField(uiText(titleLabel),title,{span:true}));
 let start=null,end=null;
 if(kind==="arrangement"){
  const range=initial.period_start?{start:initial.period_start,end:initial.period_end}:defaultWorkPlanRange(today());
  const dates=createDateRange({startLabel:planLabels[0],endLabel:planLabels[1],
   startValue:range.start,endValue:range.end,required:true,span:true,fieldClassName:"inline",
   formatDays:(a,b)=>a&&b&&b>a?uiText("共","count")+planRangeDays(workPlanRange(a,b))+uiText("天"):""});
  start=dates.start;end=dates.end;
  form.append(dates.root,dates.days);
 }
 const body=createTextarea(publicationKinds[kind].itemLabel(),{ariaOnly:true});
 body.required=true;body.maxLength=50000;
 // Keep every paragraph from legacy multi-item arrangements without changing their history.
 body.value=publicationBody(initial.items);
 form.append(createField(publicationKinds[kind].itemLabel(),body,{span:true}));
 const picker=recipientPicker(candidates,initial.recipients||null,extraRecipients);
 form.append(picker.root);
 function read(){
  const content=body.value.trim(),name=title.value.trim();
  if(!name)throw Error(uiText(kind==="arrangement"?"工作安排标题不能为空":"通知标题不能为空"));
  if(!content)throw Error(uiText("内容不能为空"));
  const payload={title:name,items:[{content}]};
  if(kind==="arrangement"){
   const range=workPlanRange(start.value,end.value);
   payload.period_start=range.start;payload.period_end=range.end;
  }
  return {payload,recipients:picker.values()};
 }
 let saving=false;
 if(submitLabel){
  const submit=action(submitLabel,async()=>{
   if(saving)return;
   saving=true;submit.disabled=true;
   try{await onSubmit(read());}finally{saving=false;submit.disabled=false;}
  },"primary");
  styleDraftSave(submit);
  form.append(submit);
 }
 function snapshot(){
  return JSON.stringify({body:body.value,title:title.value,
   start:start?.value??null,end:end?.value??null,recipients:picker.values()});
 }
 const initialRecipients=picker.values();
 let baseline=snapshot();
 return {root:form,read,snapshot,isSaving:()=>saving,isDirty:()=>baseline!==snapshot(),get fields(){return [title,body];},
  clearItems(){
   body.value="";title.value="";
   if(start&&end){
    const range=defaultWorkPlanRange(today());start.value=range.start;end.value=range.end;
    start.dispatchEvent(new Event("change",{bubbles:true}));
   }
   picker.checks.forEach(c=>{c.checked=initialRecipients.includes(c.value);c.dispatchEvent(new Event("change",{bubbles:true}));});
   baseline=snapshot();
  }};
}
function publicationRecipients(row,names=null){
 if(names)return names;
 const recipients=(row.recipients||[]).filter(r=>r&&typeof r==="object");
 return recipients.length?recipients.map(r=>r.display_name):[currentUser()?.display_name||""];
}
function publicationExportText(kind,row,recipientNames=null){
 const lines=[publicationKinds[kind].title(),row.title||publicationKinds[kind].title()];
 if(kind==="arrangement")lines.push(uiText("工作日期：")+planRangeLabel(row.period_start,row.period_end));
 lines.push(uiText("接收对象：")+publicationRecipients(row,recipientNames).join("、"),
  "",publicationBody(row.items),"",
  uiText("发布人：")+(row.publisher_name||currentUser()?.display_name||""));
 if(row.published_at)lines.push(uiText("发布时间：")+publicationTime(row.published_at));
 return lines.join("\n");
}
// A single borderless XLSX document is shared by Download and Share.
function publicationFile(kind,row,recipientNames=null){
 return publicationXlsx({
  kind,
  title:row.title||publicationKinds[kind].title(),
  periodStart:kind==="arrangement"?row.period_start:null,
  periodEnd:kind==="arrangement"?row.period_end:null,
  recipients:publicationRecipients(row,recipientNames),
  body:publicationBody(row.items),
  publisher:row.publisher_name||currentUser()?.display_name||"",
  publishedAt:row.published_at?publicationTime(row.published_at):""
 });
}
function publicationDownloadShare(kind,row,recipientNames=null){
 return createDownloadShareActions({downloadLabel:uiText("下载"),shareLabel:uiText("分享"),
  onDownload:()=>downloadFile(publicationFile(kind,row,recipientNames)),
  onShare:()=>shareFile(publicationFile(kind,row,recipientNames),
   ()=>msg(uiText("当前浏览器不支持直接分享，已下载文件，可在微信中发送。"))),safe}).root;
}
async function refreshPublicationAndPending(kind){
 const results=await Promise.allSettled([refreshPublications(kind),pending()]);
 const failure=results.find(r=>r.status==="rejected");
 if(failure)throw failure.reason;
}
// Each category owns two independent date filters and one visible panel.
function canManagePublications(kind){
 return teamPermission(publicationKinds[kind].capability)||teamPermission("can_manage_reports");
}
function preparePublicationState(kind){
 const state=publicationState[kind],owner=currentUser()?.id;
 if(state.editorOwner!==owner){
  for(const box of [state.unreadBox,state.managedBox,state.draftBox,state.editorBox])box.replaceChildren();
  for(const list of [state,state.received]){
   list.filterMode="month";list.filterMonth=today().slice(0,7);list.filterYear=today().slice(0,4);
   list.filterStart=today().slice(0,8)+"01";list.filterEnd=today();list.published=[];list.hasMore=false;list.offset=0;++list.listSeq;
  }
  ++state.seq;
  state.editor=null;state.editorFold=null;state.editMode=false;state.candidates=[];
  state.editorOwner=owner;state.mode=null;
  if(state.countOwner!==owner)state.nav.buttons.get("received").textContent=uiText("收到的");
 }
 if(!teamPermission(publicationKinds[kind].capability)){
  state.editor=null;state.editorFold=null;state.editorBox.replaceChildren();state.draftBox.replaceChildren();
 }
 return state;
}
function syncPublicationMode(kind,mode){
 const state=publicationState[kind],manage=canManagePublications(kind);
 const next=manage&&mode!=="received"?"manage":"received";
 if(state.mode!==next){++state.seq;++state.listSeq;++state.received.listSeq;state.editMode=false;}
 state.mode=next;
 state.nav.root.hidden=!manage;
 state.nav.select(next);
 state.unreadBox.hidden=next!=="received";
 state.manageBox.hidden=next!=="manage";
}
async function selectPublicationMode(kind,mode){
 const owner=currentUser()?.id;
 if(!owner||!currentUser()?.active||publicationSaving())return false;
 const state=preparePublicationState(kind);
 if(mode==="received"&&state.editor?.isDirty()){
  if(state.switchPending)return false;
  state.switchPending=true;
  try{
   if(!await askDiscard(uiText("有未保存的内容，确定放弃修改吗？"))||currentUser()?.id!==owner)return false;
   state.editor?.clearItems();if(state.editorFold)state.editorFold.open=false;
  }finally{state.switchPending=false;}
 }
 syncPublicationMode(kind,mode);
 return true;
}
function updatePublicationUnreadCounts(rows,owner){
 if(currentUser()?.id!==owner)return;
 for(const [kind,state] of Object.entries(publicationState)){
  const button=state.nav.buttons.get("received");
  button.textContent=uiText("收到的");
  const count=rows.filter(row=>row.kind===kind).length;
  if(count)appendPendingCount(button,count);
  state.countOwner=owner;
 }
}
async function refreshPublications(kind){
 const owner=currentUser()?.id;
 if(!owner||$(publicationKinds[kind].tab).hidden)return;
 const state=preparePublicationState(kind);
 syncPublicationMode(kind,state.mode);
 const seq=++state.seq;
 const received=state.mode==="received",list=received?state.received:state;
 const listSeq=++list.listSeq;
 const current=()=>seq===state.seq&&listSeq===list.listSeq&&currentUser()?.id===owner;
 if(received){
  showLoading(state.unreadBox,uiText("加载中…"),{preserveExisting:true});
  const mine=check(await db.rpc("my_publications_page",publishedPageArgs(kind,list)));
  if(!current())return;
  acceptPublishedPage(list,mine);
  renderPublishedList(kind,[],true);
  return mine;
 }
 showLoading(state.managedBox,uiText("加载中…"),{preserveExisting:true});
 const canPublish=teamPermission(publicationKinds[kind].capability);
 const [drafts,managed,candidates]=await Promise.all([
  canPublish?db.rpc("my_publication_drafts",{kind}).then(check):Promise.resolve([]),
  db.rpc("managed_publications_page",publishedPageArgs(kind,state)).then(check),
  canPublish?db.rpc("publication_recipient_candidates").then(check):Promise.resolve([])
 ]);
 if(!current()||!canManagePublications(kind))return;
 const candidateKey=JSON.stringify(candidates);
 if(state.editor&&!state.editor.isSaving()&&!state.editor.isDirty()&&state.candidateKey!==candidateKey){state.editor=null;state.editorFold=null;state.editorBox.replaceChildren();}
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
    if(editor.snapshot()===snapshot){editor.clearItems();if(state.editorFold)state.editorFold.open=false;}
    msg(uiText("草稿已保存"));
    await refreshPublications(kind);
   }});
  state.editor=editor;
  state.candidateKey=candidateKey;
  const fold=createFoldCard(uiText(kind==="notice"?"写通知":"写工作安排"));
   fold.classList.add("publicationEditorFold");fold.append(editor.root);
   fold.querySelector("summary").addEventListener("click",async event=>{
    if(!fold.open)return;
    if(editor.isSaving()){event.preventDefault();return;}
    if(!editor.isDirty())return;
    event.preventDefault();
    if(await askDiscard(uiText("有未保存的内容，确定放弃修改吗？"))&&current()&&!editor.isSaving()){editor.clearItems();fold.open=false;}
   });
   state.editorFold=fold;state.editorBox.replaceChildren(fold);
 }
 if(!canPublish){state.editor=null;state.editorFold=null;state.editorBox.replaceChildren();}
 // Private drafts.
 state.draftBox.replaceChildren();
 if(drafts.length){
  const hint=node("p",uiText(kind==="notice"?"您有 {n} 份通知尚未发布。":"您有 {n} 份工作安排尚未发布。").replace("{n}",drafts.length));
  hint.className="uiCaution";
  state.draftBox.append(hint);
 }
 for(const draft of drafts){
  const card=publicationRecordCard(kind,draft,"");
  const recipients=createFoldCard(uiText("接收人 ")+draft.recipients.length+uiText(" 人"));
  recipients.append(node("p",draft.recipients.map(id=>names.get(id)||uiText("已停用账号")).join("、")));
  card.append(recipients);
  card.append(publicationItems(draft.items));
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
 acceptPublishedPage(state,managed);renderPublishedList(kind,candidates);
}

const PUBLICATION_PAGE_SIZE=20;
function publishedBounds(state){
 try{
  let dates;
  if(state.filterMode==="month")dates=businessMonthRange(state.filterMonth);
  else if(state.filterMode==="year"){
   const year=Number(state.filterYear);
   if(!/^\d{4}$/.test(state.filterYear)||year<BUSINESS_START_YEAR||year>2100)return null;
   dates=businessDateRange(state.filterYear+"-01-01",state.filterYear+"-12-31");
  }else dates=businessDateRange(state.filterStart,state.filterEnd);
  return {from:dates.start,to:dates.end};
 }catch{return null;}
}
function publishedPageArgs(kind,state,limit=PUBLICATION_PAGE_SIZE+1,offset=0){
 const dates=publishedBounds(state);
 if(!dates)return null;
 return {kind,from_date:dates.from,to_date:dates.to,timezone_name:factoryTimeZone(),page_size:limit,page_offset:offset};
}
// Count raw server rows rather than the number of visible cards: a concurrent
// publication can shift an offset, but must never duplicate an existing card.
function acceptPublishedPage(state,rows,append=false){
 const visible=rows.slice(0,PUBLICATION_PAGE_SIZE);
 const previous=append?state.published:[];
 const seen=new Set(previous.map(row=>row.id));
 state.published=[...previous,...uniquePageRows(visible,seen,row=>row.id)];
 state.offset=(append?state.offset:0)+visible.length;
 state.hasMore=rows.length>PUBLICATION_PAGE_SIZE;
}
async function fetchPublishedPage(kind,candidates,append=false,received=false){
 const state=received?publicationState[kind].received:publicationState[kind],owner=currentUser()?.id,sequence=++state.listSeq;
 const args=publishedPageArgs(kind,state,PUBLICATION_PAGE_SIZE+1,append?state.offset:0);
 if(!args){state.published=[];state.hasMore=false;state.offset=0;renderPublishedList(kind,candidates,received);return;}
 if(!append){state.published=[];state.hasMore=false;state.offset=0;renderPublishedList(kind,candidates,received);}
 const rows=check(await db.rpc(received?"my_publications_page":"managed_publications_page",args));
 if(sequence!==state.listSeq||currentUser()?.id!==owner)return;
 acceptPublishedPage(state,rows,append);
 renderPublishedList(kind,candidates,received);
}
function renderPublishedList(kind,candidates,received=false){
 const parent=publicationState[kind],state=received?parent.received:parent,box=received?parent.unreadBox:parent.managedBox;
 box.replaceChildren();
 if(!received&&!teamPermission(publicationKinds[kind].capability)&&!teamPermission("can_manage_reports"))return;
 const head=node("div");head.className="publicationPublishedHeader";head.append(node("h3",received?publicationKinds[kind].title():uiText("已发布")));
 if(!received){
  const toggle=action(uiText("修改"),()=>{state.editMode=!state.editMode;renderPublishedList(kind,candidates);});
  head.append(syncEditModeButton(toggle,state.editMode));
 }
 box.append(head);
 // Shared report date filter: year replaces the report-specific day option.
 const results=node("div");results.className="publicationResults";
 const rerender=()=>{fetchPublishedPage(kind,candidates,false,received).catch(error=>msg(translateError(error.message)));};
 const query=createDateQuery({
  labels:{month:uiText("按月查看"),year:uiText("按年查看"),range:uiText("日期范围"),
   start:uiText("开始日期"),end:uiText("结束日期"),invalid:uiText("请选择有效日期范围")},
  secondaryMode:"year",yearMax:Number(today().slice(0,4))+3,defaultDate:today(),
  monthRange:businessMonthRange,
  validateRange:businessDateRange,
  onChange:()=>{
   if(!query.read()){++state.listSeq;results.hidden=true;return;}
   state.filterMode=query.mode;state.filterMonth=query.month.value;
   state.filterYear=query.year.value;state.filterStart=query.start.value;state.filterEnd=query.end.value;
   rerender();
  }
 });
 query.month.value=state.filterMonth;query.year.value=state.filterYear;
 query.start.value=state.filterStart;query.end.value=state.filterEnd;
 query.select(state.filterMode);box.append(query.root,results);
 const rows=state.published;
 results.append(node("small",uiText("共")+rows.length+uiText("项")+(state.hasMore?"+":"")));
 if(received||teamPermission(publicationKinds[kind].capability)){
  const batch=async()=>{
   const args=publishedPageArgs(kind,state,101,0);
   if(!args)throw Error(uiText("请选择有效日期范围"));
   const owner=currentUser()?.id,sequence=state.listSeq,selected=[],seen=new Set();
   const suffix=state.filterMode==="month"?state.filterMonth:state.filterMode==="year"?state.filterYear:state.filterStart+"_"+state.filterEnd;
   const rpc=received?"my_publications_page":"managed_publications_page";
   for(let offset=0;;offset+=100){
    const page=check(await db.rpc(rpc,{...args,page_size:100,page_offset:offset}));
    if(currentUser()?.id!==owner||state.listSeq!==sequence)throw Error(uiText("内容已变化，请刷新后重试"));
    selected.push(...uniquePageRows(page,seen,row=>row.id));
    if(page.length<100)break;
   }
   return publicationBatchXlsx(selected.map(row=>({
   kind,title:row.title||publicationKinds[kind].title(),
   periodStart:kind==="arrangement"?row.period_start:null,
   periodEnd:kind==="arrangement"?row.period_end:null,
   recipients:publicationRecipients(row),
   body:publicationBody(row.items),publisher:row.publisher_name||"",
   publishedAt:row.published_at?publicationTime(row.published_at):""
  })),(kind==="arrangement"?uiText("工作安排"):uiText("通知公告"))+"-"+suffix+".xlsx");
  };
  const controls=createDownloadShareActions({
   downloadLabel:uiText("下载 Excel"),shareLabel:uiText("分享 Excel"),
   onDownload:async()=>downloadFile(await batch()),
   onShare:async()=>shareFile(await batch(),()=>msg(uiText("当前浏览器不支持直接分享，已下载文件，可在微信中发送。"))),safe
  });
  controls.setDisabled(!rows.length);
  results.append(controls.root);
 }

 const cards=node("div");cards.className="uiCardList publicationPublishedList";
 for(const row of rows)cards.append(received?receivedCard(kind,row):managedCard(kind,row,candidates));
 if(!rows.length)cards.append(createEmpty(uiText("暂无内容")));
 results.append(cards);
 if(state.hasMore)results.append(createActionRow(action(uiText("加载更多"),()=>fetchPublishedPage(kind,candidates,true,received).catch(error=>msg(translateError(error.message))))));
}
function receivedCard(kind,row){
 const card=publicationRecordCard(kind,row,
  row.read_at?uiText("已读"):uiText("未读"));
 if(row.is_updated)card.append(publicationUpdatedBanner(kind));
 card.append(node("small",(row.publisher_name||"")+" · "+publicationTime(row.published_at)));
 card.append(publicationItems(row.items));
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

 }
 const receivedFiles=publicationDownloadShare(kind,row);
 card.append(createActionRow(...receivedActions,...receivedFiles.children));
 copyCard(card,publicationExportText(kind,row));
 return card;
}
function managedCard(kind,row,candidates){
 const canPublish=teamPermission(publicationKinds[kind].capability);
 const canDelete=teamPermission("can_manage_reports");
 const card=publicationRecordCard(kind,row,
  uiText("第","version")+row.version+uiText("版"));
 card.append(node("small",uiText("发布人：")+(row.publisher_name||"")
  +" · "+publicationTime(row.published_at)));
 card.append(publicationItems(row.items));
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
 if(row.status==="published"&&canPublish&&publicationState[kind].editMode){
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
 if(row.status==="published"&&canDelete&&publicationState[kind].editMode){
  managedActions.push(action(uiText("删除"),()=>exclusive(async()=>{
    if(!canRemove())return false;
    if(!await askConfirm(uiText("删除后接收人不再看到此内容，并移入回收站。"),{cancelLabel:uiText("保留"),confirmLabel:uiText("删除"),variant:"danger"})||!canRemove())return false;
    check(await db.rpc("revoke_publication",{publication_id:row.id,expected_token:row.change_token}));
    },async()=>{
    msg(uiText("已移入回收站"));
    await refreshPublicationAndPending(kind);
   }),"danger"));
 }
 const fileActions=canPublish?publicationDownloadShare(kind,row):null;
 if(managedActions.length||fileActions)card.append(createActionRow(...managedActions,...(fileActions?[...fileActions.children]:[])));
 if(canPublish)copyCard(card,publicationExportText(kind,row));
 return card;
}
for(const kind of Object.keys(publicationKinds)){
 const config=publicationKinds[kind];
 const section=node("section");section.id=config.section;section.hidden=true;
 const state=publicationState[kind]={seq:0,editor:null,editorFold:null,editMode:false,candidates:[],filterMode:"month",filterMonth:today().slice(0,7),filterYear:today().slice(0,4),filterStart:today().slice(0,8)+"01",filterEnd:today(),listSeq:0,offset:0,hasMore:false,published:[],
  mode:null,manageBox:node("div"),unreadBox:node("div"),editorBox:node("div"),draftBox:node("div"),
  managedBox:node("div"),received:{filterMode:"month",filterMonth:today().slice(0,7),filterYear:today().slice(0,4),filterStart:today().slice(0,8)+"01",filterEnd:today(),listSeq:0,offset:0,hasMore:false,published:[]}};
 state.unreadBox.classList.add("uiCardList");state.draftBox.classList.add("uiCardList");
 state.nav=createSegmentedNav([
  {key:"manage",title:uiText("发布管理")},{key:"received",title:uiText("收到的")}
 ],{label:config.title(),onSelect:safe(async mode=>{
  if(await selectPublicationMode(kind,mode))await refreshPublications(kind);
 })});
 state.nav.root.hidden=true;state.manageBox.hidden=true;
 state.manageBox.append(state.editorBox,state.draftBox,state.managedBox);
 section.append(state.nav.root,state.manageBox,state.unreadBox);
 $("preferences").before(section);
 $(config.tab).onclick=safe(async()=>{
  if(!currentUser()?.active||$(config.tab).hidden)return;
  if(!await selectPublicationMode(kind,"manage"))return;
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
   const card=publicationRecordCard(kind,row,"");
   card.append(node("small",uiText("发布人：")+row.publisher_name+" · "+publicationTime(row.revoked_at)),publicationItems(row.items));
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
function publicationSaving(){
 return Object.values(publicationState).some(s=>s.editor?.isSaving());
}
function publicationDirty(){
 return Object.values(publicationState).some(s=>s.editor?.isDirty());
}
function publicationUnsavedTarget(){
 for(const [kind,state] of Object.entries(publicationState))
  if(state.editor?.isDirty())return {section:publicationKinds[kind].section,element:state.editor.fields[0]};
 return null;
}
async function openPublication(kind,id,version){
 const config=publicationKinds[kind];
 if(!currentUser()?.active||$(config.tab).hidden)return;
 const owner=currentUser().id;
 if(!await selectPublicationMode(kind,"received"))return;
 view(config.section,false);
 await refreshPublications(kind);
 const rows=check(await db.rpc("my_publication_detail",{kind,publication_id:id}));
 if(currentUser()?.id!==owner||$(config.section).hidden||publicationState[kind].mode!=="received"||!rows)return;
 const row=rows.find(r=>r.id===id);
 if(!row||row.read_at)return;
 const body=node("div");
 if(row.is_updated)body.append(publicationUpdatedBanner(kind));
 body.append(node("small",(row.publisher_name||"")+" · "+publicationTime(row.published_at)),
  publicationItems(row.items));
 showAcknowledgmentDialog({title:publicationSummary(kind,row),body,owner,
  onRead:async()=>{
   check(await db.rpc("read_publication",{publication_id:row.id,version:row.version}));
  },onRefresh:()=>refreshPublications(kind)});
}


function discardPublicationEdits(){
 if(publicationSaving())return false;
 for(const state of Object.values(publicationState)){state.editor?.clearItems();if(state.editorFold)state.editorFold.open=false;}
 return true;
}
return {publicationKinds,publicationSummary,updatePublicationUnreadCounts,publicationSaving,publicationDirty,publicationUnsavedTarget,openPublication,discardPublicationEdits,openPublicationRecycle};
}

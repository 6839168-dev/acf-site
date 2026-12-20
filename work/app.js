import { renderInBatches } from "./render-batches.js";
import { accountRole, hasCapability, hasAnyCapability, teamPermissions, administrationPermissions, managementPermissions, grantGroups, grantGroupByCapability, grantGroupChecked } from "./permissions.js";
import { factoryDate, addDays, isOverdue, workPlanRange, defaultWorkPlanRange, isWorkPlanOverdue, planRangeDays, monthRange, usDate, usDateTime } from "./dates.js";
import { node, bindAction, createField, createInput, createSelect, createTextarea, createReasonField, createCard, styleButton, sortButton, confirmDialog, createDialog, attachPasswordToggle, createPasswordField, createDateRange, createSegmentedNav, createBusinessSwitch, createActionDropdown, createRecordCard, styleClearAction, createDateQuery, createFoldCard, createEmpty, showLoading, clearLoading, withTimeout, coalesceAsync, createDownloadShareActions, createActionRow, createDialogActions, createDownloadAction, createCheckboxList, createItemListEditor, bindCopy, messageDialog, downloadFile, shareFile as shareFileWithFallback } from "./ui.js";
import { uiText, language, errorText, rememberLanguage, localizePage } from "./i18n.js";
import { fetchDisplayConfig, applyDisplayConfig, maybeApplyDefaultLanguage } from "./display-config.js";
import { createClient } from "./supabase-client.js";
import { createReportManagement } from "./management.js";
import { projectUrl, publishableKey } from "./config.js";
import { brand } from "./brand.js";
import { compareEmployees, numberedItems, createAreaLabel, fmtHours, sumHours, expandReport, withDraftConflictRefresh } from "./app-helpers.js";
const action = bindAction(safe);
localizePage();
// Configured system/unit name and default language also apply before login.
fetchDisplayConfig().then(config=>{
  if (config && !maybeApplyDefaultLanguage(config,language)) applyDisplayConfig(config,language);
});
// Native validation can be silent in embedded browsers; show a localized field-specific message.
let invalidQueued=false;
document.addEventListener("invalid",event=>{
  const field=event.target;
  if(!field.closest("form")) return;
  field.setAttribute("aria-invalid","true");
  if(invalidQueued) return;
  invalidQueued=true;
  queueMicrotask(()=>{invalidQueued=false;});
  const label=field.getAttribute("aria-label") || field.labels?.[0]?.textContent.trim().replace(/\s*\*\s*/g," ") || field.name || "";
  msg((label?label+"：":"")+uiText(field.validity.valueMissing?"此项必填":"请检查输入格式或数值范围"));
  field.focus();
  field.scrollIntoView({block:"nearest"});
},true);
for (const eventName of ["input","change"]) document.addEventListener(eventName,event=>{
  const field=event.target;
  if(field.matches?.("[aria-invalid=true]") && field.validity?.valid) field.removeAttribute("aria-invalid");
});
// Confirmation buttons name the actual actions; destructive confirms get a
// red action button and the safe option as primary (see confirmDialog).
const askConfirm=(message,options={})=>{
  if(typeof options==="string")options={variant:options};
  return confirmDialog(uiText("确认"),message,{
    cancelLabel:options.cancelLabel||uiText("取消"),
    confirmLabel:options.confirmLabel||uiText("确认"),
    variant:options.variant||"primary"});
};
const askDiscard=(message)=>askConfirm(
  message||uiText("有未保存的修改，确定放弃吗？"),
  {cancelLabel:uiText("继续编辑"),confirmLabel:uiText("放弃修改"),variant:"danger"});
async function askInput(message, initial="", type="text", options={}){
  const field=document.createElement("input");
  field.type=type;field.value=initial??"";field.required=true;
  field.setAttribute("aria-label",message);
  if(type==="password"){field.autocomplete="new-password";field.minLength=6;}
  const ok=await confirmDialog(uiText("确认"),message,{fields:[field],
    cancelLabel:options.cancelLabel||uiText("取消"),
    confirmLabel:options.confirmLabel||uiText("保存"),
    variant:options.variant||"primary"});
  return ok?field.value:null;
}
let generation = null;
const requestOptions = {
  fetch: (url, options = {}) => {
    const headers = new Headers(options.headers);
    if (generation) headers.set("x-report-generation", generation);
    return fetch(url, { ...options, headers });
  },
};
const db = createClient(projectUrl, publishableKey, { global: requestOptions });
const $ = (id) => document.getElementById(id),
  msg = (message, persistent = false) => {
    const toast = $("msg");
    clearTimeout(msg.timer);
    toast.textContent = message;
    if (!message || persistent) return;
    const duration = message.length > 30 ? 6000 : 2500;
    msg.timer = setTimeout(() => {
      toast.textContent = "";
    }, duration);
  },
  factoryTimeZone = () => settings?.factory_timezone || "America/New_York",
  today = () => factoryDate(factoryTimeZone());
let systemOwner = false;
let me = null,
  edit = null,
  team = false,
  rows = [],
  names = {};
let prefs = { default_shift: "日班", quick_words: null },
  settings = null;
const areaLabel = createAreaLabel(uiText);
function options(id, values) {
  $(id).replaceChildren();
  for (const v of values) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = (id === "area" ? areaLabel(v) : v) || uiText("不填写");
    $(id).append(o);
  }
}
function shiftStyle() {
  $("shift").classList.toggle("night", $("shift").value === "夜班");
}
$("shift").onchange = shiftStyle;
function renderOptions() {
  options("area", ["", ...settings.areas]);
  options("line", ["", ...settings.lines]);
  $("quick").replaceChildren();
  const presetWords = new Set(["检查", "维修", "更换", "调整", "清理", "恢复正常"]);
  for (const w of prefs.quick_words ?? settings.quick_words) {
    const label = prefs.quick_words == null && presetWords.has(w) ? uiText(w) : w;
    $("quick").append(action(label, () => {
      $("job").value += ($("job").value ? " " : "") + label;
    }));
  }
}

async function loadSettings() {
  const [systemResult,preferencesResult]=await Promise.all([
    db.from("system_settings").select("*").eq("id",1).single(),
    db.from("user_preferences").select("*").eq("user_id",me.id).maybeSingle()
  ]);
  settings=check(systemResult);
  prefs=check(preferencesResult)||{default_shift:"日班",quick_words:null};
  applyDisplayConfig(settings,language);
  renderOptions();
}
const words = (id, max) => {
  const a = [
    ...new Set(
      $(id)
        .value.split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  if (a.length > max || a.some((x) => x.length > 100))
    throw Error(uiText("选项数量或单项长度超限"));
  return a;
};
function wordMode() {
  $("customLabel").hidden = $("wordMode").value !== "custom";
}
$("wordMode").onchange = wordMode;
function hasManagementRole() {
  return systemOwner || me.is_admin || me.is_leader;
}
// my_plan_versions is paginated server-side (page_size/page_offset, outer
// order + limit/offset): the personal list pages at 100, export loops at
// 200, and the exact-period lookup loops at 100 until found. No result is
// silently capped, so there is no truncation warning anymore.
// Every card copies through the shared bindCopy with the same feedback.
const copyCard=(card,text,label)=>bindCopy(card,text,{
 ariaLabel:label||uiText("长按或按回车复制"),
 onSuccess:()=>msg(uiText("已复制，可直接粘贴到微信")),
 onError:()=>msg(uiText("复制失败，请重试"))});
// Report download/share: same generic component as plans/publications.
const reportActions=createDownloadShareActions({downloadLabel:uiText("下载 Excel"),shareLabel:uiText("分享 Excel"),onDownload:()=>runExport(false),onShare:()=>runExport(true),safe});
$("teamExports").append(reportActions.root);
function planCopyText(name,start,end,items,what){
 return [name+" · "+(what||uiText("工作计划")),
  planRangeLabel(start,end),"",...numberedItems(items)].join("\n");
}
// Candidate personal plan entry uses the existing navigation and authenticated client.
const entryWords=[uiText("录入"),uiText("工作录入"),uiText("计划录入")];
$("entryTab").textContent=entryWords[0];
const entrySwitch=createBusinessSwitch({workLabel:entryWords[1],planLabel:entryWords[2],label:entryWords[0],onSelect:key=>{if(key==="work")$("entryTab").click();}});
entrySwitch.root.hidden=true;
$("entry").before(entrySwitch.root);
const planTab=entrySwitch.buttons.get("plan");
planTab.id="planTab";planTab.hidden=true;
entrySwitch.buttons.get("work").id="workEntrySwitch";
const planSection=document.createElement("section");
planSection.id="planEntry";
planSection.hidden=true;
$("entry").after(planSection);
const planLabels=[uiText("开始日期"),uiText("结束日期"),uiText("计划内容"),uiText("保存草稿")];
const planForm=document.createElement("form");
planForm.id="planForm";
const planRange=createDateRange({startLabel:planLabels[0],endLabel:planLabels[1],required:true,
 formatDays:(start,end)=>start&&end&&end>start
  ? uiText("共","count")+planRangeDays(workPlanRange(start,end))+uiText("天") : ""});
const planStart=planRange.start,planEnd=planRange.end,planDays=planRange.days;
const syncPlanRange=planRange.sync;
const planContent=createTextarea(null,{ariaOnly:true});
planContent.required=true;planContent.maxLength=10000;
const planDateRow=planRange.root;
planForm.append(createField(planLabels[2],planContent));
planForm.prepend(planDateRow,planDays);
const planSave=document.createElement("button");
planSave.type="submit";styleButton(planSave,"primary");planSave.style.width="100%";planSave.textContent=planLabels[3];planForm.append(planSave);
planSection.append(planForm);
function planRangeLabel(start,end){
 if(start===end)return fmtDate(start);
 const days=planRangeDays(workPlanRange(start,end));
 return fmtDate(start)+" – "+fmtDate(end)+" · "+uiText("共","count")+days+uiText("天");
}

const planDraftList=document.createElement("div");
planSection.append(planDraftList);

const planDraftNotice=document.createElement("p");
planDraftNotice.className="uiCaution";
planDraftList.before(planDraftNotice);
const personalPlans=document.createElement("section");
const queryLabels={month:uiText("按月查看"),day:uiText("指定日期"),range:uiText("日期范围"),start:uiText("开始日期"),end:uiText("结束日期"),invalid:uiText("请选择有效日期范围（计划查询最多367天）")};
function validatePlanQuery(start,end){const bounds=workPlanRange(start,end);if(planRangeDays(bounds)>367)throw new RangeError("Query range too long");return bounds;}
const personalPlanQuery=createDateQuery({labels:queryLabels,monthRange,validateRange:validatePlanQuery,onChange:safe(()=>refreshPersonalPlans())});
const personalPlanList=document.createElement("div");
const personalPlanMore=action(uiText("加载更多"),()=>refreshPersonalPlans(true));
personalPlanMore.hidden=true;
const personalPlanActions=createDownloadShareActions({downloadLabel:uiText("下载计划 Excel"),shareLabel:uiText("分享计划 Excel"),onDownload:()=>runPlanExport(false,false),onShare:()=>runPlanExport(false,true),safe});
personalPlans.append(personalPlanQuery.root,personalPlanActions.root,personalPlanList,personalPlanMore);
personalPlans.id="personalPlans";personalPlans.hidden=true;
planSection.after(personalPlans);
const personalWords=[uiText("报表"),uiText("我的报表"),uiText("我的计划")];
$("recordsTab").textContent=personalWords[0];
const personalSwitch=createBusinessSwitch({workLabel:personalWords[1],planLabel:personalWords[2],label:personalWords[0],onSelect:key=>{if(key==="work")$("recordsTab").click();}});
personalSwitch.root.hidden=true;
$("entry").before(personalSwitch.root);
personalSwitch.buttons.get("work").id="workRecordsSwitch";
const personalPlanTab=personalSwitch.buttons.get("plan");
personalPlanTab.id="personalPlanTab";personalPlanTab.hidden=true;
let personalPlanSeq=0,personalPlanOffset=0;
const personalPlanLoaded=new Set();
async function refreshPersonalPlans(append=false){
 const seq=++personalPlanSeq,owner=me?.id;
 const bounds=personalPlanQuery.read();if(!bounds){personalPlanList.replaceChildren();personalPlanMore.hidden=true;return;}
 const {start:from,end:to}=bounds;
 const offset=append?personalPlanOffset:0;
 personalPlanMore.hidden=true;
 if(!append)showLoading(personalPlanList,uiText("加载中…"),{preserveExisting:true});
 const versions=check(await db.rpc("my_plan_versions",{from_date:from,to_date:to,page_size:100,page_offset:offset}));
 if(seq!==personalPlanSeq||me?.id!==owner)return;
 if(!append){personalPlanLoaded.clear();personalPlanList.replaceChildren();}
 if(!offset&&!versions.length){personalPlanList.textContent=uiText("暂无正式计划");personalPlanOffset=0;return;}
 for(const v of versions){
  // Appended pages deduplicate by period: an insert shifting offsets
  // between pages must not render the same period twice.
  const key=v.period_start+"|"+v.period_end;
  if(personalPlanLoaded.has(key))continue;
  personalPlanLoaded.add(key);
  const card=createRecordCard(planRangeLabel(v.period_start,v.period_end),planItemCount(v.items.length));
  v.items.forEach((item,i)=>card.append(planRecordItem(item.content,i)));
  const modify=action(uiText("申请修改"),async()=>{
    const itemEditor=createItemListEditor({
     createField:(value="")=>{
      const field=document.createElement("textarea");field.value=value;field.maxLength=10000;
      field.setAttribute("aria-label",uiText("计划内容"));
      const row=document.createElement("div"),label=document.createElement("label");
      label.append(document.createTextNode(""),field);row.append(label);
      return {root:row,field,label};
     },
     minItems:0,safe,
     removeLabel:uiText("删除此项"),
     addLabel:uiText("新增一项"),
     renumber:entries=>entries.forEach((entry,i)=>{
      entry.data.label.firstChild.textContent=uiText("第")+(i+1);
     }),
     initial:v.items.map(item=>item.content),
    });
    const fields=()=>itemEditor.entries.map(e=>e.data.field);
    const editor=document.createElement("div");
    const original=createFoldCard(uiText("原内容"));
    for(const item of v.items){const p=document.createElement("p");p.textContent=item.content;original.append(p);}
    editor.append(original,itemEditor.root,itemEditor.addButton);
    const reason=document.createElement("textarea");reason.placeholder=uiText("修改原因（选填）");
    const initialFields=JSON.stringify(v.items.map(item=>item.content));
    const ok=await confirmDialog(uiText("申请修改计划"),uiText("修改内容经审批通过后才生效。"),{fields:[editor,reason],cancelLabel:uiText("取消"),confirmLabel:uiText("提交申请"),canClose:()=> (JSON.stringify(fields().map(f=>f.value))===initialFields&&!reason.value.trim())||askDiscard(),validate:()=>{
      if(!fields().length||fields().some(f=>!f.value.trim()))return uiText("计划内容不能为空");
      if(JSON.stringify(fields().map(f=>f.value.trim()))===initialFields)return uiText("内容没有变化");
      return true;}});
    if(!ok)return;
    const proposed=fields().map(f=>({content:f.value.trim()}));
    check(await db.rpc("request_plan_change",{starts:v.period_start,ends:v.period_end,expected_revision:v.revision,proposed,reason:reason.value.trim()||null}));
    msg(uiText("已提交修改申请"));
    await refreshPersonalPlans();await pending();
  });
  card.append(createActionRow(modify));
  copyCard(card,planCopyText(me.display_name,v.period_start,v.period_end,v.items));
  personalPlanList.append(card);
 }
 personalPlanOffset=offset+versions.length;
 personalPlanMore.hidden=versions.length<100;
}

let planDraftSeq=0;
function planItemCount(n){return uiText("共","count")+n+(n===1?uiText("项","singular"):uiText("项"));}
function planRecordItem(content,index){
 const row=node("div");row.className="recordItem";
 const body=node("div");body.className="recordJob preWrap";
 body.append(node("strong",String(index+1)+"、"),document.createTextNode(content));row.append(body);return row;
}
async function refreshPlanDrafts(){
 const seq=++planDraftSeq,owner=me?.id;
 showLoading(planDraftList,uiText("加载中…"),{preserveExisting:true});
 const [drafts,tasks]=await Promise.all([db.rpc("my_plan_drafts").then(check),db.rpc("my_plan_tasks").then(check)]);
 if(seq!==planDraftSeq||me?.id!==owner)return;
 planDraftList.replaceChildren();
 planDraftNotice.hidden=!drafts.length;
 planDraftNotice.textContent=uiText("未提交草稿")+"："+drafts.length;
 const groups=new Map();
 for(const d of drafts){
  const key=d.period_start+":"+d.period_end;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(d);
 }
 for(const group of groups.values()){
  const card=createRecordCard(planRangeLabel(group[0].period_start,group[0].period_end),planItemCount(group.length));
  for(const [i,d] of group.entries()){
   const row=planRecordItem(d.content,i);
   const editButton=action(uiText("修改"),async()=>{
    const field=document.createElement("textarea");field.value=d.content;field.required=true;field.maxLength=10000;
    field.setAttribute("aria-label",uiText("修改计划内容"));
    const range=createDateRange({startLabel:planLabels[0],endLabel:planLabels[1],
     startValue:d.period_start,endValue:d.period_end,required:true,
     formatDays:(start,end)=>start&&end&&end>start
      ? uiText("共","count")+planRangeDays(workPlanRange(start,end))+uiText("天") : ""});
    const ok=await confirmDialog(uiText("修改计划内容"),"",{fields:[range.root,range.days,field],cancelLabel:uiText("取消"),confirmLabel:uiText("保存修改"),
     canClose:()=>(field.value===d.content&&range.start.value===d.period_start&&range.end.value===d.period_end)||askDiscard(),
     validate:()=>{try{workPlanRange(range.start.value,range.end.value);}catch{return uiText("请选择有效日期范围");}
      if(!field.value.trim()){return uiText("计划内容不能为空");}return true;}});
    if(!ok)return;
    const bounds=workPlanRange(range.start.value,range.end.value);
    await withDraftConflictRefresh(
     async()=>check(await db.rpc("update_plan_draft",{draft_id:d.id,expected_token:d.change_token,item:{period_start:bounds.start,period_end:bounds.end,content:field.value.trim()}})),
     async()=>{await refreshPlanDrafts();await pending();},
     uiText("草稿已在别处更新，列表已刷新，请核对后重试。"));
    await refreshPlanDrafts();
   });
   const remove=action(uiText("删除"),async()=>{
    if(!await askConfirm(uiText("删除这条草稿？"),{cancelLabel:uiText("保留草稿"),confirmLabel:uiText("删除草稿"),variant:"danger"}))return;
    await withDraftConflictRefresh(
     async()=>check(await db.rpc("delete_plan_draft",{draft_id:d.id,expected_token:d.change_token})),
     async()=>{await refreshPlanDrafts();await pending();},
     uiText("草稿已在别处更新，列表已刷新，请核对后重试。"));
    await refreshPlanDrafts();await pending();
   });
   row.append(createActionRow(editButton,remove));card.append(row);
  }
  const first=group[0];
  const matchingTask=tasks.find(t=>t.period_start===first.period_start&&t.period_end===first.period_end);
  const late=isWorkPlanOverdue(first.period_start,first.period_end,today());
  const needsReview=late||Boolean(matchingTask);
  const reviewLabel=matchingTask?.task_type==="revision"?uiText("申请修改"):uiText("申请补交");
  if(late){
   const badge=node("strong",uiText("已逾期"));badge.className="uiWarning";
   const note=node("p",uiText("该计划已超过提交期限，不能直接提交，须申请审批，审批通过后生效。"));
   note.className="uiWarning";card.append(badge,note);
  }
  if(matchingTask)card.append(node("p",uiText(matchingTask.task_type==="revision"?"要求修改：":"要求补交：")+(matchingTask.reason||"")));
  const submit=action(needsReview?reviewLabel:uiText("提交计划"),async()=>{
    const reason=document.createElement("textarea");
    reason.placeholder=uiText("原因（选填）");
    if(needsReview){
      if(!await confirmDialog(reviewLabel,uiText("将本日期范围草稿提交审批？"),{fields:[reason],cancelLabel:uiText("取消"),confirmLabel:uiText("提交审批"),canClose:()=>!reason.value.trim()||askDiscard()}))return;
    }else if(!await askConfirm(uiText("提交本日期范围全部草稿？提交后不能直接修改。"),{confirmLabel:uiText("提交审批")}))return;
    const tokens=group.map(d=>d.change_token);
    const latestTasks=check(await db.rpc("my_plan_tasks"));
    const latestTask=latestTasks.find(t=>t.period_start===first.period_start&&t.period_end===first.period_end);
    if(late!==isWorkPlanOverdue(first.period_start,first.period_end,today())||latestTask?.id!==matchingTask?.id){
      await refreshPlanDrafts();await pending();
      msg(uiText("日期或催办状态已变化，请重新确认"));return;
    }
    if(needsReview){
     // A one-day intersection query also finds the exact range, without
     // exceeding the query window limit. Page through every intersecting
     // period until the exact one is found, so a busy day can never make
     // the lookup submit against revision 0 as if no formal plan existed.
     let exact=null;
     for(let offset=0;!exact;offset+=100){
      const page=check(await db.rpc("my_plan_versions",{from_date:first.period_start,to_date:first.period_start,page_size:100,page_offset:offset}));
      exact=page.find(v=>v.period_start===first.period_start&&v.period_end===first.period_end);
      if(page.length<100)break;
     }
     await withDraftConflictRefresh(
      async()=>check(await db.rpc("request_plan_drafts",{tokens,expected_revision:exact?.revision||0,reason:reason.value.trim()||null})),
      async()=>{await refreshPlanDrafts();await pending();},
      uiText("草稿已在别处更新，列表已刷新，请核对后重试。"));
    }else{
     await withDraftConflictRefresh(
      async()=>check(await db.rpc("submit_plan_drafts",{tokens})),
      async()=>{await refreshPlanDrafts();await pending();},
      uiText("草稿已在别处更新，列表已刷新，请核对后重试。"));
    }
    await refreshPlanDrafts();
    await refreshPersonalPlans();
    await pending();
    msg(needsReview?uiText("已提交审批"):uiText("计划已提交"));
  });
  card.append(createActionRow(submit));
  copyCard(card,planCopyText(me.display_name,first.period_start,first.period_end,group,
   uiText("计划草稿")));
  planDraftList.append(card);
 }
}

let planSaveAttempt=null;
planForm.onsubmit=safe(async()=>{
 if(planSave.disabled||!me||planTab.hidden)return;
 const range=workPlanRange(planStart.value,planEnd.value);
 const item={period_start:range.start,period_end:range.end,content:planContent.value.trim()};
 if(!item.content)return;
 if(isWorkPlanOverdue(item.period_start,item.period_end,today())
  && !await askConfirm(uiText("该计划已超期，保存后只能申请补交，审批通过后生效。确定保存吗？"),{cancelLabel:uiText("继续编辑"),confirmLabel:uiText("保存草稿")}))return;
 const payload=JSON.stringify(item);
 if(!planSaveAttempt||planSaveAttempt.payload!==payload)planSaveAttempt={payload,id:crypto.randomUUID()};
 planSave.disabled=true;
 try{
  check(await db.rpc("save_new_plan_draft",{request_id:planSaveAttempt.id,item}));
  planSaveAttempt=null;planContent.value="";
  await refreshPlanDrafts();
  await pending();
  msg(uiText("草稿已保存"));
 }finally{planSave.disabled=false;}
});
planTab.onclick=safe(async()=>{
 if(!me?.active||planTab.hidden)return;
 if(!planStart.value||!planEnd.value){const range=defaultWorkPlanRange(today());planStart.value=range.start;planEnd.value=range.end;}
 syncPlanRange();
 view("planEntry",false);
 await refreshPlanDrafts();
});
personalPlanTab.onclick=safe(async()=>{
 if(!me?.active||personalPlanTab.hidden)return;
 team=false;
 view("personalPlans",false);
 personalPlanQuery.reset(today());
 await refreshPersonalPlans();
});



function renderPlanComparison(request){
 const root=document.createElement("div");
 const before=request.original_items||[],after=request.proposed_items||[];
 const section=(title,items)=>{
  const heading=document.createElement("h4");heading.textContent=title;root.append(heading);
  if(!items.length){root.append(createEmpty(uiText("无内容")));return;}
  const list=document.createElement("ol");
  for(const item of items){const li=document.createElement("li");li.className="preWrap";li.textContent=item.content;list.append(li);}
  root.append(list);
 };
 if(before.length)section(uiText("原内容"),before);
 section(before.length?uiText("新内容"):uiText("申请内容"),after);
 return root;
}
const teamSwitch=createBusinessSwitch({workLabel:uiText("工作报表"),planLabel:uiText("工作计划","plural"),label:uiText("团队报表"),onSelect:key=>{if(key==="work")$("teamTab").click();}});
teamSwitch.root.hidden=true;
$("entry").before(teamSwitch.root);
teamSwitch.buttons.get("work").id="teamWorkSwitch";
const teamPlanTab=teamSwitch.buttons.get("plan");
teamPlanTab.id="teamPlanTab";teamPlanTab.hidden=true;
const teamPlanSection=document.createElement("section");
teamPlanSection.id="teamPlans";teamPlanSection.hidden=true;
planSection.after(teamPlanSection);
const teamPlanQuery=createDateQuery({labels:queryLabels,monthRange,validateRange:validatePlanQuery,onChange:safe(()=>refreshTeamPlans())});
const teamPlanEmployee=document.createElement("select");
teamPlanEmployee.setAttribute("aria-label",uiText("选择员工"));
const teamPlanList=document.createElement("div");
const teamPlanMore=action(uiText("加载更多"),()=>refreshTeamPlans(true));
teamPlanMore.hidden=true;
const teamPlanActions=createDownloadShareActions({downloadLabel:uiText("下载计划 Excel"),shareLabel:uiText("分享计划 Excel"),onDownload:()=>runPlanExport(true,false),onShare:()=>runPlanExport(true,true),safe});
const teamPlanExport=teamPlanActions.download,teamPlanShare=teamPlanActions.share;
teamPlanExport.hidden=teamPlanShare.hidden=true;
teamPlanSection.append(teamPlanQuery.root,teamPlanEmployee,teamPlanActions.root,teamPlanList,teamPlanMore);
let teamPlanSeq=0,teamPlanOffset=0,teamPlanNames=new Map();
async function refreshTeamPlans(append=false){
 if(!me||teamPlanTab.hidden||!teamPermission("can_view_team_reports"))return;
 teamPlanExport.hidden=teamPlanShare.hidden=!teamPermission("can_export_reports");
 const seq=++teamPlanSeq,owner=me.id;
 const bounds=teamPlanQuery.read();if(!bounds){teamPlanList.replaceChildren();teamPlanMore.hidden=true;return;}
 const {start:from,end:to}=bounds;
 const offset=append?teamPlanOffset:0;
 teamPlanMore.hidden=true;
 if(!append)showLoading(teamPlanList,uiText("加载中…"),{preserveExisting:true});
 const versions=check(await db.rpc("team_plan_versions",{from_date:from,to_date:to,employee_filter:teamPlanEmployee.value||null,page_size:100,page_offset:offset}));
 if(seq!==teamPlanSeq||me?.id!==owner)return;
 if(!offset)teamPlanList.replaceChildren();
 if(!offset&&!versions.length)teamPlanList.textContent=uiText("暂无正式计划");
 for(const v of versions){
  const card=createRecordCard(planRangeLabel(v.period_start,v.period_end),planItemCount(v.items.length));
  const person=node("small");person.className="dayPerson";
  const employee=node("strong",teamPlanNames.get(v.user_id)||uiText("员工"));employee.className="employeeName";person.append(employee);card.append(person);
  v.items.forEach((item,i)=>card.append(planRecordItem(item.content,i)));
  copyCard(card,planCopyText(teamPlanNames.get(v.user_id)||uiText("员工"),
   v.period_start,v.period_end,v.items));
  teamPlanList.append(card);
 }
 teamPlanOffset=offset+versions.length;teamPlanMore.hidden=versions.length<100;
}
teamPlanEmployee.onchange=safe(()=>refreshTeamPlans());
teamPlanTab.onclick=safe(async()=>{
 if(!me||teamPlanTab.hidden||!teamPermission("can_view_team_reports"))return;
 team=true;
 view("teamPlans",false);
 teamPlanQuery.reset(today());
 const owner=me.id,people=await loadEmployeeNames();
 if(me?.id!==owner)return;
 teamPlanNames=new Map(people.map(p=>[p.id,p.display_name]));
 const selected=teamPlanEmployee.value;
 teamPlanEmployee.replaceChildren(new Option(uiText("全部员工"),""),...people.map(p=>new Option(p.display_name,p.id)));
 if(teamPlanNames.has(selected))teamPlanEmployee.value=selected;
 await refreshTeamPlans();
});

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
function publicationEditor(kind,{initial={},candidates=[],extraRecipients=[],submitLabel=null,onSubmit=null,onDirty=null}={}){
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
  minItems:1,onDirty,safe,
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
 form.addEventListener("input",()=>onDirty?.());
 form.addEventListener("change",()=>onDirty?.());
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
  submit.style.width="100%";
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
  :me.display_name;
 const lines=[(row.publisher_name||me.display_name)+" · "+publicationKinds[kind].title()
   +(kind==="notice"&&row.title?" · "+row.title:""),
  kind==="arrangement"?planRangeLabel(row.period_start,row.period_end)
   :uiText("发布时间：")+(row.published_at?publicationTime(row.published_at):uiText("未发布")),
  uiText("发布人：")+(row.publisher_name||me.display_name),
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
async function refreshPublications(kind){
 const state=publicationState[kind],owner=me?.id;
 if(!owner||$(publicationKinds[kind].tab).hidden)return;
 const seq=++state.seq;
 showLoading(state.unreadBox,uiText("加载中…"),{preserveExisting:true});
 const canPublish=teamPermission(publicationKinds[kind].capability);
 const [mine,drafts,managed,candidates]=await Promise.all([
  db.rpc("my_publications",{kind}).then(check),
  canPublish?db.rpc("my_publication_drafts",{kind}).then(check):Promise.resolve([]),
  canPublish?db.rpc("managed_publications",{kind}).then(check):Promise.resolve([]),
  canPublish?db.rpc("publication_recipient_candidates").then(check):Promise.resolve([])
 ]);
 if(seq!==state.seq||me?.id!==owner)return;
 state.candidates=candidates;
 const names=new Map(candidates.map(c=>[c.employee_id,c.display_name]));
 // Editor (publishers only); rebuilt only when absent so typing survives.
 if(canPublish&&!state.editor){
  let attempt=null;
  state.editor=publicationEditor(kind,{candidates,submitLabel:uiText("保存草稿"),
   onDirty:()=>{state.dirty=true;},
   onSubmit:async({payload,recipients})=>{
    const body=JSON.stringify([payload,recipients]);
    if(attempt?.body!==body)attempt={body,id:crypto.randomUUID()};
    check(await db.rpc("save_publication_draft",{kind,payload,recipients,request_id:attempt.id}));
    attempt=null;
    state.editor.clearItems();state.dirty=false;
    msg(uiText("草稿已保存"));
    await refreshPublications(kind);
   }});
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
 if(!visible.length&&!canPublish)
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
  const draftActions=[
   action(uiText("修改"),async()=>{
    const editor=publicationEditor(kind,{candidates,initial:{...draft,recipients:draft.recipients},
     extraRecipients:draft.recipients.filter(id=>!names.has(id))
      .map(id=>({employee_id:id,display_name:uiText("已停用账号"),role:"employee",active:false}))});
    const initial=editor.snapshot();
    const ok=await confirmDialog(uiText("修改草稿"),"",
     {fields:[editor.root],cancelLabel:uiText("取消"),confirmLabel:uiText("保存修改"),
      validate:()=>{try{editor.read();return true;}catch(e){return translateError(e.message);}},
      canClose:()=>editor.snapshot()===initial
       ||askDiscard()});
    if(!ok)return;
    const {payload,recipients}=editor.read();
    check(await db.rpc("update_publication_draft",
     {draft_id:draft.id,expected_token:draft.change_token,payload,recipients}));
    await refreshPublications(kind);
   }),
   action(uiText("删除"),async()=>{
    if(!await askConfirm(uiText("删除这条草稿？"),{cancelLabel:uiText("保留草稿"),confirmLabel:uiText("删除草稿"),variant:"danger"}))return;
    check(await db.rpc("delete_publication_draft",{draft_id:draft.id,expected_token:draft.change_token}));
    await refreshPublications(kind);
   },"danger"),
  ];
  const publishLabel=uiText(kind==="notice"?"发布通知":"发布工作安排");
  const publish=action(publishLabel,async()=>{
    if(!draft.recipients.length){msg(uiText("请选择接收人"));return;}
    if(!await askConfirm(uiText("将「{title}」发布给 {n} 位接收人？").replace("{n}",draft.recipients.length).replace("{title}",()=>publicationSummary(kind,draft)),{cancelLabel:uiText("暂不发布"),confirmLabel:publishLabel}))return;
    check(await db.rpc("publish_publication_draft",{draft_id:draft.id,expected_token:draft.change_token}));
    msg(uiText("已发布"));
    await refreshPublications(kind);await pending();
   },"primary");
  publish.style.width="100%";
  card.append(createActionRow(draftActions),createActionRow(publish));
  copyCard(card,publicationExportText(kind,
   {...draft,publisher_name:me.display_name},
   draft.recipients.map(id=>names.get(id)||uiText("已停用账号"))));
  state.draftBox.append(card);
 }
 // Formal publications managed by any capability holder.
 state.managedBox.replaceChildren();
 if(managed.length)state.managedBox.append(node("h3",uiText("已发布")));
 for(const row of managed)state.managedBox.append(managedCard(kind,row,candidates));
}
function receivedCard(kind,row){
 const card=createRecordCard(publicationSummary(kind,row),
  row.read_at?uiText("已读"):uiText("未读"));
 if(row.is_updated)card.append(publicationUpdatedBanner(kind));
 card.append(node("small",(row.publisher_name||"")+" · "+publicationTime(row.published_at)));
 card.append(publicationItems(kind,row.items));
 const receivedActions=[];
 if(!row.read_at){
  receivedActions.push(action(uiText("已阅读"),async()=>{
   check(await db.rpc("read_publication",{publication_id:row.id,version:row.version}));
   await refreshPublications(kind);await pending();
  },"primary"));
 }else{
  const done=node("p",uiText("已阅读","done")+" · "+publicationTime(row.read_at));
  done.className="uiSuccess";card.append(done);
  const clear=action(uiText("清除这条信息"),async()=>{
   check(await db.rpc("hide_publication",{publication_id:row.id,version:row.version}));
   await refreshPublications(kind);
  });
  styleClearAction(clear);receivedActions.clear=clear;
 }
 card.append(createActionRow(receivedActions,publicationDownloadShare(kind,row)));
 if(receivedActions.clear)card.append(receivedActions.clear);
 copyCard(card,publicationExportText(kind,row));
 return card;
}
function managedCard(kind,row,candidates){
 const card=createRecordCard(publicationSummary(kind,row),
  (row.status==="revoked"?uiText("已撤销")+" · ":"")
  +uiText("第","version")+row.version+uiText("版"));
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
 card.append(details);
 const managedActions=[];
 if(row.status==="published"){
  managedActions.push(
   action(uiText("修改"),async()=>{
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
    if(!ok)return;
    const {payload,recipients:chosen}=editor.read();
    check(await db.rpc("update_publication",
     {publication_id:row.id,expected_token:row.change_token,payload,recipients:chosen}));
    msg(uiText("已保存"));
    await refreshPublications(kind);await pending();
   }),
   action(uiText("撤销"),async()=>{
    if(!await askConfirm(uiText("撤销后接收端将不再显示，历史保留。确认撤销？"),{cancelLabel:uiText("保留"),confirmLabel:uiText("撤销"),variant:"danger"}))return;
    check(await db.rpc("revoke_publication",{publication_id:row.id,expected_token:row.change_token}));
    msg(uiText("已撤销"));
    await refreshPublications(kind);await pending();
   },"danger"));
 }
 const revoke=managedActions.pop();
 card.append(createActionRow(managedActions,publicationDownloadShare(kind,row),
  action(uiText("历史"),async()=>{
   const history=check(await db.rpc("publication_history",{publication_id:row.id}));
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
  }),revoke));
 copyCard(card,publicationExportText(kind,row));
 return card;
}
for(const kind of Object.keys(publicationKinds)){
 const config=publicationKinds[kind];
 const section=node("section");section.id=config.section;section.hidden=true;
 const state=publicationState[kind]={seq:0,dirty:false,editor:null,candidates:[],
  unreadBox:node("div"),editorBox:node("div"),draftBox:node("div"),
  managedBox:node("div"),readBox:node("div")};
 section.append(state.unreadBox,state.editorBox,
  state.draftBox,state.managedBox,state.readBox);
 $("preferences").before(section);
 $(config.tab).onclick=safe(async()=>{
  if(!me?.active||$(config.tab).hidden)return;
  view(config.section,false);
  await refreshPublications(kind);
 });
}
function publicationDirty(){
 return Object.values(publicationState).some(s=>s.editor?.isDirty());
}
async function openPublication(kind,id,version){
 const config=publicationKinds[kind];
 if(!me?.active||$(config.tab).hidden)return;
 const owner=me.id;
 const rows=check(await db.rpc("my_publications",{kind}));
 if(me?.id!==owner)return;
 const row=rows.find(r=>r.id===id);
 view(config.section,false);
 await refreshPublications(kind);
 if(!row||row.read_at)return;
 const body=node("div");
 if(row.is_updated)body.append(publicationUpdatedBanner(kind));
 body.append(node("small",(row.publisher_name||"")+" · "+publicationTime(row.published_at)),
  publicationItems(kind,row.items));
 showAcknowledgmentDialog({title:publicationSummary(kind,row),body,owner,
  onRead:async()=>{
   check(await db.rpc("read_publication",{publication_id:row.id,version:row.version}));
   await refreshPublications(kind);
  }});
}

function applyPersonalNavigation() {
  const manager = hasManagementRole();
  $("entryTab").hidden = manager && prefs.show_personal_functions !== true;
  $("recordsTab").hidden = manager && prefs.show_personal_functions !== true;
  teamPlanTab.hidden = !teamPermission("can_view_team_reports");
  if (["entryTab","recordsTab","teamTab","adminTab"].every(id => $(id).hidden)) $("recordsTab").hidden = false;
  planTab.hidden = $("entryTab").hidden || !me?.active;
  $("arrangementsTab").hidden = !me?.active;
  $("noticesTab").hidden = !me?.active;
  personalPlanTab.hidden = $("recordsTab").hidden || !me?.active;
}
function personalSettingsSnapshot() {
  return JSON.stringify([
    $("defaultShift").value,
    hasManagementRole() && $("showPersonalFunctions").checked,
    $("wordMode").value,
    $("wordMode").value === "custom" ? $("customWords").value : null
  ]);
}
let savedPersonalSettings = null;
$("preferencesTab").onclick = () => {
  for (const section of $("preferences").querySelectorAll("details")) section.open=false;
  $("navigationPreferences").hidden = !(hasManagementRole());
  $("showPersonalFunctions").checked = prefs.show_personal_functions === true;
  $("defaultShift").value = prefs.default_shift;
  $("wordMode").value = prefs.quick_words === null ? "default" : "custom";
  $("customWords").value = (prefs.quick_words ?? settings.quick_words).join(
    "\n",
  );
  wordMode();
  savedPersonalSettings = personalSettingsSnapshot();
  view("preferences");
};
$("copyWords").onclick = () => {
  $("wordMode").value = "custom";
  $("customWords").value = settings.quick_words.join("\n");
  wordMode();
};
$("prefForm").onsubmit = safe(async (e) => {
  e.preventDefault();
  try {
    const submittedSettings = personalSettingsSnapshot();
    prefs = check(
      await db
        .from("user_preferences")
        .upsert({
          user_id: me.id,
          ...(hasManagementRole() ? {
            show_personal_functions: $("showPersonalFunctions").checked,
          } : {}),
          default_shift: $("defaultShift").value,
          quick_words:
            $("wordMode").value === "default" ? null : words("customWords", 60),
        })
        .select()
        .single(),
    );
    renderOptions();
    applyPersonalNavigation();
    savedPersonalSettings = submittedSettings;
    msg(uiText("个人设置已保存"));
  } catch (e) {
    msg(translateError(e.message));
  }
});
$("systemForm").onsubmit = safe(async (e) => {
  e.preventDefault();
  try {
    settings = check(
      await db.rpc("set_factory_deadline",{days:Number($("deadline").value)||null}).single(),
    );
    renderOptions();
    syncEntryDate();
    msg(uiText("系统设置已保存"));
  } catch (e) {
    msg(translateError(e.message));
  }
});
// Administrator system configuration: time zone, page size, default
// language and the trilingual system/unit/table titles. The fixed OpenAA
// brand is not editable here.
const configFields=[["cfgTimezone","factory_timezone"],["cfgPageDays","report_page_days"],
 ["cfgDefaultLanguage","default_language"],["cfgSystemNameZh","system_name_zh"],
 ["cfgSystemNameEn","system_name_en"],["cfgSystemNameEs","system_name_es"],
 ["cfgUnitNameZh","unit_name_zh"],["cfgUnitNameEn","unit_name_en"],["cfgUnitNameEs","unit_name_es"],
 ["cfgPrintTitleZh","print_title_zh"],["cfgPrintTitleEn","print_title_en"],["cfgPrintTitleEs","print_title_es"],
 ["cfgPlanPrintTitleZh","plan_print_title_zh"],["cfgPlanPrintTitleEn","plan_print_title_en"],
 ["cfgPlanPrintTitleEs","plan_print_title_es"]];
function syncSystemConfigForm() {
  if(!settings)return;
  const zone=$("cfgTimezone");
  if(!zone.options.length){
    const zones=Intl.supportedValuesOf?.("timeZone")||["America/New_York"];
    zone.replaceChildren(...zones.map(name=>new Option(name,name)));
  }
  if(![...zone.options].some(o=>o.value===settings.factory_timezone))
    zone.add(new Option(settings.factory_timezone,settings.factory_timezone));
  for(const [id,key] of configFields) $(id).value=String(settings[key]??"");
}
function systemConfigValues() {
  const values={};
  for(const [id,key] of configFields)
    values[key]=key==="report_page_days"?Number($(id).value):$(id).value.trim();
  return values;
}
function systemConfigDirty() {
  if(!settings||$("systemConfigForm").hidden)return false;
  const values=systemConfigValues();
  return configFields.some(([,key])=>values[key]!==settings[key]);
}
$("systemConfigForm").onsubmit=safe(async(e)=>{
  e.preventDefault();
  try {
    const values=systemConfigValues();
    // Changing the factory time zone re-bases every civil-date rule.
    if(values.factory_timezone!==settings.factory_timezone
      && !await askConfirm(uiText("修改时区将改变全厂日期、提交期限、计划截止和催办日期的计算，确定继续吗？"),{cancelLabel:uiText("继续编辑"),confirmLabel:uiText("修改时区"),variant:"danger"}))return;
    settings=check(await db.rpc("save_system_configuration",{config:values}).single());
    applyDisplayConfig(settings,language);
    syncSystemConfigForm();
    syncEntryDate();
    msg(uiText("系统设置已保存"));
  } catch (error) {
    msg(translateError(error.message));
  }
});
function translateError(m) {
  const t = String(m || "");
  if (t === "已有待审批申请" || /pending_employee_date|plan_requests_one_pending/.test(t))
    return uiText("已有待审批申请，请在“我的申请”查看，不要重复提交。");
  if (t === "草稿已变动，请刷新后重试")
    return uiText("草稿已在别处更新，列表已刷新，请核对后重新提交。");
  if (t === "日期已超出提交期限")
    return uiText("该日期已超过提交期限，列表已刷新，请改用申请补交。");
  const localized = errorText(t);
  if (localized !== null) return localized;
  if (/Invalid login credentials/i.test(t))
    return uiText("账号或密码错误，请检查后重试。");
  if (/permission denied|Forbidden|row.level security/i.test(t))
    return uiText("操作权限不足，请联系管理员。");
  if (/already registered|already exists|duplicate key/i.test(t))
    return uiText("该账号或记录已存在，请勿重复创建。");
  if (/password/i.test(t) && /short|least|weak/i.test(t))
    return uiText("密码不符合要求，请使用至少6位字符。");
  if (/invalid.*email/i.test(t)) return uiText("邮箱格式不正确。");
  if (/fetch|network|timeout/i.test(t)) return uiText("网络连接失败，请稍后重试。");
  return language==="zh-CN" && /[\u4e00-\u9fff]/.test(t) ? t : uiText("操作失败，请稍后重试或联系管理员。");
}
function check(r) {
  if (r.error) throw Error(r.error.message);
  return r.data;
}
function safe(fn) {
  return async (e) => {
    if (typeof e?.preventDefault === "function") e.preventDefault();
    const button=e?.submitter||e?.currentTarget;
    const busyButton=button?.tagName==="BUTTON"?button:null;
    if(busyButton?.getAttribute("aria-busy")==="true")return;
    busyButton?.setAttribute("aria-busy","true");
    try {
      await fn(e);
    } catch (err) {
      clearLoading(document, uiText("加载失败，请重试"));
      msg(translateError(err.message));
    } finally { busyButton?.removeAttribute("aria-busy"); }
  };
}
function hasUnsavedSettings() {
  if(!me) return false;
  if(!$("admin").hidden) {
    if(String(settings.submission_deadline_days ?? "")!==$("deadline").value) return true;
    if(systemConfigDirty()) return true;
    if([...$("admin").querySelectorAll("details[data-employee-editor][open]")].some(d=>d.hasUnsavedChanges?.())) return true;
  }
  if(!$("preferences").hidden) {
    if(ownerEmailBusy || (ownerEmailPanel.open && ownerEmailFields.some(f=>f.value))) return true;
    return savedPersonalSettings !== null && personalSettingsSnapshot() !== savedPersonalSettings;
  }
  return false;
}
// Intercept only navigation controls, before their existing handlers run.
let settingsNavigationPending=false;
let settingsNavigationReplay=false;
document.addEventListener("click",async event=>{
  const target=event.target.closest("#entryTab,#recordsTab,#planTab,#personalPlanTab,#workEntrySwitch,#workRecordsSwitch,#teamTab,#teamWorkSwitch,#teamPlanTab,#arrangementsTab,#noticesTab,#adminTab,#preferencesTab,#logout");
  if(!target || settingsNavigationReplay) return;
  if(ownerEmailBusy){event.preventDefault();event.stopImmediatePropagation();return;}
  const dirtyPlan=!planSection.hidden&&target!==planTab&&Boolean(planContent.value.trim());
  const dirtyPublication=publicationDirty()
    &&!Object.values(publicationKinds).some(c=>target.id===c.tab&&!$(c.section).hidden);
  if(!hasUnsavedSettings()&&!dirtyPlan&&!dirtyPublication&&!planSave.disabled)return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if(settingsNavigationPending) return;
  settingsNavigationPending=true;
  try {
    if(planSave.disabled)return;
    if(dirtyPublication){
      if(!await askDiscard(uiText("有未保存的内容，确定放弃吗？")))return;
      for(const state of Object.values(publicationState)){state.dirty=false;state.editor?.clearItems();}
      if(!hasUnsavedSettings()&&!dirtyPlan){settingsNavigationReplay=true;try{target.click();}finally{settingsNavigationReplay=false;}return;}
    }
    if(dirtyPlan){
      if(!await askDiscard(uiText("有未保存的计划，确定放弃吗？")))return;
      planContent.value="";planSaveAttempt=null;
      if(!hasUnsavedSettings()){settingsNavigationReplay=true;try{target.click();}finally{settingsNavigationReplay=false;}return;}
    }
    if([...$("admin").querySelectorAll("details[data-employee-editor][open]")].some(d=>d.isSaving?.())) return;
    if(!await askDiscard(uiText("有未保存的设置，确定放弃修改吗？"))) return;
    for(const d of $("admin").querySelectorAll("details[data-employee-editor][open]")) d.open=false;
    $("deadline").value=settings.submission_deadline_days ?? "";
    syncSystemConfigForm();
    $("defaultShift").value=prefs.default_shift;
    $("showPersonalFunctions").checked=prefs.show_personal_functions===true;
    $("wordMode").value=prefs.quick_words===null?"default":"custom";
    $("customWords").value=(prefs.quick_words ?? settings.quick_words).join("\n");
    wordMode();
    clearOwnerEmailForm();ownerEmailPanel.open=false;
    settingsNavigationReplay=true;
    try { target.click(); } finally { settingsNavigationReplay=false; }
  } catch(error) { msg(translateError(error.message)); }
  finally { settingsNavigationPending=false; }
},true);
window.addEventListener("beforeunload",event=>{
  if(languageReload || (!hasUnsavedSettings()&&!planContent.value.trim()&&!planSave.disabled&&!publicationDirty())) return;
  event.preventDefault();
  event.returnValue="";
});
const mainNav=createSegmentedNav(
  [["entry","entryTab"],["records","recordsTab"],["team","teamTab"],["arrangements","arrangementsTab"],["notices","noticesTab"],["admin","adminTab"]]
   .map(([key,id])=>({key,button:$(id)})),
  {root:document.querySelector("nav"),className:"",level:"primary"});
function view(id, refresh = true) {
  for (const k of ["entry", "records", "planEntry", "personalPlans", "teamPlans", "arrangements", "notices", "admin", "preferences"])
    $(k).hidden = k !== id;
  entrySwitch.root.hidden = !["entry","planEntry"].includes(id) || planTab.hidden;
  entrySwitch.select(id==="planEntry"?"plan":"work");
  personalSwitch.root.hidden = !(id==="personalPlans" || (id==="records"&&!team)) || personalPlanTab.hidden;
  personalSwitch.select(id==="personalPlans"?"plan":"work");
  teamSwitch.root.hidden = !(id==="teamPlans" || (id==="records"&&team)) || teamPlanTab.hidden;
  teamSwitch.select(id==="teamPlans"?"plan":"work");
  $("recordActionGroup").hidden = !(id==="admin" || (id==="records"&&!team));
  const active=id==="planEntry"?"entry":id==="personalPlans"?"records":id==="teamPlans"||id==="records"&&team?"team":id;
  mainNav.select(active);
  if (id === "entry" && refresh) refreshDaily();
}
function syncEntryDate(preferred = $("date").value) {
  const current = $("date");
  const end = today();
  const limit = settings.submission_deadline_days;
  const locked = Boolean(edit && preferred && overdue(preferred));
  const tag = limit === null && !locked ? "INPUT" : "SELECT";
  let field = current;
  if (current.tagName !== tag) {
    field = document.createElement(tag.toLowerCase());
    field.id = "date";
    field.required = true;
    current.replaceWith(field);
  }
  field.setAttribute("aria-label", uiText("日期"));
  if (tag === "INPUT") {
    field.type = "date";
    field.max = end;
    field.value = preferred && preferred <= end ? preferred : end;
  } else {
    const dates = locked ? [preferred] : Array.from({ length: limit }, (_, i) =>
      addDays(end, -i)
    );
    field.replaceChildren(...dates.map(date => {
      const [y, m, d] = date.split("-");
      return new Option(language==="zh-CN" ? y+"年"+Number(m)+"月"+Number(d)+"日" : date, date);
    }));
    field.value = dates.includes(preferred) ? preferred : end;
  }
  field.disabled = locked;
  const hint = $("dateLockHint");
  if (hint) {
    hint.hidden = !locked;
    hint.textContent = locked ? uiText("该草稿已逾期，日期不能修改；保存内容后请申请补交。") : "";
  }
}
function updateHoursHint(hours = $("hours"), hint = $("hoursHint")) {
  if (!(hours instanceof HTMLInputElement)) hours = $("hours");
  const minutes = Math.round(hours.valueAsNumber * 60);
  const whole = Math.floor(minutes / 60), rest = minutes % 60;
  hint.textContent = hours.value && hours.validity.valid
    ? (Number.isInteger(hours.valueAsNumber * 60) ? "" : uiText("约")) +
      (whole ? whole + uiText("小时") : "") + (rest ? rest + uiText("分钟") : "")
    : "";
}
$("hours").addEventListener("input",updateHoursHint);

function reset() {
  edit = null;
  $("workForm").reset();
  updateHoursHint();
  syncEntryDate(today());
  $("shift").value = prefs.default_shift;
  shiftStyle();
  $("cancelEdit").hidden = true;
}
let initPromise=null,initUser=null;
// Single-flight: a timed-out (zombie) init and a retry share one run for
// the same account; a different account waits for the old run to settle
// instead of racing it and overwriting identity.
function initOnce(userId) {
  if (initPromise) {
    if (!userId || initUser === userId) return initPromise;
    return initPromise.catch(()=>{}).then(()=>initOnce(userId));
  }
  initUser = userId || null;
  initPromise = init(userId).finally(()=>{ initPromise=null; initUser=null; });
  return initPromise;
}
async function init(expectedUserId) {
  const u = check(await db.auth.getUser()).user;
  if (!u) return;
  if (expectedUserId && u.id !== expectedUserId)
    throw Error(uiText("登录账号已变化"));
  me = check(
    await db.from("profiles").select("*").eq("id", u.id).maybeSingle(),
  );
  if (!me?.active) {
    sessionChangePrompted = true;
    await db.auth.signOut();
    throw Error(uiText("账号尚未授权或已停用，请联系管理员"));
  }
  // Identity is verified above; keep all authorization reads fresh.
  const [generationResult,ownerResult,capabilityResult]=await Promise.all([
    db.rpc("report_generation"),db.rpc("is_system_owner"),db.rpc("my_report_capabilities"),loadSettings()
  ]);
  generation=check(generationResult);
  const owner=systemOwner=check(ownerResult);
  reportCapabilities=check(capabilityResult);
  $("manageReset").hidden = !owner;
  $("backupPanel").hidden = !owner;
  if(!owner)$("backupPanel").open=false;
  $("ownerEmailPanel").hidden = !owner;
  $("personalIdentity").replaceChildren(node("p",uiText("姓名")+"："+me.display_name),node("p",uiText("账号角色")+"："+uiText(accountRole(me,owner))));
  if(!owner) $("personalIdentity").append(node("p",uiText("登录账号：")+(u.app_metadata?.acf_account || u.email || "")));
  if(owner) $("personalIdentity").append(node("p",uiText("登录邮箱")+"："+(u.email||"")),node("p",uiText("账号权限")+"："+uiText("全部权限（固定）")));
  const chosen=sessionStorage.getItem("acf.loginLanguage");
  if (chosen || (!prefs.interface_language && localStorage.getItem("acf.interfaceLanguage"))) {
    check(await db.rpc("set_interface_language",{selected:language}));
    sessionStorage.removeItem("acf.loginLanguage");
  } else if (prefs.interface_language!==language) {
    rememberLanguage(prefs.interface_language);
    location.reload();
    return;
  }
  $("who").textContent = me.display_name;
  const identityRole = $("personalIdentity").children[1];
  identityRole.textContent = uiText("账号角色")+"："+uiText(accountRole(me,owner));
  $("teamTab").hidden = !hasAnyCapability(me,reportCapabilities,teamPermissions);
  $("adminTab").hidden = !(me.is_admin || hasAnyCapability(me,reportCapabilities,[...administrationPermissions,...managementPermissions]));
  applyPersonalNavigation();
  reset();
  const previous=sessionStorage.getItem("acf.languageReturnTab");
  sessionStorage.removeItem("acf.languageReturnTab");
  // Establish the authorized default view before revealing the shell.
  let initialPage;
  if(!$("entryTab").hidden){view("entry",false);initialPage=()=>refreshDaily();}
  else if(!$("recordsTab").hidden){team=false;view("records",false);initialPage=()=>openRecords(false);}
  else if(!$("teamTab").hidden){team=true;view("records",false);initialPage=()=>openRecords(true);}
  else{view("admin",false);initialPage=()=>loadAdmin();}
  $("login").hidden=true;
  $("app").hidden=false;
  $("startupStatus").hidden=true;
  // A restored language navigation replaces the default fetch when possible.
  const allowedReturn=["entryTab","recordsTab","planTab","personalPlanTab","teamTab","teamPlanTab","arrangementsTab","noticesTab","adminTab","preferencesTab"];
  const backgroundError=error=>msg(translateError(error.message));
  if(allowedReturn.includes(previous)&&!$(previous).hidden)$(previous).click();
  else void initialPage().catch(backgroundError);
  void pending().catch(backgroundError);
}
attachPasswordToggle($("password"),$("togglePassword"),
  {showLabel:uiText("显示密码"),hideLabel:uiText("隐藏密码"),slash:$("eyeSlash")});
let loginAttempt = 0, loginBusy = false;
function clearLoginHelp() {
  loginAttempt++;
  $("ownerRecovery").hidden = true;
  msg("");
}
$("loginForm").addEventListener("input", clearLoginHelp);
$("loginForm").onsubmit = safe(async () => {
  if(loginBusy) return;
  loginBusy=true;
  const button=$("loginForm").querySelector("button[type=submit],button:not([type])");
  if(button) button.disabled=true;
  const loginFields=[$("email"),$("password")];
  loginFields.forEach(field=>field.readOnly=true);
  try {
  clearLoginHelp();
  msg(uiText("正在登录…"), true);
  const attempt = loginAttempt;
  const account = $("email").value.trim();
  const password = $("password").value;
  let session;
  try {
    session = await invokeAccountFunction("acf-login", {account, password});
  } catch (error) {
    if (attempt !== loginAttempt) return;
    if (error.message !== "账号或密码错误") throw error;
    $("ownerRecovery").hidden = !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(account);
    msg(uiText("账号或密码不正确，请重新输入。忘记密码请联系直属领导或管理员重置。"));
    return;
  }
  if (attempt !== loginAttempt) return;
  check(await db.auth.setSession(session));
  $("password").value = "";
  hasTypedInput = false;
  await initOnce(session?.user?.id);
  msg(uiText("登录成功"));
  } finally {loginBusy=false;loginFields.forEach(field=>field.readOnly=false);if(button) button.disabled=false;}
});
$("logout").onclick = safe(async () => {
  sessionChangePrompted = true;
  check(await db.auth.signOut());
  location.reload();
});
$("entryTab").onclick = safe(async () => {
  if(!$("entry").hidden)return;
  settings = check(await db.from("system_settings").select("*").eq("id", 1).single());
  reset();
  view("entry");
});
$("cancelEdit").onclick = () => {
  reset();
  refreshDaily();
};
function editRecord(r) {
  reset();
  edit = r.change_token;
  for (const k of ["shift", "area", "line", "job", "hours", "status", "note"]) {
    if (
      ["area", "line"].includes(k) &&
      ![...$(k).options].some((o) => o.value === r[k])
    ) {
      const o = new Option(r[k], r[k]);
      $(k).add(o);
    }
    $(k).value = r[k];
  }
  updateHoursHint();
  syncEntryDate(r.work_date);
  shiftStyle();
  $("cancelEdit").hidden = false;
  view("entry");
}
const fmtDate = usDate;
let filterMode = "month",
  loadSeq = 0;
const workReportQuery=createDateQuery({labels:{...queryLabels,invalid:uiText("请选择有效日期范围")},monthRange,validateRange:workPlanRange,onChange:safe(()=>range(workReportQuery.mode)),existing:{root:$("monthMode").parentElement,monthButton:$("monthMode"),dayButton:$("dateMode"),month:$("monthPick"),day:$("dayPick"),monthField:$("monthField")}});
async function range(mode, employeeNames=null) {
  filterMode=mode;
  workReportQuery.select(mode);
  const bounds=workReportQuery.read();
  if(!bounds){++loadSeq;rows=[];teamPage=null;syncReportMore();$("items").replaceChildren();$("total").textContent="";reportActions.setDisabled(true);$("from").value=$("to").value="";return;}
  if(mode==="month"){
    const [y,m]=workReportQuery.month.value.split("-").map(Number);
    $("monthDisplay").textContent=new Intl.DateTimeFormat(language,{month:"long",year:"numeric"}).format(new Date(y,m-1,1));
  }
  $("from").value=bounds.start;$("to").value=bounds.end;
  await load(employeeNames);
}
let reportCapabilities = [];
function teamPermission(permission) {
  return hasCapability(me, reportCapabilities, permission);
}
async function openRecords(isTeam) {
  // Switching personal/team is navigation, not a refresh: drop the other
  // context's list so its cards never sit under the new heading. Reopening
  // the same context keeps the list and refreshes silently via load().
  if (team !== isTeam) { $("items").replaceChildren(); $("total").textContent = ""; }
  team = isTeam;
  $("managementPanel").hidden = true;
  $("managementPanel").replaceChildren();
  $("recordList").hidden = false;
  $("workflowPanel").replaceChildren();
  setRecordAction("");
  const approvalRefreshTask=showRecordActions().catch(error=>msg(translateError(error.message)));
  if (team && !teamPermission("can_view_team_reports")) {
    rows = [];
    $("items").replaceChildren();
    if (teamPermission("can_approve_reports")) { view("admin"); setRecordAction("approval"); showApprovalPanel(); return applications(true); }
    if (teamPermission("can_manage_reports")) return openManagement("open");
    if (teamPermission("can_restore_reports")) return openManagement("recycle");
    if (teamPermission("can_read_logs")) return openManagement("logs");
    if (teamPermission("can_purge_reports")) return openManagement("purgePanel");
    if (teamPermission("can_assign_tasks")) { view("admin"); setRecordAction("sent"); return sentTasks(); }
    if (teamPermission("can_export_reports")) {
      // Legacy export-only grant: the team tab is reachable, but export
      // itself also requires team view, which the merged group now grants
      // together. Say so instead of bouncing to personal records.
      rows = [];
      $("teamExports").hidden = false;
      reportActions.setDisabled(true);
      $("total").textContent = "";
      $("items").replaceChildren(createEmpty(uiText("仅有团队导出授权还不能导出报表，请联系管理员补齐「团队查看及导出」授权。")));
      workReportQuery.reset(today());
      view("records");
      return;
    }
    return openRecords(false);
  }
  let employeeFilter = $("teamEmployeeFilter");
  if (!employeeFilter) {
    employeeFilter = createSelect(uiText("员工筛选"),[],{ariaOnly:true});
    employeeFilter.id = "teamEmployeeFilter";
    $("recordList").querySelector(".recordFilters").after(employeeFilter);
    employeeFilter.onchange = safe(load);
  }
  employeeFilter.hidden = !team;
  // Reset the filter immediately and share one fresh employee lookup with the report query.
  employeeFilter.replaceChildren(new Option(uiText("全部员工"),""));
  $("teamExports").hidden = team && !teamPermission("can_export_reports");
  workReportQuery.reset(today());
  view("records");
  const peoplePromise=isTeam?loadEmployeeNames():null;
  await range("month",peoplePromise);
  await approvalRefreshTask;
}
// Team (all employees) reports page on the server by recorded dates.
// Personal, single-employee and single-day queries stay complete and never
// use this path; export always reads the whole range separately.
let teamPage=null;
function renderTeamSummary(summary) {
  const total=uiText("共记录")+summary.days+uiText("天，")+uiText("共")+summary.items
    +uiText("项，共")+fmtHours(summary.hours)+uiText("小时");
  const box=$("total");
  box.replaceChildren();
  box.append(node("div",uiText("完成 ")+summary.completed+uiText("项，未完成 ")
    +(summary.items-summary.completed)+uiText("项")));
  for (const employee of [...summary.employees].sort((a,b)=>compareEmployees(
      names[a.user_id]||a.user_id,a.user_id,names[b.user_id]||b.user_id,b.user_id,language)))
    box.append(node("div",(names[employee.user_id]||employee.user_id)+uiText("：共")
      +employee.items+uiText("项，共")+fmtHours(employee.hours)+uiText("小时")));
  const details=createFoldCard(total);
  details.append(...box.children);
  box.replaceChildren(details);
}
function syncReportMore() {
  const button=$("reportMore");
  button.hidden=!teamPage?.hasMore;
  button.disabled=false;
  button.textContent=uiText("查看更多");
}
async function loadTeamPage(seq,from,to,employeeNames) {
  const owner=me.id;
  const current=()=>seq===loadSeq&&me?.id===owner&&team&&!$("records").hidden&&!$("recordList").hidden;
  reportActions.setDisabled(true);
  showLoading($("items"),uiText("加载中…"),{preserveExisting:true});
  rows=[];teamPage=null;syncReportMore();
  const [people,page]=await Promise.all([
    employeeNames&&typeof employeeNames.then==="function"?employeeNames:loadEmployeeNames(),
    db.rpc("team_work_reports_page",{from_date:from,to_date:to,before_date:null}).then(check)
  ]);
  if(!current())return;
  const filter=$("teamEmployeeFilter");
  filter.replaceChildren(new Option(uiText("全部员工"),""),...people.map(p=>new Option(p.display_name,p.id)));
  filter.value="";
  names=Object.fromEntries(people.map(p=>[p.id,p.display_name]));
  rows=page.reports.flatMap(expandReport);
  teamPage={from,to,nextBefore:page.next_before,hasMore:page.has_more,loading:false};
  await renderDays($("items"),rows,true,current);
  if(!current())return;
  reportActions.setDisabled(!page.summary.items);
  renderTeamSummary(page.summary);
  syncReportMore();
}
async function loadMoreTeamPage() {
  if(!teamPage?.hasMore||teamPage.loading||!team)return;
  const state=teamPage,owner=me.id,seq=loadSeq;
  state.loading=true;
  const button=$("reportMore");
  button.disabled=true;button.textContent=uiText("加载中…");
  try {
    const page=check(await db.rpc("team_work_reports_page",
      {from_date:state.from,to_date:state.to,before_date:state.nextBefore}));
    if(teamPage!==state||seq!==loadSeq||me?.id!==owner||!team)return;
    const more=page.reports.flatMap(expandReport);
    rows=rows.concat(more);
    state.nextBefore=page.next_before;state.hasMore=page.has_more;
    // Append only: existing cards and the scroll position stay untouched.
    await renderDays($("items"),more,true,()=>teamPage===state&&seq===loadSeq,true);
  } finally {
    state.loading=false;
    if(teamPage===state)syncReportMore();
  }
}
$("reportMore").onclick=safe(loadMoreTeamPage);
async function load(employeeNames=null) {
  if (team && !teamPermission("can_view_team_reports")) return;
  const seq = ++loadSeq,
    from = $("from").value,
    to = $("to").value,
    isTeam = team;
  teamPage=null;syncReportMore();
  if (isTeam && !$("teamEmployeeFilter")?.value && from && to && from!==to) {
    try { await loadTeamPage(seq,from,to,employeeNames); }
    catch (error) {
      if(seq!==loadSeq||$("records").hidden||$("recordList").hidden||!team)return;
      rows=[];teamPage=null;syncReportMore();
      $("total").textContent="";
      $("items").textContent=translateError(error.message);
      throw error;
    }
    return;
  }
  let q = db
    .from("work_reports")
    .select("*")
    .gte("work_date", from)
    .lte("work_date", to)
    .order("work_date", { ascending: false })
    .order("user_id");
  if (!isTeam) q = q.eq("user_id", me.id);
  else if ($("teamEmployeeFilter")?.value) q = q.eq("user_id", $("teamEmployeeFilter").value);
  reportActions.setDisabled(true);
  showLoading($("items"),uiText("加载中…"),{preserveExisting:true});
  rows = [];
  try {
  const owner=me.id;
  const current=()=>seq===loadSeq&&me?.id===owner&&team===isTeam&&!$("records").hidden&&!$("recordList").hidden;
  const readRows=async()=>{
    const list=[];
    for(let i=0;current();i+=500){
      const page=check(await q.range(i,i+499));
      list.push(...page);
      if(page.length<500)break;
    }
    return list;
  };
  const [people,list]=await Promise.all([
    isTeam?(employeeNames&&typeof employeeNames.then==="function"?employeeNames:loadEmployeeNames()):Promise.resolve([{id:owner,display_name:me.display_name}]),
    readRows()
  ]);
  if(!current())return;
  if(isTeam){
    const filter=$("teamEmployeeFilter");
    const selected=filter.value;
    filter.replaceChildren(new Option(uiText("全部员工"),""),...people.map(p=>new Option(p.display_name,p.id)));
    if(selected&&!people.some(p=>p.id===selected)){
      // The filtered employee may have been removed; re-query the now unfiltered range.
      await load(Promise.resolve(people));return;
    }
    filter.value=selected;
  }
  names=Object.fromEntries(people.map(p=>[p.id,p.display_name]));
  rows = list.sort((a,b)=>b.work_date.localeCompare(a.work_date)||Date.parse(a.effective_submitted_at ?? a.submitted_at)-Date.parse(b.effective_submitted_at ?? b.submitted_at)||a.user_id.localeCompare(b.user_id)).flatMap(expandReport);
  await renderDays($("items"), rows, isTeam, current);
  if(!current())return;
  reportActions.setDisabled(!rows.length);
  $("total").textContent =
    uiText("共") + rows.length + uiText("项，共") + sumHours(rows) + uiText("小时");
  if (isTeam) {
    $("total").textContent = uiText("共记录")+new Set(rows.map(r=>r.work_date)).size+uiText("天，")+ $("total").textContent;
    const summary = $("total").textContent;
    const completed = rows.filter(r => r.status === "完成").length;
    $("total").append(node("div", uiText("完成 ") + completed + uiText("项，未完成 ") + (rows.length - completed) + uiText("项")));
    const grouped = new Map();
    for (const row of rows) {
      if (!grouped.has(row.user_id)) grouped.set(row.user_id, []);
      grouped.get(row.user_id).push(row);
    }
    for (const [id, items] of [...grouped].sort(([a], [b]) => compareEmployees(names[a] || a, a, names[b] || b, b, language)))
      $("total").append(node("div", (names[id] || id) + uiText("：共") + items.length + uiText("项，共") + sumHours(items) + uiText("小时")));
    const details=createFoldCard(summary);
    details.append(...$("total").children);
    $("total").replaceChildren(details);
  }
  } catch (error) {
    if(seq!==loadSeq||$("records").hidden||$("recordList").hidden||team!==isTeam)return;
    rows=[];
    $("total").textContent="";
    $("items").textContent=translateError(error.message);
    throw error;
  }
}
function reportText(list, name) {
  const shifts = [...new Set(list.map((r) => r.shift).filter(Boolean))],
    mixed = shifts.length > 1;
  return [
    [name, shifts.join("、")].filter(Boolean).join("，"),
    fmtDate(list[0].work_date) +
      "，共" +
      list.length +
      "项，共" +
      sumHours(list) +
      "小时",
    ...list.flatMap((r, i) => [
      i +
        1 +
        "、" +
        [
          r.status,
          fmtHours(r.hours) + "小时",
          mixed ? r.shift : "",
          r.area,
          r.line,
        ]
          .filter(Boolean)
          .join("，"),
      r.job,
      ...(r.note ? ["备注：" + r.note] : []),
    ]),
  ].join("\n");
}
function renderDays(target, list, showTeam = false, current = null, append = false) {
  // Build replacements off-screen and swap once complete: a silent refresh
  // keeps the previous cards visible instead of blanking the list while
  // batched rendering yields between frames. Appends render in place.
  const output = append ? target : document.createElement("div");
  if (!list.length) {
    if (!append) target.textContent = uiText("暂无记录");
    return;
  }
  const groups = new Map();
  for (const r of list) {
    const key = r.work_date + "|" + r.user_id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const daySections = new Map();
  if (showTeam) {
    const byDate = new Map();
    for (const item of list) { if (!byDate.has(item.work_date)) byDate.set(item.work_date, []); byDate.get(item.work_date).push(item); }
    for (const [date, items] of byDate) {
      const section=node("section"); section.className="teamDateSection";
      const heading=node("div"); heading.className="dailyHead teamDateHead";
      heading.append(node("strong",fmtDate(date)),node("small",uiText("共")+new Set(items.map(r=>r.user_id)).size+uiText("人，共")+items.length+uiText("项，共")+sumHours(items)+uiText("小时")));
      section.append(heading); output.append(section); daySections.set(date,section);
    }
  }
  const renderGroup = (group) => {
    const name =
      group[0].user_id === me.id
        ? me.display_name
        : names[group[0].user_id] || uiText("未知员工");
    const shifts = [...new Set(group.map((r) => r.shift).filter(Boolean))];
    const wrap = document.createElement("div");
    wrap.className = "dayGroup";
    const card = createRecordCard(fmtDate(group[0].work_date),
      uiText("共") + group.length + uiText("项，共") + sumHours(group) + uiText("小时"));

    if (showTeam) {
      const person = document.createElement("small");
      person.className = "dayPerson";
      const employee = node("strong", name);
      employee.className = "employeeName";
      person.append(employee);
      if (shifts.length) person.append(document.createTextNode("，" + shifts.map(uiText).join(", ")));
      card.append(person);
    }
    group.forEach((r, i) =>
      card.append(recordItem(r, i, showTeam, shifts.length > 1)),
    );
    copyCard(card, reportText(group, name), uiText("长按或按回车复制当天记录"));
    wrap.append(card);
    (showTeam ? daySections.get(group[0].work_date) : output).append(wrap);
  };
  // Only the large report listing uses asynchronous rendering. Draft and review callers remain synchronous.
  if (current) return renderInBatches(groups.values(), renderGroup, current, {weight: group => group.length})
    .then(done => { if (done && !append) target.replaceChildren(...output.childNodes); return done; });
  for (const group of groups.values()) renderGroup(group);
  if (!append) target.replaceChildren(...output.childNodes);
}
function recordItem(r, i, showTeam, mixed) {
  const a = document.createElement("div");
  a.className = "recordItem";
  const head = document.createElement("div");
  head.className = "itemMeta";
  const num = document.createElement("strong");
  num.textContent = i + 1 + "、";
  const status = document.createElement("span");
  status.className = r.status === "完成" ? "statusDone" : "statusOpen";
  status.textContent = uiText(r.status);
  const meta = document.createElement("span");
  meta.textContent =
    "，" +
    [fmtHours(r.hours) + uiText("小时"), mixed ? uiText(r.shift) : "", areaLabel(r.area), r.line]
      .filter(Boolean)
      .join("，");
  head.append(num, status, meta);
  a.append(head);
  const p = document.createElement("div");
  p.className = "recordJob";
  p.textContent = r.job;
  a.append(p);
  if (r.note) {
    const note = document.createElement("small");
    note.className = "recordNote";
    note.textContent = uiText("备注：") + r.note;
    a.append(note);
  }
  return a;
}
let dailySeq = 0;
$("recordsTab").onclick = safe(() => openRecords(false));
$("teamTab").onclick = safe(() => openRecords(true));

async function makeReport() {
  if (team && !teamPermission("can_export_reports")) throw Error(uiText("没有导出权限"));
  const from = $("from").value, to = $("to").value;
  const isTeam = team, owner = me.id;
  let query = (isTeam ? db.rpc("exportable_work_reports") : db.from("work_reports").select("*").eq("user_id",owner)).gte("work_date",from).lte("work_date",to)
    .order("work_date").order("user_id");
  const selected = $("teamEmployeeFilter")?.value;
  if (isTeam && selected) query = query.eq("user_id", selected);
  const records = [];
  for (let start = 0; ; start += 500) {
    const page = check(await query.range(start,start+499));
    for (const report of page) { if (!isTeam && report.user_id !== owner) throw Error(uiText("没有导出权限")); records.push(...expandReport(report)); }
    if (page.length < 500) break;
  }
  if (!records.length) throw Error(uiText("所选范围没有可导出的报表"));
  const {reportXlsx}=await import("./export.js");
  return reportXlsx(records.map(r => ({...r,date:r.work_date,person:isTeam ? (names[r.user_id] || r.user_id) : me.display_name,notes:r.note})),from,to,language,
    {daily:[settings?.print_title_zh,settings?.print_title_en,settings?.print_title_es]});
}
const backupActions=[
  ["backupBusiness","export_business_backup","business",uiText("下载业务数据备份")],
  ["backupConfiguration","export_configuration_backup","configuration",uiText("下载系统配置备份")],
  ["backupFull","export_full_backup","full",uiText("下载完整系统备份")]
];
let backupBusy=false;
const backupButtons=[];
for(const [id,rpc,kind,label] of backupActions){
  const button=createDownloadAction(label,async()=>{
    if(backupBusy||preflightBusy||restoreBusy||!systemOwner||!me?.active)return;
    const owner=me.id;
    backupBusy=true;
    backupButtons.forEach(b=>b.disabled=true);
    try{
    if(!await askConfirm(uiText("备份文件含内部资料，请妥善保管。"),{cancelLabel:uiText("取消下载"),confirmLabel:uiText("继续下载")}))return;
    if(preflightBusy||restoreBusy||!systemOwner||me?.id!==owner)return;
    backupButtons.forEach(b=>{b.disabled=true;b.setAttribute("aria-busy","true");});
    try{
      const data=check(await db.rpc(rpc));
      if(me?.id!==owner||!systemOwner)return;
      if(data?.format!=="openaa-"+kind+"-backup-v1"||data.schema_version!==1||!data.data||!/^[a-f0-9]{64}$/.test(data.checksum||""))throw Error(uiText("备份格式无效"));
      if(!check(await db.rpc("is_system_owner"))||me?.id!==owner)return;
      downloadFile(new File([JSON.stringify(data,null,2)],"acf-"+kind+"-backup-"+today()+".json",{type:"application/json"}));
      msg(uiText("备份文件已生成，请妥善保存。"));
    }finally{
      backupBusy=false;
      backupButtons.forEach(b=>{b.disabled=false;b.removeAttribute("aria-busy");});
    }
    }finally{
      backupBusy=false;
      backupButtons.forEach(b=>{b.disabled=false;b.removeAttribute("aria-busy");});
    }
  },safe);
  button.id=id;backupButtons.push(button);
}
$("backupActions").append(createActionRow(backupButtons));
// Backup preflight; validated business/configuration/full files can enter the restore confirmation flow.
const backupFile=$("backupFile"),backupChoose=$("backupChoose");
let preflightBusy=false,restoreBusy=false;
const backupSectionLabels={
 report_versions:"报表历史版本",work_drafts:"工作草稿",report_requests:"报表审批申请",
 report_tasks:"报表催办记录",report_recycle_bin:"报表回收站",report_task_history:"报表催办历史",
 report_review_dismissals:"报表审批清除状态",plan_drafts:"计划草稿",plan_versions:"计划历史版本",
 plan_requests:"计划审批申请",plan_tasks:"计划催办记录",plan_review_dismissals:"计划审批清除状态",
 draft_save_receipts:"草稿保存凭据",plan_recycle_bin:"计划回收站",
 publication_drafts:"安排通知草稿",publications:"安排通知",publication_versions:"安排通知版本",
 publication_recipients:"安排通知接收人",publication_reads:"安排通知阅读记录",
 publication_hides:"安排通知隐藏记录",publication_audit:"安排通知审计"
};
function showBackupPreview(filename,result,backup,owner){
 let restoring=false,restoreButton=null,backupFooter=null;
 const {dialog,close,show:showBackupDialog}=createDialog(uiText("备份文件检查结果"),null,
  {closeLabel:uiText("关闭"),canClose:()=>!restoring,size:"lg"});
 dialog.append(node("p",filename));
 const type={business:"业务数据备份",configuration:"系统配置备份",full:"完整系统备份"}[result.kind];
 dialog.append(node("p",uiText(type)),node("p",uiText("基础预检通过")));
 const missing=node("p",uiText("缺少对应员工的数量")+"："+result.missing_current_employees);
 if(result.missing_current_employees>0)missing.className="uiWarning";
 dialog.append(missing);
 const warning=text=>{const el=node("p",text);el.className="uiWarning";dialog.append(el);return el;};
 if(result.configuration_legacy)
  warning(uiText("这是旧版备份，不含系统名称、时区等新配置，恢复后新配置将恢复为默认值。"));
 // Old-format business/full backups predate the publication and plan
 // recycle sections: absent sections restore as empty, wiping current data.
 const businessData=result.kind==="full"?backup.data?.business
  :result.kind==="business"?backup.data:null;
 const legacySections=businessData&&["plan_recycle_bin","publication_drafts","publications",
  "publication_versions","publication_recipients","publication_reads",
  "publication_hides","publication_audit"].some(key=>!(key in businessData));
 if(legacySections)
  warning(uiText("⚠ 这是旧版备份，不含安排/通知与计划回收站数据。恢复将清空当前全部安排/通知（含阅读记录）与计划回收站，请确认后再恢复。"));
 // Recycle entries already past the 30-day retention restore invisibly and
 // the hourly expiry job will purge them; warn instead of resetting dates.
 const expiredRecycle=businessData?["report_recycle_bin","plan_recycle_bin"]
  .flatMap(key=>Array.isArray(businessData[key])?businessData[key]:[])
  .filter(row=>Date.parse(row.deleted_at)<=Date.now()-30*86400000).length:0;
 if(expiredRecycle)
  warning(uiText("⚠ 备份中有 ")+expiredRecycle+uiText(" 条回收站记录已超过30天保留期，恢复后可能被下一次定时清理永久删除，且无法在回收站中查看或恢复。"));
 const retired=node("p",uiText("已注销登录账号的员工数量")+"："+result.retired_current_employees);
 if(result.retired_current_employees>0)retired.className="uiWarning";
 dialog.append(retired);
 if(result.counts&&result.current_counts){
  const table=node("table"),head=node("thead"),header=node("tr"),body=node("tbody");
  for(const text of ["数据类型","当前记录数","备份记录数"])header.append(node("th",uiText(text)));
  head.append(header);table.append(head,body);table.className="uiCountsTable";
  for(const [key,label] of Object.entries(backupSectionLabels)){
   const row=node("tr");
   row.append(node("td",uiText(label)),node("td",String(result.current_counts[key]??0)),node("td",String(result.counts[key]??0)));
   body.append(row);
  }
  dialog.append(table);
 }
 dialog.append(node("p",uiText("仅完成基础预检，尚未修改系统数据。")));
 if(result.kind==="business"&&result.missing_current_employees>0)
  dialog.append(node("p",uiText("缺少对应员工，无法恢复业务数据。请处理缺少的员工身份后重新检查。")));
 if(result.kind==="full"&&result.missing_current_employees>0)
  dialog.append(node("p",uiText("缺少对应员工，无法恢复完整系统。请处理缺少的员工身份后重新检查。")));
 if(result.kind==="business"&&result.retired_current_employees>0)
  dialog.append(node("p",uiText("备份含已注销登录账号的员工记录，将按历史身份恢复业务数据，不会恢复其登录账号。")));
 if(result.kind==="full"&&result.retired_current_employees>0)
  dialog.append(node("p",uiText("备份员工已注销登录账号，无法恢复完整系统。已删除的登录账号不能通过恢复找回。")));
 // Full restore needs the preview concurrency token current_full_checksum; without it the button stays hidden.
 const restoreKind=result.kind==="configuration"&&backup.format==="openaa-configuration-backup-v1"&&/^[a-f0-9]{64}$/.test(result.current_configuration_checksum||"")?"configuration":
  result.kind==="business"&&backup.format==="openaa-business-backup-v1"&&result.missing_current_employees===0&&/^[a-f0-9]{64}$/.test(result.current_business_checksum||"")?"business":
  result.kind==="full"&&backup.format==="openaa-full-backup-v1"&&result.restore_enabled===true&&result.missing_current_employees===0&&result.retired_current_employees===0&&/^[a-f0-9]{64}$/.test(result.current_full_checksum||"")?"full":null;
 if(result.kind==="full"&&result.missing_current_employees===0&&result.retired_current_employees===0&&!restoreKind)
  dialog.append(node("p",uiText("完整系统恢复暂未启用，请重新检查备份。")));
 if(restoreKind){
  const restoreText={
   business:{button:"恢复业务数据",confirm:"确认整批覆盖当前业务数据？系统会自动保留恢复前的数据，不影响员工账号及系统配置。",unconfirmed:"恢复结果无法确认，请重新检查当前业务数据。",done:"业务数据已恢复。",refresh:"业务数据已恢复，请刷新页面。"},
   configuration:{button:"恢复系统配置",confirm:"确认覆盖当前系统配置？系统会自动保留恢复前的配置，不影响员工账号及业务记录。",unconfirmed:"恢复结果无法确认，请重新检查当前配置。",done:"系统配置已恢复。",refresh:"系统配置已恢复，请刷新页面。"},
   full:{button:"恢复完整系统",confirm:"确认整批覆盖当前完整系统？业务数据、系统配置、员工身份设置与授权将一并恢复，系统会自动保留恢复前的数据；总管理员身份及登录账号密码不变。",unconfirmed:"恢复结果无法确认，请重新检查当前完整系统。",done:"完整系统已恢复。",refresh:"完整系统已恢复，请刷新页面。"}
  }[restoreKind];
  const restoreRpc={business:"restore_business_backup",configuration:"restore_configuration_backup",full:"restore_full_backup"}[restoreKind];
  const expectedChecksum={business:result.current_business_checksum,configuration:result.current_configuration_checksum,full:result.current_full_checksum}[restoreKind];
  const stillCurrent=()=>dialog.open&&me?.id===owner&&me.active&&systemOwner&&!$("admin").hidden&&$("backupPanel").open;
  const restore=action(uiText(restoreText.button),async()=>{
   if(restoring||restoreBusy||backupBusy||preflightBusy||!stillCurrent())return;
   restoring=true;restoreBusy=true;restore.disabled=true;
   const status=node("p");status.setAttribute("role","status");backupFooter.before(status);
   try{
    const confirmExtra=[legacySections?uiText("旧版备份恢复将清空当前安排/通知与计划回收站。"):"",
     expiredRecycle?uiText("其中 ")+expiredRecycle+uiText(" 条超期回收站记录恢复后可能被定时清理。"):""]
     .filter(Boolean).join("\n");
    if(!await askConfirm(uiText(restoreText.confirm)+(confirmExtra?"\n\n"+confirmExtra:""),{cancelLabel:uiText("取消恢复"),confirmLabel:uiText("确认恢复"),variant:"danger"}))return;
    if(!stillCurrent()||!check(await db.rpc("is_system_owner"))||!stillCurrent())return;
    status.textContent=uiText("恢复中，请勿关闭窗口。");
    const receipt=check(await db.rpc(restoreRpc,{backup,expected_current_checksum:expectedChecksum}));
    if(receipt?.restored!==true||receipt.restored_checksum!==backup.checksum)throw Error(uiText(restoreText.unconfirmed));
    if(!stillCurrent())return;
    restore.remove();
    status.textContent=uiText(restoreText.done);
    try{
     if(restoreKind==="business"){generation=check(await db.rpc("report_generation"));await loadAdmin();await refreshApprovalNotice();}
     else if(restoreKind==="full"){generation=check(await db.rpc("report_generation"));await loadAdmin();await refreshApprovalNotice();if(stillCurrent()){renderOptions();syncEntryDate();}}
     else{await loadAdmin();if(stillCurrent()){renderOptions();syncEntryDate();}}
    }catch(error){status.textContent=uiText(restoreText.refresh);}
   }catch(error){
    status.textContent=translateError(error.message);
    // No blind retry after an ambiguous network response. Require a new preflight.
    restore.remove();
   }finally{
    restoring=false;restoreBusy=false;restore.disabled=false;
    if(!status.textContent)status.remove();
   }
  },"danger");
  restoreButton=restore;
 }
 backupFooter=createDialogActions(
  action(uiText("关闭"),()=>close.click(),restoreButton?"secondary":"primary"),
  ...(restoreButton?[restoreButton]:[]));
 dialog.append(backupFooter);
 showBackupDialog();
}
backupChoose.onclick=()=>{
 if(!systemOwner||!me?.active||backupBusy||preflightBusy||restoreBusy)return;
 backupFile.value="";backupFile.click();
};
backupFile.onchange=safe(async()=>{
 const file=backupFile.files?.[0];backupFile.value="";
 if(!file||preflightBusy||backupBusy||restoreBusy||!systemOwner||!me?.active)return;
 const owner=me.id;
 preflightBusy=true;backupChoose.disabled=true;backupChoose.setAttribute("aria-busy","true");
 try{
  if(!/\.json$/i.test(file.name))throw Error(uiText("备份格式无效"));
  if(file.size>10*1024*1024)throw Error(uiText("备份文件过大，请联系维护人员。"));
  let backup;
  try{backup=JSON.parse(await file.text());}catch{throw Error(uiText("备份格式无效"));}
  if(!backup||typeof backup!=="object"||Array.isArray(backup))throw Error(uiText("备份格式无效"));
  if(me?.id!==owner||!systemOwner||$("admin").hidden||!$("backupPanel").open)return;
  msg(uiText("检查中"),true);
  const result=check(await db.rpc("preview_backup_restore",{backup}));
  if(me?.id!==owner||!systemOwner||$("admin").hidden||!$("backupPanel").open)return;
  if(!check(await db.rpc("is_system_owner"))||me?.id!==owner||$("admin").hidden||!$("backupPanel").open)return;
  if(result?.checksum_valid!==true||typeof result.restore_enabled!=="boolean"||typeof result.missing_current_employees!=="number"||typeof result.retired_current_employees!=="number"||!["business","configuration","full"].includes(result.kind))throw Error(uiText("备份格式无效"));
  showBackupPreview(file.name,result,backup,owner);
 }finally{
  msg("");preflightBusy=false;backupChoose.disabled=false;backupChoose.removeAttribute("aria-busy");
 }
});
let exporting = false;
async function runExport(share) {
  if (exporting) return;
  exporting = true;
  reportActions.setBusy(true);
  try {
    const f = await makeReport();
    if (!share) { downloadFile(f); return; }
    await shareFile(f);
  } finally {
    exporting = false;
    reportActions.setBusy(false);
  }
}
function shareFile(f,fallbackMessage) {
  return shareFileWithFallback(f,()=>msg(fallbackMessage
   ||uiText("当前浏览器不支持直接分享，已下载 Excel 文件，可在微信中发送。")));
}
// Plan Excel export is not limited by list pagination: every matching
// period in the query range is fetched before the workbook is built.
let planExporting = false;
async function runPlanExport(isTeam, share) {
  if (planExporting || !me?.active) return;
  const owner = me.id;
  const bounds = (isTeam ? teamPlanQuery : personalPlanQuery).read();
  if (!bounds) return;
  if (isTeam && !teamPermission("can_export_reports")) throw Error(uiText("没有导出权限"));
  planExporting = true;
  personalPlanActions.setBusy(true);
  teamPlanActions.setBusy(true);
  try {
    const records = [];
    if (isTeam) {
      const people = await loadEmployeeNames();
      if (me?.id !== owner) return;
      teamPlanNames = new Map(people.map(person=>[person.id,person.display_name]));
      for (let offset = 0; ; offset += 200) {
        const page = check(await db.rpc("exportable_plan_versions", {
          from_date: bounds.start, to_date: bounds.end,
          employee_filter: teamPlanEmployee.value || null,
          page_size: 200, page_offset: offset,
        }));
        records.push(...page.map(v=>({...v, person: teamPlanNames.get(v.user_id) || v.user_id})));
        if (page.length < 200) break;
      }
    } else {
      for (let offset = 0; ; offset += 200) {
        const page = check(await db.rpc("my_plan_versions", {
          from_date: bounds.start, to_date: bounds.end,
          page_size: 200, page_offset: offset,
        }));
        if (me?.id !== owner) return;
        records.push(...page.map(v=>({...v, person: me.display_name})));
        if (page.length < 200) break;
      }
    }
    if (me?.id !== owner) return;
    if (!records.length) throw Error(uiText("该日期范围没有工作计划"));
    const {planXlsx} = await import("./export.js");
    const planTitle=[settings?.plan_print_title_zh,settings?.plan_print_title_en,settings?.plan_print_title_es].filter(Boolean).join("\n");
    const file = planXlsx(records, {title: planTitle || undefined, locale: language});
    if (share) await shareFile(file);
    else downloadFile(file);
  } finally {
    planExporting = false;
    personalPlanActions.setBusy(false);
    teamPlanActions.setBusy(false);
  }
}
const reportLabels = {
  can_write:uiText("工作录入"), can_view_team_reports:uiText("团队查看"), can_export_reports:uiText("团队导出"),
  can_approve_reports:uiText("报表审批"), can_assign_tasks:uiText("报表催办"), can_manage_reports:uiText("删除报表"),can_restore_reports:uiText("恢复报表"),can_set_deadline:uiText("设置全厂提交期限"),can_edit_catalog:uiText("维护全厂基础资料"),can_create_employees:uiText("创建团队员工"),can_set_employee_status:uiText("启用或停用员工"),can_retire_accounts:uiText("删除登录账号"),can_clean_test_data:uiText("清理关联测试资料"),can_read_logs:uiText("查看报表操作日志"),can_purge_reports:uiText("永久删除回收记录"),
  can_rename_accounts:uiText("修改员工账号"),can_rename_employees:uiText("修改员工姓名"),can_reset_passwords:uiText("重置员工密码"),can_publish_arrangements:uiText("发布工作安排"),can_publish_notices:uiText("发布通知公告"),
};
// Extra grants are the ten merged groups from permissions.js. Leaders hold
// the first five by role: shown checked+locked, never written as extra
// grants. Identity groups (4-5) cannot be granted to ordinary employees.
function renderCatalog() {
  const panel=$("catalogPanel");
  const opened = new Set([...panel.querySelectorAll("details[open]")].map(el=>el.dataset.catalog));
  panel.replaceChildren();
  for(const [key,title] of [["areas",uiText("工序")],["lines",uiText("生产线")],["quick_words",uiText("快捷词")]]){
    const inactive="inactive_"+key;
    const group=createFoldCard(title);
    const list=node("div"),entry=createInput("text",uiText("新增")+title,{ariaOnly:true});
    group.dataset.catalog=key; group.open=opened.has(key);
    group.append(list);
    const addRow=node("div"); addRow.className="catalogAdd"; addRow.append(entry);
    panel.append(group);
    const active=[...settings[key]], disabled=[...settings[inactive]];
    async function save(){
      settings=check(await db.rpc("save_catalog_choices",{kind:key,previous:settings[key],previous_inactive:settings[inactive],
        choices:active,inactive:disabled}).single());
      renderOptions();renderCatalog();

    }
    function controls(label,change,variant="secondary") {
      return action(label,async()=>{
        try {
          if(await change()!==false) await save();
        } catch(e) {renderCatalog(); throw e;}
      },variant);
    }
    for(const [enabled,values] of [[true,active],[false,disabled]]){
      if (!enabled && values.length) list.append(node("small",uiText("已停用")+" ("+values.length+")"));
      values.forEach((value,index)=>{
        const row=node("div");row.className="uiRow"+(enabled?"":" catalogInactive");list.append(row);
        const buttons=node("div"); buttons.className="uiActions uiActions--inline";
        row.append(node("span",value),buttons); buttons.append(controls(uiText("改名"),async()=>{
          const renamed=(await askInput(uiText("修改")+title,value))?.trim();
          if (!renamed || renamed===value) return false;
          if ([...active,...disabled].includes(renamed)) throw Error(uiText("该名称已存在"));
          if(renamed.length>100) throw Error(uiText("名称不能超过100个字符"));
          values[index]=renamed;
          disabled.push(value);
        }));
        if(enabled) for(const [step,label] of [[-1,uiText("上移")],[1,uiText("下移")]]){
          const other=index+step;
          buttons.append(sortButton(controls(label,()=>{
            if(other<0 || other>=values.length) return false;
            [values[index],values[other]]=[values[other],values[index]];
          }),step,label,other<0 || other>=values.length));
        }
        if (!enabled) buttons.append(action(uiText("检查并删除"), async()=>{
          const args={kind:key,label:value};
          const count=check(await db.rpc("catalog_references",args));
          if (!count.text_only && Object.values(count).some(n=>n>0)) {
            msg(uiText("已保留停用资料。引用情况：草稿 ")+count.drafts+uiText("，有效报表 ")+count.reports+
              uiText("，版本 ")+count.versions+uiText("，申请 ")+count.requests+uiText("，回收记录 ")+count.recycled);
            return;
          }
          if (!await askConfirm(uiText("从基础资料移除“")+value+uiText("”？已有工作内容中的文字将保留。"),{cancelLabel:uiText("保留"),confirmLabel:uiText("移除"),variant:"danger"})) return;
          check(await db.rpc("remove_inactive_catalog_value",args));
          await loadAdmin();
        }, "danger"));
        buttons.append(controls(enabled?uiText("停用"):uiText("启用"),()=>{
          values.splice(index,1);(enabled?disabled:active).push(value);
        },enabled?"danger":"success"));
      });
    }
    addRow.append(controls(uiText("新增"),()=>{
      const value=entry.value.trim();
      if (!value) throw Error(uiText("请输入名称"));
      if ([...active,...disabled].includes(value)) throw Error(uiText("名称已存在或已停用"));
      if(value.length>100 || active.length >= (key==="quick_words"?60:100)) throw Error(uiText("名称或选项数量超限"));
      active.push(value);
    },"primary")); group.append(addRow);
  }
}

function employeePurgeButton(id,name) {
  return action(uiText("完全删除员工及个人数据"),async()=>{
    const data=check(await db.rpc("employee_removal_backup",{employee:id}));
    const counts=[["reports","正式报表"],["versions","历史版本"],["drafts","草稿"],["requests","审批申请"],["tasks","催办记录"],["recycle","回收站记录"],["task_history","催办历史"],["grants","额外授权"],["preferences","个人设置"],["plan_drafts","计划草稿"],["plan_versions","计划历史版本"],["plan_requests","计划审批申请"],["plan_tasks","计划催办记录"],["plan_review_dismissals","计划审批清除状态"],["plan_recycle","计划回收站记录"],["publication_drafts","安排通知草稿"],["grants_given","授予他人的额外授权"]].filter(([key])=>Object.hasOwn(data.preview,key)).map(([key,label])=>uiText(label)+": "+data.preview[key]).join("\n");
    if(!await askConfirm(name+"\n"+uiText("将删除以下个人数据（记录数）")+"\n"+counts+"\n\n"+uiText("此操作不可恢复。请先下载并妥善保存备份。"),{cancelLabel:uiText("取消删除"),confirmLabel:uiText("继续删除"),variant:"danger"})) return;
    downloadFile(new File([JSON.stringify(data,null,2)],"employee-"+id+"-backup.json",{type:"application/json"}));
    if(!await askConfirm(uiText("确认已保存备份并继续永久删除？"),{cancelLabel:uiText("取消删除"),confirmLabel:uiText("继续删除"),variant:"danger"})) return;
    const confirmation=await askInput(uiText("请输入要删除的员工原登录账号"),"","text",{cancelLabel:uiText("取消删除"),confirmLabel:uiText("永久删除"),variant:"danger"});
    if(!confirmation) return;
    check(await db.rpc("permanently_remove_employee",{employee:id,expected:data.preview,confirmation}));
    await loadAdmin(true);
    msg(uiText("员工及个人数据已删除"));
  },"danger");
}
function employeeBackupButton(id) {
  return createDownloadAction(uiText("下载员工数据备份"),async()=>{
    if(backupBusy)return;backupBusy=true;
    try{
    if(!await askConfirm(uiText("备份文件含内部资料，请妥善保管。"),{cancelLabel:uiText("取消"),confirmLabel:uiText("下载员工数据备份")}))return;
    const data=check(await db.rpc("employee_removal_backup",{employee:id}));
    downloadFile(new File([JSON.stringify(data,null,2)],"employee-"+id+"-backup.json",{type:"application/json"}));
    msg(uiText("备份文件已生成，请妥善保存。"));
    }finally{backupBusy=false;}
  },safe);
}
function retireButton(id,name) {
  return action(uiText("删除登录账号"),async()=>{
    const confirmation=await askInput(uiText("删除「")+name+uiText("」的登录账号？现有设备将失去访问权限。原姓名、草稿、报表、工时和审批历史全部保留。请输入“删除账号”确认。"),"","text",{cancelLabel:uiText("保留账号"),confirmLabel:uiText("删除账号"),variant:"danger"});
    if(confirmation!==uiText("删除账号")) return;
    check(await db.rpc("retire_employee_account",{employee:id,confirmation:"删除账号"}));
    await loadAdmin(true);msg(uiText("登录账号已删除，历史记录已保留"));
  }, "danger");
}
function employeeCard(name) { return createCard({variant:"employee", title:name, tag:"article"}); }
function employeeDetails(card) {
  const details=createFoldCard(uiText("修改"),{name:"employee-management-editor"});
  card.append(details);
  return details;
}
// Guard native disclosure changes before the browser closes an edited card.
$("admin").addEventListener("click",async event=>{
  const summary=event.target.closest("summary");
  if(!summary || !summary.closest("#admin")) return;
  const target=summary.parentElement;
  const current=[...$("admin").querySelectorAll("details[data-employee-editor][open]")].find(d=>d.hasUnsavedChanges?.());
  if(!current) return;
  const closes=target===current || (target.contains(current) && target.open) ||
    (target.getAttribute("name")==="employee-management-editor" && target!==current) ||
    (target.getAttribute("name")==="admin-settings" && !target.contains(current));
  if(!closes) return;
  event.preventDefault();
  if(current.isSaving?.()) return;
  try {
    if(!await askDiscard(uiText("有未保存的权限修改，确定放弃修改吗？"))) return;
    current.open=false;
    if(target!==current) target.open=!target.open;
  } catch(error) { msg(translateError(error.message)); }
});
async function loadScopedEmployees() {
  const panel=$("scopedEmployees");
  const people=new Map();
  async function collect(rpc,kind) {
    for(let start=0;;start+=500){
      const page=check(await db.rpc(rpc).order("employee_id").range(start,start+499));
      for(const person of page){
        const item=people.get(person.employee_id)||{name:person.display_name};
        item[kind]=person;
        people.set(person.employee_id,item);
      }
      if(page.length<500) break;
    }
  }
  if(teamPermission("can_retire_accounts")) await collect("retirable_accounts","retire");
  if(teamPermission("can_set_employee_status")) await collect("employee_status_targets","status");
  await collect("employee_admin_targets","account");
  // Replace only once the fresh list is complete (silent refresh).
  panel.replaceChildren();
  for(const [id,item] of people){
    const card=employeeCard(item.name);
    if(item.status) card.append(node("div",uiText(item.status.active?"已启用":"已停用")));
    if(item.account?.login_account) card.append(node("small",uiText("登录账号：")+item.account.login_account));
    const details=employeeDetails(card);
    const scopedActions=[];
    if(item.status){
      const person=item.status,verb=uiText(person.active?"停用":"启用");
      scopedActions.push(action(verb,async()=>{
        if(!await askConfirm(verb+uiText("员工「")+item.name+"」？",{confirmLabel:verb,variant:person.active?"danger":"primary"})) return;
        check(await db.rpc("set_managed_employee_status",{employee:id,expected:person.active,enabled:!person.active}));
        await loadScopedEmployees();
      }));
    }
    if(item.account) for(const [cap,label,key,initial] of [
      ["rename_account",uiText("修改登录账号"),"account",item.account.login_account],
      ["rename_name",uiText("修改姓名"),"name",item.name],
      ["reset_password",uiText("重置密码"),"password",""],
    ]){
      if(!item.account[cap]) continue;
      scopedActions.push(action(label,async()=>{
        if (key === "account") return renameLogin(id, initial, loadScopedEmployees);
        const value=await askInput(label,initial,key==="password"?"password":"text",{confirmLabel:key==="password"?uiText("重置密码"):uiText("保存")});
        if(value===null||value===initial) return;
        await manage({action:cap==="reset_password"?"reset":cap,id,[key]:value});
        await loadScopedEmployees();msg(uiText("已保存"));
      }));
    }
    if(item.retire) scopedActions.push(retireButton(id,item.name));
    details.append(createActionRow(scopedActions));
    panel.append(card);
  }
}
async function allById(query,column) {
  const rows=[];
  let last=null;
  for (;;) {
    let pageQuery=query().order(column).limit(500);
    if(last!==null) pageQuery=pageQuery.gt(column,last);
    const page=check(await pageQuery);
    if(!page.length) return rows;
    rows.push(...page);
    last=page[page.length-1][column];
  }
}
let adminLoadPromise=null,employeeLoadPromise=null,employeeLoadOwner=null;
const employeeManagement=$("employeeManagement");
async function loadEmployeesOnDemand(force=false){
  if(!me?.active||$("admin").hidden||employeeManagement.hidden||!employeeManagement.open)return;
  if(adminLoadPromise)await adminLoadPromise;
  if($("admin").hidden||employeeManagement.hidden||!employeeManagement.open)return;
  const owner=me.id;
  if(employeeLoadPromise&&employeeLoadOwner===owner){
    if(!force)return employeeLoadPromise;
    // A load started before a save would render pre-save state; wait it
    // out, then fetch fresh so the list updates immediately after saving.
    await employeeLoadPromise.catch(()=>{});
    if(me?.id!==owner||$("admin").hidden||employeeManagement.hidden||!employeeManagement.open)return;
  }
  const panel=$(me.is_admin?"users":"scopedEmployees");
  showLoading(panel,uiText("加载中…"),{preserveExisting:true});panel.setAttribute("aria-busy","true");
  employeeLoadOwner=owner;
  const task=loadEmployeeManagementContent();
  employeeLoadPromise=task;
  try{await task;}
  catch(error){if(me?.id===owner)panel.textContent=translateError(error.message);throw error;}
  finally{if(employeeLoadPromise===task){employeeLoadPromise=null;employeeLoadOwner=null;panel.removeAttribute("aria-busy");}}
}
employeeManagement.addEventListener("toggle",()=>{if(employeeManagement.open)loadEmployeesOnDemand().catch(error=>msg(translateError(error.message)));});
async function loadAdmin(forceEmployees=false){
  team=true;
  view("admin");
  void showRecordActions().catch(error=>msg(translateError(error.message)));
  if(adminLoadPromise)await adminLoadPromise;
  else{
    adminLoadPromise=loadAdminContent();
    try{await adminLoadPromise;}
    finally{adminLoadPromise=null;}
  }
  if(employeeManagement.open)await loadEmployeesOnDemand(forceEmployees);
}
async function loadAdminContent() {
  $("scopedEmployees").hidden=me.is_admin;
  $("users").hidden=!me.is_admin;
  for(const section of $("admin").querySelectorAll(":scope > details")) section.hidden=!me.is_admin;
  $("employeeManagement").hidden=false;
  $("backupPanel").hidden=!systemOwner;

  settings=check(await db.from("system_settings").select("*").eq("id",1).single());
  $("deadline").value=settings.submission_deadline_days ?? "";
  $("systemForm").closest("details").hidden=!(teamPermission("can_set_deadline")||me.is_admin);
  $("systemForm").hidden=!teamPermission("can_set_deadline");
  $("systemConfigForm").hidden=!me.is_admin;
  syncSystemConfigForm();
  $("catalogPanel").closest("details").hidden=!teamPermission("can_edit_catalog");
  if(teamPermission("can_edit_catalog")) renderCatalog();
  $("createEmployeePanel").hidden=!teamPermission("can_create_employees");
  $("catalogCleanup").closest("details").hidden=!teamPermission("can_clean_test_data");
  $("catalogCleanup").hidden=!teamPermission("can_clean_test_data");
  $("cleanupForm").hidden=true;
}
async function loadEmployeeManagementContent(){
  const owner=me.id;
  if(!me.is_admin)return loadScopedEmployees();
  const readAccounts=async()=>{
    const accounts=new Map();
    for(let start=0;;start+=500){
      const page=check(await db.rpc("employee_login_accounts").order("employee_id").range(start,start+499));
      for(const row of page)accounts.set(row.employee_id,row.login_account);
      if(page.length<500)return accounts;
    }
  };
  const [profiles,accounts,grants]=await Promise.all([allById(()=>db.from("profiles").select("*"),"id"),readAccounts(),
    db.rpc("list_operation_grants").then(check)]);
  if(me?.id!==owner||!me.is_admin)return;
  const grantsByUser=new Map();
  for(const grant of grants){
    if(!grantsByUser.has(grant.recipient))grantsByUser.set(grant.recipient,new Set());
    grantsByUser.get(grant.recipient).add(grant.capability);
  }
  const users=profiles.filter(u=>!u.is_admin&&u.id!==owner).sort((a,b)=>compareEmployees(a.display_name,a.id,b.display_name,b.id,language));
  $("users").replaceChildren();
  let visibleCount=0;
  function showNextEmployees() {
    const start=visibleCount;
    visibleCount=Math.min(start+50,users.length);
    for (const u of users.slice(start,visibleCount)) {
      const a = employeeCard(u.display_name);
      if(u.retired_at){a.append(node("small",uiText("账号已删除 · 历史记录保留")));if(me.is_admin&&!u.is_admin&&u.id!==me.id)employeeDetails(a).append(createActionRow(employeeBackupButton(u.id),employeePurgeButton(u.id,u.display_name)));$("users").append(a);continue;}
      const summary = document.createElement("div");
      summary.textContent = uiText(accountRole(u,false)) + " · " + uiText(u.active ? "启用" : "停用");
      a.append(summary);
      if (accounts.has(u.id)) a.append(node("small", uiText("登录账号：") + accounts.get(u.id)));
      const details = employeeDetails(a);
      const permList = createCheckboxList(Object.entries({
        active: uiText("启用"),
        is_leader: uiText("领导"),
      }).map(([k,t])=>({value:k,label:t,checked:u[k],disabled:u.id===me.id&&k==="active"})),
        {variant:"plain"});
      details.append(permList.root);
      const fields = Object.fromEntries(permList.entries.map(e=>[e.item.value,e.field]));
      const granted = new Set(grantsByUser.get(u.id) || []);
      const grantList = createCheckboxList(
        grantGroups.map(group=>({value:group.id,label:uiText(group.label),
          checked:grantGroupChecked(granted,group),
          note:group.leaderFixed?uiText("领导自带"):undefined})),
        {legend:uiText("额外授权")});
      details.append(grantList.root);
      const grantFields = Object.fromEntries(grantList.entries.map(e=>[e.item.value,e.field]));
      const grantRows = Object.fromEntries(grantList.entries.map(e=>[e.item.value,e.row]));
      // Leader state drives the first five groups: checked, locked and
      // labelled 领导自带; unchecking leader restores each group to its
      // extra-grant state (a legacy partial grant shows checked, saving
      // completes the group). Identity groups stay locked for ordinary
      // employees, who can never hold account-identity powers.
      // Snapshot the extra-grant state of leader-fixed groups before the
      // leader toggle forces them checked, so toggling back restores it.
      let leaderFixedSnapshot = null;
      const syncLeaderGrants = () => {
        const leader = fields.is_leader.checked;
        if (leader && !leaderFixedSnapshot)
          leaderFixedSnapshot = Object.fromEntries(grantGroups.filter(g=>g.leaderFixed)
            .map(g=>[g.id,grantFields[g.id].checked]));
        if (!leader && leaderFixedSnapshot) {
          for (const group of grantGroups.filter(g=>g.leaderFixed))
            grantFields[group.id].checked = leaderFixedSnapshot[group.id];
          leaderFixedSnapshot = null;
        }
        for (const group of grantGroups) {
          const field = grantFields[group.id], row = grantRows[group.id];
          const locked = (leader && group.leaderFixed) || (!leader && group.identity);
          if (leader && group.leaderFixed) field.checked = true;
          field.disabled = locked;
          row.classList.toggle("uiCheckChoice--fixed", locked);
          const note = row.querySelector(".uiCheckNote");
          if (note) note.textContent = leader && group.leaderFixed ? uiText("领导自带")
            : !leader && group.identity ? uiText("仅领导") : "";
        }
      };
      fields.is_leader.addEventListener("change", syncLeaderGrants);
      syncLeaderGrants();
      let saving = false;
      const resetFields = () => {
        for (const [key, field] of Object.entries(fields)) field.checked = !!u[key];
        for (const group of grantGroups) grantFields[group.id].checked = grantGroupChecked(granted,group);
        leaderFixedSnapshot = null;
        syncLeaderGrants();
        b.disabled = false;
      };
      details.classList.add("employeePermissionEditor");
      const permissionActions = node("div");
      permissionActions.className = "permissionActions uiActions uiActionRow";
      const cancel = action(uiText("取消"), () => { if (!saving) { resetFields(); details.open = false; } });
      styleButton(cancel, "secondary");
      permissionActions.append(cancel);
      const b = action(uiText("保存权限"), async () => {
        if (saving) return;
        saving = true;
        b.disabled = cancel.disabled = true;
        // Capture the payload before disabling fields for the save.
        const grantGroupIds = grantGroups
          .filter(group=>grantFields[group.id].checked && !grantFields[group.id].disabled)
          .map(group=>group.id);
        const allFields = [...Object.values(fields), ...Object.values(grantFields)];
        const disabledBefore = allFields.map(c => c.disabled);
        allFields.forEach(c => c.disabled = true);
        try {
        // One transaction: active/leader plus the whole extra-grant set.
        // Locked groups (leader-fixed, or identity for ordinary employees)
        // are never sent; the server stores exactly the sent groups.
        check(await db.rpc("save_employee_permissions",{
          employee_id:u.id,
          employee_active:fields.active.checked,
          employee_leader:fields.is_leader.checked,
          grant_groups:grantGroupIds,
        }));
        // Locked groups keep their pre-existing extra grants server-side;
        // mirror that locally so a failed refresh cannot resurrect or
        // drop grants on the next save.
        const preserved=[...granted].filter(capability=>{
          const group=grantGroupByCapability[capability];
          return group&&((fields.is_leader.checked&&group.leaderFixed)
            ||(!fields.is_leader.checked&&group.identity));
        });
        granted.clear();
        for(const capability of preserved)granted.add(capability);
        for(const group of grantGroups)
          if(grantGroupIds.includes(group.id))
            for(const capability of group.capabilities)granted.add(capability);
        for (const [key, field] of Object.entries(fields)) u[key] = field.checked;
        summary.textContent = uiText(accountRole(u,false)) + " · " + uiText(u.active ? "启用" : "停用");
        details.open = false;
        msg(uiText("权限已保存"));
        await loadAdmin(true);
        } finally {
          saving = false;
          b.disabled = cancel.disabled = false;
          allFields.forEach((c,i) => c.disabled = disabledBefore[i]);
        }
      }, "primary");
      permissionActions.append(b);
      details.append(permissionActions);

      if (!u.is_admin && u.id !== me.id) {
        const accountActions = node("div");
        accountActions.className = "employeeAccountActions uiActions uiActionRow";
        details.append(accountActions);
        for (const [label, key, initial] of [
          [uiText("修改登录账号"), "account", accounts.get(u.id)],
          [uiText("修改员工姓名"), "name", u.display_name],
        ]) {
          const rename = action(label, async () => {
            if (key === "account") return renameLogin(u.id, initial, ()=>loadAdmin(true));
            const value = await askInput(label, initial);
            if (value === null || value.trim() === initial) return;
            await manage({action: "rename_" + key, id: u.id, [key]: value});
            await loadAdmin(true);
            msg(uiText("已保存"));
          });
          styleButton(rename);
          accountActions.append(rename);
        }
        const reset = action(uiText("重置密码"), async () => {
          const password = await askInput(uiText("输入至少6位新密码"),"","password",{confirmLabel:uiText("重置密码")});
          if (password === null) return;
          await manage({ action: "reset", id: u.id, password });
          msg(uiText("密码已重置"));
        });
        const retire = retireButton(u.id,u.display_name);
        styleButton(retire, "danger");
        accountActions.append(reset,retire);
        if(me.is_admin) accountActions.append(employeeBackupButton(u.id),employeePurgeButton(u.id,u.display_name));
      }
      details.dataset.employeeEditor="true";
      details.hasUnsavedChanges=()=>saving
        || Object.entries(fields).some(([key,field])=>field.checked!==!!u[key])
        || grantGroups.some(group=>!grantFields[group.id].disabled
            && grantFields[group.id].checked!==grantGroupChecked(granted,group));
      details.isSaving=()=>saving;
      details.ontoggle=()=>{
        if(!details.open) { if(!saving) resetFields(); return; }
        // Native named details keeps employee editors mutually exclusive.
      };
      $("users").append(a);
    }
    if(visibleCount<users.length) {
      const more=action(uiText("显示更多员工"),()=>{more.remove();showNextEmployees();});
      $("users").append(more);
    }
  }
  showNextEmployees();
}
$("adminTab").onclick = safe(async () => {
  const form = $("workflowPanel").querySelector(".requestForm");
  if (form?.canLeave && !(await form.canLeave())) return;
  closeRecordAction();
  await loadAdmin();
});
async function renameLogin(id, initial, refresh) {
  const entered = await askInput(uiText("修改登录账号"), initial);
  if (entered === null) return;
  const account = entered.trim();
  if (!account || account === initial) throw Error(uiText("请填写不同的新登录账号"));
  await manage({action:"rename_account", id, account});
  const result = await db.rpc("employee_admin_targets").eq("employee_id", id).maybeSingle();
  if (result.error || result.data?.login_account !== account) throw Error(uiText("账号修改结果未能核实，请刷新列表。"));
  msg(uiText("登录账号已修改"));
  try { await refresh(); } catch { msg(uiText("已保存，列表刷新失败。")); }
}
function manage(body) {
  return invokeAccountFunction("manage-employees", body);
}
async function invokeAccountFunction(name, body) {
  const r = await db.functions.invoke(name, { body });
  if (r.error) {
    let detail;
    try {
      detail = await r.error.context.json();
    } catch {}
    if (r.error.context?.status === 429) throw Error("尝试过于频繁，请稍后重试");
    if(name==="change-owner-email" && (r.error.name==="FunctionsFetchError" || r.error.name==="FunctionsRelayError" || (r.error.context?.status>=500 && !detail?.error))) {
      throw Error("更换结果暂不明确，请重新登录检查或联系维护人员");
    }
    if (r.error.name === "FunctionsFetchError") throw Error("网络连接失败，请稍后重试。");
    throw Error(detail?.error || r.error.message);
  }
  return r.data;
}
$("newEmployee").onsubmit = safe(async () => {
  const button=$("newEmployee").querySelector("button");
  if(button.disabled)return;
  const accountField=$("newEmail");
  accountField.value=accountField.value.trim();
  if(!accountField.reportValidity()) return;
  button.disabled=true;
  try {
  await manage({
    action: "create",
    name: $("newName").value,
    account: $("newEmail").value.trim(),
    password: $("newPassword").value,
  });
  $("newEmployee").reset();
  $("createEmployeePanel").open = false;
  msg(uiText("员工账号已创建"));
  try {
    await loadAdmin(true);
  } catch (e) {
    console.error(e);
    msg(uiText("员工账号已创建，但列表刷新失败，请重新进入权限管理。"));
  }
  } finally {button.disabled=false;}
});
$("changePassword").onclick = safe(async () => {
  if(ownerEmailBusy)return;
  clearOwnerEmailForm();$("ownerEmailPanel").open=false;
  const form=node("form");
  const fields=[];
  for(const [title,autocomplete] of [["原密码","current-password"],["新密码","new-password"],["确认新密码","new-password"]]){
    const field=createPasswordField(uiText(title),{autocomplete,
      minLength:autocomplete==="new-password"?6:undefined,
      showLabel:uiText("显示密码"),hideLabel:uiText("隐藏密码")});
    form.append(field.root);fields.push(field.input);
  }
  const error=node("p");error.className="uiError";error.setAttribute("role","alert");
  const cancel=node("button",uiText("取消")), submit=node("button",uiText("修改密码"));
  cancel.type="button";styleButton(cancel);submit.type="submit";styleButton(submit,"primary");
  const buttons=createDialogActions(cancel,submit);
  form.append(error,buttons);
  let busy=false;
  const {dialog,close,show}=createDialog(uiText("修改密码"),form,{className:"passwordDialog",
   closeLabel:uiText("关闭"),
   canClose:()=>!busy&&(!fields.some(f=>f.value)||askDiscard())});
  cancel.onclick=()=>close.click();
  dialog.addEventListener("close",()=>form.reset(),{once:true});
  form.onsubmit=async e=>{
    e.preventDefault();if(busy)return;
    const [oldPassword,password,confirmation]=fields.map(f=>f.value);
    error.textContent="";
    if(password!==confirmation){error.textContent=uiText("两次新密码不一致");fields[2].focus();return;}
    if(password===oldPassword){error.textContent=uiText("新密码不能与原密码相同");fields[1].focus();return;}
    busy=true;submit.setAttribute("aria-busy","true");close.disabled=submit.disabled=cancel.disabled=true;fields.forEach(f=>f.disabled=true);
    const verifier=createClient(projectUrl,publishableKey,{auth:{storageKey:"acf-password-verification",persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    let signedIn=false;
    try{
      const user=check(await db.auth.getUser()).user;
      const result=await verifier.auth.signInWithPassword({email:user.email,password:oldPassword});
      if(result.error){
        error.textContent=uiText(result.error.code==="invalid_credentials"?"原密码不正确":"暂时无法验证原密码，请稍后重试");
        return;
      }
      signedIn=true;
      if(result.data.user?.id!==user.id)throw Error(uiText("暂时无法验证原密码，请稍后重试"));
      check(await verifier.auth.updateUser({password}));
      dialog.close();msg(uiText("密码已修改"));
    // translateError always yields localized text (weak-password, network
    // and empty/unknown errors included); errorText alone can return null
    // and leave this line blank.
    }catch(e){error.textContent=translateError(e?.message);}
    finally{
      if(signedIn)try{await verifier.auth.signOut({scope:"local"});}catch{}
      busy=false;submit.removeAttribute("aria-busy");close.disabled=submit.disabled=cancel.disabled=false;fields.forEach(f=>f.disabled=false);
      if(dialog.open&&error.textContent===uiText("原密码不正确")){fields[0].value="";fields[0].focus();}
    }
  };
  show();
});
// Owner-only credential change, separate from ordinary password changes.
let ownerEmailBusy=false;
const ownerEmailFields=[];
const ownerEmailForm=$("ownerEmailForm"),ownerEmailPanel=$("ownerEmailPanel");
for(const [name,title,type,autocomplete] of [
 ["oldEmail","原邮箱","email","username"],["oldPassword","原密码","password","current-password"],
 ["newEmail","新邮箱","email","off"],["confirmEmail","确认新邮箱","email","off"],
 ["newPassword","新密码","password","new-password"],["confirmPassword","确认新密码","password","new-password"]
]){
 let input,root;
 if(type==="email"){
  input=node("input");input.name=name;input.type=type;input.required=true;input.autocomplete=autocomplete;
  input.maxLength=254;input.autocapitalize="none";input.spellcheck=false;
  root=createField(uiText(title),input);
 }else{
  const field=createPasswordField(uiText(title),{autocomplete,
   minLength:autocomplete==="new-password"?6:undefined,
   showLabel:uiText("显示密码"),hideLabel:uiText("隐藏密码")});
  input=field.input;input.name=name;input.resetVisibility=field.reset;root=field.root;
 }
 ownerEmailFields.push(input);ownerEmailForm.append(root);
}
ownerEmailForm.append(node("p",uiText("更换成功后，请使用新邮箱和新密码重新登录。原有数据及权限不变。")),node("p",uiText("新邮箱未经邮件验证，请仔细核对。")));
const ownerEmailError=node("p");ownerEmailError.className="uiError";ownerEmailError.setAttribute("role","alert");
const ownerEmailSubmit=node("button",uiText("确认更换"));ownerEmailSubmit.type="submit";styleButton(ownerEmailSubmit,"primary");
ownerEmailForm.append(ownerEmailError,ownerEmailSubmit);
function clearOwnerEmailForm(){
 ownerEmailForm.reset();ownerEmailError.textContent="";
 for(const field of ownerEmailFields)field.resetVisibility?.();
}
$("preferences").addEventListener("click",event=>{
 const summary=event.target.closest("summary");
 if(ownerEmailBusy&&(summary||event.target.closest(".personalActions a,#changePassword,#prefForm button"))){event.preventDefault();event.stopImmediatePropagation();}
},true);
ownerEmailPanel.addEventListener("toggle",()=>{
 if(ownerEmailPanel.open){
  if(!systemOwner){ownerEmailPanel.open=false;return;}
  for(const other of $("preferences").querySelectorAll("details[name='personal-settings']"))if(other!==ownerEmailPanel)other.open=false;
 }else if(!ownerEmailBusy)clearOwnerEmailForm();
});
ownerEmailForm.onsubmit=async event=>{
 event.preventDefault();if(ownerEmailBusy||!systemOwner)return;
 ownerEmailError.textContent="";
 const body=Object.fromEntries(ownerEmailFields.map(f=>[f.name,f.value]));
 for(const key of ["oldEmail","newEmail","confirmEmail"])body[key]=body[key].trim().toLowerCase();
 if(body.newEmail!==body.confirmEmail||body.oldEmail===body.newEmail){
  ownerEmailError.textContent=uiText("请检查新邮箱及确认邮箱");ownerEmailFields[3].focus();return;
 }
 if(body.newPassword!==body.confirmPassword||body.oldPassword===body.newPassword||body.newPassword.length<6){
  ownerEmailError.textContent=uiText("请检查原密码及两次新密码，新密码至少6位且不同于原密码");ownerEmailFields[4].focus();return;
 }
 ownerEmailBusy=true;ownerEmailSubmit.setAttribute("aria-busy","true");
 const controls=[...ownerEmailForm.querySelectorAll("input,button")];controls.forEach(f=>f.disabled=true);
 try{
  if(!await askConfirm(uiText("确认更换邮箱及密码？所有设备需要重新登录。"),{confirmLabel:uiText("确认更换")}))return;
  const result=await invokeAccountFunction("change-owner-email",body);
  if(result?.ok!==true)throw Error("更换结果暂不明确，请联系维护人员");
  clearOwnerEmailForm();
  // Revocation happens on the server; local sign-out removes cached credentials.
  sessionChangePrompted = true;
  await db.auth.signOut({scope:"local"}).catch(()=>{});
  ownerEmailBusy=false;ownerEmailPanel.open=false;
  await messageDialog(uiText("确认"),uiText("邮箱及密码已更换，请重新登录。"),{closeLabel:uiText("关闭")});
  location.reload();
 }catch(e){ownerEmailError.textContent=errorText(e.message)||uiText("操作失败，请检查输入或重新登录");}
 finally{ownerEmailBusy=false;ownerEmailSubmit.removeAttribute("aria-busy");controls.forEach(f=>f.disabled=false);if(!ownerEmailPanel.open)clearOwnerEmailForm();}
};
// INITIALIZE
// About card: brand, version and release notes in personal settings.
{
 const about=createFoldCard(uiText("关于软件"),{name:"personal-settings"});
 about.id="aboutPanel";
 const lines=[
  (brand.names[language]||brand.names["zh-CN"])+" · v"+brand.version,
  uiText("正式上线：")+fmtDate(brand.released),
  uiText("更新记录"),
  uiText("· v1.0.0 正式上线：工作报表、工作计划、安排/通知、审批与催办。"),
  uiText("· 额外授权合并为10组，领导自带前5组；员工权限保存改为原子操作。"),
  uiText("· 记录卡片支持长按复制；报表、计划、安排/通知统一下载与分享；日期统一为月/日/年显示。"),
  brand.attribution+" · "+brand.website,
 ];
 for(const line of lines)about.append(node("p",line));
 $("preferences").querySelector(".personalActions").before(about);
}
const itemFields = ["shift", "area", "line", "job", "hours", "status", "note"];
let eligibleDrafts = [];

const reasonField = createReasonField;
function itemValues(read) {
  const item = Object.fromEntries(itemFields.map((key) => [key, read(key)]));
  item.hours = Number(item.hours);
  item.job = item.job.trim();
  return item;
}
function overdue(date) {
  return isOverdue(date, today(), settings.submission_deadline_days);
}
async function fetchDrafts(date) {
  const list = [];
  for (let offset = 0; ; offset += 500) {
    let query = db
      .from("work_drafts")
      .select("*")
      .eq("user_id", me.id)
      .order("work_date", { ascending: false })
      .order("created_at")
      .order("id");
    if (date) query = query.eq("work_date", date);
    const page = check(await query.range(offset, offset + 499));
    list.push(...page);
    if (page.length < 500) return list;
  }
}
let pendingDraftSave = null;
async function saveNewDraft(item) {
  const storageKey = "acf.pendingDraft."+me.id+"."+generation;
  const bytes = new TextEncoder().encode(JSON.stringify(item));
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
    byte=>byte.toString(16).padStart(2,"0")).join("");
  let attempt = pendingDraftSave?.key === storageKey ? pendingDraftSave : null;
  if (!attempt) {
    try { attempt=JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
  }
  if (attempt && attempt.digest !== digest &&
      !await askConfirm(uiText("上一次保存尚未确认。请核对草稿列表，确定要把当前内容作为新的一项保存吗？"),{cancelLabel:uiText("继续核对"),confirmLabel:uiText("保存为新项")})) {
    throw Error(uiText("已保留当前输入"));
  }
  if (!attempt || attempt.digest !== digest) attempt={key:storageKey,digest,id:crypto.randomUUID()};
  pendingDraftSave=attempt;
  try { sessionStorage.setItem(storageKey,JSON.stringify(attempt)); } catch {}
  const id=check(await db.rpc("save_new_work_draft",{request_id:attempt.id,item}));
  pendingDraftSave=null;
  try { sessionStorage.removeItem(storageKey); } catch {}
  return id;
}
$("workForm").onsubmit = safe(async () => {
  const button = $("workForm").querySelector("[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const work_date = $("date").value;
    const selectedShift = $("shift").value;
    settings = check(await db.from("system_settings").select("*").eq("id", 1).single());
    if (!work_date || work_date > today() || (!edit && overdue(work_date))) {
      syncEntryDate();
      throw Error(uiText("请选择允许录入的日期，超过期限请申请补交。"));
    }
    const item = { ...itemValues((key) => $(key).value), work_date };
    const drafts = db.from("work_drafts");
    const saved = edit
      ? check(await drafts.update(item).eq("change_token",edit).select("id").maybeSingle())
      : await saveNewDraft(item);
    if (!saved) {
      await refreshDaily();
      throw Error(uiText("云端草稿已变动，本次输入仍保留。请核对下方最新草稿再修改。"));
    }
    reset();
    syncEntryDate(work_date);
    $("shift").value = selectedShift;
    shiftStyle();
    await refreshDaily();
    msg(uiText("草稿已保存"));
  } finally {
    button.disabled = false;
  }
});
async function refreshDaily() {
  if (!me?.active) return;
  const seq = ++dailySeq;
  eligibleDrafts = [];
  $("submitReports").disabled = true;
  showLoading($("dailyItems"),uiText("加载中…"),{preserveExisting:true});
  try {
    const list = await fetchDrafts();
    if (seq !== dailySeq) return;
    eligibleDrafts = list.filter((row) => !overdue(row.work_date));
    $("submitReports").disabled = !eligibleDrafts.length;
    $("draftNotice").textContent = list.some((row) => overdue(row.work_date))
      ? uiText("您有超过提交期限的报表，可直接申请补交。")
      : list.some((row) => row.work_date < today())
        ? settings.submission_deadline_days
          ? uiText("您有之前日期的报表尚未提交，请在") +
            settings.submission_deadline_days +
            uiText("天提交期限内及时提交。")
          : uiText("您有之前日期的报表尚未提交。")
        : list.length ? uiText("您有") + list.length + uiText("项工作记录尚未提交，请及时提交报表。") : "";
    $("draftNotice").hidden = !list.length;
    $("draftNotice").className = list.some(row => overdue(row.work_date)) ? "uiDangerText" : "uiCaution";
    const target = $("dailyItems");
    renderDays(target, list);
    if (!list.length) target.textContent = uiText("暂无草稿");
    const dates = [...new Set(list.map((row) => row.work_date))];
    dates.forEach((date, index) => {
      const group = list.filter((row) => row.work_date === date);
      const card = target.children[index];
      card.querySelectorAll(".recordItem").forEach((element, i) => {
        const draft = group[i];
        element.append(createActionRow(
          action(uiText("修改"), () => editRecord(draft)),
          action(uiText("删除"), async () => {
            const deleted = check(
              await db
                .from("work_drafts")
                .delete()
                .eq("change_token", draft.change_token)
                .select("id")
                .maybeSingle(),
            );
            if (!deleted) {
              await refreshDaily();
              throw Error(uiText("草稿已在别处更新，列表已刷新，请核对后重试。"));
            }
            if (edit === draft.change_token) reset();
            await refreshDaily();
          }, "danger"),
        ));
      });
      if (!overdue(date)) return;
      const badge = node("strong", uiText("已逾期"));
      badge.className = "uiWarning";
      const reason = reasonField(uiText("补交原因"));
      card.append(
        badge,
        reason,
        action(uiText("申请补交"), async () => {
          if (!await askConfirm(uiText("确认申请补交 ") + fmtDate(date) + uiText(" 的报表？"),{confirmLabel:uiText("确认申请")})) return;
          const current = await effectiveReport(date);
          await sendRequest(
            date,
            current?.revision ?? 0,
            [
              ...(current?.items ?? []),
              ...group.map((row) => itemValues((key) => row[key])),
            ],
            reason.value,
            group,
          );
          await refreshDaily();
        }, "primary"),
      );
    });
  } catch (error) {
    if (seq !== dailySeq) return;
    eligibleDrafts = [];
    $("submitReports").disabled = true;
    $("dailyItems").textContent = translateError(error.message);
  }
}
$("submitReports").onclick = safe(async () => {
  const button = $("submitReports");
  if (button.disabled || !eligibleDrafts.length) return;
  const list = eligibleDrafts.slice();
  const dates = [...new Set(list.map((row) => fmtDate(row.work_date)))];
  const summary =
    dates.join(language==="zh-CN"?"、":", ") +
    uiText("，共") +
    list.length +
    uiText("项，共") +
    sumHours(list) +
    uiText("小时");
  button.disabled = true;
  try {
    const ok = await confirmDialog(uiText("提交报表"),
      summary + "\n" + uiText("提交后不能直接修改、删除或撤回。"),
      {cancelLabel:uiText("取消"),confirmLabel:uiText("确认提交")});
    if (!ok) return;
    check(
      await db.rpc("submit_work_reports", {
        tokens: list.map((row) => row.change_token),
      }),
    );
    msg(uiText("提交成功"));
  } finally {
    await refreshDaily();
  }
});
async function effectiveReport(date) {
  return check(
    await db
      .from("work_reports")
      .select("*")
      .eq("user_id", me.id)
      .eq("work_date", date)
      .maybeSingle(),
  );
}
async function sendRequest(date, revision, items, reason, drafts) {
  check(
    await db.rpc("request_report_change", {
      target_date: date,
      expected_revision: revision,
      proposed_items: items,
      reason,
      tokens: drafts.map((row) => row.change_token),
    }),
  );
  msg(uiText("申请已提交"));
  await pending();
}
function editItem(item, baseIds) {
  const fields = {};
  const section = node("div");
  section.className = "requestEditor";
  const labels = {
    shift: uiText("班次"),
    area: uiText("工序"),
    line: uiText("线号"),
    job: uiText("工作内容"),
    hours: uiText("工时"),
    status: uiText("完成情况"),
    note: uiText("备注"),
  };
  for (const key of itemFields) {
    const source = $(key);
    const field = document.createElement(source.tagName.toLowerCase());
    for (const attr of ["type", "min", "max", "step", "maxlength", "placeholder"]) {
      if (source.hasAttribute(attr)) field.setAttribute(attr, source.getAttribute(attr));
    }
    field.required = source.required;
    if (source.tagName === "SELECT") field.append(...[...source.options].map(option => option.cloneNode(true)));
    if (key === "hours") field.inputMode = "decimal";
    if (
      field.tagName === "SELECT" &&
      item[key] &&
      ![...field.options].some((option) => option.value === item[key])
    )
      field.add(new Option(item[key], item[key]));
    field.value = item[key] ?? field.value;
    const label = node("label", labels[key]);
    if(field.required){const marker=node("span","*");marker.className="requiredMark";label.append(" ",marker);}
    if (key === "hours") {
      const row = node("div"); row.className = "requestHours";
      const hint = node("small"); hint.setAttribute("aria-live", "polite");
      row.append(field, node("span", uiText("小时")));
      label.append(row, hint);
      field.addEventListener("input", () => updateHoursHint(field, hint));
      updateHoursHint(field, hint);
    } else label.append(field);
    section.append(label);
    fields[key] = field;
  }
  section.readItem = () => ({
    ...itemValues((key) => fields[key].value),
    ...(baseIds.has(item.item_id) ? { item_id: item.item_id } : {}),
  });
  return section;
}
async function requestEditor(date, previous) {
  const current = await effectiveReport(date);
  const drafts = previous ? [] : await fetchDrafts(date);
  const panel = $("workflowPanel");
  setRecordAction(previous ? "applications" : "revision");
  panel.replaceChildren();
  const form = node("form");
  const base = current?.revision ?? 0;
  const stale = previous && previous.base_revision !== base;
  if (stale) {
    panel.append(node("p", uiText("原报表已更新，请对照上次申请重新核对。")));
    appendReport(panel, uiText("上次申请"), previous, previous.items);
  }
  const contents =
    previous && !stale
      ? previous.items
      : [...(current?.items ?? []), ...drafts];
  const blank = {
    shift: prefs.default_shift,
    area: "",
    line: "",
    job: "",
    hours: "",
    status: "完成",
    note: "",
  };
  const baseIds = new Set((current?.items ?? []).map(item => item.item_id).filter(Boolean));
  const itemEditor = createItemListEditor({
    createField: item => editItem(item, baseIds),
    minItems: 1, hideRemoveWhenMin: true, safe,
    removeLabel: uiText("删除此项"), removeClassName: "requestRemove",
    removePlacement: "prepend",
    addLabel: uiText("增加工作项"), addClassName: "requestAdd",
    initial: contents.length ? contents : [blank],
  });
  const items = itemEditor.root;
  const kind = current ? uiText("修改") : uiText("补交");
  const reason = reasonField(current?uiText("修改原因"):uiText("补交原因"));
  reason.value = previous?.request_reason ?? "";
  const submit = node("button", current?uiText("提交修改申请"):uiText("提交补交申请"));
  submit.type = "submit";
  form.className = "requestForm";
  const snapshot = () => JSON.stringify([reason.value, [...items.querySelectorAll("input,select,textarea")].map(field => field.value)]);
  const initial = snapshot();
  const cancel = action(uiText("取消"), async () => {
    if (snapshot() !== initial && !await askDiscard(uiText("当前内容尚未提交，确定取消吗？"))) return;
    closeRecordAction();
  });
  form.canLeave = async () => !submit.disabled && (snapshot() === initial || await askDiscard(uiText("当前内容尚未提交，确定取消吗？")));
  const add = itemEditor.addButton;
  add.onclick = safe(() => itemEditor.add({...blank, shift:itemEditor.entries.at(-1)?.root.readItem().shift || blank.shift}));
  styleButton(submit,"primary");
  const actions = createDialogActions(cancel, submit);
  form.append(node("h3", fmtDate(date) + uiText(" · 申请") + kind), items, add, reason, actions);
  panel.append(form);
  form.onsubmit = safe(async () => {
    if (submit.disabled) return;
    submit.disabled = cancel.disabled = true;
    try {
      if (!await askConfirm(submit.textContent,{confirmLabel:submit.textContent})) return;
      await sendRequest(
        date,
        base,
        [...items.children].map((section) => section.readItem()),
        reason.value,
        drafts,
      );
      await applications(false);
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  });
}
function dateField() {
  const input = createInput("date",uiText("报表日期"),{ariaOnly:true});
  input.value = input.max = today();
  input.required = true;
  return input;
}
function selectRequestDate() {
  const date = dateField();
  const label = createField(uiText("选择你要修改或补交的日期"),date,{className:"requestDateLabel"});
  const next = action(uiText("下一步"), () => {
    if (date.reportValidity()) return requestEditor(date.value);
  });
  next.className = "requestNext";
  $("workflowPanel").replaceChildren(label, next);
}
function appendReport(panel, title, application, items) {
  const container = node("div");
  renderDays(container, expandReport({ ...application, items }), true);
  panel.append(node("strong", title), container);
}
// Approval/application copy text: applicant + type, date, status, content.
function workRequestCopyText(application,name,kind){
 const lines=[name+" · "+kind+" · "+uiText("申请"),fmtDate(application.work_date),
  uiText("状态：")+requestStates[application.status]];
 if(application.request_reason)lines.push(uiText("原因：")+application.request_reason);
 if(application.return_reason)lines.push(uiText("退回原因：")+application.return_reason);
 if(application.cancellation_reason)lines.push(uiText("取消原因：")+uiText(application.cancellation_reason));
 lines.push("");
 application.items.forEach((item,i)=>{
  lines.push((i+1)+"、"+[uiText(item.status),item.hours+uiText("小时"),uiText(item.shift),areaLabel(item.area),item.line].filter(Boolean).join("，"),item.job);
  if(item.note)lines.push(uiText("备注：")+item.note);
 });
 return lines.join("\n");
}
function planRequestCopyText(q,name){
 const lines=[name+" · "+uiText("工作计划")+" · "+uiText("申请"),
  planRangeLabel(q.period_start,q.period_end),
  uiText("状态：")+(requestStates[q.status]||q.status)];
 if(q.reason)lines.push(uiText("原因：")+q.reason);
 if(q.review_note)lines.push(uiText("退回原因：")+q.review_note);
 const before=q.original_items||[],after=q.proposed_items||[];
 if(before.length)lines.push("",uiText("原内容"),...numberedItems(before));
 lines.push("",before.length?uiText("新内容"):uiText("申请内容"),
  ...numberedItems(after));
 return lines.join("\n");
}
const requestStates = {
  pending: uiText("待审批"),
  approved: uiText("已通过"),
  returned: uiText("已退回"),
  cancelled: uiText("已取消"),
};
// Both business types share the review controls; RPCs and data stay separate.
function appendApprovalControls(container,decide){
 const reason=reasonField(uiText("退回原因"));
 const controls=[];
 let busy=false;
 const run=async(decision)=>{
  if(busy)return;
  if(decision==="returned"&&!reason.value.trim()){msg(uiText("请填写退回原因"));reason.focus();return;}
  busy=true;controls.forEach(b=>b.disabled=true);reason.disabled=true;
  try{await decide(decision,decision==="returned"?reason.value.trim():null);}
  finally{busy=false;controls.forEach(b=>b.disabled=false);reason.disabled=false;}
 };
 controls.push(action(uiText("同意"),()=>run("approved"),"success"),action(uiText("退回"),()=>run("returned"),"danger"));
 container.append(reason,createActionRow(controls));
}
function approvalGroup(title,count){
 const group=createFoldCard(title+"（"+count+"）");
 if(!count)group.append(createEmpty(uiText("暂无申请")));
 return group;
}
let applicationRenderSeq = 0;
async function applications(review, filter = "", requestId = null, business = "work") {
  const seq = ++applicationRenderSeq;
  const owner = me.id;
  setRecordAction(review ? "approval" : "applications");
  const panel = $("workflowPanel");
  showLoading(panel,uiText("加载中…"));
  let query = db
    .from("report_requests")
    .select("*")
    .order("requested_at", { ascending: false })
    .order("id");
  query = review
    ? query.eq("status", "pending")
    : query.eq("user_id", me.id).is("applicant_hidden_at", null);
  if (review && !(systemOwner || me.is_admin)) query=query.neq("user_id",me.id);
  if (requestId) query = query.eq("id", requestId);
  if (!review && filter) query = query.eq("status", filter);
  const list = [];
  if(business==="work") for (let offset = 0; ; offset += 500) {
    const page = check(await query.range(offset, offset + 499));
    list.push(...page);
    if (page.length < 500) break;
  }
  const people = review ? await loadEmployeeNames() : [];
  const current = () => seq === applicationRenderSeq && me?.id === owner && activeRecordAction === (review ? "approval" : "applications");
  if (!current()) return;
  for (const p of people) names[p.id] = p.display_name;
  panel.replaceChildren();
  const businessSwitch=createBusinessSwitch({workLabel:uiText("工作记录"),planLabel:uiText("工作计划","plural"),label:review?uiText("报表审批"):uiText("我的申请"),onSelect:safe(key=>applications(review,filter,null,key))});
  businessSwitch.select(business);panel.append(businessSwitch.root);
  if (!review) {
    const status = createSelect(uiText("申请状态"), [["",uiText("全部状态")], ...Object.entries(requestStates)], {ariaOnly:true});
    status.value = filter;
    status.onchange = safe(() => applications(false, status.value,null,business));
    panel.append(status);
  }
  const workPending=review&&business==="work"?approvalGroup(uiText("待审批"),list.length):null;
  if(workPending)panel.append(workPending);
  else if(business==="work"&&!list.length)panel.append(createEmpty(uiText("暂无申请")));
  if (!review) list.sort((a,b) => Number(b.status === "pending") - Number(a.status === "pending"));
  for (const application of list) {
    if (!current()) return;
    const card = createCard();
    const kind = application.base_revision ? uiText("修改") : uiText("补交");
    if (review) workPending.append(card);
    else {
      const wrapper = createCard();
      const details = createFoldCard([fmtDate(application.work_date), kind, requestStates[application.status]].join(" · "), {open:Boolean(requestId)});
      details.append(card);
      wrapper.append(details);
      panel.append(wrapper);
      if (application.status !== "pending") {
        const clear = action(uiText("清除这条信息"), async () => {
          check(await db.rpc("hide_report_request", {request_id: application.id}));
          await applications(false, filter);
          await pending();
        });
        styleClearAction(clear);
        wrapper.append(clear);
      }
    }
    card.append(
      node(
        "strong",
        (names[application.user_id] || me.display_name) +
          " · " +
          kind +
          " · " +
          requestStates[application.status],
      ),
    );
    card.append(node("small", uiText("申请时间：") + usDateTime(application.requested_at, settings.factory_timezone)));
    if (application.reviewed_at) card.append(node("small", uiText("处理时间：") + usDateTime(application.reviewed_at, settings.factory_timezone)));
    if (application.request_reason)
      card.append(node("p", uiText("原因：") + application.request_reason));
    if (application.cancellation_reason)
      card.append(node("p", uiText("取消原因：") + uiText(application.cancellation_reason)));
    if (application.return_reason)
      card.append(node("p", uiText("退回原因：") + application.return_reason));
    if (review && application.base_revision) {
      const original = check(
        await db.rpc("review_original_items", {request_id: application.id}),
      );
      if (!current()) return;
      appendReport(card, uiText("原内容"), application, original);
    }
    appendReport(
      card,
      kind === uiText("修改") ? uiText("新内容") : uiText("申请内容"),
      application,
      application.items,
    );
    let deciding = false;
    const decide = async (decision, reason = null) => {
      if (deciding) return;
      deciding = true;
      const controls = [...card.querySelectorAll("button")].filter(button => !button.disabled);
      controls.forEach(button => button.disabled = true);
      let committed = false;
      try {
        const verb=uiText(decision==="approved"?"同意":decision==="returned"?"退回":"取消申请");
        if (!(await askConfirm(verb+" "+(names[application.user_id]||me.display_name)+" "+fmtDate(application.work_date)+" "+kind+uiText("？"),{cancelLabel:uiText("返回"),confirmLabel:verb,variant:decision==="approved"?"success":"danger"}))) return;
        check(
          await db.rpc("decide_report_request", {
            request_id: application.id,
            decision,
            reason,
          }),
        );
        committed = true;
        await showRecordActions();
        await applications(review, filter);
        await load();
        await pending();
      } finally {
        if (!committed) {
          controls.forEach(button => button.disabled = false);
          deciding = false;
        }
      }
    };
    if (review) {
      appendApprovalControls(card,decide);
    } else if (application.status === "pending")
      card.append(createActionRow(action(uiText("取消申请"), () => decide("cancelled"), "danger")));
    else if (application.items.length && ["returned", "cancelled"].includes(application.status))
      card.append(createActionRow(
        action(uiText("修改后重新申请"), () =>
          requestEditor(application.work_date, application),
        ),
      ));
    copyCard(card,workRequestCopyText(application,names[application.user_id]||me.display_name,kind));
  }
  if(review&&business==="work"&&!requestId&&current()){
    const completed=[];
    for(let offset=0;;offset+=100){
      const page=check(await db.rpc("reviewed_report_requests",{page_size:100,page_offset:offset}));
      if(!current())return;
      completed.push(...page);if(page.length<100)break;
    }
    const history=approvalGroup(uiText("已审批"),completed.length);
    if(completed.length){
      const clearAll=action(uiText("一键清除显示"),async()=>{
        if(!await askConfirm(uiText("清除所有已审批显示信息？"),{cancelLabel:uiText("保留显示"),confirmLabel:uiText("清除显示"),variant:"danger"}))return;
        check(await db.rpc("dismiss_all_report_reviews"));if(current())await applications(true);
      });
      styleClearAction(clearAll);history.append(clearAll);
    }
    for(const q of completed){
      const card=createCard();
      const details=createFoldCard([names[q.user_id]||uiText("员工"),fmtDate(q.work_date),q.base_revision?uiText("修改"):uiText("补交"),requestStates[q.status]].join(" · "));
      if(q.request_reason)details.append(node("p",uiText("原因：")+q.request_reason));
      if(q.return_reason)details.append(node("p",uiText("退回原因：")+q.return_reason));
      appendReport(details,uiText("申请内容"),q,q.items);
      card.append(details);
      const clear=action(uiText("清除这条信息"),async()=>{
        check(await db.rpc("dismiss_report_review",{request_id:q.id}));if(current())await applications(true);
      });
      styleClearAction(clear);card.append(clear);
      copyCard(card,workRequestCopyText(q,names[q.user_id]||uiText("员工"),q.base_revision?uiText("修改"):uiText("补交")));
      history.append(card);
    }
    panel.append(history);
  }
  if(business==="plan" && !requestId && current()){
    const planQueue=node("div");

    panel.append(planQueue);
    const plans=[];
    for(let offset=0;;offset+=100){
      const page=check(await db.rpc(review?"team_plan_requests":"my_plan_requests",{status_filter:review?"pending":filter||null,page_size:100,page_offset:offset}));
      if(!current())return;
      plans.push(...page);if(page.length<100)break;
    }
    if(!plans.length)planQueue.append(createEmpty(uiText("暂无申请")));
    const history=createFoldCard(uiText("已审批"));
    if(review){
      const completed=[];
      for(const status of ["approved","returned"]){
        for(let offset=0;;offset+=100){
          const page=check(await db.rpc("team_plan_requests",{status_filter:status,page_size:100,page_offset:offset}));
          if(!current())return;
          completed.push(...page);if(page.length<100)break;
        }
      }
      completed.sort((a,b)=>String(b.reviewed_at).localeCompare(String(a.reviewed_at)));
      if(completed.length){
        const clearAll=action(uiText("一键清除显示"),async()=>{
          if(!await askConfirm(uiText("清除所有已处理计划信息？"),{cancelLabel:uiText("保留显示"),confirmLabel:uiText("清除显示"),variant:"danger"}))return;
          check(await db.rpc("dismiss_all_plan_reviews"));await applications(true,"",null,"plan");
        });
        styleClearAction(clearAll);history.append(clearAll);
      }else history.append(createEmpty(uiText("暂无申请")));
      plans.push(...completed);
    }
    const pendingGroup=approvalGroup(uiText("待审批"),plans.filter(q=>q.status==="pending").length);
    if(review)planQueue.append(pendingGroup);
    for(const q of plans){
      const card=createCard();
      const details=createFoldCard([names[q.user_id]||me.display_name,planRangeLabel(q.period_start,q.period_end),requestStates[q.status]||q.status].join(" · "));
      details.append(renderPlanComparison(q));
      if(q.reason)details.append(node("p",uiText("原因：")+q.reason));
      if(q.review_note)details.append(node("p",uiText("退回原因：")+q.review_note));
      if(review&&q.status==="pending"){
        appendApprovalControls(details,async(decision,reason)=>{
          const verb=uiText(decision==="approved"?"同意":"退回");
          if(!await askConfirm(verb+" "+(names[q.user_id]||me.display_name)+" "+planRangeLabel(q.period_start,q.period_end)+" "+uiText(q.base_revision?"修改":"补交")+uiText("？"),{cancelLabel:uiText("返回"),confirmLabel:verb,variant:decision==="approved"?"success":"danger"}))return;
          check(await db.rpc("decide_plan_request",{request_id:q.id,decision,note:reason}));
          await applications(true,"",null,"plan");await pending();
        });
      }
      card.append(details);
      if(!review&&q.status==="returned"){
        card.append(createActionRow(action(uiText("修改后重新申请"),async()=>{
          const itemEditor=createItemListEditor({
            createField:(value="")=>{
              const field=document.createElement("textarea");field.value=value;field.maxLength=10000;
              field.setAttribute("aria-label",uiText("计划内容"));
              const row=document.createElement("div"),label=document.createElement("label");
              label.append(document.createTextNode(""),field);row.append(label);
              return {root:row,field,label};
            },
            minItems:0,safe,removeLabel:uiText("删除此项"),addLabel:uiText("新增一项"),
            renumber:entries=>entries.forEach((entry,i)=>{
              entry.data.label.firstChild.textContent=uiText("第")+(i+1);
            }),
            initial:(q.proposed_items||[]).map(item=>item.content),
          });
          const fields=()=>itemEditor.entries.map(e=>e.data.field);
          const editor=document.createElement("div");
          if(q.review_note)editor.append(node("p",uiText("退回原因：")+q.review_note));
          editor.append(itemEditor.root,itemEditor.addButton);
          const reason=document.createElement("textarea");reason.placeholder=uiText("原因（选填）");
          const initialFields=JSON.stringify(fields().map(f=>f.value));
          const ok=await confirmDialog(uiText("修改后重新申请"),
            uiText("修改内容经审批通过后才生效。"),
            {fields:[editor,reason],cancelLabel:uiText("取消"),confirmLabel:uiText("提交申请"),
             canClose:()=>(JSON.stringify(fields().map(f=>f.value))===initialFields&&!reason.value.trim())||askDiscard(),
             validate:()=>{if(!fields().length||fields().some(f=>!f.value.trim())){
               return uiText("计划内容不能为空");}return true;}});
          if(!ok)return;
          const proposed=fields().map(f=>({content:f.value.trim()}));
          check(await db.rpc("request_plan_change",{starts:q.period_start,ends:q.period_end,
            expected_revision:q.base_revision,proposed,reason:reason.value.trim()||null}));
          msg(uiText("已提交审批"));
          await applications(false,filter,null,"plan");await pending();
        })));
      }
      if(!review&&["approved","returned"].includes(q.status)){
        const clear=action(uiText("清除这条信息"),async()=>{
          check(await db.rpc("dismiss_plan_result",{request_id:q.id}));
          await applications(false,filter,null,"plan");await pending();
        });
        styleClearAction(clear);
        card.append(clear);
      }
      copyCard(card,planRequestCopyText(q,names[q.user_id]||me.display_name));
      if(review&&["approved","returned"].includes(q.status)){
        const clear=action(uiText("清除这条信息"),async()=>{
          check(await db.rpc("dismiss_plan_review",{request_id:q.id}));await applications(true,"",null,"plan");
        });
        styleClearAction(clear);
        card.append(clear);history.append(card);
      }else (review?pendingGroup:planQueue).append(card);
    }
    if(review)planQueue.append(history);
  }
}
// Employee-name lookups coalesce while in flight, keyed by owner (and the
// active-only variant): parallel panels share one profiles scan instead of
// each starting their own, and an account switch never merges into the
// previous owner's flight. Callers only read the shared array.
const employeeNameFlights = new Map();
function loadEmployeeNames(activeEmployeesOnly = false) {
  const owner = me?.id;
  const key = owner + ":" + (activeEmployeesOnly ? "active" : "all");
  const existing = employeeNameFlights.get(key);
  if (existing) return existing;
  const flight = (async () => {
    const people = [];
    for (let start = 0; ; start += 500) {
      let query = db.from("profiles").select("id,display_name");
      if (activeEmployeesOnly) query = query.eq("active", true).neq("id", owner);
      const page = check(await query.order("display_name").order("id").range(start, start + 499));
      people.push(...page);
      if (page.length < 500) return people;
    }
  })();
  employeeNameFlights.set(key, flight);
  const clear = () => { if (employeeNameFlights.get(key) === flight) employeeNameFlights.delete(key); };
  flight.then(clear, clear);
  return flight;
}
let sentTaskSeq=0;
async function sentTasks(business="work") {
  if(!me||!teamPermission("can_assign_tasks"))return;
  const seq=++sentTaskSeq,owner=me.id,isPlan=business==="plan";
  // This can also be reached as the only available management entry.
  const panel=$("workflowPanel");
  showLoading(panel,uiText("加载中…"));
  const actionAtOpen=activeRecordAction;
  const visible=()=>seq===sentTaskSeq&&me?.id===owner&&activeRecordAction===actionAtOpen&&!panel.hidden;
  const businessSwitch=createBusinessSwitch({
    workLabel:uiText("工作记录"),
    planLabel:uiText("工作计划","plural"),
    label:uiText("催办记录"),
    onSelect:safe(async key=>{if(key!==business)await sentTasks(key);})
  });
  businessSwitch.select(business);
  panel.replaceChildren(businessSwitch.root);
  for(const p of await loadEmployeeNames())names[p.id]=p.display_name;
  if(!visible())return;

  for(let offset=0;;offset+=100){
    let page;
    if(isPlan){
      page=check(await db.rpc("plan_task_history",{page_size:100,page_offset:offset}));
    }else{
      let query=db.from("report_task_history").select("*").order("created_at",{ascending:false}).order("id");
      if(!systemOwner)query=query.eq("requested_by",owner);
      page=check(await query.range(offset,offset+99));
    }
    if(!visible())return;
    if(!offset&&!page.length)panel.append(createEmpty(uiText("暂无催办记录")));
    for(const task of page){
      const card=createCard();
      const status=isPlan?(task.cancelled_at?"已取消":task.completed_at?"已完成":"待处理"):task.task_status;
      const date=isPlan?planRangeLabel(task.period_start,task.period_end):fmtDate(task.work_date);
      card.append(node("strong",[names[task.user_id]||uiText("员工"),date,
        task.task_type==="revision"?uiText("修改"):uiText("补交"),uiText(status)].join(" · ")),
        node("small",uiText("发送时间：")+usDateTime(task.created_at,settings.factory_timezone)));
      if(task.reason)card.append(node("p",task.reason));
      if(!task.completed_at&&!task.cancelled_at&&status!=="已取消"){
        const cancel=action(uiText("取消催办"),async()=>{
          if(!visible()||cancel.disabled)return;
          cancel.disabled=true;
          try{
            if(!await askConfirm(uiText("取消催办")+"？",{cancelLabel:uiText("保留催办"),confirmLabel:uiText("取消催办"),variant:"danger"}))return;
            if(!visible())return;
            check(await db.rpc(isPlan?"cancel_plan_task":"cancel_report_task",{task_id:task.id}));
            if(visible())await sentTasks(business);
          }finally{cancel.disabled=false;}
        });
        card.append(createActionRow(cancel));
      }
      copyCard(card,[
        (names[task.requested_by]||(task.requested_by===owner?me.display_name:uiText("催办人")))
         +" · "+uiText("催办")+" · "+(names[task.user_id]||uiText("员工")),
        date+" · "+(task.task_type==="revision"?uiText("修改"):uiText("补交"))+" · "+uiText(status),
        uiText("发送时间：")+usDateTime(task.created_at,settings.factory_timezone),
        ...(task.reason?["",task.reason]:[])].join("\n"));
      panel.append(card);
    }
    if(page.length<100)break;
  }
}

let delegationSeq=0;
async function editDelegations(destination) {
  const panel=destination instanceof HTMLElement?destination:$("workflowPanel");
  if(!me.is_admin) return;
  const seq=++delegationSeq,owner=me.id,actionAtOpen=activeRecordAction;
  const current=()=>seq===delegationSeq&&me?.id===owner
    &&(panel!==$("workflowPanel")||activeRecordAction===actionAtOpen);
  showLoading(panel,uiText("加载中…"));
  const people=(await allById(()=>db.from("profiles").select("*"),"id")).filter(p=>p.active&&!p.is_admin&&p.id!==me.id&&!p.retired_at);
  if(!current())return;
  const byId=new Map(people.map(p=>[p.id,p]));
  const names=new Map(people.map(p=>[p.id,p.display_name]));
  panel.replaceChildren();
  function field(label,choices,placeholder){
    const select=createSelect(null,[[ "",placeholder],...choices],{ariaOnly:true});
    panel.append(createField(label,select));return select;
  }
  const recipient=field(uiText("获得权限的员工"),names,uiText("请选择员工"));
  const permission=field(uiText("授权事项"),grantGroups.map(group=>[group.id,uiText(group.label)]),uiText("请选择授权事项"));
  // Same locking as the employee card: leader-fixed groups cannot be
  // re-granted to a leader, identity groups cannot go to ordinary
  // employees, and administrator-only capabilities are not offered at all.
  const syncGrantOptions=()=>{
    const person=byId.get(recipient.value);
    for(const option of permission.options){
      const group=grantGroups.find(g=>g.id===option.value);
      if(!group) continue;
      const fixed=person?.is_leader&&group.leaderFixed;
      const identityOnly=person&&!person.is_leader&&group.identity;
      option.disabled=!person||Boolean(fixed||identityOnly);
      option.textContent=uiText(group.label)+(fixed?"（"+uiText("领导自带")+"）":identityOnly?"（"+uiText("仅领导")+"）":"");
    }
    if(permission.selectedOptions[0]?.disabled) permission.value="";
  };
  const grantButton=action(uiText("授予权限"),async()=>{
    if(!recipient.value||!permission.value)return;
    check(await db.rpc("set_operation_grant_group",{recipient:recipient.value,grant_group:permission.value,enabled:true}));
    await editDelegations(panel);msg(uiText("权限已保存"));
  });
  const syncGrantButton=()=>{grantButton.disabled=!recipient.value||!permission.value;};
  recipient.addEventListener("change",()=>{syncGrantOptions();syncGrantButton();});
  permission.addEventListener("change",syncGrantButton);
  syncGrantOptions();syncGrantButton();
  panel.append(createActionRow(grantButton));
  const grants=check(await db.rpc("list_operation_grants"));
  if(!current())return;
  // Group rows by recipient and merged group; legacy administrator-only
  // rows stay visible individually so they can be revoked here.
  const grouped=new Map();
  for(const grant of grants){
    const group=grantGroupByCapability[grant.capability];
    const key=grant.recipient+"|"+(group?group.id:grant.capability);
    if(!grouped.has(key))grouped.set(key,{recipient:grant.recipient,display_name:grant.display_name,group,capability:grant.capability});
  }
  for(const entry of grouped.values()){
    const line=node("div");line.className="uiRow";
    const grantActions=node("div");grantActions.className="uiActions uiActions--inline";
    const label=entry.group?uiText(entry.group.label):(reportLabels[entry.capability]||entry.capability);
    line.append(node("span",[names.get(entry.recipient)||entry.display_name,label].join(" · ")),grantActions);
    grantActions.append(action(uiText("收回"),async()=>{
      if(entry.group) check(await db.rpc("set_operation_grant_group",{recipient:entry.recipient,grant_group:entry.group.id,enabled:false}));
      else check(await db.rpc("set_operation_grant",{recipient:entry.recipient,capability:entry.capability,enabled:false}));
      await editDelegations(panel);msg(uiText("权限已保存"));
    }));
    panel.append(line);
  }
}
async function assignTasks(business="work") {
  if(!me||!teamPermission("can_assign_tasks"))return;
  showLoading($("workflowPanel"),uiText("加载中…"));
  const owner=me.id;
  const people=[];
  for(let start=0;;start+=500){
    const page=check(await db.rpc("task_recipients").order("display_name").order("employee_id").range(start,start+499));
    people.push(...page);
    if(me?.id!==owner||activeRecordAction!=="assign")return;
    if(page.length<500) break;
  }
  if(!people.length){
    $("workflowPanel").replaceChildren(createEmpty(uiText("暂无可选择的员工")));
    return;
  }
  const employeeList=createCheckboxList(
    people.map(person=>({value:person.employee_id,label:person.display_name})),
    {legend:uiText("选择员工（可多选）")});
  const employees=employeeList.root, checks=employeeList.checks;
  const panel = $("workflowPanel"), form = node("div");
  form.className = "requestForm reminderForm";
  const dates = node("div");
  dates.className = "reminderDates";
  const reason = reasonField(uiText("要求修改或补交原因"));
  const dateInputs = () => [...dates.querySelectorAll("input")];
  const initialRange=defaultWorkPlanRange(today());
  const initialDay=today();
  const isPlan=business==="plan";
  const businessSwitch=createBusinessSwitch({workLabel:uiText("工作记录"),planLabel:uiText("工作计划","plural"),label:uiText("催办"),onSelect:safe(async key=>{
    if(key===business||!await form.canLeave())return;
    await assignTasks(key);
  })});
  businessSwitch.select(business);
  let sending = false, sent = false;
  const cancel = action(uiText("取消"), async () => {
    if (!(await form.canLeave())) return;
    closeRecordAction();
  }, "secondary");
  const submit = action(uiText("发送通知"), async () => {
    if (sending) return;
    const chosen = checks.filter(field=>field.checked).map(field=>field.value);
    const inputs = dateInputs(), values = inputs.map(input=>input.value);
    if (!chosen.length || !inputs.every(input=>input.reportValidity())) return;
    if (!isPlan && new Set(values).size !== values.length) throw Error(uiText("日期不能重复"));
    if(isPlan)workPlanRange(values[0],values[1]);
    sending = true;
    try {
      let added,total;
      if(isPlan){
        added=check(await db.rpc("assign_plan_tasks",{employees:chosen,starts:values[0],ends:values[1],reason:reason.value}));
        total=chosen.length;
      }else{
        // The report RPC is void; count already-open reminders first so a
        // duplicate send is reported instead of silently doing nothing.
        const open=check(await db.from("report_tasks").select("user_id,work_date")
          .in("user_id",chosen).in("work_date",values).is("completed_at",null));
        const existing=new Set(open.map(t=>t.user_id+"|"+t.work_date));
        total=chosen.length*values.length;
        added=total-existing.size;
        check(await db.rpc("assign_team_tasks", {employees:chosen, dates:values, reason:reason.value}));
      }
      sent = true;
      // Stay in 管理/报表催办 with a fresh form; never bounce to 团队报表.
      await assignTasks(business);
      msg(uiText(added===0?"该催办已存在，未重复发送"
        :added<total?"已通知员工，部分催办已存在，未重复发送":"已通知员工"));
    } finally { sending = false; sync(); }
  }, "primary");
  const duplicateHint=node("p");duplicateHint.className="uiError";
  duplicateHint.setAttribute("role","alert");
  function sync() {
    const inputs = dateInputs(), values = inputs.map(input=>input.value);
    const duplicate = !isPlan && new Set(values).size!==values.length;
    duplicateHint.textContent = duplicate ? uiText("日期不能重复，请删除重复日期") : "";
    submit.disabled = sending || !checks.some(field=>field.checked) || !inputs.every(input=>input.validity.valid) || (isPlan ? values.length!==2||values[1]<values[0] : duplicate);
    dates.querySelectorAll("button").forEach(button=>button.hidden=inputs.length===1);
  }
  const dateEditor=createItemListEditor({
    createField:()=>{
      const input=dateField();
      input.addEventListener("input",sync);
      input.addEventListener("change",sync);
      const row=node("div");row.className="uiItemRow";
      row.append(input);
      return {root:row,input};
    },
    minItems:1,hideRemoveWhenMin:true,safe,onDirty:sync,
    removeText:"×",removeVariant:"danger",removeAriaLabel:uiText("移除日期"),
    addLabel:uiText("增加日期"),
  });
  dates.append(dateEditor.root);
  form.canLeave=async()=>!sending && (sent || !(checks.some(field=>field.checked)||reason.value||(isPlan ? dateInputs().some(input=>input.value!==initialRange.start) : dateInputs().length>1||dateInputs().some(input=>input.value!==initialDay))) || await askDiscard(uiText("当前内容尚未提交，确定取消吗？")));
  checks.forEach(field=>field.addEventListener("change",sync));
  const hint=node("div",uiText("选择要求员工修改或补交的日期"));
  hint.className="requestDateLabel";
  const actions=createDialogActions(cancel,submit);
  form.append(businessSwitch.root,employees,hint,dates);
  if(isPlan){
    hint.textContent=uiText("选择要求修改或补交的计划日期范围");
    const range=createDateRange({startLabel:uiText("开始日期"),
      endLabel:uiText("结束日期"),
      startValue:initialRange.start,endValue:initialRange.start,required:true,
      className:"dateQueryRange",onChange:sync});
    range.start.oninput=range.end.oninput=sync;
    dates.append(range.root);
  }else{
    form.append(dateEditor.addButton,duplicateHint);dateEditor.add();
  }
  form.append(reason,actions);panel.replaceChildren(form);sync();
}
let activeRecordAction = "", recordNav = null, managementDropdown = null, recordActionItems = [];
// Personal actions (修改与补交/我的申请) sit under the main nav on 我的记录
// as buttons. Management actions live at the top of the 管理 area in one
// dropdown row: collapsed it shows the first item （报表审批， with its pending
// count in red) and no content; choosing an item opens that content below.
// The report page itself keeps only the work/plan switch, filters and export.
function placeRecordActions(management) {
  const group = $("recordActionGroup");
  if (management) $("admin").prepend(group);
  else document.querySelector("nav").after(group);
}
function syncRecordActionBar() {
  $("recordActions").hidden = !recordActionItems.length;
}
function setRecordAction(key) {
  activeRecordAction = key;
  $("recordActionGroup").classList.toggle("expanded", Boolean(key));
  managementDropdown?.select(key);
  if (!managementDropdown) {
    recordNav=createSegmentedNav(
      [...$("recordActions").querySelectorAll("[data-record-action]")]
       .map(button=>({key:button.dataset.recordAction,button})),
      {root:$("recordActions"),className:""});
    recordNav.select(key);
    for (const button of $("recordActions").querySelectorAll("[data-record-action]"))
      button.setAttribute("aria-expanded", String(button.dataset.recordAction === key));
  }
}
function closeRecordAction() {
  applicationRenderSeq++;
  $("workflowPanel").replaceChildren();
  $("managementPanel").replaceChildren();
  $("managementPanel").hidden = true;
  $("recordList").hidden = false;
  setRecordAction("");
}
async function runRecordAction(item) {
  const form = $("workflowPanel").querySelector(".requestForm");
  if (form?.canLeave && !(await form.canLeave())) return;
  if (activeRecordAction === item.key) { closeRecordAction(); return; }
  closeRecordAction();
  setRecordAction(item.key);
  try { await item.handler(); }
  catch (error) { closeRecordAction(); throw error; }
}
function recordAction(item) {
  const button = action(item.title, () => runRecordAction(item));
  styleButton(button, "navigation");
  button.dataset.recordAction = item.key;
  button.setAttribute("aria-pressed", String(activeRecordAction === item.key));
  button.setAttribute("aria-expanded", String(activeRecordAction === item.key));
  return button;
}
async function showRecordActions() {
  const bar = $("recordActions");
  managementDropdown?.destroy(); bar.replaceChildren();
  managementDropdown = null;
  recordActionItems = [];
  // Sync the action row only after the actions exist, on every exit below, so
  // a view-only employee does not get an empty management row.
  placeRecordActions(team);
  if (!team) {
    if (me.active) recordActionItems.push({key:"revision",title:uiText("修改与补交"),handler:selectRequestDate});
    recordActionItems.push({key:"applications",title:uiText("我的申请"),handler:() => applications(false)});
    bar.append(...recordActionItems.map(recordAction));
    syncRecordActionBar();
    setRecordAction(recordActionItems.some(item=>item.key===activeRecordAction) ? activeRecordAction : "");
    return;
  }
  // 报表审批 first: it is the collapsed dropdown's displayed item.
  if (teamPermission("can_approve_reports")) recordActionItems.push({
    key:"approval", title:uiText("报表审批"),
    count:approvalOwner === me.id ? approvalCount : "?",
    handler:() => { showApprovalPanel(); return applications(true); }});
  if (teamPermission("can_assign_tasks")) recordActionItems.push(
    {key:"assign",title:uiText("报表催办"),handler:assignTasks},
    {key:"sent",title:uiText("催办记录"),handler:sentTasks});
  if (me.is_admin) recordActionItems.push({key:"delegations",title:uiText("授权员工"),handler:editDelegations});
  if (teamPermission("can_restore_reports")) recordActionItems.push(
    {key:"recycle",title:uiText("报表回收站"),handler:()=>openManagement("recycle")},
    {key:"planRecycle",title:uiText("计划回收站"),handler:()=>openManagement("planRecycle")});
  if (!me.is_admin && teamPermission("can_purge_reports")) recordActionItems.push(
    {key:"purgePanel",title:uiText("报表永久删除"),handler:()=>openManagement("purgePanel")},
    {key:"planPurgePanel",title:uiText("计划永久删除"),handler:()=>openManagement("planPurgePanel")});
  if (teamPermission("can_read_logs")) recordActionItems.push(
    {key:"logs",title:uiText("操作日志"),handler:()=>openManagement("logs")});
  if (teamPermission("can_manage_reports")) recordActionItems.push(
    {key:"open",title:uiText("报表管理"),handler:() => openManagement("open")},
    {key:"openPlans",title:uiText("计划管理"),handler:() => openManagement("openPlans")});
  if (recordActionItems.length) {
    managementDropdown = createActionDropdown(recordActionItems, {
      label:uiText("选择管理功能"),
      formatCount:count => uiText("（") + count + uiText("）"),
      onSelect:safe(key => {
        const item = recordActionItems.find(entry=>entry.key===key);
        if (item) return runRecordAction(item);
      })});
    bar.append(managementDropdown.root);
  }
  syncRecordActionBar();
  setRecordAction(recordActionItems.some(item=>item.key===activeRecordAction) ? activeRecordAction : "");
  if (teamPermission("can_approve_reports")) {
    try { await refreshApprovalNotice(); }
    catch (error) {
      // A failed count must not block the management area; ? marks the
      // count as unknown instead of a misleading （0）.
      if (approvalOwner !== me.id) managementDropdown?.update("approval",{count:"?"});
      msg(translateError(error.message));
    }
  }
}
function showApprovalPanel() {
  $("managementPanel").hidden = true;
  $("managementPanel").replaceChildren();
  $("recordList").hidden = true;
}
async function openManagement(section) {
  team = true;
  view("admin");
  $("recordList").hidden = true;
  $("workflowPanel").replaceChildren();
  $("managementPanel").hidden = false;
  setRecordAction(section);
  await showRecordActions();
  await management[section]();
}
let approvalRefresh = 0, approvalCount = 0, approvalOwner = null;
// Coalesced with a trailing rerun (see coalesceAsync): the 30s timer, page
// entries and post-decision refreshes share one flight, and a call landing
// mid-flight still gets a fresh count from the trailing run.
const refreshApprovalNotice = coalesceAsync(refreshApprovalNoticeOnce);
async function refreshApprovalNoticeOnce() {
  const serial = ++approvalRefresh;
  const panel = $("approvalNotice");
  if (!me || !teamPermission("can_approve_reports")) { approvalCount = 0; approvalOwner = null; panel.hidden = true; return; }
  const owner = me.id;
  let query = db.from("report_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
  if (!(systemOwner || me.is_admin)) query=query.neq("user_id",me.id);
  const result = await query;
  check(result);
  let planCount=0;
  for(let offset=0;;offset+=100){
    const page=check(await db.rpc("team_plan_requests",{status_filter:"pending",page_size:100,page_offset:offset}));
    planCount+=page.length;if(page.length<100)break;
  }
  const total=(result.count||0)+planCount;
  if (serial !== approvalRefresh || me?.id !== owner || !teamPermission("can_approve_reports")) return;
  approvalOwner = owner; approvalCount = total;
  panel.hidden = !total;
  $("approvalCount").textContent = total || "";
  if (team) managementDropdown?.update("approval",{count:total});
}
$("approvalNotice").onclick = safe(async () => {
  const form = $("workflowPanel").querySelector(".requestForm");
  if (form?.canLeave && !(await form.canLeave())) return;
  team = true;
  view("admin");
  await showRecordActions();
  setRecordAction("approval");
  showApprovalPanel();
  await applications(true);
});
// Shared acknowledgment dialog: opening and closing never mark a notice as read.
function showAcknowledgmentDialog({title,body,owner,onRead}){
  if(me?.id!==owner)return;
  let busy=false;
  const read=action(uiText("已阅读"),async()=>{
    if(busy||me?.id!==owner)return;
    busy=true;
    try{
      await onRead();
      dialog.close();
      if(me?.id===owner)await pending();
    }finally{busy=false;}
  },"primary");
  const {dialog,show}=createDialog(title,body,
   {closeLabel:uiText("关闭"),canClose:()=>!busy,size:"lg",footer:[read]});
  show();
}
let pendingSeq=0;
// Same coalescing as the approval count: bursts of pending() after a
// mutation collapse into the in-flight run plus one trailing rerun, so
// reminders always settle on post-mutation state without parallel scans.
const pending = coalesceAsync(pendingOnce);
async function pendingOnce() {
  if(!me)return;
  const seq=++pendingSeq,owner=me.id,includePlans=!planTab.hidden;
  const current=()=>seq===pendingSeq&&me?.id===owner;
  const planResults=async()=>{
    const rows=[];
    for(let offset=0;current();offset+=100){
      const page=check(await db.rpc("my_unread_plan_results",{page_size:100,page_offset:offset}));
      rows.push(...page);if(page.length<100)break;
    }
    return rows;
  };
  const [approval,workTasks,workResults,planTasks,planDrafts,unreadPlans,unreadPublications,pendingWork,pendingPlans]=await Promise.allSettled([
    refreshApprovalNotice(),
    db.from("report_task_history").select("*").eq("user_id",owner).eq("task_status","待处理").order("work_date").then(check),
    db.from("report_requests").select("id,work_date,request_type,status,cancellation_reason,return_reason")
      .eq("user_id",owner).is("result_read_at",null).is("applicant_hidden_at",null)
      .or("status.in.(approved,returned),and(status.eq.cancelled,cancellation_reason.not.is.null)")
      .order("reviewed_at",{ascending:false}).limit(50).then(check),
    includePlans?db.rpc("my_plan_tasks").then(check):Promise.resolve([]),
    includePlans?db.rpc("my_plan_drafts").then(check):Promise.resolve([]),
    includePlans?planResults():Promise.resolve([]),
    db.rpc("my_unread_publications").then(check),
    db.from("report_requests").select("work_date").eq("user_id",owner).eq("status","pending").then(check),
    includePlans?db.rpc("my_plan_requests",{status_filter:"pending",page_size:100,page_offset:0}).then(check):Promise.resolve([])
  ]);
  if(!current())return;
  const failure=[workTasks,workResults,planTasks,planDrafts,unreadPlans,unreadPublications].find(r=>r.status==="rejected");
  // Retain the previous reminder panel if a query fails; never represent failure as zero reminders.
  if(failure)throw failure.reason;
  // A reminder already answered by a pending makeup/revision request is
  // done from the employee side; hide its banner until review decides.
  const pendingWorkDates=new Set((pendingWork.value||[]).map(r=>r.work_date));
  const list=workTasks.value.filter(t=>!pendingWorkDates.has(t.work_date));
  const pendingPlanPeriods=new Set((pendingPlans.value||[]).map(r=>r.period_start+"|"+r.period_end));
  const panel = $("pendingNotice"), next = document.createElement("div");
  // Assemble off-screen and swap once: the previous reminders stay visible
  // while fresh ones are built, and any failure above leaves them intact.
  for (const task of list) {

    next.append(
      action(
        (task.task_type === "revision" ? uiText("要求修改：") : uiText("要求补交：")) +
          fmtDate(task.work_date) +
          (task.reason ? " · " + task.reason : ""),
        async () => {
          await openRecords(false);
          await requestEditor(task.work_date);
        },
      ),
    );
  }
  const results=workResults.value;
  for (const result of results) {
    const reason = result.return_reason || uiText(result.cancellation_reason);
    const label = [fmtDate(result.work_date), result.request_type === "revision" ? uiText("修改") : uiText("补交"),
      requestStates[result.status], reason].filter(Boolean).join(" · ");
    next.append(action(label, async () => {
      const owner=me.id;
      const report=check(await db.from("report_requests").select("*").eq("id",result.id).eq("user_id",owner).single());
      if(me?.id!==owner)return;
      const body=node("div");
      appendReport(body,uiText("申请内容"),report,report.items);
      const reason=report.return_reason||uiText(report.cancellation_reason);
      if(reason)body.append(node("p",uiText("原因：")+reason));
      showAcknowledgmentDialog({title:label,body,owner,onRead:async()=>{
        check(await db.rpc("read_report_result",{request_id:result.id}));
      }});
    }));
  }
  if(includePlans&&!planTab.hidden){
    const tasks=planTasks.value.filter(t=>!pendingPlanPeriods.has(t.period_start+"|"+t.period_end));
    for(const task of tasks){
      const label=uiText("工作计划","plural")+" · "+uiText(task.task_type==="revision"?"要求修改：":"要求补交：")+planRangeLabel(task.period_start,task.period_end)+(task.reason?" · "+task.reason:"");
      next.append(action(label,async()=>{
        if(!me?.active||planTab.hidden||planSave.disabled||ownerEmailBusy)return;
        const owner=me.id;
        if(planContent.value.trim()&&(planStart.value!==task.period_start||planEnd.value!==task.period_end)){
          if(!await askDiscard(uiText("有未保存的计划，确定放弃吗？")))return;
          planContent.value="";planSaveAttempt=null;
        }
        if(me?.id!==owner)return;
        // Use the same navigation path as the normal tab; it guards unsaved settings.
        planTab.click();
        if(planSection.hidden)return;
        planStart.value=task.period_start;planEnd.value=task.period_end;
        syncPlanRange();await refreshPlanDrafts();
        planStart.scrollIntoView({block:"nearest"});
      }));
    }
    const drafts=planDrafts.value;
    if(drafts.length){
      next.append(action(uiText("未提交计划")+"："+drafts.length,()=>planTab.click()));
    }
    const results=unreadPlans.value;
    for(const result of results){
      const label=[uiText("工作计划审批结果"),planRangeLabel(result.period_start,result.period_end),requestStates[result.status]||result.status].join(" · ");
      next.append(action(label,async()=>{
        const owner=me?.id;
        if(!owner)return;
        const body=renderPlanComparison(result);
        if(result.reason)body.append(node("p",uiText("原因：")+result.reason));
        if(result.review_note)body.append(node("p",uiText("退回原因：")+result.review_note));
        showAcknowledgmentDialog({title:label,body,owner,onRead:async()=>{
          check(await db.rpc("read_plan_result",{request_id:result.id}));
        }});
      }));
    }
  }

  for(const item of unreadPublications.value){
    const label=[publicationKinds[item.kind].title(),publicationSummary(item.kind,item),
      item.is_updated?uiText("已更新，请重新阅读")
                     :uiText("未读")].join(" · ");
    next.append(action(label,async()=>{
      if(!me?.active||ownerEmailBusy)return;
      await openPublication(item.kind,item.id,item.version);
    }));
  }
  if(approval.status==="rejected")throw approval.reason;
  panel.replaceChildren(...next.childNodes);
  panel.hidden = !panel.children.length;
}
const management = createReportManagement({
  db,
  profile: () => me,
  loadEmployeeNames,
  teamPermission,
  check,
  safe,
  today,
  factoryTimeZone,
  notify: msg,
  renderReport: (container, report, name) => {
    names[report.user_id] = name;
    const content = node("div");
    renderDays(content, expandReport(report), true);
    container.append(content);
  },
  renderPlan: (container, plan) => {
    plan.items.forEach((item, i) => container.append(planRecordItem(item.content, i)));
  },
  planRangeLabel,
  async reauthenticate(password, challenge, confirmation) {
    const email = check(await db.auth.getUser()).user.email;
    const verifier = createClient(projectUrl, publishableKey, {
      global: requestOptions,
      auth: {
        storageKey: "acf-reset-verification",
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    check(await verifier.auth.signInWithPassword({ email, password }));
    try {
      check(
        await verifier.rpc("reset_report_system", {
          challenge_id: challenge,
          confirmation,
        }),
      );
    } finally {
      await verifier.auth.signOut({ scope: "local" });
    }
  },
  onChanged: async () => { if(team && teamPermission("can_view_team_reports")) await load(); await pending(); },
  onReset: () => location.reload(),
});
$("catalogCleanup").onclick=safe(async()=>{
  const select=$("cleanupEmployee");
  select.replaceChildren();
  for(let start=0;;start+=500){
    const page=check(await db.rpc("cleanup_employees").order("employee_id").range(start,start+499));
    for(const person of page) select.add(new Option(person.display_name,person.employee_id));
    if(page.length<500) break;
  }
  $("cleanupForm").hidden=false;
});
$("cleanupForm").onsubmit=safe(async()=>{
  const select=$("cleanupEmployee");
  const args={employee:select.value,day:$("cleanupDay").value,field:$("cleanupKind").value,label:$("cleanupValue").value.trim()};
  const p=check(await db.rpc("preview_catalog_cleanup",args));
  if(!(p.drafts+p.versions+p.requests+p.recycled)){msg(uiText("该范围没有匹配记录"));return;}
  const impact=select.selectedOptions[0].text+" · "+fmtDate(args.day)+" · "+args.label+uiText("\n草稿 ")+p.drafts+uiText(" 条，有效报表 ")+p.live_items+uiText(" 项，历史及当前版本 ")+p.versions+uiText(" 份，申请 ")+p.requests+uiText(" 份，回收记录 ")+p.recycled+uiText(" 条。")+
    (p.empty_report?uiText(" 清理后当天有效报表为空。"):"")+uiText(" 匹配的项目将永久移除，将取消 ")+p.pending_cancellations+uiText(" 份待审批申请。旧项目无编号且字段不匹配时保留。账号、其他人员和其他日期保留。");
  if(!await askConfirm(impact,{cancelLabel:uiText("取消清理"),confirmLabel:uiText("继续清理"),variant:"danger"})) return;
  const confirmation=await askInput(uiText("输入「确认清理」执行本次清理"),"","text",{cancelLabel:uiText("取消清理"),confirmLabel:uiText("执行清理"),variant:"danger"});
  if(confirmation!==uiText("确认清理")) return;
  check(await db.rpc("execute_catalog_cleanup",{...args,fingerprint:p.fingerprint,confirmation:"确认清理"}));
  location.reload();
});
$("manageReset").onclick = safe(() => management.reset());
let visibleRefreshPromise=null;
async function refreshVisibleReports(){
  if(!me||document.hidden||$("app").hidden)return;
  if(visibleRefreshPromise)return visibleRefreshPromise;
  visibleRefreshPromise=refreshVisibleReportsOnce();
  try{await visibleRefreshPromise;}finally{visibleRefreshPromise=null;}
}
async function refreshVisibleReportsOnce() {
  const owner=me.id;
  const [profileResult,permissionsResult,generationResult]=await Promise.all([
    db.from("profiles").select("*").eq("id",owner).maybeSingle(),
    db.rpc("my_report_capabilities"),db.rpc("report_generation")
  ]);
  if(me?.id!==owner||document.hidden)return;
  const profile=check(profileResult);
  if (!profile || ["active", "is_admin", "is_leader"].some(key => profile[key] !== me[key])) {
    location.reload();
    return;
  }
  const permissions=check(permissionsResult);
  if (permissions.slice().sort().join() !== reportCapabilities.slice().sort().join()) {
    location.reload(); return;
  }
  const current=check(generationResult);
  if (current !== generation) {
    $("workForm").reset();
    location.reload();
    return;
  }
  const refreshPage=async()=>{
    if(!$("entry").hidden){
      const latest=check(await db.from("system_settings").select("*").eq("id",1).single());
      if(me?.id!==owner||$("entry").hidden)return;
      settings=latest;syncEntryDate();await refreshDaily();
    }else if(!$("records").hidden&&!$("recordList").hidden)await load();
  };
  await Promise.all([refreshPage(),pending()]);
}
window.addEventListener("pageshow", (event) => {
  if (event.persisted)
    refreshVisibleReports().catch((error) => msg(translateError(error.message)));
});
document.addEventListener("visibilitychange", () =>
  refreshVisibleReports().catch((error) => msg(translateError(error.message))),
);
setInterval(() => {
  if (me && !document.hidden && !$("app").hidden) refreshApprovalNotice().catch(error => msg(translateError(error.message)));
}, 30000);
let entryCalendarDay = null;
setInterval(() => {
  if (!me || !settings || document.hidden || $("entry").hidden) return;
  const day = today();
  if(entryCalendarDay===null){entryCalendarDay=day;return;}
  if (entryCalendarDay === day) return;
  entryCalendarDay = day;
  refreshVisibleReports().catch((error) => msg(translateError(error.message)));
}, 30000);
// Same-browser windows share one session: if another window signs in as a
// different account, this page must not keep acting under the new identity
// while showing the old one. Prompt, then refresh into the current account.
let sessionChangePrompted=false;
function promptSessionChange(){
  if(!me||sessionChangePrompted)return;
  sessionChangePrompted=true;
  messageDialog(uiText("登录账号已变化"),uiText("登录账号已在其他窗口变化，页面将刷新以显示当前账号。"),
    {confirmLabel:uiText("确认"),closeLabel:uiText("关闭")}).then(()=>location.reload());
}
db.auth.onAuthStateChange((event,session)=>{
  if(!me||sessionChangePrompted)return;
  const changed=session?.user?.id&&session.user.id!==me.id;
  const signedOut=event==="SIGNED_OUT"&&!session;
  if(changed||signedOut)promptSessionChange();
});
// onAuthStateChange does not fire across tabs, so also watch the shared
// auth storage entry and re-check the session when this window regains
// focus or visibility.
window.addEventListener("storage",event=>{
  if(!me||sessionChangePrompted||!event.key?.includes("auth-token"))return;
  if(!event.newValue){promptSessionChange();return;}
  try{
    const stored=JSON.parse(event.newValue);
    const id=stored?.user?.id||stored?.session?.user?.id||stored?.currentSession?.user?.id;
    if(id&&id!==me.id)promptSessionChange();
  }catch{}
});
let sessionRecheckAt=0;
async function recheckSession(){
  if(!me||sessionChangePrompted||document.hidden)return;
  const now=Date.now();
  if(now-sessionRecheckAt<2000)return;
  sessionRecheckAt=now;
  const owner=me.id;
  const {data}=await db.auth.getSession().catch(()=>({data:null}));
  if(me?.id!==owner||sessionChangePrompted)return;
  if(!data?.session||data.session.user.id!==owner)promptSessionChange();
}
window.addEventListener("focus",()=>{void recheckSession();});
document.addEventListener("visibilitychange",()=>{void recheckSession();});
let startupPromise=null;
function startup(){
  if(startupPromise)return startupPromise;
  startupPromise=startupOnce().finally(()=>{startupPromise=null;});
  return startupPromise;
}
async function startupOnce(){
  const status=$("startupStatus");
  status.hidden=false;status.textContent=uiText("加载中…");
  try{
    const result=await withTimeout(db.auth.getSession(),15000,uiText("加载超时，请检查网络后重试"));
    if(result.error)throw result.error;
    if(result.data.session)await withTimeout(initOnce(result.data.session.user.id),20000,uiText("加载超时，请检查网络后重试"));
    if($("app").hidden)$("login").hidden=false;
    status.hidden=true;
  }catch(error){
    if(!$("app").hidden){status.hidden=true;return;}
    $("login").hidden=false;
    status.replaceChildren(document.createTextNode(translateError(error.message)+" "));
    const retry=document.createElement("button");
    retry.type="button";styleButton(retry,"primary");retry.textContent=uiText("重试");retry.onclick=safe(()=>startup());
    status.append(retry);status.hidden=false;
  }
}
startup();

let languageReload=false;
let hasTypedInput = false;
document.addEventListener("input", event => {
  if (me && !event.target.closest(".publicationEditor") && event.target.closest("#workForm, .requestForm, #newEmployee") && event.target.matches("input, textarea, select")) hasTypedInput = true;
});
$("interfaceLanguage").onchange=safe(async()=>{
  const picker=$("interfaceLanguage");
  if(planSave.disabled||ownerEmailBusy){picker.value=language;return;}
  if ((hasTypedInput||planContent.value.trim()||publicationDirty()||hasUnsavedSettings()) && !await askConfirm(uiText("切换语言后，尚未保存的内容将丢失。")+"\n"+uiText("切换语言后，尚未保存的内容将丢失。",undefined,picker.value),{cancelLabel:uiText("继续编辑"),confirmLabel:uiText("放弃并切换"),variant:"danger"})) {
    picker.value=language;
    return;
  }
  try {
    if(me) check(await db.rpc("set_interface_language",{selected:picker.value}));
    else sessionStorage.setItem("acf.loginLanguage",picker.value);
    if (me) {
      const tab = $("preferences").hidden ? document.querySelector('nav button[aria-pressed="true"]')?.id : "preferencesTab";
      if (tab) sessionStorage.setItem("acf.languageReturnTab",tab);
    }
    rememberLanguage(picker.value);
    languageReload=true;
    planContent.value="";planSaveAttempt=null;
    location.reload();
  } catch(e){picker.value=language;throw e;}
});

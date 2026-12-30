import {uiText} from "./i18n.js";
import {BUSINESS_START_DATE,BUSINESS_START_MONTH,BUSINESS_START_YEAR,usDate,usMonth} from "./dates.js";

export function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}
export function bindAction(safe) {
  return (label, handler, variant = "secondary") => createAction(label, handler, safe, variant);
}
// Keep the real native input as the form control and click target. Only its
// collapsed presentation is replaced; values, validity and picker stay native.
export function wrapDateInput(field){
  if(field.parentElement?.classList.contains("uiDateField"))return field.parentElement;
  const root=node("span"),caption=node("span");
  root.className="uiDateField";caption.className="uiDateCaption";
  caption.setAttribute("aria-hidden","true");
  const sync=()=>{caption.textContent=field.value?(field.type==="month"?usMonth(field.value):usDate(field.value)):field.type==="month"?"MM/YYYY":"MM/DD/YYYY";};
  // A native value assignment does not dispatch input/change. Reflect every
  // programmatic reset as well as user input, without changing event semantics.
  const descriptor=typeof HTMLInputElement!=="undefined"&&Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value");
  if(descriptor?.get&&descriptor?.set)Object.defineProperty(field,"value",{
    configurable:true,get(){return descriptor.get.call(this);},
    set(value){descriptor.set.call(this,value);sync();}
  });
  field.addEventListener?.("input",sync);field.addEventListener?.("change",sync);
  field.addEventListener?.("click",()=>{try{field.showPicker?.();}catch{/* native click/focus remains available */}});
  if(field.parentNode)field.replaceWith(root);
  root.append(caption,field);sync();
  return root;
}
// Form factories: visible label wraps the control; ariaOnly keeps aria-label only.
export function createField(label, control, {span=false, className, controlFirst=false}={}) {
  const wrapper = node("label");
  if (className) wrapper.className = className;
  const text = span ? node("span", label) : label;
  if(control.type==="date"||control.type==="month")control=wrapDateInput(control);
  if (controlFirst) wrapper.append(control, text); else wrapper.append(text, control);
  return wrapper;
}
export function createInput(type, label, {value="", ariaOnly=false}={}) {
  const field = node("input");
  field.type = type; field.value = value;
  if(type==="date")field.min=BUSINESS_START_DATE;
  if(type==="month")field.min=BUSINESS_START_MONTH;
  if (label) field.setAttribute("aria-label", label);
  return ariaOnly || !label ? field : createField(label, field);
}
export function createSelect(label, choices, {ariaOnly=false}={}) {
  const field = node("select");
  if (label) field.setAttribute("aria-label", label);
  for (const [value, text] of choices) field.add(new Option(text, value));
  return ariaOnly || !label ? field : createField(label, field);
}
export function createCheckbox(label, {ariaOnly=false}={}) {
  const field = node("input");
  field.type = "checkbox";
  if (label) field.setAttribute("aria-label", label);
  return ariaOnly || !label ? field : createField(label, field);
}
export function createTextarea(label, {ariaOnly=false, placeholder=false, rows}={}) {
  const field = node("textarea");
  if (label) { field.setAttribute("aria-label", label); if (placeholder) field.placeholder = label; }
  if (rows) field.rows = rows;
  return ariaOnly || !label ? field : createField(label, field);
}
export function createReasonField(label) {
  return createTextarea(label, {ariaOnly:true, placeholder:true, rows:2});
}
// Shared card: layout modifiers keep workflow/management/employee differences.
export function createCard({variant="workflow", title, meta, tag="div"}={}) {
  const card = node(tag);
  card.className = "uiCard uiCard--" + variant;
  if (title) {
    const heading = node(variant === "employee" ? "div" : "strong", title);
    if (variant === "employee") heading.className = "account-name";
    card.append(heading);
  }
  if (meta) card.append(node("small", meta));
  return card;
}
export function styleButton(button, variant = "secondary") {
  button.dataset.variant = variant;
  return button;
}
export function createDraftActions(action,onEdit,onDelete){
  return createActionRow(action(uiText("修改"),onEdit),action(uiText("删除"),onDelete,"danger"));
}
export function styleDraftSave(button){
  styleButton(button,"primary");
  button.classList.add("draftPrimary");
  button.textContent=uiText("保存草稿");
  return button;
}
export function createAction(label, handler, safe, variant = "secondary") {
  const button = styleButton(document.createElement("button"), variant);
  button.type = "button";
  button.textContent = label;
  let busy = false;
  button.onclick = safe(async () => {
    if (button.disabled || busy) return;
    busy = true;
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("aria-busy", "true");
    try { await handler(); } finally {
      busy = false;
      button.removeAttribute("aria-disabled");
      button.removeAttribute("aria-busy");
    }
  });
  return button;
}
// One action row for every card/dialog: buttons share the row equally
// and stretch to fill it (see .uiActions). Nested download/share roots
// are flattened so their buttons join the same row.
export function createActionRow(...items){
  const row=document.createElement("div");
  row.className="uiActions uiActionRow";
  for(const item of items.flat(Infinity)){
    if(!item)continue;
    if(item.classList?.contains("uiActions"))row.append(...item.children);
    else row.append(item);
  }
  return row;
}
export function createDialogActions(...buttons){
  const row=createActionRow(...buttons);
  row.className="uiActions uiDialogActions";
  return row;
}
export function sortButton(button, direction, label, disabled) {
  styleButton(button, "icon");
  button.textContent = direction < 0 ? "↑" : "↓";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.disabled = disabled;
  return button;
}


export function attachDialogClose(dialog, heading, {label=uiText("关闭"), canClose=()=>true, onClose=()=>dialog.close("cancel")}={}){
  const header=document.createElement("div");
  header.className="uiDialogHead";
  const close=styleButton(document.createElement("button"),"icon");
  close.type="button";close.textContent="×";close.setAttribute("aria-label",label);close.title=label;
  close.classList.add("uiDialogClose");
  heading.before(header);header.append(heading,close);
  let closing=false;
  const requestClose=async()=>{
    if(closing||!dialog.open)return;
    closing=true;
    try{if(await canClose())onClose();}finally{closing=false;}
  };
  close.onclick=requestClose;
  dialog.addEventListener("cancel",event=>{event.preventDefault();void requestClose();});
  return close;
}

// Shared dialog base: only the top-right x (or Esc via cancel) requests close;
// closing never implies read/approved. canClose may veto (dirty/busy).
// footer: button(s), or a function receiving requestClose and returning
// button(s); rendered as the same sticky equal-width bar every dialog
// uses, so no dialog is left with only the x to close it.
export function createDialog(title, body, {canClose=()=>true, onClose, closeLabel, className="", size, footer}={}) {
  const dialog=document.createElement("dialog");
  dialog.className="uiDialog"+(size==="lg"?" uiDialog--lg":"")+(className?" "+className:"");
  const heading=document.createElement("h3"); heading.textContent=title;
  dialog.append(heading);
  if(body) dialog.append(...[].concat(body));
  document.body.append(dialog);
  const close=attachDialogClose(dialog,heading,{label:closeLabel||uiText("关闭"),canClose,onClose:onClose?()=>onClose(dialog):undefined});
  if(footer) dialog.append(createDialogActions(
    ...[].concat(typeof footer==="function"?footer(()=>close.click()):footer)));
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  return {dialog,heading,close,show(){try{dialog.showModal();}catch(e){dialog.remove();throw e;}}};
}
export function confirmDialog(title, description, {cancelLabel, confirmLabel, reason, fields=[], variant="primary",closeLabel,canClose,validate,size,onConfirm,canSubmit}={}) {
  const form=document.createElement("form");
  form.method="dialog";
  const detail=document.createElement("p");
  detail.textContent=description;
  detail.className="preWrap";
  // Destructive confirmations: the safe option carries the primary style,
  // the destructive action is red-filled. Labels name the actual actions.
  const destructive=variant==="danger"||variant==="danger-confirm";
  const cancel=styleButton(document.createElement("button"),destructive?"primary":"secondary");
  cancel.type="button"; cancel.textContent=cancelLabel;
  const submit=styleButton(document.createElement("button"),destructive?"danger-confirm":variant);
  submit.type="submit"; submit.textContent=confirmLabel;
  form.append(detail,...fields);
  if(reason) form.append(reason);
  const error=document.createElement("p");
  error.className="uiError";error.setAttribute("role","alert");
  const actions=createDialogActions(cancel,submit);
  form.append(error,actions);
  let saving=false;
  const updateSubmit=()=>{submit.disabled=saving||(canSubmit?!canSubmit():false);};
  const {dialog,close,show}=createDialog(title,form,{canClose:()=>!saving&&(!canClose||canClose()),closeLabel,size});
  cancel.onclick=()=>close.click();
  if(canSubmit){form.addEventListener("input",updateSubmit);updateSubmit();}
  form.onsubmit=async e=>{e.preventDefault();if(saving||submit.disabled)return;const result=validate?validate():true;
    if(result!==true){error.textContent=typeof result==="string"?result:"";
      const field=form.querySelector?.("input,textarea,select");
      field?.setAttribute("aria-invalid","true");field?.focus();return;}
    error.textContent="";
    if(onConfirm){
      saving=true;updateSubmit();cancel.disabled=true;
      const editable=[...form.querySelectorAll("input,textarea,select")].filter(field=>!field.disabled);
      editable.forEach(field=>field.disabled=true);
      try{
        const result=await onConfirm();
        if(result!==true){error.textContent=result||"";return;}
      }catch(e){error.textContent=e.message||String(e);return;}
      finally{editable.forEach(field=>field.disabled=false);saving=false;cancel.disabled=false;updateSubmit();}
    }
    dialog.close("confirm");};
  return new Promise((resolve,reject)=>{
    dialog.addEventListener("close",()=>resolve(dialog.returnValue==="confirm"),{once:true});
    try{show();
      const field=form.querySelector?.("input,textarea,select");
      (field||(destructive?cancel:submit)).focus();
    }catch(e){reject(e);}
  });
}

// Shared segmented navigation: aria-pressed selection, caller owns guards.
// Level "primary" is the top navigation (blue selected fill); every
// second-level switch uses the light segmented track so the two rows never
// read as one block of blue. Default is secondary: only the main nav opts in.
export function createSegmentedNav(items,{label,onSelect,root,className="managementNav",level="secondary"}={}){
  root=root||document.createElement("div");
  if(className)root.classList.add(...className.split(" "));
  root.classList.add(level==="primary"?"uiNavPrimary":"uiSegmented");
  if(label){root.setAttribute("role","group");root.setAttribute("aria-label",label);}
  const buttons=new Map();
  let selectedKey=null;
  for(const {key,title,button:existing,hidden=false} of items){
    const button=existing||styleButton(document.createElement("button"),"navigation");
    if(!existing){button.type="button";button.textContent=title;}
    else styleButton(button,"navigation");
    // Existing buttons (management toolbar) must join the track too;
    // skipping the append left an empty grey bar with no clickable items.
    if(button.parentElement!==root)root.append(button);
    button.hidden=hidden;
    if(onSelect)button.onclick=()=>{if(key!==selectedKey)onSelect(key,button);};
    buttons.set(key,button);
  }
  const select=key=>{selectedKey=key;for(const [value,button] of buttons)button.setAttribute("aria-pressed",String(value===key));};
  return {root,select,buttons,get selectedKey(){return selectedKey;}};
}
// Counts belong to pending work only; reviewed/history counts stay neutral.
export function appendPendingCount(target,count){
  const number=node("span","（"+Number(count||0)+"）");
  if(Number(count)>0)number.className="uiActionCount";
  target.append(number);
  return number;
}
// Shared appearance and accessibility state for edit/finish controls.
// Permission checks and unsaved-change guards remain in each caller.
export function syncEditModeButton(button,editing){
 button.textContent=uiText(editing?"完成":"修改");
 button.setAttribute("aria-pressed",String(Boolean(editing)));
 button.classList.add("uiEditModeToggle");
 return button;
}
// A folded management section has one transient edit mode. Callers supply
// authorization, busy/dirty guards and the controls to lock; no save is implicit.
export function createDisclosureEditMode({section,button,safe,available=()=>true,busy=()=>false,beforeFinish=()=>true,onSync=()=>{}}){
 let editing=false,transition=false;
 const sync=()=>{
   button.hidden=!section.open||!available();
   syncEditModeButton(button,editing);
   onSync(editing);
 };
 const reset=()=>{editing=false;sync();};
 const finish=async()=>{
   if(transition||busy())return false;
   if(!editing)return true;
   transition=true;
   try{
     if(!await beforeFinish())return false;
     reset();
     return true;
   }finally{transition=false;}
 };
 button.onclick=safe(async()=>{
   if(transition||busy()||!section.open||!available())return;
   if(editing){await finish();return;}
   editing=true;sync();
 });
 section.addEventListener("toggle",()=>{if(!section.open)reset();else sync();});
 sync();
 return {get editing(){return editing;},sync,reset,finish};
}
export function createBusinessSwitch({workLabel,planLabel,label,onSelect,pendingCounts=null}){
  const nav=createSegmentedNav([{key:"work",title:workLabel},{key:"plan",title:planLabel}],{label,onSelect});
  const counters=new Map();
  nav.updateCounts=counts=>{
    for(const [key,button] of nav.buttons){
      counters.get(key)?.remove();
      const count=appendPendingCount(button,counts?.[key]||0);
      counters.set(key,count);
    }
  };
  if(pendingCounts)nav.updateCounts(pendingCounts);
  nav.select("work");
  return nav;
}
// Shared one-row action dropdown: collapsed it shows the first item (or the
// selected one) without expanding any content; choosing an item reports it
// through onSelect and the caller opens that content. A count is always
// rendered after the title (red when positive, plain at zero), which a
// native <select> cannot do. Menu-button semantics (menu/menuitemradio):
// arrows/Home/End move with a roving tabindex, Escape/Tab/outside
// pointerdown/focus leaving the root close it, and choosing returns focus
// to the button. Callers replacing the root must destroy() it so the
// document-level listener does not leak.
let actionDropdownSeq=0;
export function createActionDropdown(items,{label,onSelect,formatCount=count=>"（"+count+"）"}={}){
  const root=document.createElement("div");root.className="uiActionDropdown";
  const button=styleButton(document.createElement("button"),"secondary");
  button.type="button";button.className="uiActionDropdownButton";
  const menu=document.createElement("div");menu.className="uiActionDropdownMenu";
  menu.id="uiActionDropdownMenu-"+(++actionDropdownSeq);
  menu.setAttribute("role","menu");if(label)menu.setAttribute("aria-label",label);menu.hidden=true;
  button.setAttribute("aria-haspopup","menu");button.setAttribute("aria-expanded","false");
  button.setAttribute("aria-controls",menu.id);
  const caption=document.createElement("span");caption.className="uiActionDropdownCaption";
  const chevron=document.createElement("span");chevron.className="uiActionDropdownChevron";
  chevron.setAttribute("aria-hidden","true");chevron.textContent="▾";
  button.append(caption,chevron);
  const entries=new Map();
  let selectedKey="",displayedKey=items[0]?.key??"",activeKey=displayedKey,destroyed=false;
  const renderCaption=(target,item)=>{
    target.replaceChildren(node("span",item?.title??""));
    if(item&&"count" in item){const count=node("span",formatCount(item.count));if(item.count>0)count.className="uiActionCount";target.append(count);}
  };
  const renderButton=()=>{
    const item=entries.get(displayedKey)?.item;
    renderCaption(caption,item);
    // The aria-label overrides the visible caption for assistive tech, so
    // it must carry the current item and its count, not just the label.
    const current=item?item.title+("count" in item?formatCount(item.count):""):"";
    const aria=[label,current].filter(Boolean).join(": ");
    if(aria)button.setAttribute("aria-label",aria);else button.removeAttribute("aria-label");
  };
  const syncTabStops=()=>{
    for(const [key,{option}] of entries)option.tabIndex=key===activeKey?0:-1;
  };
  const close=()=>{menu.hidden=true;button.setAttribute("aria-expanded","false");};
  const open=()=>{if(destroyed)return;menu.hidden=false;button.setAttribute("aria-expanded","true");};
  const focusItem=key=>{
    const entry=entries.get(key);if(!entry)return;
    activeKey=key;syncTabStops();entry.option.focus();
  };
  for(const item of items){
    const option=styleButton(document.createElement("button"),"secondary");
    option.type="button";option.className="uiActionDropdownOption";
    option.setAttribute("role","menuitemradio");option.setAttribute("aria-checked","false");
    option.dataset.actionKey=item.key;renderCaption(option,item);
    option.onclick=()=>{close();button.focus();onSelect?.(item.key);};
    entries.set(item.key,{item,option});menu.append(option);
  }
  const select=key=>{
    selectedKey=entries.has(key)?key:"";
    displayedKey=selectedKey||items[0]?.key||"";
    activeKey=displayedKey;syncTabStops();
    for(const [value,{option}] of entries)option.setAttribute("aria-checked",String(value===selectedKey));
    renderButton();
  };
  const update=(key,patch)=>{
    const entry=entries.get(key);if(!entry)return;
    Object.assign(entry.item,patch);renderCaption(entry.option,entry.item);
    if(displayedKey===key)renderButton();
  };
  button.onclick=()=>{if(menu.hidden)open();else close();};
  const keys=items.map(item=>item.key);
  const onKeydown=event=>{
    if(menu.hidden){
      if(event.target!==button||(event.key!=="ArrowDown"&&event.key!=="ArrowUp"))return;
      event.preventDefault();open();
      focusItem(event.key==="ArrowDown"?(selectedKey||keys[0]):keys.at(-1));
      return;
    }
    if(event.key==="Escape"){event.preventDefault();close();button.focus();return;}
    // Tab closes and lets focus move on naturally (no preventDefault).
    if(event.key==="Tab"){close();return;}
    if(!["ArrowDown","ArrowUp","Home","End"].includes(event.key)||!keys.length)return;
    event.preventDefault();
    const current=keys.indexOf(event.target?.dataset?.actionKey);
    if(event.key==="Home")focusItem(keys[0]);
    else if(event.key==="End")focusItem(keys.at(-1));
    else if(current<0)focusItem(event.key==="ArrowDown"?(selectedKey||keys[0]):keys.at(-1));
    else focusItem(keys[(current+(event.key==="ArrowDown"?1:-1)+keys.length)%keys.length]);
  };
  const onFocusout=event=>{
    if(!menu.hidden&&!root.contains(event.relatedTarget))close();
  };
  const outside=event=>{
    if(!root.contains(event.target))close();
  };
  root.addEventListener("keydown",onKeydown);
  root.addEventListener("focusout",onFocusout);
  document.addEventListener("pointerdown",outside);
  const destroy=()=>{
    if(destroyed)return;destroyed=true;close();
    document.removeEventListener("pointerdown",outside);
    root.removeEventListener("keydown",onKeydown);
    root.removeEventListener("focusout",onFocusout);
    button.onclick=null;
    for(const {option} of entries.values())option.onclick=null;
  };
  root.append(button,menu);syncTabStops();renderButton();
  return {root,select,update,close,destroy,get selectedKey(){return selectedKey;}};
}
export function createRecordCard(title,total){
  const card=document.createElement("article"),head=document.createElement("div");
  card.className="uiCard uiCard--day dayCard";head.className="dailyHead";
  const heading=document.createElement("strong");heading.textContent=title;
  head.append(heading);
  if(total){const summary=document.createElement("small");summary.textContent=total;head.append(summary);}
  card.append(head);
  return card;
}
export function styleClearAction(button){
  button.classList.add("clearAction");
  return button;
}

// Shared date-query controls; callers retain their own permission and loading logic.
export function createDateQuery({labels,onChange,monthRange,validateRange,existing={},secondaryMode="day",yearMax=null,defaultDate=""}){
 if(!["day","year"].includes(secondaryMode))throw Error("Invalid secondary date mode");
 const root=existing.root||document.createElement("div");root.classList.add("recordFilters","dateQuery");
 const track=document.createElement("div");track.className="uiSegmented uiSegmented--date";
 const buttons=new Map();let mode="month";
 for(const key of ["month",secondaryMode,"range"]){
  const b=existing[key+"Button"]||document.createElement("button");b.type="button";b.textContent=labels[key];styleButton(b,"navigation");buttons.set(key,b);track.append(b);
  b.onclick=()=>{if(key===mode)return;select(key);onChange();};
 }
 root.append(track);
 const month=existing.month||document.createElement("input"),day=existing.day||document.createElement("input");
 month.type="month";day.type="date";month.setAttribute("aria-label",labels.month);day.setAttribute("aria-label",labels.day||"");
 month.min=BUSINESS_START_MONTH;day.min=BUSINESS_START_DATE;
 // Keep native date/month picker internals controlled by the browser locale.
 const year=existing.year||document.createElement("select");
 year.setAttribute("aria-label",labels.year||"");
 if(!existing.year){
  // A native select works on iOS without a keyboard; include current and
  // three upcoming years, and keep past years available back to 2026.
  const maxYear=Math.min(2100,Math.max(BUSINESS_START_YEAR,yearMax??new Date().getFullYear()+3));
  for(let value=maxYear;value>=BUSINESS_START_YEAR;value--)year.add(new Option(String(value),String(value)));
 }
 root.append(wrapDateInput(month),wrapDateInput(day),year);
 const range=createDateRange({startLabel:labels.start,endLabel:labels.end,className:"dateQueryRange"});
 const rangeRow=range.root,start=range.start,end=range.end;
 const error=document.createElement("small");error.setAttribute("role","status");error.className="uiWarning";root.append(rangeRow,error);
 const sync=range.sync;
 const initialDate=()=>{
  const date=defaultDate||(month.value?month.value+"-01":"")||new Date().toISOString().slice(0,10);
  return date>=BUSINESS_START_DATE?date:BUSINESS_START_DATE;
 };
 function select(key){
  if(!buttons.has(key))return;
  if(key==="day"&&!day.value)day.value=initialDate();
  if(key==="range"&&(!start.value||!end.value)){
   const date=initialDate();
   if(!start.value)start.value=date;
   if(!end.value)end.value=start.value;
   sync();
  }
  mode=key;for(const [k,b] of buttons)b.setAttribute("aria-pressed",String(k===key));
  month.hidden=key!=="month";day.hidden=key!=="day";year.hidden=key!=="year";rangeRow.hidden=key!=="range";error.textContent="";
 }
 function read(){
  try{
   let bounds;
   if(mode==="month"){
    if(month.value<BUSINESS_START_MONTH)throw Error("Invalid month");
    bounds=monthRange(month.value);
   }
   else if(mode==="year"){
    const y=Number(year.value);
    if(!/^\d{4}$/.test(year.value)||y<BUSINESS_START_YEAR||y>2100)throw Error("Invalid year");
    bounds=validateRange(year.value+"-01-01",year.value+"-12-31");
   }else if(mode==="day")bounds=validateRange(day.value,day.value);
   else bounds=validateRange(start.value,end.value);
   if(!bounds||bounds.start<BUSINESS_START_DATE||bounds.end<BUSINESS_START_DATE)throw Error("Before business start");
   error.textContent="";return bounds;
  }catch{error.textContent=labels.invalid;return null;}
 }
 for(const f of [month,day,year,start,end])f.onchange=()=>{if(f===start||f===end)sync();onChange();};
 function reset(date){const value=date<BUSINESS_START_DATE?BUSINESS_START_DATE:date;month.value=value.slice(0,7);day.value=start.value=end.value;year.value=value.slice(0,4);sync();select("month");}
 select("month");return {root,read,reset,select,get mode(){return mode;},month,day,year,start,end};
}

// Shared foldable card: one disclosure style for settings, admin and lists.
export function createFoldCard(title,{name,open=false}={}){
  const details=document.createElement("details");
  details.className="foldCard";
  if(name)details.setAttribute("name",name);
  details.open=open;
  const summary=document.createElement("summary");
  if(title)summary.textContent=title;
  details.append(summary);
  return details;
}
export function createEmpty(text){
  const p=document.createElement("p");
  p.className="uiEmpty";p.textContent=text;
  return p;
}
// Shared loading placeholder: every async panel shows this instead of a
// blank area while its first request is in flight. Refresh callers pass
// preserveExisting so already-rendered content stays on screen until the
// fresh data replaces it in one step (silent refresh, no flicker); the
// placeholder only appears when there is nothing real to preserve yet.
export function createLoading(text){
  const p=createEmpty(text);
  p.classList.add("uiLoading");p.setAttribute("role","status");p.setAttribute("aria-busy","true");
  return p;
}
export function showLoading(container,text,{preserveExisting=false}={}){
  const children=[...(container.children||[])];
  const hasContent=children.some(el=>!el.classList?.contains("uiLoading"))
    ||(!children.length&&Boolean(container.textContent?.trim()));
  if(preserveExisting&&hasContent)return null;
  const el=createLoading(text);container.replaceChildren(el);return el;
}
export function clearLoading(container,text){container?.querySelectorAll?.(".uiLoading").forEach(el=>text?el.replaceWith(createEmpty(text)):el.remove());}
// Reject instead of hanging forever when a request never settles.
export function withTimeout(promise,ms,message){
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error(message)),ms);
  })]).finally(()=>clearTimeout(timer));
}
// In-flight coalescing with a trailing rerun: calls made while a run is
// in flight do not start a parallel run; they mark the flight dirty so it
// reruns once after the current run settles, and every caller awaits that
// trailing run. A mutation that lands mid-flight is therefore never lost
// behind a stale result, and bursts collapse to at most two runs. The
// trailing run uses the latest call's arguments; if it succeeds, an error
// from the superseded run is dropped, otherwise the last error throws.
export function coalesceAsync(run){
  let flight=null,queued=false,latestArgs=[];
  return (...args)=>{
    latestArgs=args;
    if(flight){queued=true;return flight;}
    flight=(async()=>{
      let error;
      try{
        do{
          queued=false;error=undefined;
          try{await run(...latestArgs);}catch(e){error=e;}
        }while(queued);
      }finally{flight=null;queued=false;}
      if(error)throw error;
    })();
    return flight;
  };
}
// The one download/share pair used site-wide (reports, plans,
// arrangements/notices); callers only supply file-producing handlers.
export function createDownloadShareActions({downloadLabel,shareLabel,onDownload,onShare,safe}){
  let busy=false,disabled=false;
  const sync=()=>{for(const b of [download,share]){
    b.disabled=disabled||busy;
    if(busy)b.setAttribute("aria-busy","true");else b.removeAttribute("aria-busy");}};
  const run=handler=>async()=>{if(busy||disabled)return;busy=true;sync();
    try{await handler();}finally{busy=false;sync();}};
  const download=createAction(downloadLabel,run(onDownload),safe);
  const share=createAction(shareLabel,run(onShare),safe);
  const root=createActionRow(download,share);
  return {root,download,share,
    setDisabled(value){disabled=Boolean(value);sync();},
    setBusy(value){busy=Boolean(value);sync();}};
}
// Single download action through the same busy/disabled semantics.
export function createDownloadAction(label,onDownload,safe,variant="secondary"){
  return createAction(label,onDownload,safe,variant);
}
// Shared file download; every download in the app goes through here.
export function downloadFile(file){
  const url=URL.createObjectURL(file),link=document.createElement("a");
  link.href=url;link.download=file.name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
// Shared file share with download fallback (user cancel stays silent).
let sharing=false;
export async function shareFile(file,onFallback){
  if(sharing)return;
  sharing=true;
  try{
    if(navigator.canShare?.({files:[file]})){
      await navigator.share({files:[file],title:file.name});
      return;
    }
  }catch(e){if(e.name==="AbortError")return;}
  finally{sharing=false;}
  downloadFile(file);
  onFallback?.();
}

// Shared password field: eye toggle inside the field (login/recovery style).
export function attachPasswordToggle(input, button, {showLabel, hideLabel, slash}={}) {
  showLabel=showLabel||uiText("显示密码");
  hideLabel=hideLabel||uiText("隐藏密码");
  const sync=()=>{const show=input.type!=="password";
    button.setAttribute("aria-label",show?hideLabel:showLabel);
    button.setAttribute("aria-pressed",String(show));
    if(slash)slash.style.display=show?"":"none";};
  button.onclick=()=>{input.type=input.type==="password"?"text":"password";sync();};
  sync();
  return {reset(){input.type="password";sync();}};
}
// Existing static fields and dynamic forms share the same eye toggle.
export function wrapPasswordInput(input,{showLabel,hideLabel}={}) {
 const wrap=document.createElement("span");wrap.className="password-wrap";
 const toggle=document.createElement("button");toggle.type="button";toggle.className="passwordToggle";
 toggle.innerHTML='<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3l18 18"/></svg>';
 if(input.parentNode)input.replaceWith(wrap);
 wrap.append(input,toggle);
 const {reset}=attachPasswordToggle(input,toggle,{showLabel,hideLabel,slash:toggle.querySelector(".slash")});
 return {root:wrap,input,toggle,reset};
}
export function createPasswordField(label,{autocomplete="current-password",required=true,minLength,showLabel,hideLabel}={}) {
 const input=document.createElement("input");input.type="password";input.autocomplete=autocomplete;input.required=required;
 if(minLength)input.minLength=minLength;
 if(label)input.setAttribute("aria-label",label);
 const field=wrapPasswordInput(input,{showLabel,hideLabel});
 return {...field,root:label?createField(label,field.root):field.root};
}
// Shared date range: UI + end.min sync only; callers keep their validation.
export function createDateRange({startLabel,endLabel,startValue="",endValue="",required=false,span=false,fieldClassName,className="pair",onChange,formatDays}={}) {
  const root=document.createElement("div"); if(className)root.className=className;
  const start=document.createElement("input"),end=document.createElement("input");
  for(const [field,label,value] of [[start,startLabel,startValue],[end,endLabel,endValue]]){
    field.type="date"; field.required=required; field.value=value;
     field.min=BUSINESS_START_DATE;
    if(label)field.setAttribute("aria-label",label);
    root.append(createField(label,field,{span,className:fieldClassName}));
  }
  const days=document.createElement("small"); days.setAttribute("aria-live","polite");
  function sync(){
    end.min=start.value>BUSINESS_START_DATE?start.value:BUSINESS_START_DATE;
    if(start.value&&(!end.value||end.value<start.value))end.value=start.value;
    days.textContent=formatDays?formatDays(start.value,end.value):"";
  }
  start.onchange=end.onchange=()=>{sync();onChange?.();};
  sync();
  return {root,start,end,days,sync};
}

// Shared checkbox list skeleton (batch 4): grouping, select-all and count
// chrome only. Default-checked/disabled rules stay with the caller, passed
// per item. Variants: boxed (fieldset), plain, cards (toolbar + card list).
export function createCheckboxList(items, {legend, grouped=false, groups, selectAll, count, onChange, variant="boxed", renderItem, emptyText, safe}={}) {
  const root = document.createElement(legend ? "fieldset" : "div");
  root.className = "uiCheckList uiCheckList--" + variant;
  if (legend) root.append(node("legend", legend));
  const toolbar = variant === "cards" ? node("div") : null;
  if (toolbar) { toolbar.className = "uiCheckListToolbar"; root.append(toolbar); }
  const list = variant === "cards" ? node("div") : root;
  if (toolbar) root.append(list);
  const entries = [], checks = [];
  const allItems = [...items];
  const countEl = count ? node("small") : null;
  if (countEl) countEl.setAttribute("aria-live", "polite");
  let allField = null, commandButtons = [], emptyEl = null;
  const groupHeadings = new Map();
  const selectedItems = () => entries.filter(e => e.field.checked).map(e => e.item);
  function sync() {
    const n = checks.filter(c => c.checked).length;
    if (countEl) countEl.textContent = typeof count === "function" ? count(n, allItems.length) : n + " / " + allItems.length;
    if (allField) {
      allField.checked = allItems.length > 0 && n === allItems.length;
      allField.indeterminate = n > 0 && n < allItems.length;
      allField.disabled = !allItems.length;
    }
    commandButtons.forEach(b => b.disabled = !n);
    onChange?.(selectedItems());
  }
  function addEntry(item) {
    const field = createCheckbox(item.ariaLabel || null, {ariaOnly:true});
    if (item.value !== undefined) field.value = item.value;
    field.checked = Boolean(item.checked);
    field.disabled = Boolean(item.disabled);
    field.addEventListener("change", sync);
    let row;
    if (variant === "cards") {
      row = createCard({variant:"management", tag:"article"});
      row.append(field);
      renderItem?.(row, item, field);
    } else {
      row = node("label");
      row.className = "uiCheckChoice";
      row.append(field, node("span", item.label ?? ""));
      if (item.note) {
        const note = node("small", item.note);
        note.className = "uiCheckNote";
        row.append(note);
      }
    }
    const entry = {item, field, row};
    entries.push(entry); checks.push(field);
    return entry;
  }
  function placeRow(item, row) {
    if (!grouped) { list.append(row); return; }
    if (!groupHeadings.has(item.group)) {
      const heading = node("div", item.groupLabel ?? item.group);
      heading.className = "uiCheckGroup";
      groupHeadings.set(item.group, heading);
      list.append(heading);
    }
    // Keep the row under its own heading even when later groups exist.
    const headings = [...groupHeadings.values()];
    const next = headings[headings.indexOf(groupHeadings.get(item.group)) + 1];
    if (next) list.insertBefore(row, next); else list.append(row);
  }
  if (grouped) {
    const order = groups || [...new Set(items.map(i => i.group))].map(key => ({key, label:key}));
    for (const {key, label} of order) {
      const group = items.filter(i => i.group === key);
      if (!group.length) continue;
      const heading = node("div", label);
      heading.className = "uiCheckGroup";
      groupHeadings.set(key, heading);
      list.append(heading);
      group.forEach(item => list.append(addEntry(item).row));
    }
  } else {
    items.forEach(item => list.append(addEntry(item).row));
  }
  if (!items.length && emptyText) { emptyEl = createEmpty(emptyText); list.append(emptyEl); }
  // Append one more page without rebuilding the list: existing rows and
  // their checked state stay untouched. Items already present (by keyOf,
  // defaulting to key/id/value/identity) and duplicates inside the page
  // are skipped, so overlapping pages from concurrent inserts cannot
  // double-render. Select-all and the count always cover loaded items
  // only. Returns the items actually added.
  function append(newItems, keyOf = item => item.key ?? item.id ?? item.value ?? item) {
    const seen = new Set(allItems.map(keyOf));
    const added = [];
    for (const item of newItems) {
      const key = keyOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      allItems.push(item);
      placeRow(item, addEntry(item).row);
      added.push(item);
    }
    if (added.length && emptyEl) { emptyEl.remove(); emptyEl = null; }
    sync();
    return added;
  }
  if (selectAll?.mode === "checkbox") {
    allField = createCheckbox(selectAll.label, {ariaOnly:true});
    const allLabel = node("label");
    allLabel.className = "uiCheckChoice";
    allLabel.append(allField, node("span", selectAll.label));
    allField.onchange = () => { checks.forEach(c => c.checked = allField.checked); sync(); };
    (toolbar || root).append(allLabel);
  }
  if (countEl) (toolbar || root).append(countEl);
  if (selectAll?.commands) {
    commandButtons = selectAll.commands.map(([label, fn, variant]) =>
      createAction(label, () => fn(selectedItems()), safe, variant));
    (toolbar || root).append(...commandButtons);
  }
  if (selectAll?.mode === "buttons") {
    const setAll = value => () => { checks.forEach(c => c.checked = value); sync(); };
    root.append(createActionRow(
      createAction(selectAll.label, setAll(true), safe),
      createAction(selectAll.noneLabel, setAll(false), safe)));
    if (countEl) root.append(countEl);
  }
  sync();
  return {root, toolbar, list, entries, checks, append,
    get total() { return allItems.length; },
    values: () => entries.filter(e => e.field.checked).map(e => e.field.value),
    selectedItems, sync};
}

// Shared item-list editor skeleton (batch 4): rows + remove/add buttons only.
// Field construction, validation, dirty/canClose rules stay with the caller.
// createField(value, index) returns an element, or {root, ...} kept as entry.data.
export function createItemListEditor({createField, minItems=1, onDirty, addLabel, removeLabel, safe,
  renumber, removeVariant="secondary", removeClassName, removeText, removeAriaLabel,
  removePlacement="append", hideRemoveWhenMin=false, addClassName, initial=[]}={}) {
  const root = node("div");
  root.className = "uiItemList";
  const entries = [];
  function syncRemove() {
    if (hideRemoveWhenMin)
      entries.forEach(e => { if (e.remove) e.remove.hidden = entries.length <= minItems; });
  }
  function remove(entry) {
    if (entries.length <= minItems) return false;
    entries.splice(entries.indexOf(entry), 1);
    entry.root.remove();
    renumber?.(entries);
    syncRemove();
    onDirty?.();
    return true;
  }
  function add(value) {
    const made = createField(value, entries.length);
    const entry = made instanceof HTMLElement ? {root: made, data: made} : {root: made.root, data: made};
    if (removeLabel || removeText) {
      entry.remove = createAction(removeText || removeLabel, () => remove(entry), safe, removeVariant);
      if (removeClassName) entry.remove.className = removeClassName;
      if (removeAriaLabel) entry.remove.setAttribute("aria-label", removeAriaLabel);
      if (removePlacement === "prepend") entry.root.prepend(entry.remove);
      else entry.root.append(entry.remove);
    }
    entries.push(entry);
    root.append(entry.root);
    renumber?.(entries);
    syncRemove();
    return entry;
  }
  initial.forEach(value => add(value));
  const addButton = addLabel ? createAction(addLabel, () => { add(); onDirty?.(); }, safe) : null;
  if (addButton) addButton.className = addClassName || "uiAddButton";
  return {root, entries, add, remove, addButton};
}

// Copy synchronously while the browser still recognizes a real user gesture.
// In embedded iOS browsers the old timeout -> Clipboard API -> async fallback
// lost activation before the first copy could complete.
function legacyClipboardCopy(value) {
  if(typeof document==="undefined"||!document.body||typeof document.execCommand!=="function")return false;
  const field=document.createElement("textarea");
  field.value=value;
  field.readOnly=true; // Avoid opening the iOS keyboard.
  field.setAttribute("aria-hidden","true");
  field.style.cssText="position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  const previous=document.activeElement;
  const host=previous?.closest?.("dialog[open]")||document.body;
  host.append(field);
  try{
    field.focus({preventScroll:true});
    field.select();
    field.setSelectionRange(0,field.value.length);
    return document.execCommand("copy")===true;
  }catch{return false;}
  finally{field.remove();try{previous?.focus?.({preventScroll:true});}catch{}}
}
export async function copyText(value) {
  const text=String(value??"");
  // The legacy path must run BEFORE any await, not after an async permission
  // rejection, or its user-activation window may already be gone.
  if(legacyClipboardCopy(text))return true;
  try{
    if(typeof navigator==="undefined"||typeof navigator.clipboard?.writeText!=="function")return false;
    await navigator.clipboard.writeText(text);
    return true;
  }catch{return false;}
}
// Shared long-press / right-click / Enter copy. Touch menus are NOT
// activation events: suppress the menu, and copy from the release instead.
// Use touchend when touch events exist (iOS may cancel the pointer stream),
// otherwise use pointerup. Never write from a timer or duplicate a gesture.
export function bindCopy(card,getText,{onSuccess,onError,holdMs=550,ariaLabel}={}) {
  card.classList.add("copyCard");
  if(ariaLabel){card.tabIndex=0;card.setAttribute("aria-label",ariaLabel);}
  let press=null, direct=false, mouseHandled=false, busy=false;
  const blocked=event=>
    event.target.closest("button,input,textarea,select,label,a,summary,[contenteditable]")||
    event.target.closest(".copyCard")!==card;
  const begin=(kind,id,point)=>({
    kind,id,x:point.clientX,y:point.clientY,at:Date.now(),moved:false,menu:false
  });
  const move=(point)=>{
    if(press&&(Math.abs(point.clientX-press.x)>10||Math.abs(point.clientY-press.y)>10))
      press.moved=true;
  };
  const run=async()=>{
    if(busy)return;
    busy=true;
    try{
      const value=typeof getText==="function"?getText():getText;
      if(await copyText(value))onSuccess?.();
      else onError?.(String(value??""));
    }finally{busy=false;}
  };
  const release=(event,point)=>{
    if(!press)return;
    if(point)move(point);
    const held=!press.moved&&!blocked(event)&&(press.menu||Date.now()-press.at>=holdMs);
    press=null;
    if(held){mouseHandled=!direct;void run();}
  };
  card.addEventListener("pointerdown",event=>{
    if(blocked(event)||event.isPrimary===false)return;
    direct=event.pointerType==="touch"||event.pointerType==="pen";
    mouseHandled=false;
    press=event.button===0?begin("pointer",event.pointerId,event):null;
  });
  card.addEventListener("pointermove",event=>{
    if(press?.kind==="pointer"&&press.id===event.pointerId)move(event);
  });
  card.addEventListener("pointerup",event=>{
    if(press?.kind==="pointer"&&press.id===event.pointerId)release(event,event);
  });
  for(const name of ["pointercancel","pointerleave"])
    card.addEventListener(name,event=>{
      if(press?.kind==="pointer"&&(!event||press.id===event.pointerId))press=null;
    });
  // Real touch events take precedence over the parallel pointer stream.
  // Do not clear a touch press just because Safari fires pointercancel.
  card.addEventListener("touchstart",event=>{
    if(blocked(event))return;
    direct=true;mouseHandled=false;
    press=event.touches.length===1?begin("touch",event.touches[0].identifier,event.touches[0]):null;
  },{passive:true});
  card.addEventListener("touchmove",event=>{
    if(press?.kind!=="touch")return;
    const point=Array.from(event.touches).find(t=>t.identifier===press.id);
    if(event.touches.length!==1||!point)press=null;
    else move(point);
  },{passive:true});
  card.addEventListener("touchend",event=>{
    if(press?.kind!=="touch")return;
    if(event.touches.length){press=null;return;}
    const point=Array.from(event.changedTouches).find(t=>t.identifier===press.id);
    if(point)release(event,point);
  },{passive:true});
  card.addEventListener("touchcancel",()=>{if(press?.kind==="touch")press=null;},{passive:true});
  card.addEventListener("contextmenu",event=>{
    if(blocked(event))return;
    event.preventDefault();
    if(direct||event.pointerType==="touch"||event.pointerType==="pen"){
      if(press&&!press.moved)press.menu=true;
      return;
    }
    if(mouseHandled||press?.moved)return;
    press=null;mouseHandled=true;void run();
  });
  card.addEventListener("keydown",event=>{
    if(event.target===card&&(event.key==="Enter"||event.key===" ")){
      event.preventDefault();void run();
    }
  });
  return card;
}

// Only shown if both clipboard paths fail. A direct button press gives a
// fresh user gesture; the read-only text also supports native manual copying.
export function copyFallbackDialog(value,onSuccess){
  const hint=node("p",uiText("点击复制，或长按文字手动复制。"));
  const field=document.createElement("textarea");
  field.readOnly=true;field.value=String(value??"");field.rows=6;
  field.setAttribute("aria-label",uiText("待复制内容"));
  const retry=styleButton(node("button",uiText("复制")),"primary");
  retry.type="button";
  const {dialog,show}=createDialog(uiText("复制失败，请重试"),[hint,field,createDialogActions(retry)]);
  retry.onclick=async()=>{
    if(retry.disabled)return;
    retry.disabled=true;
    try{
      if(await copyText(field.value)){
        if(dialog.open){dialog.close();onSuccess?.();}
      }else if(dialog.open){field.focus();field.select();}
    }finally{retry.disabled=false;}
  };
  show();
  retry.focus();
}
// Shared one-button information dialog (replaces native alert).
export function messageDialog(title, description, {confirmLabel, closeLabel, size} = {}) {
  const detail = document.createElement("p");
  detail.textContent = description;
  detail.className = "preWrap";
  const ok = styleButton(document.createElement("button"), "primary");
  ok.type = "button";
  ok.textContent = confirmLabel || uiText("知道了");
  const actions = createDialogActions(ok);
  const {dialog, show} = createDialog(title, [detail, actions], {closeLabel, size});
  ok.onclick = () => dialog.close();
  return new Promise((resolve, reject) => {
    dialog.addEventListener("close", () => resolve(), {once: true});
    try { show(); ok.focus(); } catch (e) { reject(e); }
  });
}

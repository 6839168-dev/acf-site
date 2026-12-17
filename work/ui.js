export function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}
export function bindAction(safe) {
  return (label, handler, variant = "secondary") => createAction(label, handler, safe, variant);
}
// Form factories: visible label wraps the control; ariaOnly keeps aria-label only.
export function createField(label, control, {span=false, className, controlFirst=false}={}) {
  const wrapper = node("label");
  if (className) wrapper.className = className;
  const text = span ? node("span", label) : label;
  if (controlFirst) wrapper.append(control, text); else wrapper.append(text, control);
  return wrapper;
}
export function createInput(type, label, {value="", ariaOnly=false}={}) {
  const field = node("input");
  field.type = type; field.value = value;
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
export function sortButton(button, direction, label, disabled) {
  styleButton(button, "icon");
  button.textContent = direction < 0 ? "↑" : "↓";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.disabled = disabled;
  return button;
}

export function setDisclosure(button, content, expanded) {
  button.setAttribute("aria-expanded", String(expanded));
  content.hidden = !expanded;
  button.closest(".uiDisclosure")?.classList.toggle("expanded", expanded);
}

export function attachDialogClose(dialog, heading, {label="Close", canClose=()=>true, onClose=()=>dialog.close("cancel")}={}){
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

export function confirmDialog(title, description, {cancelLabel, confirmLabel, reason, fields=[], variant="primary",closeLabel,canClose}={}) {
  const dialog=document.createElement("dialog"), form=document.createElement("form");
  dialog.className="managementDialog";
  form.method="dialog";
  const heading=document.createElement("h3"), detail=document.createElement("p");
  heading.textContent=title; detail.textContent=description;
  detail.className="preWrap";
  const cancel=styleButton(document.createElement("button"),"neutral");
  cancel.type="button"; cancel.textContent=cancelLabel;
  const submit=styleButton(document.createElement("button"),variant);
  submit.type="submit"; submit.textContent=confirmLabel;
  form.append(heading,detail,...fields);
  if(reason) form.append(reason);
  form.append(cancel,submit); dialog.append(form); document.body.append(dialog);
  const lang=document.documentElement.lang;
  const close=attachDialogClose(dialog,heading,{label:closeLabel||(lang.startsWith("zh")?"关闭":lang.startsWith("es")?"Cerrar":"Close"),canClose});
  cancel.onclick=()=>close.click();
  form.onsubmit=e=>{e.preventDefault();dialog.close("confirm");};
  return new Promise((resolve,reject)=>{
    dialog.addEventListener("close",()=>{const ok=dialog.returnValue==="confirm";dialog.remove();resolve(ok);},{once:true});
    try{dialog.showModal();cancel.focus();}catch(e){dialog.remove();reject(e);}
  });
}

// Shared business switch; callers own navigation guards and business loading.
export function createBusinessSwitch({workLabel,planLabel,label,onSelect}){
  const root=document.createElement("div");
  root.className="managementNav";
  root.setAttribute("role","group");
  root.setAttribute("aria-label",label);
  const buttons=new Map();
  for(const [key,title] of [["work",workLabel],["plan",planLabel]]){
    const button=styleButton(document.createElement("button"),"navigation");
    button.type="button";button.textContent=title;
    button.onclick=()=>onSelect(key);
    buttons.set(key,button);root.append(button);
  }
  const select=key=>{for(const [value,button] of buttons)button.setAttribute("aria-pressed",String(value===key));};
  select("work");
  return {root,select,buttons};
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
export function createDateQuery({labels,onChange,monthRange,validateRange,existing={}}){
 const root=existing.root||document.createElement("div");root.classList.add("recordFilters","dateQuery");
 const buttons=new Map(),fields={};let mode="month";
 for(const key of ["month","day","range"]){
  const b=existing[key+"Button"]||document.createElement("button");b.type="button";b.textContent=labels[key];styleButton(b,"navigation");buttons.set(key,b);root.append(b);
  b.onclick=()=>{select(key);onChange();};
 }
 const month=existing.month||document.createElement("input"),day=existing.day||document.createElement("input");
 month.type="month";day.type="date";month.setAttribute("aria-label",labels.month);day.setAttribute("aria-label",labels.day);
 const monthField=existing.monthField||month;root.append(monthField,day);
 const rangeRow=document.createElement("div");rangeRow.className="dateQueryRange";
 const start=document.createElement("input"),end=document.createElement("input");
 for(const [field,label] of [[start,labels.start],[end,labels.end]]){field.type="date";field.setAttribute("aria-label",label);const wrapper=document.createElement("label");wrapper.append(label,field);rangeRow.append(wrapper);}
 const error=document.createElement("small");error.setAttribute("role","status");error.className="uiWarning";root.append(rangeRow,error);
 function sync(){end.min=start.value;if(start.value&&end.value&&end.value<start.value)end.value=start.value;}
 function select(key){mode=key;for(const [k,b] of buttons)b.setAttribute("aria-pressed",String(k===key));monthField.hidden=key!=="month";day.hidden=key!=="day";rangeRow.hidden=key!=="range";error.textContent="";}
 function read(){try{let bounds;if(mode==="month")bounds=monthRange(month.value);else if(mode==="day")bounds=validateRange(day.value,day.value);else bounds=validateRange(start.value,end.value);error.textContent="";return bounds;}catch{error.textContent=labels.invalid;return null;}}
 for(const f of [month,day,start,end])f.onchange=()=>{if(f===start||f===end)sync();onChange();};
 function reset(date){month.value=date.slice(0,7);day.value=start.value=end.value=date;sync();select("month");}
 select("month");return {root,read,reset,select,get mode(){return mode;},month,day};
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
// Download/share Excel button pair; callers own the export handlers.
export function createExportActions({downloadLabel,shareLabel,onDownload,onShare,safe}){
  const root=document.createElement("div");
  root.className="uiActions uiActions--start";
  const download=createAction(downloadLabel,onDownload,safe);
  const share=createAction(shareLabel,onShare,safe);
  root.append(download,share);
  return {root,download,share};
}

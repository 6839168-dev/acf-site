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
  header.style.cssText="display:flex;align-items:flex-start;justify-content:space-between;gap:12px";
  const close=styleButton(document.createElement("button"),"icon");
  close.type="button";close.textContent="×";close.setAttribute("aria-label",label);close.title=label;
  close.style.cssText="flex:0 0 44px;width:44px;height:44px;min-height:44px;padding:0;font-size:24px;line-height:1";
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
  detail.style.whiteSpace="pre-wrap";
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
  card.className="dayCard";head.className="dailyHead";
  const heading=document.createElement("strong");heading.textContent=title;
  head.append(heading);
  if(total){const summary=document.createElement("small");summary.textContent=total;head.append(summary);}
  card.append(head);
  return card;
}
export function styleClearAction(button){
  Object.assign(button.style,{
    display:"block",width:"fit-content",minHeight:"0",height:"auto",padding:"3px 0",margin:"2px 0 0",
    border:"0",background:"transparent",boxShadow:"none",color:"#c46b6b",fontSize:"0.85rem",
    fontWeight:"400",lineHeight:"1.3",textAlign:"left",alignSelf:"flex-start"
  });
  return button;
}

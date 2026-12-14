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

export function confirmDialog(title, description, {cancelLabel, confirmLabel, reason, fields=[], variant="primary"}={}) {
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
  cancel.onclick=()=>dialog.close("cancel");
  form.onsubmit=e=>{e.preventDefault();dialog.close("confirm");};
  return new Promise((resolve,reject)=>{
    dialog.addEventListener("close",()=>{const ok=dialog.returnValue==="confirm";dialog.remove();resolve(ok);},{once:true});
    try{dialog.showModal();cancel.focus();}catch(e){dialog.remove();reject(e);}
  });
}

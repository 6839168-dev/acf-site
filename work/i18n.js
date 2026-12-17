import {applyBrand} from "./brand.js";
import {messages} from "./messages.js";

const supported=["zh-CN","en","es"];
// Explicit user choice wins; otherwise the administrator's system default
// language for this session (see display-config.js) applies.
const pref=localStorage.getItem("acf.interfaceLanguage")||sessionStorage.getItem("acf.defaultLanguage");
export const language=supported.includes(pref)?pref:"zh-CN";
export function rememberLanguage(value){
  if(supported.includes(value)) localStorage.setItem("acf.interfaceLanguage",value);
}
export function uiText(source){
  if(language==="zh-CN" || !Object.hasOwn(messages,source)) return source;
  return messages[source][language==="en"?0:1];
}
const translatedErrors=new Set(Object.values(messages).flat());
export function errorText(message){
  if(Object.hasOwn(messages,message)) return uiText(message);
  return translatedErrors.has(message)?message:null;
}
// Only translate the static template before any account or catalog data is rendered.
export function localizePage(){
  document.documentElement.lang=language;
  document.title=uiText(document.title);
  for(const option of document.querySelectorAll("option:not([value])")) option.value=option.textContent.trim();
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  while(walker.nextNode()){
    const node=walker.currentNode;
    if(node.parentElement.closest("script,style")) continue;
    const key=node.textContent.trim();
    if(Object.hasOwn(messages,key)) node.textContent=node.textContent.replace(key,()=>uiText(key));
  }
  for(const name of ["aria-label","placeholder","title"]){
    for(const el of document.querySelectorAll("["+name+"]")) el.setAttribute(name,uiText(el.getAttribute(name)));
  }
  const selector = document.getElementById("interfaceLanguage");
  if (selector) selector.value=language;
  applyBrand(language);
}

/* Apply required markers to static and dynamically created form labels. */
function markRequired() {
  for (const label of document.querySelectorAll("label")) {
    if (!label.querySelector("input[required],select[required],textarea[required]") || label.querySelector(".requiredMark")) continue;
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    let target = null;
    while (walker.nextNode()) {
      const t = walker.currentNode;
      if (t.parentElement.closest("select,textarea,button,small")) continue;
      if (t.textContent.trim()) { target = t; break; }
    }
    if (!target) continue;
    const marker = document.createElement("span");
    marker.className = "requiredMark"; marker.textContent = "*";
    marker.setAttribute("aria-hidden", "true");
    target.textContent = target.textContent.replace(/\s*\*\s*$/, "");
    target.after(marker);
  }
}
if (document.body) {
  markRequired();
  new MutationObserver(markRequired).observe(document.body, {childList:true,subtree:true});
}

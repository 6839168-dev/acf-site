import {applyBrand} from "./brand.js";
import {messages} from "./messages.js";

const supported=["zh-CN","en","es"];
// Explicit user choice wins; otherwise the administrator's system default
// language for this session (see display-config.js) applies.
// Guarded so Node tests can import ui.js (which imports uiText) directly.
const pref=typeof localStorage!=="undefined"
  ? localStorage.getItem("acf.interfaceLanguage")||sessionStorage.getItem("acf.defaultLanguage")
  : null;
export const language=supported.includes(pref)?pref:"zh-CN";
export function rememberLanguage(value){
  if(supported.includes(value)) localStorage.setItem("acf.interfaceLanguage",value);
}
// Single copy track: every UI string is the Chinese source text, translated
// through messages.js. The optional context picks a same-Chinese variant
// stored as "source|context" (e.g. uiText("发布","published") for the
// history label vs the Publish button); without a matching context entry
// the default entry applies. Dynamic values join fragment keys, e.g.
// uiText("共","count")+days+uiText("天").
export function uiText(source,context,locale=language){
  if(locale==="zh-CN") return source;
  const entry=context&&Object.hasOwn(messages,source+"|"+context)
    ? messages[source+"|"+context] : messages[source];
  return entry?entry[locale==="en"?0:1]:source;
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
if (typeof document!=="undefined" && document.body && document.querySelectorAll && typeof MutationObserver!=="undefined") {
  markRequired();
  new MutationObserver(markRequired).observe(document.body, {childList:true,subtree:true});
}

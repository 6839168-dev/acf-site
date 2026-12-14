import {localizePage, rememberLanguage} from "./i18n.js";
localizePage();
document.getElementById("interfaceLanguage").onchange=event=>{
  rememberLanguage(event.target.value);
  sessionStorage.setItem("acf.loginLanguage",event.target.value);
  location.reload();
};

import {localizePage, rememberLanguage, language} from "./i18n.js";
import {fetchDisplayConfig, applyDisplayConfig, maybeApplyDefaultLanguage} from "./display-config.js";
localizePage();
fetchDisplayConfig().then(config=>{
  if (config && !maybeApplyDefaultLanguage(config,language)) applyDisplayConfig(config,language);
});
document.getElementById("interfaceLanguage").onchange=event=>{
  rememberLanguage(event.target.value);
  sessionStorage.setItem("acf.loginLanguage",event.target.value);
  location.reload();
};

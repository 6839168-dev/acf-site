import {applyBrand, deploymentDefaults} from "./brand.js";
import {projectUrl, publishableKey} from "./config.js";

// Configurable display identity (system/unit names, default language).
// The fixed OpenAA brand in brand.js is never replaced by these values.
const suffix = {"zh-CN":"zh",en:"en",es:"es"};
export function configuredNames(config, field) {
  const names = {};
  for (const [locale,key] of Object.entries(suffix)) {
    const value = config?.[field+"_"+key];
    if (typeof value === "string" && value.trim()) names[locale] = value.trim();
  }
  return names;
}
export function applyDisplayConfig(config, language) {
  if (!config) return;
  applyBrand(language, {...deploymentDefaults.names, ...configuredNames(config,"system_name")});
  const unit = configuredNames(config,"unit_name")[language];
  for (const el of document.querySelectorAll("[data-unit-name]")) {
    el.textContent = unit || "";
    el.hidden = !unit;
  }
}
// Readable before login so the home/login pages show the configured name.
export async function fetchDisplayConfig() {
  try {
    const response = await fetch(projectUrl+"/rest/v1/rpc/system_display_config", {
      method:"POST",
      headers:{apikey:publishableKey,Authorization:"Bearer "+publishableKey,"Content-Type":"application/json"},
      body:"{}"
    });
    if (!response.ok) return null;
    return await response.json();
  } catch { return null; }
}
// The system default language applies only when the user has made no
// explicit choice; it is kept in session storage so a later change of the
// default still reaches users who never chose a language themselves.
export function maybeApplyDefaultLanguage(config, language) {
  const fallback = config?.default_language;
  if (!["zh-CN","en","es"].includes(fallback) || fallback === language) return false;
  if (localStorage.getItem("acf.interfaceLanguage")) return false;
  if (sessionStorage.getItem("acf.loginLanguage")) return false;
  if (sessionStorage.getItem("acf.defaultLanguage") === fallback) return false;
  sessionStorage.setItem("acf.defaultLanguage",fallback);
  location.reload();
  return true;
}

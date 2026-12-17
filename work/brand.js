// Fixed product identity; deployment defaults are separate from the product brand.
export const brand = Object.freeze({
  names: Object.freeze({"zh-CN":"OpenAA 工作管理系统",en:"OpenAA Work Management",es:"OpenAA Gestión del Trabajo"}),
  website:"https://openaa.com/",
  attribution:"Powered by OpenAA",
  version:"1.0.0",
  released:"2026-12-17"
});
export const deploymentDefaults = Object.freeze({
  names: Object.freeze({"zh-CN":"ACF 工作管理系统",en:"ACF Work Management",es:"ACF Gestión del Trabajo"})
});
export function deploymentName(locale, names = deploymentDefaults.names) {
  return names[locale] || deploymentDefaults.names[locale] || deploymentDefaults.names["zh-CN"];
}
export function applyBrand(locale, names = deploymentDefaults.names) {
  const name = deploymentName(locale,names);
  for (const el of document.querySelectorAll("[data-system-name]")) el.textContent = name;
  if (document.querySelector("[data-system-name]")) document.title = name;
  for (const el of document.querySelectorAll("[data-brand-footer]")) {
    const link = document.createElement("a");
    link.href = brand.website;
    link.textContent = brand.attribution;
    link.title = brand.names[locale] || brand.names["zh-CN"];
    el.replaceChildren(link);
  }
}

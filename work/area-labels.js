// Original catalog keys are stable in saved records, regardless of UI locale.
export function catalogLabel(value,locale="zh-CN",translations={}){
  const key=String(value??"");
  if(locale!=="en"&&locale!=="es")return key;
  const label=translations?.[key]?.[locale];
  return typeof label==="string"&&label.trim()?label:key;
}
export const areaLabel=catalogLabel;

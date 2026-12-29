// The original Chinese process name is the stable stored key.
// Locale affects display only, never work records, catalog order or history.
export function areaLabel(value,locale="zh-CN",translations={}){
 const key=String(value??"");
 if(locale!=="en"&&locale!=="es")return key;
 const name=translations?.[key]?.[locale];
 return typeof name==="string"&&name.trim()?name:key;
}

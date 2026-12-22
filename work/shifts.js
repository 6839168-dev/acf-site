import {uiText} from "./i18n.js";
export function normalizeShift(value) {
 const raw=String(value??"").trim(),key=raw.toLocaleLowerCase();
 if(["day","day shift","日班","turno de día","turno de dia"].includes(key))return "日班";
 if(["night","night shift","夜班","turno de noche"].includes(key))return "夜班";
 return raw;
}
export function shiftLabel(value,locale) {
 const name=normalizeShift(value);
 return name==="日班"||name==="夜班"?uiText(name,undefined,locale):name;
}

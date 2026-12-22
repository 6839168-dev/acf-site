// Pure formatting of a day's copied work records. Stored user content stays
// untouched; only system-owned labels and preset area/shift values translate.
import {uiText,language} from "./i18n.js";
import {usDate} from "./dates.js";
import {shiftLabel} from "./shifts.js";
import {createAreaLabel,fmtHours,sumHours} from "./app-helpers.js";

export function reportText(list,name,locale=language){
  if(!list.length)return "";
  const t=(source,context)=>uiText(source,context,locale);
  const areaLabel=createAreaLabel(value=>t(value));
  const separator=locale==="zh-CN"?"，":", ";
  const shifts=[...new Set(list.map(row=>row.shift).filter(Boolean))];
  const mixed=shifts.length>1;
  const heading=[name,shifts.map(value=>shiftLabel(value,locale)).join(separator)]
    .filter(Boolean).join(separator);
  const summary=usDate(list[0].work_date)+separator+t("共")+list.length
    +t("项，共")+sumHours(list)+uiText("小时","summary",locale);
  const entries=list.flatMap((row,index)=>{
    const meta=[t(row.status),fmtHours(row.hours)+t("小时"),
      mixed?shiftLabel(row.shift,locale):"",areaLabel(row.area),row.line]
      .filter(Boolean).join(separator);
    return [(index+1)+(locale==="zh-CN"?"、":". ")+meta,
      row.job,...(row.note?[t("备注：")+row.note]:[])];
  });
  return [heading,summary,...entries].join("\n");
}

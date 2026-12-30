// Pure formatting of copied work records. User-entered content remains raw;
// the selected language only changes fixed labels/shifts and the admin-entered
// per-language process display name.
import {uiText,language} from "./i18n.js";
import {usDate} from "./dates.js";
import {shiftLabel} from "./shifts.js";
import {fmtHours,sumHours} from "./app-helpers.js";
import {catalogLabel} from "./area-labels.js";

export function reportText(list,name,locale=language,areaTranslations={},lineTranslations={}){
  if(!list.length)return "";
  const t=(source,context)=>uiText(source,context,locale);
  const separator=locale==="zh-CN"?"，":", ";
  const shifts=[...new Set(list.map(row=>row.shift).filter(Boolean))];
  const mixed=shifts.length>1;
  const heading=[name,shifts.map(value=>shiftLabel(value,locale)).join(separator)]
    .filter(Boolean).join(separator);
  const summary=usDate(list[0].work_date)+separator+t("共")+list.length
    +t("项，共")+sumHours(list)+uiText("小时","summary",locale);
  const present=value=>value!=null&&String(value).trim()!=="";
  const entries=list.map((row,index)=>{
    const processLine=[catalogLabel(row.area,locale,areaTranslations),catalogLabel(row.line,locale,lineTranslations)]
      .filter(present).join(" ");
    const fields=[mixed?shiftLabel(row.shift,locale):"",processLine,row.job,
      fmtHours(row.hours)+t("小时"),t(row.status),present(row.note)?t("备注：")+row.note:""]
      .filter(present).join(separator);
    return (index+1)+(locale==="zh-CN"?"、":". ")+fields;
  });
  return [heading,summary,...entries].join("\n");
}

import assert from "node:assert/strict";
import {reportText} from "../work/copy-format.js";
import {reportXlsx,planXlsx,employeeViewXlsx} from "../work/export.js";

const rows=[
  {work_date:"2026-12-22",shift:"日班",status:"完成",hours:1,area:"包装",
    line:"1",job:"光电传感器坏了，更换处理",note:"检查后正常"},
  {work_date:"2026-12-22",shift:"日班",status:"完成",hours:0.5,area:"贴合下基材",
    line:"4",job:"反光板支架更换",note:""},
  {work_date:"2026-12-22",shift:"日班",status:"完成",hours:1,area:"贴合下基材",
    line:"4",job:"协助维修桁架",note:""}
];
const zh=reportText(rows,"测试员工","zh-CN");
const en=reportText(rows,"Employee A","en");
const es=reportText(rows,"Empleado A","es");
assert.match(zh,/12\/22\/2026，共3项，共2\.5小时/);
assert.equal(zh.split("\n")[2],"1、包装 1，光电传感器坏了，更换处理，1小时，完成，备注：检查后正常");
assert.equal(zh.split("\n")[3],"2、贴合下基材 4，反光板支架更换，0.5小时，完成");
assert.match(en,/12\/22\/2026, Total: 3 items, 2\.5 hours/);
assert.equal(en.split("\n")[2],"1. 包装 1, 光电传感器坏了，更换处理, 1 h, Complete, Notes: 检查后正常");
assert.match(es,/12\/22\/2026, Total: 3 elementos, 2\.5 horas/);
assert.equal(es.split("\n")[2],"1. 包装 1, 光电传感器坏了，更换处理, 1 h, Completado, Notas: 检查后正常");
assert.match(es,/贴合下基材/);
assert.match(es,/Notas: 检查后正常/);
assert.doesNotMatch(es,/共|小时|备注：|Embalaje|Laminación del sustrato inferior/);
assert.match(es,/光电传感器坏了，更换处理/,"entered work stays in its original language");

// No placeholder comma or space when process, line or note is empty.
// Keep original user-entered text and line values; mixed shifts retain their labels.
const base={work_date:"2026-12-23",shift:"日班",status:"完成",hours:3,job:"车间设备日常巡检",note:"",area:"",line:""};
assert.equal(reportText([base],"测试员工","zh-CN"),"测试员工，日班\n12/23/2026，共1项，共3小时\n1、车间设备日常巡检，3小时，完成");
assert.equal(reportText([{...base,note:"  "}],"测试员工","zh-CN").split("\n")[2],"1、车间设备日常巡检，3小时，完成");
assert.equal(reportText([{...base,area:"包装"}],"测试员工","zh-CN").split("\n")[2],"1、包装，车间设备日常巡检，3小时，完成");
assert.equal(reportText([{...base,line:"4A"}],"测试员工","zh-CN").split("\n")[2],"1、4A，车间设备日常巡检，3小时，完成");
assert.equal(reportText([{...base,area:"包装",line:0,status:"未完成",note:"待复查"}],"测试员工","zh-CN").split("\n")[2],"1、包装 0，车间设备日常巡检，3小时，未完成，备注：待复查");
const mixed=reportText([{...base,area:"包装",line:"1"},{...base,shift:"夜班",area:"包装",line:"2"}],"测试员工","zh-CN").split("\n");
assert.equal(mixed[0],"测试员工，日班，夜班");
assert.equal(mixed[2],"1、日班，包装 1，车间设备日常巡检，3小时，完成");
assert.equal(mixed[3],"2、夜班，包装 2，车间设备日常巡检，3小时，完成");

// Fixed statuses and headings follow the selected locale, while the stored
// areas, lines, job, notes, and employee names must remain verbatim.
const reportRows=rows.map(row=>({...row,date:row.work_date,person:"Empleado A",
  user_id:"u1",notes:row.note,effective_submitted_at:"2026-12-22T10:00:00Z"}));
const workbook=reportXlsx(reportRows,"2026-12-22","2026-12-22","es");
const xml=Buffer.from(await workbook.arrayBuffer()).toString("utf8");
assert.match(xml,/包装/);
assert.match(xml,/贴合下基材/);
assert.doesNotMatch(xml,/Embalaje|Laminación del sustrato inferior/);
assert.match(xml,/Completado/);
assert.match(xml,/12\/22\/2026 · mar/);
assert.doesNotMatch(xml,/12\/22\/2026 · 周二/);
assert.match(xml,/光电传感器坏了，更换处理/);

const longPlan="Plan para revisar el equipo y registrar resultados. ".repeat(120);
const plan=planXlsx([{user_id:"u1",person:"Empleado A",
  period_start:"2026-12-22",period_end:"2026-12-22",
  items:[{content:longPlan}]}],{locale:"es"});
const planXml=Buffer.from(await plan.arrayBuffer()).toString("utf8");
assert.match(planXml,/1 \(cont\.\)/,"plan continuation marker follows locale");
assert.doesNotMatch(planXml,/1（续）/);
// The readable employee Excel export also follows the selected language,
// but raw JSON field names and their stored values must be preserved.
const employeeData={format:"openaa-employee-backup-v2",exported_at:"2026-12-22",
  employee:{id:"u1",display_name:"Empleado A"},
  report_requests:[],publication_drafts:[],report_versions:[{job:"中文工作记录",hours:2}]};
const employeeEs=employeeViewXlsx(employeeData,"es");
const employeeXml=Buffer.from(await employeeEs.arrayBuffer()).toString("utf8");
assert.match(employeeEs.name,/^Datos del empleado-u1\.xlsx$/);
assert.match(employeeXml,/Detalles exportación/);
assert.match(employeeXml,/Nombre del empleado/);
assert.match(employeeXml,/Solic. informes/);
assert.match(employeeXml,/Borradores de asignaciones-avis/,"sheet name is safe and limited to 31 chars");
assert.doesNotMatch(employeeXml,/<sheet name="Borradores de asignaciones\/avisos"/);
assert.match(employeeXml,/中文工作记录/);
const employeeZh=employeeViewXlsx(employeeData,"zh-CN");
assert.equal(employeeZh.name,"员工资料-u1.xlsx");

console.log("Localized copy and Excel data in zh/en/es passed");

// Process names are admin-maintained display aliases, not report values.
// English / Spanish are compact; missing or renamed names fall back to Chinese.
const {areaLabel}=await import("../work/area-labels.js");
const aliases={
 "混料":{en:"Mixing",es:"Mezcla"},
 "贴合养生区":{en:"Lamination curing",es:"Curado de laminación"},
 "包装":{en:"Packing",es:"Embalaje"},
 "多片锯":{en:"Multi-blade saw",es:"Sierra múltiple"}
};
assert.equal(areaLabel("混料","zh-CN",aliases),"混料");
assert.equal(areaLabel("混料","en",aliases),"Mixing");
assert.equal(areaLabel("混料","es",aliases),"Mezcla");
assert.equal(areaLabel("新工序","es",aliases),"新工序");
assert.equal(areaLabel("混料","es",{"混料":{en:"Mixing"}}),"混料");
assert.equal(areaLabel("","es",aliases),"");
const localized=reportText(rows,"Empleado A","es",aliases);
assert.equal(localized.split("\n")[2],"1. Embalaje 1, 光电传感器坏了，更换处理, 1 h, Completado, Notas: 检查后正常");
assert.match(localized,/贴合下基材/);
assert.doesNotMatch(localized,/包装/);
const xlsx=reportXlsx(reportRows,"2026-12-22","2026-12-22","es",
 {areaTranslations:aliases});
const xlsxText=Buffer.from(await xlsx.arrayBuffer()).toString("utf8");
assert.match(xlsxText,/Embalaje/);
assert.doesNotMatch(xlsxText,/\>包装\</);

// Production-line aliases are displayed, not stored, in copy and Excel.
const lineAliases={"1":{en:"Line One",es:"Línea uno"},"4":{en:"Line Four",es:"Línea cuatro"}};
const localizedLine=reportText(rows,"Empleado A","es",aliases,lineAliases);
assert.match(localizedLine,/Embalaje Línea uno/);
assert.match(localizedLine,/Línea cuatro/);
assert.doesNotMatch(localizedLine,/包装|\bLine One\b/);
const lineWorkbook=reportXlsx(reportRows,"2026-12-22","2026-12-22","es",
  {areaTranslations:aliases,lineTranslations:lineAliases});
const localizedXlsxText=Buffer.from(await lineWorkbook.arrayBuffer()).toString("utf8");
assert.match(localizedXlsxText,/Línea uno/);
assert.match(localizedXlsxText,/Línea cuatro/);
const {catalogLabel}=await import("../work/area-labels.js");
assert.equal(catalogLabel("维修","es",{"维修":{es:"Reparación"}}),"Reparación");
assert.equal(catalogLabel("1A","en",{"1A":{en:"1A"}}),"1A");
assert.equal(catalogLabel("新快捷词","es",{}),"新快捷词");

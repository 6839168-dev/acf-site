import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {normalizeShift,shiftLabel} from "../work/shifts.js";
import {employeePickerLabel} from "../work/employee-labels.js";
import {employeeViewXlsx,reportXlsx} from "../work/export.js";
const read=p=>readFile(new URL("../"+p,import.meta.url),"utf8");
assert.equal(normalizeShift("Turno de día"),"日班");
assert.equal(normalizeShift("day shift"),"日班");
assert.equal(normalizeShift("NIGHT SHIFT"),"夜班");
assert.equal(normalizeShift("自定义班次"),"自定义班次");
for(const [raw,zh,en,es] of [["Turno de día","日班","Day shift","Turno de día"],["Night shift","夜班","Night shift","Turno de noche"]]){
 assert.equal(shiftLabel(raw,"zh-CN"),zh);
 assert.equal(shiftLabel(raw,"en"),en);
 assert.equal(shiftLabel(raw,"es"),es);
}
assert.equal(employeePickerLabel({display_name:"测试甲",active:false},"zh-CN"),"测试甲（已停用）");
assert.equal(employeePickerLabel({display_name:"测试乙",retired_at:"2026-12-22"},"zh-CN"),"测试乙（账号已删除）");
assert.equal(employeePickerLabel({display_name:"测试甲",active:false},"en"),"测试甲 (inactive)");
assert.equal(employeePickerLabel({display_name:"测试甲",active:true},"zh-CN"),"测试甲");
const app=await read("work/app.js"),pub=await read("work/publications.js"),ui=await read("work/ui.js");
assert.match(app,/wrapPasswordInput\(\$\("newPassword"\)\)/);
assert.match(app,/newEmployeePassword\.reset\(\)/);
assert.match(app,/employeeManagement"\)\.hidden=!\(me\.is_admin\|\|hasAnyCapability/);
assert.match(app,/employeePickerLabel\(p\)/);
assert.match(app,/recordActionItems\.push\(\s*\{key:"recycleHub"/);
assert.doesNotMatch(pub,/uiText\("历史"\),async/);
assert.match(ui,/export function wrapPasswordInput/);
assert.match(app,/employeeViewXlsx\(data\)/);
assert.match(app,/jsonBackupFile\(data,"employee-"/);
const data={format:"openaa-employee-backup-v2",exported_at:"2026-12-22",employee:{id:"qa-03",display_name:"测试员工甲"},
 report_versions:[{user_id:"qa-03",items:[{job:"机电检查",hours:1.5}]}],
 work_drafts:[],plan_versions:[{items:[{content:"跨月计划"}]}]};
const file=employeeViewXlsx(data);
assert.equal(file.name,"员工资料-qa-03.xlsx");
const bytes=Buffer.from(await file.arrayBuffer());
assert.equal(bytes.readUInt32LE(0),0x04034b50);
assert.match(bytes.toString("utf8"),/员工资料/);
assert.match(bytes.toString("utf8"),/机电检查/);
assert.match(bytes.toString("utf8"),/跨月计划/);
assert.throws(()=>employeeViewXlsx({}),/员工资料格式无效/);
const report=reportXlsx([{date:"2026-12-22",user_id:"qa-03",person:"测试甲",shift:"Turno de día",area:"机电",line:"1",job:"检查",hours:1.5,status:"完成"}],"2026-12-22","2026-12-22","zh-CN");
assert.match(Buffer.from(await report.arrayBuffer()).toString("utf8"),/日班/);
console.log("Muse QA unified shift, employee labels, password, recycle, and XLSX regression passed");

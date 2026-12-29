import assert from "node:assert/strict";
import {excelDate, planXlsx, reportXlsx} from "../work/export.js";

// Stored (uncompressed) zip entries can be read back directly.
async function unzip(file) {
  const buf = Buffer.from(await file.arrayBuffer());
  const entries = new Map();
  let offset = 0;
  while (buf.readUInt32LE(offset) === 0x04034b50) {
    const size = buf.readUInt32LE(offset + 18);
    const nameLength = buf.readUInt16LE(offset + 26);
    const extraLength = buf.readUInt16LE(offset + 28);
    const name = buf.toString("utf8", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    entries.set(name, buf.toString("utf8", start, start + size));
    offset = start + size;
  }
  return entries;
}
const longContent = "检查生产线设备并记录异常情况，".repeat(120);
const records = [
  {user_id: "u2", person: "李四", period_start: "2026-12-07", period_end: "2026-12-13",
   items: [{content: "下周计划"}]},
  {user_id: "u1", person: "张三", period_start: "2026-11-30", period_end: "2026-12-06",
   items: [{content: longContent}, {content: "第二项"}]},
  {user_id: "u2", person: "李四", period_start: "2026-11-30", period_end: "2026-12-06",
   items: [{content: "李四的计划"}]},
];
const file = planXlsx(records);
assert.equal(file.name, "工作计划-2026-11-30_2026-12-13.xlsx");
const entries = await unzip(file);
const workbook = entries.get("xl/workbook.xml");
// One worksheet per period, oldest first.
assert.match(workbook, /<sheet name="2026-11-30_12-06" sheetId="1"/);
assert.match(workbook, /<sheet name="2026-12-07_12-13" sheetId="2"/);
const sheet1 = entries.get("xl/worksheets/sheet1.xml");
const sheet2 = entries.get("xl/worksheets/sheet2.xml");
// Only sequence / name / plan content columns, trilingual headers and title.
assert.match(sheet1, /工作计划表\nWork Plan\nPlan de trabajo/);
assert.match(sheet1, /序号\nNo\.\nN\.º/);
assert.match(sheet1, /姓名\nName\nNombre/);
assert.match(sheet1, /计划内容\nPlan content\nContenido del plan/);
assert.doesNotMatch(sheet1, /工时|Hours|班次|工序/);
assert.equal((sheet1.match(/<col /g) || []).length, 3);
assert.match(sheet1, /11\/30\/2026 – 12\/06\/2026/);
// US Letter landscape with a 1-inch binding margin at the top.
assert.match(sheet1, /<pageSetup paperSize="1" orientation="landscape" scale="85"\/>/);
assert.match(sheet1, /<pageMargins left="0\.4" right="0\.4" top="1" bottom="0\.5"/);
// Long content continues on following rows; sequence and name count once.
assert.match(sheet1, /2（续）/);
assert.equal((sheet1.match(/张三/g) || []).length, 2);
assert.ok(sheet1.includes(longContent.slice(0, 40)));
// Pagination: manual breaks and a page footer on every page.
assert.match(sheet1, /<rowBreaks count="[1-9]/);
assert.match(sheet1, /页 \/ Page \/ Página 1 \/ [2-9]/);
assert.match(sheet1, /页 \/ Page \/ Página [2-9] \/ [2-9]/);
assert.match(sheet2, /下周计划/);
assert.match(sheet2, /页 \/ Page \/ Página 1 \/ 1/);
// Orientation and binding margin are configurable; title is replaceable.
const portrait = await unzip(planXlsx(records,
  {title: "机电工工作计划", orientation: "portrait", bindingTop: 0.75}));
const portraitSheet = portrait.get("xl/worksheets/sheet1.xml");
assert.match(portraitSheet, /orientation="portrait"/);
assert.match(portraitSheet, /top="0\.75"/);
assert.match(portraitSheet, /机电工工作计划/);
assert.throws(() => planXlsx([]), /该日期范围没有工作计划/);
// The shared builder keeps the work-report workbook shape intact.
const report = await unzip(reportXlsx(
  [{date: "2026-12-01", person: "张三", user_id: "u1", shift: "日班", area: "混料",
    line: "1", job: "检查设备", hours: 2, status: "完成", notes: "",
    effective_submitted_at: "2026-12-01T10:00:00Z"}],
  "2026-12-01", "2026-12-07"));
assert.match(report.get("xl/workbook.xml"), /汇总 · Summary · Resumen/);
assert.match(report.get("xl/worksheets/sheet3.xml"), /机电工工作日报表/);
// Period detail dates are real Excel dates: serial value in the cell plus
// custom numFmt 164 (mm/dd/yyyy) via style index 7, so the column sorts and
// filters as dates instead of text.
assert.equal(excelDate("2024-01-01"), 45292);
assert.equal(excelDate("2026-12-01"), 46357);
assert.equal(excelDate("2024-02-29"), 45351);
assert.equal(excelDate("2026-02-30"), null);
assert.equal(excelDate("12/01/2026"), null);
assert.equal(excelDate(""), null);
const styles = report.get("xl/styles.xml");
assert.match(styles, /<numFmts count="1"><numFmt numFmtId="164" formatCode="mm\/dd\/yyyy"\/><\/numFmts>/);
assert.match(styles, /<cellXfs count="16">/); // Existing 0–7 report styles unchanged; eight borderless document styles follow. // Original 0–7 indexes are unchanged; five borderless document styles follow.
const cellXfs = [...styles.matchAll(/<xf [^>]*?(?:\/>|>)/g)].map(match => match[0]);
// cellStyleXfs contributes the first xf; style index 7 is the ninth overall.
assert.match(cellXfs[8], /numFmtId="164"/);
assert.match(cellXfs[8], /applyNumberFormat="1"/);
const details = report.get("xl/worksheets/sheet2.xml");
assert.match(details, /<c r="A2" s="7"><v>46357<\/v><\/c>/);
assert.doesNotMatch(details, /12\/01\/2026/, "detail date must not be inline text");
// The daily-sheet header/footer date stays formatted text (with weekday),
// and the plan date range above stays text too.
assert.match(report.get("xl/worksheets/sheet3.xml"), /12\/01\/2026 · 周二/);
assert.match(sheet1, /11\/30\/2026 – 12\/06\/2026/);
console.log("Plan Excel three-column multi-period print layout passed");

// Long translations must influence the printable row height, not just
// the visible cell text. A short Chinese stored key must not clip Spanish.
{
  const source={date:"2026-12-01",person:"张三",user_id:"u1",shift:"日班",
    area:"混料",line:"1",job:"巡检",hours:2,status:"完成",notes:"",
    effective_submitted_at:"2026-12-01T10:00:00Z"};
  const ordinary=await unzip(reportXlsx([source],"2026-12-01","2026-12-01","es"));
  const translatedName="Proceso de fabricación para revisión diaria";
  const translated=await unzip(reportXlsx([source],"2026-12-01","2026-12-01","es",
    {areaTranslations:{"混料":{es:translatedName}}}));
  const daily=(entries)=>entries.get("xl/worksheets/sheet1.xml");
  const heights=xml=>[...xml.matchAll(/<row r="\\d+" ht="([0-9.]+)"/g)].map(m=>Number(m[1]));
  const baseline=heights(daily(ordinary));
  const localized=heights(daily(translated));
  assert.match(daily(translated),/Proceso de fabricación para revisión diaria/);
  assert.ok(Math.max(...localized)>Math.max(...baseline),
    "Long Spanish process label must increase daily report row height");
}

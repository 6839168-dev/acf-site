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
assert.match(styles, /<cellXfs count="17">/); // Existing indexes 0–15 preserved; one new centered shrink style.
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

// Inspect the actual generated XML; a sheet is not the same as a physical
// print preview. Styles, dimensions, row breaks and exact text are checked here.
function decodeXml(value="") {
 return value.replace(/&(?:amp|lt|gt|quot|apos);/g,key=>({"&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&apos;":"'"}[key]));
}
function parseRows(xml) {
 return [...xml.matchAll(/<row r="(\d+)" ht="([\d.]+)" customHeight="1">([\s\S]*?)<\/row>/g)].map(m=>({
   id:Number(m[1]),height:Number(m[2]),
   cells:[...m[3].matchAll(/<c r="([A-Z]+)\d+" s="(\d+)"(?: t="inlineStr")?>([\s\S]*?)<\/c>/g)].map(c=>({
     column:c[1],style:Number(c[2]),
     value:decodeXml(c[3].match(/<t xml:space="preserve">([\s\S]*?)<\/t>/)?.[1]??c[3].match(/<v>(.*?)<\/v>/)?.[1]??"")
   }))
 }));
}
function parsedPages(xml) {
 const parsed=parseRows(xml);
 const breaks=[...xml.matchAll(/<brk id="(\d+)"/g)].map(x=>Number(x[1]));
 let previous=0;
 return [...breaks,parsed.length].map(end=>{
  const page=parsed.slice(previous,end);previous=end;
  return page;
 });
}
const widthsOf=xml=>[...xml.matchAll(/<col min="\d+" max="\d+" width="([\d.]+)"/g)].map(x=>Number(x[1]));
const recordRows=page=>page.slice(3,-1).filter(row=>row.cells[0].style===16&&row.cells[0].value!=="");
const firstSheet=async file=>(await unzip(file)).get("xl/worksheets/sheet1.xml");
const date="2026-12-01";
const source={date,person:"测试甲",user_id:"u1",shift:"日班",area:"混料",line:"1",job:"巡检",hours:2,status:"完成",notes:"",effective_submitted_at:date+"T10:00:00Z"};
const planFor=(contents,options={})=>planXlsx([{user_id:"u1",person:"测试甲",period_start:date,period_end:date,items:contents.map(content=>({content}))}],options);
const dailyFor=(items,locale="zh-CN",titles=null)=>reportXlsx(items,date,date,locale,titles);

// Common landscape width, fixed margins, full-height blank rows and a
// borderless 16pt remainder. 13 short actual records move to a second page.
for(const n of [1,12,13]){
 const daily=await firstSheet(dailyFor(Array.from({length:n},()=>source)));
 const plan=await firstSheet(planFor(Array.from({length:n},()=>"巡检")));
 assert.equal(widthsOf(daily).reduce((a,b)=>a+b,0),145);
 assert.equal(widthsOf(plan).reduce((a,b)=>a+b,0),145);
 const expectedPages=n===13?2:1;
 for(const xml of [daily,plan]){
  assert.match(xml,/<pageSetup paperSize="1" orientation="landscape" scale="85"\/>/);
  assert.match(xml,/<pageMargins left="0\.4" right="0\.4" top="1" bottom="0\.5"/);
  const pages=parsedPages(xml);
  assert.equal(pages.length,expectedPages);
  assert.equal(pages.flatMap(recordRows).length,n);
  assert.equal(recordRows(pages[0]).length,Math.min(n,12));
  for(const page of pages){
   assert.deepEqual(page.slice(0,3).map(row=>row.height),[58,50,62]);
   assert.equal(page.reduce((sum,row)=>sum+row.height,0),568);
   assert.equal(page.at(-1).height,22);
   assert.match(page.at(-1).cells[0].value,/页 \/ Page \/ Página/);
   for(const row of page.slice(3,-1)){
    if(row.cells[0].style===0){
      assert.equal(row.height,16);
      assert.ok(row.cells.every(c=>c.style===0&&c.value===""),"partial area must be entirely borderless");
    }else assert.equal(row.height,30,"short bordered record or blank row must be 30pt");
   }
  }
 }
}

// Only content and notes may change the heights. Preserve all aliases
// and use the centered shrink style, never automatic wrapping, in every locale.
const aliases={"混料":{en:"Very long process label with maintenance inspection",es:"Proceso de fabricación para revisión diaria"}};
const lineAliases={"1":{en:"Long production line identifier 12345",es:"Identificador de producción muy largo 12345"}};
assert.match(styles,/<alignment horizontal="center" vertical="center" wrapText="0" shrinkToFit="1"\/>/);
assert.match(styles,/<alignment horizontal="left" vertical="center" shrinkToFit="1"\/>/);
for(const locale of ["zh-CN","en","es"]){
 const name="一位非常长的测试员工姓名 Employee name";
 const localized=await firstSheet(dailyFor([{...source,person:name}],locale,{areaTranslations:aliases,lineTranslations:lineAliases}));
 const row=recordRows(parsedPages(localized)[0])[0];
 assert.equal(row.height,30);
 assert.deepEqual(row.cells.map(c=>c.style),[16,6,16,16,16,4,16,16,4]);
 assert.equal(row.cells[1].value,name);
 assert.equal(row.cells[3].value,aliases["混料"][locale]??"混料");
 assert.equal(row.cells[4].value,lineAliases["1"][locale]??"1");
 const longRow=recordRows(parsedPages(await firstSheet(dailyFor([{...source,job:"primera línea\nsegundo renglón",notes:"检查\n完成"}],locale)))[0])[0];
 assert.ok(longRow.height>30);
}

// With exactly one short row left, a two-line record moves intact to page 2.
const parts=[...Array.from({length:9},()=>"短内容"),"第一行\n第二行","第一行\n第二行","搬到下页\n第二行"];
const boundaryDaily=parsedPages(await firstSheet(dailyFor(parts.map(job=>({...source,job})))));
const boundaryPlan=parsedPages(await firstSheet(planFor(parts)));
for(const pages of [boundaryDaily,boundaryPlan]){
 assert.equal(pages.length,2);
 assert.equal(recordRows(pages[0]).length,11);
 assert.equal(recordRows(pages[1]).length,1);
 assert.equal(recordRows(pages[1])[0].height,38);
}

// Portrait accepts a multi-row record on one fresh page. It must not split
// just because the previous page has room for the first continuation chunk.
const whole=Array.from({length:25},(_,i)=>"行"+i).join("\n");
const portraitBoundary=parsedPages(await firstSheet(planFor([...Array.from({length:7},()=>"短内容"),whole],{orientation:"portrait"})));
assert.equal(portraitBoundary.length,2);
assert.equal(recordRows(portraitBoundary[0]).length,7);
const portraitRows=recordRows(portraitBoundary[1]);
assert.equal(portraitRows.length,2);
assert.equal(portraitRows.map(row=>row.cells[2].value).join(""),whole);
assert.match(portraitRows[1].cells[0].value,/续/);
assert.equal(portraitRows[1].cells[1].value,"");

// Very long job and notes may have different continuation counts. The
// original CJK, Spanish, XML characters, spaces and newlines survive exactly,
// with the hours counted once and the same sequence on subsequent pages.
const job="检查设备 & revisión de producción <ok>\n ".repeat(130);
const notes="备注: información completa > 继续检查\n ".repeat(60);
const longDaily=parsedPages(await firstSheet(dailyFor([{...source,job,notes}], "es")));
assert.ok(longDaily.length>1);
const dailyRows=longDaily.flatMap(recordRows);
assert.equal(dailyRows.map(row=>row.cells[5].value).join(""),job);
assert.equal(dailyRows.map(row=>row.cells[8].value).join(""),notes);
assert.equal(dailyRows[0].cells[6].value,"2");
assert.ok(dailyRows.slice(1).every(row=>row.cells[6].value===""&&row.cells[0].value==="1 (cont.)"));
const longPlanText="安排 mañana & 检查 <equipo>\n ".repeat(180);
const longPlanPages=parsedPages(await firstSheet(planFor([longPlanText],{locale:"es"})));
assert.ok(longPlanPages.length>1);
assert.equal(longPlanPages.flatMap(recordRows).map(row=>row.cells[2].value).join(""),longPlanText);
console.log("Unified daily/plan print widths, shrink styles, record-level pagination, blank padding and exact continuation text passed");

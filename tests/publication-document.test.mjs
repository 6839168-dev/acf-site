import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {publicationXlsx} from "../work/export.js";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
async function unzip(file){
 const buf=Buffer.from(await file.arrayBuffer()),parts=new Map();
 let p=0;
 while(p+30<=buf.length&&buf.readUInt32LE(p)===0x04034b50){
  const n=buf.readUInt16LE(p+26),e=buf.readUInt16LE(p+28),
    length=buf.readUInt32LE(p+18),name=buf.toString("utf8",p+30,p+30+n),
    start=p+30+n+e;
  parts.set(name,buf.toString("utf8",start,start+length));p=start+length;
 }
 return parts;
}
const docs=[
 {kind:"arrangement",title:"设备检修及日常工作安排",periodStart:"2026-12-23",periodEnd:"2026-12-25",
  recipients:["测试员工甲","测试员工乙"],body:"检查混料提升机。\n\n完成 S4、S5 检修。",publisher:"测试领导甲",
  publishedAt:"12/22/2026 1:30 PM"},
 {kind:"notice",title:"设备检修通知",recipients:["测试员工甲"],body:"设备暂停使用。\n检修完成后另行通知。",
  publisher:"测试领导甲",publishedAt:"12/22/2026 1:30 PM"}
];
for(const doc of docs){
 const file=publicationXlsx(doc);
 assert.equal(file.type,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
 assert.match(file.name,/\.xlsx$/);
 const parts=await unzip(file),sheet=parts.get("xl/worksheets/sheet1.xml");
 assert.ok(sheet,"workbook must contain worksheet 1");
 assert.match(parts.get("xl/workbook.xml"),/<sheet name="正式文件" sheetId="1"/);
 assert.equal((parts.get("xl/workbook.xml").match(/<sheet /g)||[]).length,1);
 assert.match(sheet,/showGridLines="0"/);
 assert.match(sheet,/paperSize="1" orientation="portrait"/);
 assert.match(sheet,/mergeCell ref="A\d+:F\d+"/);
 assert.match(sheet,/发布人 \/ Issued by \/ Publicado por/);
 assert.match(sheet,/发布时间 \/ Issued on \/ Fecha de publicación/);
 assert.match(sheet,/接收对象 \/ Recipients \/ Destinatarios/);
 // Auxiliary metadata precedes the title; the main body follows directly.
 const metadataAt=sheet.indexOf("接收对象 / Recipients / Destinatarios");
 const titleAt=sheet.indexOf(doc.title);
 const bodyAt=sheet.indexOf(doc.body.split("\n")[0]);
 assert.ok(metadataAt<titleAt&&titleAt<bodyAt,"metadata, title and body must follow document hierarchy");
 const rowMatches=[...sheet.matchAll(/<row r="\d+"[^>]*>[\s\S]*?<\/row>/g)].map(m=>m[0]);
 assert.ok(rowMatches.some(x=>x.includes("接收对象 /")&&x.includes('s="13"')),"metadata must use small 9pt style");
 assert.ok(rowMatches.some(x=>x.includes(doc.title)&&x.includes('s="8"')),"formal document title must use bold centered style");
 assert.ok(rowMatches.some(x=>x.includes(doc.body.split("\n")[0])&&x.includes('s="15"')),"body must use readable 11pt style");
 assert.ok(rowMatches.some(x=>x.includes("发布人 /")&&x.includes('s="14"')),"publisher must be a small right-aligned line");
 assert.ok(rowMatches.some(x=>x.includes("测试领导甲")&&x.includes('s="14"')),"publisher name must be printed separately, not clipped");
 assert.match(parts.get("xl/styles.xml"),/<cellXfs count="17">/);
 assert.match(sheet,new RegExp(doc.title));
 assert.match(sheet,/测试员工甲/);
 assert.match(sheet,/测试领导甲/);
 assert.doesNotMatch(sheet,/已读|未读|阅读名单|版本号|已停用/);
 if(doc.kind==="arrangement"){
  assert.match(sheet,/工作安排 \/ Work Arrangement \/ Plan de trabajo/);
  assert.match(sheet,/12\/23\/2026/);assert.match(sheet,/12\/25\/2026/);
  assert.match(sheet,/S4、S5 检修/);
 }else{
  assert.match(sheet,/通知公告 \/ Notice \/ Aviso/);
  assert.doesNotMatch(sheet,/工作日期 \/ Work dates/);
  assert.match(sheet,/设备暂停使用/);
 }
}
const longBody="检修记录与安全注意事项。".repeat(1100);
const long=await unzip(publicationXlsx({...docs[0],body:longBody}));
const longSheet=long.get("xl/worksheets/sheet1.xml");
assert.match(longSheet,/<rowBreaks count="[1-9]/,"long body must paginate");
// A split may divide a phrase across cells. Rejoin every body cell and
// compare the complete original, instead of counting contiguous phrases.
const longBodyCells=[...longSheet.matchAll(/<c r="A\d+" s="15" t="inlineStr"><is><t xml:space="preserve">([\s\S]*?)<\/t><\/is><\/c>/g)].map(m=>m[1]).join("");
assert.equal(longBodyCells,longBody,"body must not be cut off across printed pages");
assert.throws(()=>publicationXlsx({kind:"work",title:"bad",body:"text"}),/无效的文件类型/);
const [ui,app,migration,styles]=await Promise.all([
 read("work/publications.js"),read("work/app.js"),
 read("supabase/migrations/20261222210000_unified_publication_documents.sql"),
 read("work/styles.css")]);
assert.doesNotMatch(ui,/createItemListEditor|新增一项|删除此项/);
assert.match(ui,/title\.value=initial\.title/);
assert.match(ui,/publicationBody\(initial\.items\)/);
assert.match(ui,/items:\[\{content\}\]/);
assert.match(ui,/publicationXlsx\(/);
assert.match(ui,/import \{publicationXlsx,publicationBatchXlsx\} from "\.\/export\.js"/);
assert.match(ui,/onShare:\(\)=>shareFile\(publicationFile\(/);
assert.doesNotMatch(ui,/await publicationFile\(/);
assert.doesNotMatch(ui,/\\.txt"/);
assert.match(ui,/function publicationRecordCard/);
assert.match(ui,/publicationCardDates/);
assert.ok(styles.includes(".publicationCard .dailyHead strong"));
assert.match(styles,/white-space:normal; overflow-wrap:anywhere/);
assert.doesNotMatch(app,/planRecordItem,planItemCount,copyCard/);
assert.match(migration,/create or replace function acf_private\.validate_backup_publications/);
assert.match(migration,/create or replace function public\.save_publication_draft/);
console.log("Titled arrangement/notice XLSX, print styles, legacy content and single-body editor passed");

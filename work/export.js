import { usDate } from "./dates.js";
import {shiftLabel} from "./shifts.js";
import {catalogLabel} from "./area-labels.js";
import {compareEmployees} from "./app-helpers.js";
export {compareEmployees};
import {uiText,language} from "./i18n.js";
const xlsxMime =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
function zipStore(files) {
  const enc = new TextEncoder(),
    parts = [],
    central = [];
  let offset = 0;
  const crc = (b) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return ~c >>> 0;
  };
  function header(n, fields) {
    const b = new Uint8Array(n),
      v = new DataView(b.buffer);
    for (const [p, x, size] of fields)
      size === 2 ? v.setUint16(p, x, true) : v.setUint32(p, x, true);
    return b;
  }
  for (const [name, content] of Object.entries(files)) {
    const k = enc.encode(name),
      b = enc.encode(content),
      c = crc(b),
      h = header(30, [
        [0, 0x04034b50, 4],
        [4, 20, 2],
        [14, c, 4],
        [18, b.length, 4],
        [22, b.length, 4],
        [26, k.length, 2],
      ]);
    parts.push(h, k, b);
    central.push(
      header(46, [
        [0, 0x02014b50, 4],
        [4, 20, 2],
        [6, 20, 2],
        [16, c, 4],
        [20, b.length, 4],
        [24, b.length, 4],
        [28, k.length, 2],
        [42, offset, 4],
      ]),
      k,
    );
    offset += h.length + k.length + b.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0),
    count = Object.keys(files).length;
  return new Blob(
    [
      ...parts,
      ...central,
      header(22, [
        [0, 0x06054b50, 4],
        [8, count, 2],
        [10, count, 2],
        [12, size, 4],
        [16, offset, 4],
      ]),
    ],
    { type: xlsxMime },
  );
}

const escXml = (v) =>
  String(v ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const xlsxNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  xlsxRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  xlsxPkg = "http://schemas.openxmlformats.org/package/2006/relationships",
  xlsxXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
// Excel serial for an ISO civil date (days since 1899-12-30, which absorbs
// Excel's fictitious 1900-02-29 for every date after it). Returns null for
// anything that is not a real YYYY-MM-DD date so callers can fall back to
// text instead of writing a bogus number.
export function excelDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day) return null;
  return (ms - Date.UTC(1899, 11, 30)) / 86400000;
}
const baseXlsxStyles =
  xlsxXml +
  '<styleSheet xmlns="' +
  xlsxNs +
  // Custom number format 164 renders serial dates as mm/dd/yyyy; style
  // index 7 (below) is the bordered/centred detail cell using it.
  '"><numFmts count="1"><numFmt numFmtId="164" formatCode="mm/dd/yyyy"/></numFmts><fonts count="3"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><b/><sz val="16"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  [0, 1, 2, 0]
    .map(
      (font, i) =>
        '<xf numFmtId="0" fontId="' +
        font +
        '" fillId="0" borderId="1" xfId="0" applyAlignment="1" applyBorder="1" applyFont="1"><alignment horizontal="' +
        (i === 3 ? "left" : "center") +
        '" vertical="center" wrapText="1"/></xf>',
    )
    .join("") +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="center" shrinkToFit="1"/></xf>' +
  // Index 7: like index 1 (bordered, centred, wrapped) plus the mm/dd/yyyy
  // number format, so detail dates stay real, sortable/filterable dates.
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1" applyBorder="1" applyFont="1" applyNumberFormat="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

// Additional borderless styles exclusively for formal publications.
// Existing indexes 0–7 stay unchanged for the work-report/plan exporters.
const xlsxDocumentStyles=[
 '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
 '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
 '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>',
 '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
 '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>',
 // Small muted labels (left/right) and a readable 11pt unbordered body.
 '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
 '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>',
 '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>'
].join("");
const xlsxStyles=baseXlsxStyles
 .replace('<fonts count="3">','<fonts count="5">')
 .replace('</fonts>','<font><sz val="9"/><color rgb="FF64748B"/><name val="Arial"/></font><font><sz val="11"/><name val="Arial"/></font></fonts>')
 .replace('cellXfs count="8"','cellXfs count="17"')
 .replace("</cellXfs>",xlsxDocumentStyles+
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1" applyBorder="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="0" shrinkToFit="1"/></xf></cellXfs>');

// Shared sheet builder: callers own rows, merges, breaks and page setup.
// Letter paper (paperSize 1); setup.scale prints at a fixed scale with
// manual page breaks, otherwise the sheet fits to one page wide.
function sheetMaker(sheets) {
  return function makeSheet(name, widths, setup, build) {
    const rows = [],
      merges = [],
      breaks = [],
      n = widths.length,
      last = String.fromCharCode(64 + n);
    function row(vals, styles, height) {
      const i = rows.length + 1;
      rows.push(
        '<row r="' +
          i +
          '" ht="' +
          height +
          '" customHeight="1">' +
          Array.from({ length: n }, (_, j) => {
            const v = vals[j] ?? "",
              ref = String.fromCharCode(65 + j) + i,
              st = Array.isArray(styles) ? (styles[j] ?? 1) : styles;
            return (
              '<c r="' +
              ref +
              '" s="' +
              st +
              '"' +
              (typeof v === "number"
                ? "><v>" + v + "</v></c>"
                : ' t="inlineStr"><is><t xml:space="preserve">' +
                  escXml(v) +
                  "</t></is></c>")
            );
          }).join("") +
          "</row>",
      );
    }
    build(row, merges, breaks, rows);
    const m = setup.margins;
    const sheet =
      xlsxXml +
      '<worksheet xmlns="' +
      xlsxNs +
      '"><sheetPr><pageSetUpPr fitToPage="' + (setup.scale ? "0" : "1") + '"/></sheetPr><dimension ref="A1:' +
      last +
      rows.length +
      '"/><sheetViews><sheetView workbookViewId="0" showGridLines="0">' +
      (setup.freeze
        ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
        : "") +
      '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="30"/><cols>' +
      widths
        .map(
          (w, i) =>
            '<col min="' +
            (i + 1) +
            '" max="' +
            (i + 1) +
            '" width="' +
            w +
            '" customWidth="1"/>',
        )
        .join("") +
      "</cols><sheetData>" +
      rows.join("") +
      "</sheetData>" +
      (setup.autoFilter ? '<autoFilter ref="A1:' + last + rows.length + '"/>' : "") +
      (merges.length
        ? '<mergeCells count="' +
          merges.length +
          '">' +
          merges.map((x) => '<mergeCell ref="' + x + '"/>').join("") +
          "</mergeCells>"
        : "") +
      '<printOptions horizontalCentered="1"/>' +
      '<pageMargins left="' + m.left + '" right="' + m.right + '" top="' + m.top +
      '" bottom="' + m.bottom + '" header="0.1" footer="0.1"/>' +
      '<pageSetup paperSize="1" orientation="' + setup.orientation + '"' +
      (setup.scale
        ? ' scale="' + setup.scale + '"/>'
        : ' fitToWidth="1" fitToHeight="0"/>') +
      (breaks.length
        ? '<rowBreaks count="' +
          breaks.length +
          '" manualBreakCount="' +
          breaks.length +
          '">' +
          breaks
            .map((i) => '<brk id="' + i + '" min="0" max="16383" man="1"/>')
            .join("") +
          "</rowBreaks>"
        : "") +
      "</worksheet>";
    sheets.push({ name, sheet, last, count: rows.length, printTitles: setup.printTitles });
  };
}

function buildWorkbook(sheets, filename) {
  const files = {
    "[Content_Types].xml":
      xlsxXml +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map((s, i) =>
        '<Override PartName="/xl/worksheets/sheet' + (i + 1) +
        '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("") +
      "</Types>",
    "_rels/.rels":
      xlsxXml +
      '<Relationships xmlns="' + xlsxPkg + '"><Relationship Id="rId1" Type="' + xlsxRel +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":
      xlsxXml +
      '<workbook xmlns="' + xlsxNs + '" xmlns:r="' + xlsxRel + '"><sheets>' +
      sheets.map((s, i) =>
        '<sheet name="' + escXml(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") +
      "</sheets><definedNames>" +
      sheets.map((s, i) =>
        '<definedName name="_xlnm.Print_Area" localSheetId="' + i + '">' +
        "'" + s.name + "'!$A$1:$" + s.last + "$" + s.count + "</definedName>" +
        (s.printTitles
          ? '<definedName name="_xlnm.Print_Titles" localSheetId="' + i + '">' +
            "'" + s.name + "'!$1:$1</definedName>"
          : "")).join("") +
      "</definedNames></workbook>",
    "xl/_rels/workbook.xml.rels":
      xlsxXml +
      '<Relationships xmlns="' + xlsxPkg + '">' +
      sheets.map((s, i) =>
        '<Relationship Id="rId' + (i + 1) + '" Type="' + xlsxRel +
        '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("") +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + xlsxRel +
      '/styles" Target="styles.xml"/></Relationships>',
    "xl/styles.xml": xlsxStyles,
  };
  sheets.forEach((s, i) => (files["xl/worksheets/sheet" + (i + 1) + ".xml"] = s.sheet));
  return new File([zipStore(files)], filename, { type: xlsxMime });
}

// Split long text into chunks of at most lineLimit wrapped lines so Excel's
// row-height limit never hides content; overflow rides continuation rows.
function splitPrintText(value, width, lineLimit) {
  const chunks = [];
  let chunk = "", columns = 0, lines = 1;
  for (const char of String(value ?? "")) {
    const size = char.codePointAt(0) > 127 ? 2 : 1;
    if (char === "\n" || columns + size > width) {
      if (++lines > lineLimit) {
        chunks.push(chunk);
        chunk = "";
        lines = 1;
      }
      columns = 0;
    }
    chunk += char;
    if (char !== "\n") columns += size;
  }
  chunks.push(chunk);
  return chunks;
}
function printTextLines(value, width) {
  return String(value ?? "")
    .split("\n")
    .reduce(
      (a, l) =>
        a +
        Math.max(
          1,
          Math.ceil(
            [...l].reduce((t, c) => t + (/[^\x00-\x7f]/.test(c) ? 2 : 1), 0) / width,
          ),
        ),
      0,
    );
}


// Shared print layout for the formatted daily report and work plan only.
// Summary/details, publications and employee backups keep their existing styles.
const printTable = Object.freeze({
 titleHeight:58, infoHeight:50, headingHeight:62, rowHeight:30,
 footerHeight:22, safetyHeight:24, lineHeight:15, textPadding:8, scale:85,
 singleCenter:16, singleLeft:6, wrapLeft:4
});
function printTableSetup(orientation="landscape",bindingTop=1) {
  return {orientation,scale:printTable.scale,
    margins:{left:0.4,right:0.4,top:bindingTop,bottom:0.5}};
}
function printTableBudget(setup,infoHeight=printTable.infoHeight) {
  const paperHeight=setup.orientation==="portrait"?11:8.5;
  const usable=(paperHeight-setup.margins.top-setup.margins.bottom)*72;
  const {titleHeight,headingHeight,footerHeight,safetyHeight}=printTable;
  const budget=Math.floor(usable/(setup.scale/100))-titleHeight-infoHeight-headingHeight-footerHeight-safetyHeight;
  if(!Number.isFinite(budget)||budget<printTable.lineHeight*2+printTable.textPadding)
    throw new RangeError("Invalid print margins");
  return budget;
}
// Conservative fixed-width word-aware estimates. Preserve every original
// character, including whitespace and manual newlines, across continuations.
// Excel's own wrapText renders the content; calculations do not insert breaks.
function printTableTextChunks(value,width,maxLines) {
  const chunks=[];
  let text="",lines=1,columns=0;
  const charWidth=char=>char==="\t"?4:char.codePointAt(0)>127?2:1;
  const flush=()=>{
    chunks.push({text,lines});text="";lines=1;columns=0;
  };
  const softWrap=()=>{
    if(lines===maxLines)flush();
    else {lines++;columns=0;}
  };
  for(const token of String(value??"").match(/\n|[^\S\n]+|[^\s]+/gu)||[]) {
    if(token==="\n") {
      // Keep the newline itself in the next chunk if the current one is full.
      if(lines===maxLines)flush();
      text+=token;lines++;columns=0;continue;
    }
    const tokenWidth=[...token].reduce((n,char)=>n+charWidth(char),0);
    if(!/^\s/u.test(token)&&tokenWidth<=width&&columns&&columns+tokenWidth>width)softWrap();
    for(const char of token) {
      const size=charWidth(char);
      if(columns+size>width)softWrap();
      text+=char;columns+=size;
    }
  }
  if(text||!chunks.length)flush();
  return chunks;
}
function printTableRecord(values,widths,budget) {
  const {rowHeight,lineHeight,textPadding}=printTable;
  // Stay below Excel's single-row maximum and also fit a physical print page.
  const maxLines=Math.min(24,Math.floor((budget-textPadding)/lineHeight));
  const columns=values.map((value,i)=>printTableTextChunks(value,widths[i],maxLines));
  return Array.from({length:Math.max(...columns.map(parts=>parts.length))},(_,i)=>{
    const segments=columns.map(parts=>parts[i]);
    return {values:segments.map(part=>part?.text??""),
      height:Math.max(rowHeight,lineHeight*Math.max(...segments.map(part=>part?.lines??1))+textPadding)};
  });
}
// Keep records together whenever the whole record fits on a page. Only a
// record taller than a complete page may continue across page boundaries.
function printTablePages(groups,budget) {
  const pages=[];
  let page=[],used=0;
  const next=()=>{if(page.length)pages.push(page);page=[];used=0;};
  for(const group of groups) {
    const total=group.reduce((sum,entry)=>sum+entry.height,0);
    if(page.length&&used+total>budget)next();
    for(const entry of group) {
      if(page.length&&used+entry.height>budget)next();
      page.push(entry);used+=entry.height;
    }
  }
  if(page.length||!pages.length)pages.push(page);
  return pages;
}
function printTableFooter(row,merges,breaks,rows,remaining,label,lastColumn,hasNext) {
  while(remaining>=printTable.rowHeight) {
    row([],1,printTable.rowHeight);remaining-=printTable.rowHeight;
  }
  // A partial final area is unbordered, not a half-height table row.
  if(remaining>0)row([],0,remaining);
  const i=rows.length+1;
  row([label],5,printTable.footerHeight);
  merges.push("A"+i+":"+lastColumn+i);
  if(hasNext)breaks.push(rows.length);
}

// One shared portrait, borderless, Word-like Excel layout for both types of
// published document. Body and names are never shortened: long sections are
// broken into print-safe rows and explicit Letter-paper page breaks.
export function publicationXlsx(document={}) {
 return publicationWorkbook([document]);
}
// Every selected publication keeps its original formal document layout in a separate worksheet.
export function publicationBatchXlsx(documents,filename="安排通知-批量导出.xlsx"){
 if(!Array.isArray(documents)||!documents.length)throw Error("没有可导出的内容");
 if(documents.length>100)throw Error("每次最多导出100条，请缩小日期范围");
 return publicationWorkbook(documents,filename);
}
function publicationWorkbook(documents,filename=null){
 const sheets=[],makeSheet=sheetMaker(sheets);
 for(const [index,document] of documents.entries()){
 const {kind,title,periodStart,periodEnd,recipients=[],body,publisher="",publishedAt=""}=document;
 if(!["arrangement","notice"].includes(kind))throw Error("无效的文件类型");
 const heading=kind==="arrangement"
  ?"工作安排 / Work Arrangement / Plan de trabajo"
  :"通知公告 / Notice / Aviso";
 const name=String(title||"").trim(),content=String(body||"").trim();
 if(!name||!content)throw Error("文件标题或正文不能为空");
 const period=kind==="arrangement" ?
  (periodStart&&periodEnd?(usDate(periodStart)+(periodStart===periodEnd?"":" — "+usDate(periodEnd))):""):"";
 const names=(Array.isArray(recipients)?recipients:[]).map(x=>String(x||"").trim()).filter(Boolean).join("、");
 const setup={orientation:"portrait",scale:85,
  margins:{left:0.65,right:0.65,top:0.7,bottom:0.7}};
 makeSheet(documents.length===1?"正式文件":String(index+1).padStart(3,"0")+"-"+name.replace(/[\\/:*?"<>|\[\]]/g,"").slice(0,23),[10,12,14,14,12,10],setup,(row,merges,breaks,rows)=>{
  let used=0;
  const pageBudget=680; // Letter height after margins at the chosen print scale.
  const add=(text,style,height)=>{
   if(used+height>pageBudget&&used>0){breaks.push(rows.length);used=0;}
   row([text],style,height);
   const line=rows.length;merges.push("A"+line+":F"+line);
   used+=height;
  };
  const addWrapped=(text,style,{width=62,lineLimit=16,lineHeight=19,minHeight=24}={})=>{
   for(const chunk of splitPrintText(String(text??""),width,lineLimit)){
    const height=Math.max(minHeight,Math.min(338,lineHeight*printTextLines(chunk,width)+7));
    add(chunk,style,height);
   }
  };
  // Compact, unobtrusive metadata above the main title and body.
  add(heading,13,21);
  if(kind==="arrangement")
   addWrapped("工作日期 / Work dates / Fechas de trabajo： "+period,13,
    {width:68,lineLimit:8,lineHeight:14,minHeight:20});
  addWrapped("接收对象 / Recipients / Destinatarios： "+names,13,
   {width:68,lineLimit:8,lineHeight:14,minHeight:20});
  add("",13,10);
  // Title and main text form a single visual section without a divider.
  addWrapped(name,8,{width:42,lineLimit:5,lineHeight:32,minHeight:37});
  add("",13,7);
  addWrapped(content,15,{width:59,lineLimit:16,lineHeight:19,minHeight:28});
  add("",13,16);
  // Put the actual publisher and timestamp on right-aligned small lines;
  // never clip the values after long trilingual labels.
  const footer=[["发布人 / Issued by / Publicado por",String(publisher||"")]];
  if(publishedAt)footer.push(["发布时间 / Issued on / Fecha de publicación",String(publishedAt)]);
  const footerHeight=footer.length*39;
  if(used+footerHeight>pageBudget&&used>0){breaks.push(rows.length);used=0;}
  for(const [label,value] of footer){
   add(label,14,19);
   addWrapped(value,14,{width:65,lineLimit:6,lineHeight:14,minHeight:20});
  }
 });

 }
 const first=documents[0];
 const safe=String(first.title||"文件").replace(/[\\/:*?"<>|]/g,"").slice(0,40)||"文件";
 return buildWorkbook(sheets,filename||((first.kind==="arrangement"?"工作安排":"通知公告")+"-"+safe+".xlsx"));
}

// Readable multi-sheet export, separate from the lossless JSON backup required
// before a permanent employee deletion.
export function employeeViewXlsx(data,locale=language) {
 if(!data || !/^openaa-employee-backup-v\d+$/.test(data.format||"") || !data.employee?.id)
   throw Error(uiText("员工资料格式无效"));
 const sheets=[],makeSheet=sheetMaker(sheets);
 // Excel worksheet names cannot contain / or other reserved characters and
 // must be at most 31 characters after localization.
 const sheetTitle=value=>String(value).replace(/[\\/:*?\[\]]/g,"-").slice(0,31);
 const setup={orientation:"landscape",freeze:true,printTitles:true,
   margins:{left:0.3,right:0.3,top:0.5,bottom:0.5}};
 const groups=[
  ["employee",uiText("员工资料",undefined,locale)],["preview",uiText("数据统计",undefined,locale)],
  ["report_versions",uiText("工作报表",undefined,locale)],["work_drafts",uiText("工作草稿",undefined,locale)],
  ["report_requests",uiText("报表申请",undefined,locale)],["report_tasks",uiText("报表催办",undefined,locale)],
  ["report_recycle_bin",uiText("报表回收",undefined,locale)],["report_task_history",uiText("催办历史",undefined,locale)],
  ["operation_grants",uiText("额外授权",undefined,locale)],["user_preferences",uiText("个人设置",undefined,locale)],
  ["plan_drafts",uiText("计划草稿",undefined,locale)],["plan_versions",uiText("工作计划",undefined,locale)],
  ["plan_requests",uiText("计划申请",undefined,locale)],["plan_tasks",uiText("计划催办",undefined,locale)],
  ["plan_review_dismissals",uiText("计划清除记录",undefined,locale)],["plan_recycle_bin",uiText("计划回收",undefined,locale)],
  ["publication_drafts",uiText("安排通知草稿",undefined,locale)]
 ];
 const columns=[uiText("序号",undefined,locale),uiText("字段",undefined,locale),uiText("内容",undefined,locale)];
 makeSheet(uiText("导出信息",undefined,locale),[14,34,100],setup,row=>{
  row(columns,2,38);
  row([1,uiText("导出格式",undefined,locale),data.format],1,30);
  row([2,uiText("导出时间",undefined,locale),data.exported_at||""],1,30);
  row([3,uiText("员工姓名",undefined,locale),data.employee.display_name||""],1,30);
 });
 for(const [key,label] of groups) {
  if(!Object.hasOwn(data,key))continue;
  const value=data[key],items=Array.isArray(value)?value:[value];
  makeSheet(sheetTitle(label),[14,34,100],setup,row=>{
   row(columns,2,38);
   if(!items.length){row(["",uiText("记录数量",undefined,locale),"0"],1,30);return;}
   for(let i=0;i<items.length;i++){
    const item=items[i],fields=item&&typeof item==="object"&&!Array.isArray(item)
      ?Object.entries(item):[[uiText("内容",undefined,locale),item]];
    if(!fields.length){row([i+1,uiText("记录",undefined,locale),uiText("（空）",undefined,locale)],1,30);continue;}
    for(const [key,raw] of fields) {
     const value=raw===null?"":typeof raw==="object"?JSON.stringify(raw):String(raw);
     // Keep raw field identifiers and data as stored, for lossless inspection.
     const parts=value.match(/[\s\S]{1,16000}/g)||[""];
     for(let j=0;j<parts.length;j++)
       row([j?"":i+1,j?key+uiText("（续）",undefined,locale):key,parts[j]],1,Math.min(150,30+15*Math.ceil(parts[j].length/90)));
    }
   }
  });
 }
 return buildWorkbook(sheets,uiText("员工资料",undefined,locale)+"-"+data.employee.id+".xlsx");
}

export function reportXlsx(records, from, to, locale = "zh-CN", titles = null) {
  const dailyTitle = titles?.daily?.filter(Boolean).join("\n") ||
    "机电工工作日报表\nMechatronics Technician Daily Work Report\nReporte diario de mantenimiento";
  const localText=value=>uiText(value,undefined,locale);
  const localArea=value=>catalogLabel(value,locale,titles?.areaTranslations);
  const localLine=value=>catalogLabel(value,locale,titles?.lineTranslations);
  const mode = from === to ? "day" : "range",
    period = from === to ? from : from + "_" + to;
  const rs = records.slice().sort((a, b) => a.date.localeCompare(b.date) || (Date.parse(a.effective_submitted_at)-Date.parse(b.effective_submitted_at)) || String(a.user_id??"").localeCompare(String(b.user_id??"")));
  if (!rs.length) throw Error("该日期范围没有工作记录");
  const sheets = [];
  const makeSheet = sheetMaker(sheets);
  const summarySetup = {orientation:"portrait", freeze:true, autoFilter:true, printTitles:true,
    margins:{left:0.3,right:0.3,top:0.3,bottom:0.3}};
  const dailySetup = printTableSetup();
  const hours = (r) => Number(r.hours) || 0,
    round = (n) => Math.round(n * 100) / 100,
    byDate = new Map();
  for (const r of rs) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  if (mode !== "day") {
    const people = new Map();
    for (const r of rs) {
      const key = r.user_id ?? r.person;
      if (!people.has(key)) people.set(key, []);
      people.get(key).push(r);
    }
    makeSheet("汇总 · Summary · Resumen", [24, 14, 14, 14, 14, 14], summarySetup, (row) => {
      row(
        ["姓名\nName\nNombre", "记录天数\nDays logged\nDías registrados", "工作项数\nItems\nEntradas", "总工时\nTotal hours\nHoras totales", "已完成\nCompleted\nCompletados", "其他状态\nOther\nOtros"],
        2,
        62,
      );
      for (const items of [...people.values()].sort(([a],[b]) => compareEmployees(a.person,a.user_id,b.person,b.user_id,locale))) {
        const done = items.filter(
          (r) => r.status === "完成" || r.status === "已完成",
        ).length;
        row(
          [
            items[0].person,
            new Set(items.map((r) => r.date)).size,
            items.length,
            round(items.reduce((a, r) => a + hours(r), 0)),
            done,
            items.length - done,
          ],
          [4, 1, 1, 1, 1, 1],
          28,
        );
      }
      const done = rs.filter(
        (r) => r.status === "完成" || r.status === "已完成",
      ).length;
      row(
        [
          "合计（人次天）\nTotal (person-days)\nTotal (días-persona)",
          [...people.values()].reduce(
            (a, x) => a + new Set(x.map((r) => r.date)).size,
            0,
          ),
          rs.length,
          round(rs.reduce((a, r) => a + hours(r), 0)),
          done,
          rs.length - done,
        ],
        2,
        62,
      );
    });
    makeSheet("明细 · Details · Detalles", [15, 22, 9, 16, 10, 65, 12, 15, 30], summarySetup, (row) => {
      row(
        [
          "日期\nDate\nFecha",
          "姓名\nName\nNombre",
          "班次\nShift\nTurno",
          "工序\nProcess\nProceso",
          "线号\nLine\nLínea",
          "工作内容\nWork performed\nTrabajo realizado",
          "工时\nHours\nHoras",
          "完成情况\nStatus\nEstado",
          "备注\nNotes\nNotas",
        ],
        2,
        62,
      );
      for (const r of rs.flatMap(record => printRows(record)))
        row(
          [
            // Real Excel date (serial + style 7 mm/dd/yyyy) so the detail
            // column sorts and filters as dates; the daily-sheet header and
            // the plan date range stay formatted text.
            excelDate(r.date) ?? usDate(r.date),
            r.person,
            shiftLabel(r.shift,locale),
            localArea(r.area),
            localLine(r.line),
            r.job,
            r.continuation ? "" : hours(r),
            localText(r.status),
            r.notes,
          ],
          [7, 4, 1, 1, 1, 4, 1, 1, 4],
          height(r),
        );
    });
  }
  // Excel limits row height. Put overflow text on continuation rows so print
  // previews show the complete job and notes without duplicating work hours.
  function printRows(record, lineLimit = 18) {
    const jobs = splitPrintText(record.job, 50, lineLimit),
      notes = splitPrintText(record.notes, 11, lineLimit);
    return Array.from({length: Math.max(jobs.length, notes.length)}, (_, i) => ({
      ...record, job: jobs[i] ?? "", notes: notes[i] ?? "",
      hours: i ? "" : record.hours, continuation: i > 0,
    }));
  }
  function height(r) {
    return Math.min(
      380,
      Math.max(
        30,
        15 *
          Math.max(
            printTextLines(r.job, 54),
            printTextLines(r.notes, 12),
            printTextLines(r.person, 14),
            printTextLines(localArea(r.area), 12),
            printTextLines(r.status, 12),
          ) +
          8,
      ),
    );
  }
  for (const [date, items] of byDate) {
    const people = new Map();
    for (const r of items) {
      const key = r.user_id ?? r.person;
      if (!people.has(key)) people.set(key, []);
      people.get(key).push(r);
    }
    const ordered = [...people.values()].flat(),
      allNames = [...people.values()].map(group => group[0].person).join("、"),
      names = allNames.length > 96 ? "见姓名栏 / See names below / Ver nombres" : allNames,
      infoHeight = Math.max(printTable.infoHeight, Math.ceil(names.length / 32) * 16),
      budget = printTableBudget(dailySetup,infoHeight),
      groups = ordered.map(record=>printTableRecord([record.job,record.notes],[50,11],budget)
        .map((entry,i)=>({r:{...record,job:entry.values[0],notes:entry.values[1],continuation:i>0},height:entry.height}))),
      pages = printTablePages(groups,budget);
    const formatted = usDate(date),
      weekday = " · " + new Intl.DateTimeFormat(locale,{weekday:"short",timeZone:"UTC"})
        .format(new Date(date+"T12:00:00Z"));
    makeSheet(
      date,
      [7, 12, 9, 13, 10, 57, 11, 12, 14],
      dailySetup,
      (row, merges, breaks, rows) => {
        let seq = 0;
        for (let p = 0; p < pages.length; p++) {
          let i = rows.length + 1;
          row(
            [dailyTitle],
            3,
            printTable.titleHeight,
          );
          merges.push("A" + i + ":I" + i);
          i++;
          row(
            [
              "姓名\nName\nNombre",
              "",
              names,
              "",
              "",
              "",
              "日期\nDate\nFecha",
              formatted + weekday,
            ],
            [2, 2, 4, 4, 4, 4, 2, 2, 2],
            infoHeight,
          );
          merges.push(
            "A" + i + ":B" + i,
            "C" + i + ":F" + i,
            "H" + i + ":I" + i,
          );
          row(
            [
              "序号\nNo.\nN.º",
              "姓名\nName\nNombre",
              "班次\nShift\nTurno",
              "工序\nProcess\nProceso",
              "线号\nLine\nLínea",
              "工作内容\nWork performed\nTrabajo realizado",
              "工时\nHours\nHoras",
              "完成情况\nStatus\nEstado",
              "备注\nNotes\nNotas",
            ],
            2,
            printTable.headingHeight,
          );
          let remaining = budget;
          for (const { r, height } of pages[p]) {
            row(
              [
                r.continuation ? seq + uiText("（续）",undefined,locale) : ++seq,
                r.person,
                shiftLabel(r.shift,locale),
                localArea(r.area),
                localLine(r.line),
                r.job,
                r.continuation ? "" : hours(r),
                localText(r.status),
                r.notes,
              ],
              [printTable.singleCenter, printTable.singleLeft, printTable.singleCenter, printTable.singleCenter, printTable.singleCenter, printTable.wrapLeft, printTable.singleCenter, printTable.singleCenter, printTable.wrapLeft],
              height,
            );
            remaining -= height;
          }
          printTableFooter(row,merges,breaks,rows,remaining,
            formatted+" · 页 / Page / Página "+(p+1)+" / "+pages.length,"I",p<pages.length-1);
        }
      },
    );
  }
  return buildWorkbook(sheets,
    "机电工工作" + (mode === "day" ? "日" : "期间") + "报表-" + period + ".xlsx");
}

// Plan Excel: only sequence, name and plan content, one worksheet per
// period (title + date range), Letter landscape by default with a binding
// margin at the top. Long content continues on following rows without
// repeating the sequence number or name, so each item counts once.
// Options: title (print title), orientation ("landscape"|"portrait"),
// bindingTop (top margin in inches), locale (employee sort).
export function planXlsx(records, {title, orientation = "landscape", bindingTop = 1, locale = "zh-CN"} = {}) {
  const landscape = orientation !== "portrait";
  const widths = landscape ? [8, 24, 113] : [8, 20, 72];
  const contentWidth = landscape ? 103 : 66;
  const setup = printTableSetup(landscape?"landscape":"portrait",bindingTop);
  const printTitle = title || "工作计划表\nWork Plan\nPlan de trabajo";
  const periods = new Map();
  for (const record of records) {
    const key = record.period_start + ":" + record.period_end;
    if (!periods.has(key)) periods.set(key, []);
    periods.get(key).push(record);
  }
  const orderedPeriods = [...periods.entries()]
    .sort(([a], [b]) => a.localeCompare(b));
  if (!orderedPeriods.length) throw Error("该日期范围没有工作计划");
  const sheets = [];
  const makeSheet = sheetMaker(sheets);
  const usedNames = new Set();
  const formatDate = usDate;
  const budget = printTableBudget(setup);
  for (const [, group] of orderedPeriods) {
    const {period_start: start, period_end: end} = group[0];
    const people = group.slice().sort((a, b) =>
      compareEmployees(a.person, a.user_id, b.person, b.user_id, locale));
    const groups = [];
    let seq = 0;
    for (const person of people) {
      for (const item of person.items || []) {
        const content = typeof item === "string" ? item : item.content;
        seq += 1;
        groups.push(printTableRecord([content],[contentWidth],budget).map((entry,i)=>({
          seq:i?seq+uiText("（续）",undefined,locale):seq,
          name:i?"":person.person,
          content:entry.values[0],height:entry.height
        })));
      }
    }
    const pages = printTablePages(groups,budget);
    const rangeLabel = start === end
      ? formatDate(start)
      : formatDate(start) + " – " + formatDate(end);
    let sheetName = start === end ? start
      : start + "_" + (start.slice(0, 4) === end.slice(0, 4) ? end.slice(5) : end);
    sheetName = sheetName.slice(0, 31);
    if (usedNames.has(sheetName)) {
      let n = 2;
      while (usedNames.has(sheetName.slice(0, 27) + " (" + n + ")")) n += 1;
      sheetName = sheetName.slice(0, 27) + " (" + n + ")";
    }
    usedNames.add(sheetName);
    makeSheet(sheetName, widths, setup, (row, merges, breaks, rows) => {
      for (let p = 0; p < pages.length; p++) {
        let i = rows.length + 1;
        row([printTitle], 3, printTable.titleHeight);
        merges.push("A" + i + ":C" + i);
        i += 1;
        row(["日期范围\nDate range\nIntervalo", "", rangeLabel], [2, 2, 4], printTable.infoHeight);
        merges.push("A" + i + ":B" + i);
        row(["序号\nNo.\nN.º", "姓名\nName\nNombre",
          "计划内容\nPlan content\nContenido del plan"], 2, printTable.headingHeight);
        let remaining = budget;
        for (const entry of pages[p]) {
          row([entry.seq, entry.name, entry.content], [printTable.singleCenter, printTable.singleLeft, printTable.wrapLeft], entry.height);
          remaining -= entry.height;
        }
        printTableFooter(row,merges,breaks,rows,remaining,
          rangeLabel+" · 页 / Page / Página "+(p+1)+" / "+pages.length,"C",p<pages.length-1);
      }
    });
  }
  const first = orderedPeriods[0][1][0].period_start;
  const last = orderedPeriods.at(-1)[1][0].period_end;
  return buildWorkbook(sheets,
    "工作计划-" + (first === last ? first : first + "_" + last) + ".xlsx");
}

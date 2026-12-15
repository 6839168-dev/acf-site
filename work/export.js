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
export function compareEmployees(nameA, idA, nameB, idB, locale) {
  return nameA.localeCompare(nameB, locale, {numeric:true}) || String(idA).localeCompare(String(idB));
}
export function reportXlsx(records, from, to, locale = "zh-CN") {
  const esc = (v) =>
      String(v ?? "")
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;"),
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    pkg = "http://schemas.openxmlformats.org/package/2006/relationships",
    xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const styles =
    xml +
    '<styleSheet xmlns="' +
    ns +
    '"><fonts count="3"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><b/><sz val="16"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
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
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="center" shrinkToFit="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  const mode = from === to ? "day" : "range",
    period = from === to ? from : from + "_" + to;
  const rs = records.slice().sort((a, b) => a.date.localeCompare(b.date) || (Date.parse(a.effective_submitted_at)-Date.parse(b.effective_submitted_at)) || String(a.user_id??"").localeCompare(String(b.user_id??"")));
  if (!rs.length) throw Error("该日期范围没有工作记录");
  const sheets = [];
  function makeSheet(name, widths, daily, build) {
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
                  esc(v) +
                  "</t></is></c>")
            );
          }).join("") +
          "</row>",
      );
    }

    build(row, merges, breaks, rows);
    const sheet =
      xml +
      '<worksheet xmlns="' +
      ns +
      '"><sheetPr><pageSetUpPr fitToPage="' + (daily ? "0" : "1") + '"/></sheetPr><dimension ref="A1:' +
      last +
      rows.length +
      '"/><sheetViews><sheetView workbookViewId="0" showGridLines="0">' +
      (daily
        ? ""
        : '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>') +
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
      (daily ? "" : '<autoFilter ref="A1:' + last + rows.length + '"/>') +
      (merges.length
        ? '<mergeCells count="' +
          merges.length +
          '">' +
          merges.map((x) => '<mergeCell ref="' + x + '"/>').join("") +
          "</mergeCells>"
        : "") +
      (daily ? '<pageMargins left="0.4" right="0.4" top="1" bottom="0.5" header="0.1" footer="0.1"/><pageSetup paperSize="1" orientation="landscape" scale="85"/>' : '<pageMargins left="0.3" right="0.3" top="0.3" bottom="0.3" header="0.1" footer="0.1"/><pageSetup paperSize="1" orientation="portrait" fitToWidth="1" fitToHeight="0"/>') +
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

    sheets.push({ name, sheet, last, count: rows.length, daily });
  }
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
    makeSheet("汇总 · Summary · Resumen", [24, 14, 14, 14, 14, 14], false, (row) => {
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
    makeSheet("明细 · Details · Detalles", [15, 22, 9, 16, 10, 65, 12, 15, 30], false, (row) => {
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
            r.date,
            r.person,
            r.shift,
            r.area,
            r.line,
            r.job,
            r.continuation ? "" : hours(r),
            r.status,
            r.notes,
          ],
          [1, 4, 1, 1, 1, 4, 1, 1, 4],
          height(r),
        );
    });
  }
  // Excel limits row height. Put overflow text on continuation rows so print
  // previews show the complete job and notes without duplicating work hours.
  function printRows(record, lineLimit = 18) {
    function split(value, width) {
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
    const jobs = split(record.job, 50), notes = split(record.notes, 11);
    return Array.from({length: Math.max(jobs.length, notes.length)}, (_, i) => ({
      ...record, job: jobs[i] ?? "", notes: notes[i] ?? "",
      hours: i ? "" : record.hours, continuation: i > 0,
    }));
  }
  function height(r) {
    const lines = (v, w) =>
      String(v ?? "")
        .split("\n")
        .reduce(
          (a, l) =>
            a +
            Math.max(
              1,
              Math.ceil(
                [...l].reduce(
                  (t, c) => t + (/[^\x00-\x7f]/.test(c) ? 2 : 1),
                  0,
                ) / w,
              ),
            ),
          0,
        );
    return Math.min(
      380,
      Math.max(
        30,
        15 *
          Math.max(
            lines(r.job, 54),
            lines(r.notes, 12),
            lines(r.person, 14),
            lines(r.area, 12),
            lines(r.status, 12),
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
      infoHeight = Math.max(50, Math.ceil(names.length / 32) * 16),
      // Landscape Letter: 504 printable points at 85%, less headers, footer and safety margin.
      budget = Math.floor(504 / 0.85) - 58 - infoHeight - 62 - 22 - 24,
      pages = [];
    let page = [],
      used = 0;
    for (const r of ordered.flatMap(record => printRows(record, Math.min(24, Math.floor((budget - 8) / 15))))) {
      const h = height(r);
      if (page.length && used + h > budget) {
        pages.push(page);
        page = [];
        used = 0;
      }
      page.push({ r, h });
      used += h;
    }
    if (page.length) pages.push(page);
    const formatted =
        date.slice(5, 7) + "/" + date.slice(8, 10) + "/" + date.slice(0, 4),
      weekday =
        " · 周" + "日一二三四五六"[new Date(date + "T12:00:00").getDay()];
    makeSheet(
      date,
      [7, 12, 9, 13, 10, 57, 11, 12, 14],
      true,
      (row, merges, breaks, rows) => {
        let seq = 0;
        for (let p = 0; p < pages.length; p++) {
          let i = rows.length + 1;
          row(
            ["机电工工作日报表\nMechatronics Technician Daily Work Report\nReporte diario de mantenimiento"],
            3,
            58,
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
            62,
          );
          let remaining = budget;
          for (const { r, h } of pages[p]) {
            row(
              [
                r.continuation ? seq + "（续）" : ++seq,
                r.person,
                r.shift,
                r.area,
                r.line,
                r.job,
                r.continuation ? "" : hours(r),
                r.status,
                r.notes,
              ],
              [1, 6, 1, 1, 1, 4, 1, 1, 4],
              h,
            );
            remaining -= h;
          }
          while (remaining > 0) {
            const h = remaining <= 45 ? remaining : 30;
            row([], 1, h);
            remaining -= h;
          }
          i = rows.length + 1;
          row(
            [formatted + " · 页 / Page / Página " + (p + 1) + " / " + pages.length],
            5,
            22,
          );
          merges.push("A" + i + ":I" + i);
          if (p < pages.length - 1) breaks.push(rows.length);
        }
      },
    );
  }
  const files = {
    "[Content_Types].xml":
      xml +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets
        .map(
          (s, i) =>
            '<Override PartName="/xl/worksheets/sheet' +
            (i + 1) +
            '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
        )
        .join("") +
      "</Types>",
    "_rels/.rels":
      xml +
      '<Relationships xmlns="' +
      pkg +
      '"><Relationship Id="rId1" Type="' +
      rel +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":
      xml +
      '<workbook xmlns="' +
      ns +
      '" xmlns:r="' +
      rel +
      '"><sheets>' +
      sheets
        .map(
          (s, i) =>
            '<sheet name="' +
            esc(s.name) +
            '" sheetId="' +
            (i + 1) +
            '" r:id="rId' +
            (i + 1) +
            '"/>',
        )
        .join("") +
      "</sheets><definedNames>" +
      sheets
        .map(
          (s, i) =>
            '<definedName name="_xlnm.Print_Area" localSheetId="' +
            i +
            "\">'" +
            s.name +
            "'!$A$1:$" +
            s.last +
            "$" +
            s.count +
            "</definedName>" + (s.daily ? "" :
              '<definedName name="_xlnm.Print_Titles" localSheetId="' + i + '">' +
              "'" + s.name + "'!$1:$1</definedName>"),
        )
        .join("") +
      "</definedNames></workbook>",
    "xl/_rels/workbook.xml.rels":
      xml +
      '<Relationships xmlns="' +
      pkg +
      '">' +
      sheets
        .map(
          (s, i) =>
            '<Relationship Id="rId' +
            (i + 1) +
            '" Type="' +
            rel +
            '/worksheet" Target="worksheets/sheet' +
            (i + 1) +
            '.xml"/>',
        )
        .join("") +
      '<Relationship Id="rId' +
      (sheets.length + 1) +
      '" Type="' +
      rel +
      '/styles" Target="styles.xml"/></Relationships>',
    "xl/styles.xml": styles,
  };
  sheets.forEach(
    (s, i) => (files["xl/worksheets/sheet" + (i + 1) + ".xml"] = s.sheet),
  );
  return new File(
    [zipStore(files)],
    "机电工工作" +
      (mode === "day" ? "日" : "期间") +
      "报表-" +
      period +
      ".xlsx",
    { type: xlsxMime },
  );
}

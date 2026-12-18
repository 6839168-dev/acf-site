import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {messages} from "../work/messages.js";
import {grantGroups} from "../work/permissions.js";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");
const [app, management, ui] = await Promise.all([
  read("work/app.js"), read("work/management.js"), read("work/ui.js"),
]);

// 1. my_plan_versions is paginated server-side: the personal list pages
// at 100 with load-more, export loops at 200, and the exact-period lookup
// loops at 100 until found. Nothing is silently capped anymore, so the
// old 1,000-row truncation warning (copy and translations) is gone.
assert.match(app, /db\.rpc\("my_plan_versions",\{from_date:from,to_date:to,page_size:100,page_offset:offset\}\)/);
assert.match(app, /personalPlanMore\.hidden=versions\.length<100;/);
assert.match(app, /for \(let offset = 0; ; offset \+= 200\) \{[\s\S]*?db\.rpc\("my_plan_versions", \{[\s\S]*?page_size: 200, page_offset: offset,/);
assert.match(app, /for\(let offset=0;!exact;offset\+=100\)\{[\s\S]*?page_size:100,page_offset:offset/);
assert.ok(!app.includes("PLAN_VERSION_ROW_LIMIT") && !app.includes("planTruncationWarning"),
  "truncation warning must be deleted, not bypassed");
for (const text of ["计划已达1000条上限", "导出文件可能不完整", "继续导出"])
  assert.ok(!app.includes(text) && !Object.hasOwn(messages, text),
    "dead truncation copy left behind: " + text);

// Shared warning component behaviour.
globalThis.document = {createElement: (tag) => ({
  tagName: tag.toUpperCase(), attributes: {},
  setAttribute(k, v) { this.attributes[k] = v; },
})};
const {createWarning} = await import("../work/ui.js");
const warning = createWarning("⚠ test");
assert.equal(warning.className, "uiWarning");
assert.equal(warning.attributes.role, "alert");
assert.equal(warning.textContent, "⚠ test");
assert.ok(!app.includes("createWarning"), "app no longer renders the truncation warning");
assert.match(ui, /export function createWarning\(text\)/);

// 2. Password change errors are never blank: the catch goes through the
// shared translateError, whose fallback is localized in all three languages.
assert.match(app, /\}catch\(e\)\{error\.textContent=translateError\(e\?\.message\);\}/);
assert.ok(!app.includes("error.textContent=errorText(e.message)"),
  "errorText alone can return null and blank the password error line");
assert.deepEqual(messages["操作失败，请稍后重试或联系管理员。"].map((v) => typeof v),
  ["string", "string"]);

// 3. Management recycle-bin/log timestamps use factory time, not device time.
assert.match(management, /const dateTime = \(value\) => usDateTime\(value, factoryTimeZone\?\.\(\) \|\| "America\/New_York"\);/);
// Shared recycle flow (both bins) + logEntry = 2 source sites.
assert.equal((management.match(/dateTime\(row\.(deleted_at|occurred_at)\)/g) || []).length, 2);
assert.ok(!/usDateTime\(row\./.test(management), "device-zone timestamp left in management");
assert.match(app, /createReportManagement\(\{[\s\S]*?factoryTimeZone,/);
assert.ok(!management.includes("new Date(year"), "month bounds must use shared monthRange");
// Shared open flow serves report and plan lists: one monthRange site.
assert.equal((management.match(/monthRange\(value\)/g) || []).length, 1);

// 4. Every Chinese string literal inside uiText(...) has an en/es entry,
// including the three that were missing; indirect label sets checked too.
for (const key of ["申请修改", "原因（选填）", "申请内容"]) {
  assert.ok(Array.isArray(messages[key]) && messages[key].length === 2
    && messages[key].every((v) => v.trim()), "missing trilingual entry: " + key);
}
const sources = [];
for (const name of await readdir(new URL("../work/", import.meta.url)))
  if (name.endsWith(".js") && !name.startsWith("vendor"))
    sources.push(["work/" + name, await read("work/" + name)]);
sources.push(["index.html", await read("index.html")],
  ["cloud-work.html", await read("cloud-work.html")],
  ["recover.html", await read("recover.html")]);
const missing = [];
for (const [file, source] of sources) {
  for (const match of source.matchAll(/\buiText\s*\(/g)) {
    let i = match.index + match[0].length, depth = 1, quote = null;
    for (; i < source.length && depth > 0; i++) {
      const c = source[i];
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; }
      else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    const expr = source.slice(match.index + match[0].length, i - 1);
    for (const literal of expr.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)) {
      const key = literal[1] !== undefined ? JSON.parse('"' + literal[1] + '"') : literal[2];
      // Comparison values (task_type, decision, error codes) are not copy.
      if (/[一-鿿]/.test(key) && !Object.hasOwn(messages, key))
        missing.push(file + ": " + key);
    }
  }
}
assert.deepEqual(missing, [], "uiText literals without messages entries");
for (const label of [...grantGroups.map((g) => g.label),
  ...[...management.matchAll(/add\("([^"]+)"/g)].map((m) => m[1]),
  "管理员", "领导", "员工"])
  assert.ok(Object.hasOwn(messages, label), "indirect uiText label missing: " + label);

console.log("Frontend fixes (plan pagination, password error, factory time, trilingual keys) passed");

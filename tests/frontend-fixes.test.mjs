import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {messages} from "../work/messages.js";
import {grantGroups} from "../work/permissions.js";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");
const [app, management, ui] = await Promise.all([
  read("work/app.js"), read("work/management.js"), read("work/ui.js"),
]);

// 1. Unpaginated my_plan_versions: warn at the PostgREST row cap in the
// personal list and before export, and never submit a revision against a
// truncated lookup that missed the exact period.
assert.match(app, /const PLAN_VERSION_ROW_LIMIT=1000;/);
assert.match(app, /versions\.length>=PLAN_VERSION_ROW_LIMIT\)personalPlanList\.append\(createWarning\(planTruncationWarning\(\)\)\)/);
assert.match(app, /versions\.length >= PLAN_VERSION_ROW_LIMIT && !await askConfirm\(planWord\(/);
assert.match(app, /if\(!exact&&versions\.length>=PLAN_VERSION_ROW_LIMIT\)throw Error\(planTruncationWarning\(\)\);/);
for (const text of ["计划已达1000条上限", "1,000-row limit", "límite de 1.000 filas",
  "导出文件可能不完整", "export may be incomplete", "exportación puede estar incompleta"])
  assert.ok(app.includes(text), "truncation warning missing: " + text);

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
assert.ok(app.includes("createWarning"), "app must reuse the shared warning component");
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
assert.equal((management.match(/dateTime\(row\.(deleted_at|occurred_at)\)/g) || []).length, 3);
assert.ok(!/usDateTime\(row\./.test(management), "device-zone timestamp left in management");
assert.match(app, /createReportManagement\(\{[\s\S]*?factoryTimeZone,/);
assert.ok(!management.includes("new Date(year"), "month bounds must use shared monthRange");
assert.equal((management.match(/monthRange\(value\)/g) || []).length, 2);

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

console.log("Frontend fixes (plan cap warning, password error, factory time, trilingual keys) passed");

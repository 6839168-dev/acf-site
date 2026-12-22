import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {messages} from "../work/messages.js";
import {grantGroups} from "../work/permissions.js";

// Single copy track guard: all UI copy lives in work/messages.js as
// Chinese source -> [en, es], reached through uiText(source, context?).
// Six checks: uiText literals, static HTML, indirect keys, no planWord /
// embedded trilingual dictionaries, no duplicate or dead keys, and backend
// (Edge + migration raise exception) coverage. Whitelists are explicit.

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");
const workFiles = (await readdir(new URL("../work/", import.meta.url)))
  .filter((name) => name.endsWith(".js")).sort();
const sources = new Map();
for (const name of workFiles) sources.set("work/" + name, await read("work/" + name));
const htmlFiles = ["index.html", "cloud-work.html", "recover.html"];
for (const name of htmlFiles) sources.set(name, await read(name));
const hasChinese = (text) => /[一-鿿]/.test(text);
const used = new Set();

// Fragment keys whose en/es side is legitimately empty (the value joins a
// dynamic number/name and the translation needs no word there).
const EMPTY_OK = new Set(["版", " 人", "共|count"]);
function checkEntry(key, where) {
  const value = messages[key];
  assert.ok(Array.isArray(value) && value.length === 2 &&
    value.every((v) => typeof v === "string" && (v.trim() || EMPTY_OK.has(key))),
    where + ": messages entry must be [en, es]: " + key);
}

// Balanced uiText(...) argument lists from a source text.
function uiTextCalls(source) {
  const calls = [];
  for (const match of source.matchAll(/\buiText\s*\(/g)) {
    let i = match.index + match[0].length, depth = 1, quote = null;
    const start = i;
    for (; i < source.length && depth > 0; i++) {
      const c = source[i];
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; }
      else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    calls.push(source.slice(start, i - 1));
  }
  return calls;
}
function splitArgs(expr) {
  const args = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; }
    else if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) { args.push(expr.slice(start, i)); start = i + 1; }
  }
  args.push(expr.slice(start));
  return args.map((a) => a.trim());
}
const literal = (arg) => {
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(arg);
  return m ? JSON.parse('"' + m[1] + '"') : null;
};
const literalsIn = (expr) =>
  [...expr.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse('"' + m[1] + '"'));

// 1. Every Chinese literal inside uiText(...) has an entry; a literal
// context argument must have its "source|context" variant entry.
for (const [file, source] of sources) {
  if (file === "work/messages.js") continue;
  for (const expr of uiTextCalls(source)) {
    const args = splitArgs(expr);
    for (const key of literalsIn(args[0])) {
      // Punctuation-only fragment keys （/） have no Chinese character.
      if (!hasChinese(key) && !Object.hasOwn(messages, key)) continue;
      checkEntry(key, file);
      used.add(key);
    }
    const sourceKey = literal(args[0]);
    const context = args[1] !== undefined ? literal(args[1]) : null;
    if (sourceKey && context) {
      checkEntry(sourceKey + "|" + context, file + " context");
      used.add(sourceKey + "|" + context);
    }
  }
}
// The five same-Chinese/different-sense groups keep both senses.
for (const key of ["工作计划", "工作计划|plural", "第", "第|version",
  "发布", "发布|published", "已阅读", "已阅读|done"])
  checkEntry(key, "context groups");

// 2. Static HTML copy (text nodes, title, aria-label/placeholder/title
// attributes) is localized by localizePage through the same table.
// Whitelist: the deployment system name is overwritten by applyBrand from
// configurable names; the language option and the language selector's
// aria-label intentionally stay in their own/trilingual wording.
const HTML_WHITELIST = new Set([
  "ACF 工作管理系统", // deployment name, replaced by applyBrand
  "中文", // language option label
  "Language / Idioma / 语言", // trilingual aria-label
]);
for (const file of htmlFiles) {
  const html = sources.get(file)
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, "");
  const texts = [
    ...[...html.matchAll(/>([^<]+)</g)].map((m) => m[1].trim()),
    ...[...html.matchAll(/(?:aria-label|placeholder|title)="([^"]*)"/g)].map((m) => m[1]),
  ];
  for (const key of texts) {
    if (!hasChinese(key) || HTML_WHITELIST.has(key)) continue;
    checkEntry(key, file);
    used.add(key);
  }
}

// 3. Indirect keys: values that reach uiText through a variable. Extracted
// sets first (grant-group labels, management toolbar labels, preset
// areas/quick words, backup section labels, install instructions), then
// the explicit list for data values and label tables.
const app = sources.get("work/app.js");
const management = sources.get("work/management.js");
const indirect = new Set(grantGroups.map((g) => g.label));
for (const m of management.matchAll(/\badd\("([^"]+)"/g)) indirect.add(m[1]);
for (const [name, source] of [["presetAreas", sources.get("work/app-helpers.js")], ["presetWords", app]]) {
  const m = new RegExp(name + " = new Set\\(\\[([^\\]]*)\\]\\)").exec(source);
  assert.ok(m, name + " set not found");
  for (const key of literalsIn(m[1])) indirect.add(key);
}
{
  const m = /const backupSectionLabels=\{([\s\S]*?)\};/.exec(app);
  assert.ok(m, "backupSectionLabels not found in app.js");
  for (const pair of m[1].matchAll(/:\s*"([^"]+)"/g)) indirect.add(pair[1]);
}
for (const m of sources.get("work/install.js").matchAll(/return "([^"]+)";/g))
  if (hasChinese(m[1])) indirect.add(m[1]);
const INDIRECT_KEYS = [
  // accountRole() return values (permissions.js), passed to uiText
  "管理员", "领导", "员工",
  // Stored data values rendered through uiText(status/shift/task status)
  "完成", "未完成", "日班", "夜班", "待处理", "已完成", "已取消", "审批中",
  // Backup preview: type names, count-table headers, restore label table
  "业务数据备份", "系统配置备份", "完整系统备份",
  "数据类型", "当前记录数", "备份记录数",
  "恢复业务数据", "恢复系统配置", "恢复完整系统",
  "确认整批覆盖当前业务数据？系统会自动保留恢复前的数据，不影响员工账号及系统配置。",
  "确认覆盖当前系统配置？系统会自动保留恢复前的配置，不影响员工账号及业务记录。",
  "确认整批覆盖当前完整系统？业务数据、系统配置、员工身份设置与授权将一并恢复，系统会自动保留恢复前的数据；总管理员身份及登录账号密码不变。",
  "恢复结果无法确认，请重新检查当前业务数据。",
  "恢复结果无法确认，请重新检查当前配置。",
  "恢复结果无法确认，请重新检查当前完整系统。",
  "业务数据已恢复。", "系统配置已恢复。", "完整系统已恢复。",
  "业务数据已恢复，请刷新页面。", "系统配置已恢复，请刷新页面。", "完整系统已恢复，请刷新页面。",
  // Employee purge preview count labels
  "正式报表", "历史版本", "草稿", "审批申请", "催办记录", "回收站记录",
  "催办历史", "额外授权", "个人设置", "计划草稿", "计划历史版本",
  "计划审批申请", "计划催办记录", "计划审批清除状态", "计划回收站记录",
  "安排通知草稿", "授予他人的额外授权",
  // Password / owner-email field titles fed through uiText(title)
  "原密码", "新密码", "确认新密码", "原邮箱", "新邮箱", "确认新邮箱",
  "工作安排标题", "通知标题", // passed through a shared editor titleLabel
  // Historical cancellation_reason values stored by older migrations,
  // rendered through uiText(application.cancellation_reason)
  "报表已由管理人员删除或调整，原申请已取消",
  "管理人员已恢复报表，原申请已取消",
  "正式报表已有新项目，请打开最新报表并重新核对申请",
  "关联项目已永久删除，请重新核对报表",
  "关联测试资料已清理",
  "关联测试资料已清理，请核对最新报表",
  // Export errors thrown as Chinese source, translated by errorText
  "该日期范围没有工作记录", "该日期范围没有工作计划",
];
for (const key of INDIRECT_KEYS) indirect.add(key);
for (const key of indirect) {
  checkEntry(key, "indirect");
  used.add(key);
}

// 4. No planWord and no embedded trilingual dictionaries anywhere in the
// frontend. Whitelist: brand.js deployment names and display-config.js
// locale suffixes are configurable identity, not UI copy.
for (const [file, source] of sources) {
  assert.ok(!source.includes("planWord"), file + ": planWord must not return");
  if (file === "work/brand.js" || file === "work/display-config.js" ||
      file === "work/messages.js") continue;
  assert.ok(!/"zh-CN"\s*:\s*\[/.test(source) && !/\ben\s*:\s*\[[^\]]*\]\s*,\s*es\s*:/.test(source),
    file + ": embedded trilingual dictionary; use messages.js via uiText");
  assert.ok(!/startsWith\("(zh|es)"\)/.test(source),
    file + ": language ternary copy; use uiText");
}

// 6. Backend coverage (before the dead-key check, so backend keys count as
// used): every Chinese Edge error literal and every migration
// raise exception message has an en/es entry. Whitelist: one English
// operator-facing raise from an old migration.
const BACKEND_WHITELIST = new Set([
  "Review existing employee mailboxes before enabling owner-only recovery",
  // Deployment-only assertion, never returned from an application RPC.
  "Automatic recycle cleanup must remain disabled",
]);
const backendKeys = new Set();
for (const name of await readdir(new URL("../supabase/functions/", import.meta.url),
    {recursive: true})) {
  if (!name.endsWith(".ts")) continue;
  const source = await read("supabase/functions/" + name);
  for (const key of literalsIn(source)) if (hasChinese(key)) backendKeys.add(key);
}
for (const name of await readdir(new URL("../supabase/migrations/", import.meta.url))) {
  if (!name.endsWith(".sql")) continue;
  const source = await read("supabase/migrations/" + name);
  for (const m of source.matchAll(/raise exception\s+'((?:[^']|'')*)'/gi))
    backendKeys.add(m[1].replace(/''/g, "'"));
}
for (const key of backendKeys) {
  if (BACKEND_WHITELIST.has(key)) continue;
  assert.ok(hasChinese(key), "backend message needs translation or whitelist: " + key);
  checkEntry(key, "backend");
  used.add(key);
}

// 5. No duplicate keys in the raw table and no dead keys: every entry is
// reached by one of the checks above.
const rawKeys = [...sources.get("work/messages.js")
  .matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)]
  .map((m) => JSON.parse('"' + m[1] + '"'));
assert.equal(rawKeys.length, Object.keys(messages).length,
  "messages.js raw key count differs from parsed table");
assert.deepEqual(rawKeys.filter((k, i) => rawKeys.indexOf(k) !== i), [],
  "duplicate messages keys");
const dead = Object.keys(messages).filter((key) => !used.has(key));
assert.deepEqual(dead, [], "dead messages keys (remove or whitelist explicitly): " +
  dead.join(", "));

console.log("i18n single track (uiText literals, HTML, indirect, no planWord, " +
  "no duplicate/dead keys, backend coverage) passed: " +
  Object.keys(messages).length + " keys");

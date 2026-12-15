import { createAction, styleButton, sortButton, setDisclosure, confirmDialog } from "./ui.js";
import { uiText, language, errorText, rememberLanguage, localizePage } from "./i18n.js";
import { reportXlsx, compareEmployees } from "./export.js";

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";
import { createReportManagement } from "./management.js";
localizePage();
// Native validation can be silent in embedded browsers; show a localized field-specific message.
let invalidQueued=false;
document.addEventListener("invalid",event=>{
  const field=event.target;
  if(!field.closest("form")) return;
  field.setAttribute("aria-invalid","true");
  if(invalidQueued) return;
  invalidQueued=true;
  queueMicrotask(()=>{invalidQueued=false;});
  const label=field.getAttribute("aria-label") || field.labels?.[0]?.textContent.trim().replace(/\s*\*\s*/g," ") || field.name || "";
  msg((label?label+"：":"")+uiText(field.validity.valueMissing?"此项必填":"请检查输入格式或数值范围"));
  field.focus();
  field.scrollIntoView({block:"nearest"});
},true);
for (const eventName of ["input","change"]) document.addEventListener(eventName,event=>{
  const field=event.target;
  if(field.matches?.("[aria-invalid=true]") && field.validity?.valid) field.removeAttribute("aria-invalid");
});
const askConfirm=(message,variant="primary")=>confirmDialog(uiText("确认"),message,{cancelLabel:uiText("取消"),confirmLabel:uiText("确认"),variant});
async function askInput(message, initial="", type="text"){
  const field=document.createElement("input");
  field.type=type;field.value=initial??"";field.required=true;
  field.setAttribute("aria-label",message);
  if(type==="password"){field.autocomplete="new-password";field.minLength=6;}
  const ok=await confirmDialog(uiText("确认"),message,{fields:[field],cancelLabel:uiText("取消"),confirmLabel:uiText("确认")});
  return ok?field.value:null;
}
import { projectUrl, publishableKey } from "./config.js";
let generation = null;
const requestOptions = {
  fetch: (url, options = {}) => {
    const headers = new Headers(options.headers);
    if (generation) headers.set("x-report-generation", generation);
    return fetch(url, { ...options, headers });
  },
};
const db = createClient(projectUrl, publishableKey, { global: requestOptions });
const $ = (id) => document.getElementById(id),
  msg = (message, persistent = false) => {
    const toast = $("msg");
    clearTimeout(msg.timer);
    toast.textContent = message;
    if (!message || persistent) return;
    const duration = message.length > 30 ? 6000 : 2500;
    msg.timer = setTimeout(() => {
      toast.textContent = "";
    }, duration);
  },
  today = () =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: settings?.factory_timezone || "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
  localDate = (d) =>
    [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, "0"),
      String(d.getDate()).padStart(2, "0"),
    ].join("-");
let systemOwner = false;
let me = null,
  edit = null,
  team = false,
  rows = [],
  names = {};
let prefs = { default_shift: "日班", quick_words: null },
  settings = null;
const presetAreas = new Set(["混料","磨粉","挤出","挤出养生区","贴合下基材","贴合上基材","贴合码垛","贴合冷压","贴合养生区","开槽","包装","空压机","其它"]);
function areaLabel(v) { return presetAreas.has(v) ? uiText(v) : v; }
function options(id, values) {
  $(id).replaceChildren();
  for (const v of values) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = (id === "area" ? areaLabel(v) : v) || uiText("不填写");
    $(id).append(o);
  }
}
function shiftStyle() {
  $("shift").classList.toggle("night", $("shift").value === "夜班");
}
$("shift").onchange = shiftStyle;
function renderOptions() {
  options("area", ["", ...settings.areas]);
  options("line", ["", ...settings.lines]);
  $("quick").replaceChildren();
  const presetWords = new Set(["检查", "维修", "更换", "调整", "清理", "恢复正常"]);
  for (const w of prefs.quick_words ?? settings.quick_words) {
    const label = prefs.quick_words == null && presetWords.has(w) ? uiText(w) : w;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "secondary";
    b.textContent = label;
    b.onclick = () => {
      $("job").value += ($("job").value ? " " : "") + label;
    };
    $("quick").append(b);
  }
}

async function loadSettings() {
  settings = check(
    await db.from("system_settings").select("*").eq("id", 1).single(),
  );
  prefs = check(
    await db
      .from("user_preferences")
      .select("*")
      .eq("user_id", me.id)
      .maybeSingle(),
  ) || { default_shift: "日班", quick_words: null };
  renderOptions();
}
const words = (id, max) => {
  const a = [
    ...new Set(
      $(id)
        .value.split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  if (a.length > max || a.some((x) => x.length > 100))
    throw Error(uiText("选项数量或单项长度超限"));
  return a;
};
function wordMode() {
  $("customLabel").hidden = $("wordMode").value !== "custom";
}
$("wordMode").onchange = wordMode;
function hasManagementRole() {
  return systemOwner || me.is_admin || me.is_leader || reportCapabilities.some(permission => Object.hasOwn(reportLabels, permission) && permission !== "can_write");
}
function applyPersonalNavigation() {
  const manager = hasManagementRole();
  $("entryTab").hidden = !me.can_write || (manager && prefs.show_work_entry === false);
  $("recordsTab").hidden = manager && prefs.show_my_records === false;
  if (["entryTab","recordsTab","teamTab","adminTab"].every(id => $(id).hidden)) $("recordsTab").hidden = false;
}
$("preferencesTab").onclick = () => {
  $("navigationPreferences").hidden = !(hasManagementRole());
  $("showWorkEntry").checked = prefs.show_work_entry !== false;
  $("showMyRecords").checked = prefs.show_my_records !== false;
  $("defaultShift").value = prefs.default_shift;
  $("wordMode").value = prefs.quick_words === null ? "default" : "custom";
  $("customWords").value = (prefs.quick_words ?? settings.quick_words).join(
    "\n",
  );
  wordMode();
  view("preferences");
};
$("copyWords").onclick = () => {
  $("wordMode").value = "custom";
  $("customWords").value = settings.quick_words.join("\n");
  wordMode();
};
$("prefForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    prefs = check(
      await db
        .from("user_preferences")
        .upsert({
          user_id: me.id,
          ...(hasManagementRole() ? {
            show_work_entry: $("showWorkEntry").checked,
            show_my_records: $("showMyRecords").checked,
          } : {}),
          default_shift: $("defaultShift").value,
          quick_words:
            $("wordMode").value === "default" ? null : words("customWords", 60),
        })
        .select()
        .single(),
    );
    renderOptions();
    applyPersonalNavigation();
    $("showMyRecords").checked = prefs.show_my_records !== false;
    msg(uiText("个人设置已保存"));
  } catch (e) {
    msg(translateError(e.message));
  }
};
$("systemForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    settings = check(
      await db.rpc("set_factory_deadline",{days:Number($("deadline").value)||null}).single(),
    );
    renderOptions();
    syncEntryDate();
    msg(uiText("系统设置已保存"));
  } catch (e) {
    msg(translateError(e.message));
  }
};
function translateError(m) {
  const t = String(m || "");
  const localized = errorText(t);
  if (localized !== null) return localized;
  if (/Invalid login credentials/i.test(t))
    return uiText("账号或密码错误，请检查后重试。");
  if (/permission denied|Forbidden|row.level security/i.test(t))
    return uiText("操作权限不足，请联系管理员。");
  if (/already registered|already exists|duplicate key/i.test(t))
    return uiText("该账号或记录已存在，请勿重复创建。");
  if (/password/i.test(t) && /short|least|weak/i.test(t))
    return uiText("密码不符合要求，请使用至少6位字符。");
  if (/invalid.*email/i.test(t)) return uiText("邮箱格式不正确。");
  if (/fetch|network|timeout/i.test(t)) return uiText("网络连接失败，请稍后重试。");
  return language==="zh-CN" && /[\u4e00-\u9fff]/.test(t) ? t : uiText("操作失败，请稍后重试或联系管理员。");
}
function check(r) {
  if (r.error) throw Error(r.error.message);
  return r.data;
}
function safe(fn) {
  return async (e) => {
    e?.preventDefault();
    try {
      await fn(e);
    } catch (err) {
      msg(translateError(err.message));
    }
  };
}
function view(id, refresh = true) {
  for (const k of ["entry", "records", "admin", "preferences"])
    $(k).hidden = k !== id;
  for (const [k, v] of Object.entries({
    entryTab: "entry",
    recordsTab: "records",
    teamTab: "team",
    adminTab: "admin",
  }))
    $(k).classList.toggle(
      "current",
      v === (id === "records" && team ? "team" : id),
    );
  if (id === "entry" && refresh) refreshDaily();
}
function syncEntryDate(preferred = $("date").value) {
  const current = $("date");
  const end = today();
  const limit = settings.submission_deadline_days;
  const locked = Boolean(edit && preferred && overdue(preferred));
  const tag = limit === null && !locked ? "INPUT" : "SELECT";
  let field = current;
  if (current.tagName !== tag) {
    field = document.createElement(tag.toLowerCase());
    field.id = "date";
    field.required = true;
    current.replaceWith(field);
  }
  field.setAttribute("aria-label", uiText("日期"));
  if (tag === "INPUT") {
    field.type = "date";
    field.max = end;
    field.value = preferred && preferred <= end ? preferred : end;
  } else {
    const dates = locked ? [preferred] : Array.from({ length: limit }, (_, i) =>
      new Date(Date.parse(end) - i * 86400000).toISOString().slice(0, 10)
    );
    field.replaceChildren(...dates.map(date => {
      const [y, m, d] = date.split("-");
      return new Option(language==="zh-CN" ? y+"年"+Number(m)+"月"+Number(d)+"日" : date, date);
    }));
    field.value = dates.includes(preferred) ? preferred : end;
  }
  field.disabled = locked;
}
function updateHoursHint(hours = $("hours"), hint = $("hoursHint")) {
  if (!(hours instanceof HTMLInputElement)) hours = $("hours");
  const minutes = Math.round(hours.valueAsNumber * 60);
  const whole = Math.floor(minutes / 60), rest = minutes % 60;
  hint.textContent = hours.value && hours.validity.valid
    ? (Number.isInteger(hours.valueAsNumber * 60) ? "" : uiText("约")) +
      (whole ? whole + uiText("小时") : "") + (rest ? rest + uiText("分钟") : "")
    : "";
}
$("hours").addEventListener("input",updateHoursHint);

function reset() {
  edit = null;
  $("workForm").reset();
  updateHoursHint();
  syncEntryDate(today());
  $("shift").value = prefs.default_shift;
  shiftStyle();
  $("cancelEdit").hidden = true;
}
async function init() {
  const u = check(await db.auth.getUser()).user;
  if (!u) return;
  me = check(
    await db.from("profiles").select("*").eq("id", u.id).maybeSingle(),
  );
  if (!me?.active) {
    await db.auth.signOut();
    throw Error(uiText("账号尚未授权或已停用，请联系管理员"));
  }
  generation = check(await db.rpc("report_generation"));
  const owner = systemOwner = check(await db.rpc("is_system_owner"));
  if (owner) me.can_write = true;
  $("manageReset").hidden = !owner;
  $("personalIdentity").replaceChildren(node("p",uiText("姓名")+"："+me.display_name),node("p",uiText("账号角色")+"："+uiText(owner?"总管理员":me.is_admin?"管理员":me.is_leader?"领导":"员工")));
  if(!owner) $("personalIdentity").append(node("p",uiText("登录账号：")+(u.app_metadata?.acf_account || u.email || "")));
  if(owner) $("personalIdentity").append(node("p",uiText("登录邮箱")+"："+(u.email||"")),node("p",uiText("账号权限")+"："+uiText("全部权限（固定）")));
  await loadSettings();
  const chosen=sessionStorage.getItem("acf.loginLanguage");
  if (chosen || !prefs.interface_language) {
    check(await db.rpc("set_interface_language",{selected:language}));
    sessionStorage.removeItem("acf.loginLanguage");
  } else if (prefs.interface_language!==language) {
    rememberLanguage(prefs.interface_language);
    location.reload();
    return;
  }
  $("who").textContent = me.display_name;
  reportCapabilities = check(await db.rpc("my_report_capabilities"));
  const identityRole = $("personalIdentity").children[1];
  identityRole.textContent = uiText("账号角色")+"："+uiText(owner?"总管理员":me.is_admin?"管理员":hasManagementRole()?"领导":"员工");
  $("teamTab").hidden = !me.is_admin && !reportCapabilities.some(k=>["can_view_team_reports","can_approve_reports","can_assign_tasks","can_manage_reports","can_restore_reports","can_read_logs","can_purge_reports"].includes(k));
  $("adminTab").hidden = !me.is_admin && !reportCapabilities.some(k=>["can_rename_accounts","can_rename_employees","can_reset_passwords","can_set_employee_status","can_retire_accounts","can_clean_test_data","can_set_deadline","can_edit_catalog","can_create_employees"].includes(k));
  applyPersonalNavigation();
  reset();
  if (!$("entryTab").hidden) { view("entry", false); await refreshDaily(); }
  else if (!$("recordsTab").hidden) await openRecords(false);
  else if (!$("teamTab").hidden) await openRecords(true);
  else await loadAdmin();
  const previous = sessionStorage.getItem("acf.languageReturnTab");
  sessionStorage.removeItem("acf.languageReturnTab");
  if (["recordsTab","teamTab","adminTab","preferencesTab"].includes(previous) && !$(previous).hidden)
    $(previous).click();
  await pending();
  $("login").hidden = true;
  $("app").hidden = false;
}
$("togglePassword").onclick = () => {
  const p = $("password"),
    b = $("togglePassword"),
    show = p.type === "password";
  p.type = show ? "text" : "password";
  b.setAttribute("aria-label", show ? uiText("隐藏密码") : uiText("显示密码"));
  b.setAttribute("aria-pressed", String(show));
  $("eyeSlash").style.display = show ? "" : "none";
};
let loginAttempt = 0, loginBusy = false;
function clearLoginHelp() {
  loginAttempt++;
  $("ownerRecovery").hidden = true;
  msg("");
}
$("loginForm").addEventListener("input", clearLoginHelp);
$("loginForm").onsubmit = safe(async () => {
  if(loginBusy) return;
  loginBusy=true;
  const button=$("loginForm").querySelector("button[type=submit],button:not([type])");
  if(button) button.disabled=true;
  const loginFields=[$("email"),$("password")];
  loginFields.forEach(field=>field.readOnly=true);
  try {
  clearLoginHelp();
  msg(uiText("正在登录…"), true);
  const attempt = loginAttempt;
  const account = $("email").value.trim();
  const password = $("password").value;
  let session;
  try {
    session = await invokeAccountFunction("acf-login", {account, password});
  } catch (error) {
    if (attempt !== loginAttempt) return;
    if (error.message !== "账号或密码错误") throw error;
    $("ownerRecovery").hidden = !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(account);
    msg(uiText("账号或密码不正确，请重新输入。忘记密码请联系直属领导或管理员重置。"));
    return;
  }
  if (attempt !== loginAttempt) return;
  check(await db.auth.setSession(session));
  $("password").value = "";
  hasTypedInput = false;
  await init();
  msg(uiText("登录成功"));
  } finally {loginBusy=false;loginFields.forEach(field=>field.readOnly=false);if(button) button.disabled=false;}
});
$("logout").onclick = safe(async () => {
  check(await db.auth.signOut());
  location.reload();
});
$("entryTab").onclick = safe(async () => {
  settings = check(await db.from("system_settings").select("*").eq("id", 1).single());
  reset();
  view("entry");
});
$("cancelEdit").onclick = () => {
  reset();
  refreshDaily();
};
function editRecord(r) {
  reset();
  edit = r.change_token;
  for (const k of ["shift", "area", "line", "job", "hours", "status", "note"]) {
    if (
      ["area", "line"].includes(k) &&
      ![...$(k).options].some((o) => o.value === r[k])
    ) {
      const o = new Option(r[k], r[k]);
      $(k).add(o);
    }
    $(k).value = r[k];
  }
  updateHoursHint();
  syncEntryDate(r.work_date);
  shiftStyle();
  $("cancelEdit").hidden = false;
  view("entry");
}
const copyDate = (d) => {
    const [y, m, day] = d.split("-");
    return m + "/" + day + "/" + y;
  },
  fmtDate = (d) => copyDate(d),
  fmtHours = (n) => String(Math.round(Number(n) * 100) / 100),
  sumHours = (list) => fmtHours(list.reduce((n, r) => n + Number(r.hours), 0));
let filterMode = "month",
  loadSeq = 0;
async function range(mode) {
  filterMode = mode;
  $("monthMode").classList.toggle("secondary", mode !== "month");
  $("dateMode").classList.toggle("secondary", mode !== "day");
  $("monthField").hidden = mode !== "month";
  $("dayPick").hidden = mode !== "day";
  if (mode === "month") {
    const v = $("monthPick").value;
    if (!/^\d{4}-\d{2}$/.test(v)) return;
    const [y, m] = v.split("-").map(Number);
    $("monthDisplay").textContent = new Intl.DateTimeFormat(language, {month:"long",year:"numeric"}).format(new Date(y,m-1,1));
    $("from").value = v + "-01";
    $("to").value = localDate(new Date(y, m, 0));
  } else {
    const d = $("dayPick").value;
    if (!d) return;
    $("from").value = $("to").value = d;
  }
  await load();
}
let reportCapabilities = [];
function teamPermission(permission) {
  return me.is_admin || reportCapabilities.includes(permission);
}
async function openRecords(isTeam) {
  team = isTeam;
  $("managementPanel").hidden = true;
  $("managementPanel").replaceChildren();
  $("recordList").hidden = false;
  $("workflowPanel").replaceChildren();
  setRecordAction("");
  await showRecordActions();
  if (team && !teamPermission("can_view_team_reports")) {
    rows = [];
    $("items").replaceChildren();
    view("records");
    showApprovalPanel();
    if (teamPermission("can_approve_reports")) return applications(true);
    if (teamPermission("can_manage_reports")) return openManagement("open");
    if (teamPermission("can_restore_reports")) return openManagement("recycle");
    if (teamPermission("can_read_logs")) return openManagement("logs");
    if (teamPermission("can_purge_reports")) return openManagement("purgePanel");
    if (teamPermission("can_assign_tasks")) return sentTasks();
    return openRecords(false);
  }
  let employeeFilter = $("teamEmployeeFilter");
  if (!employeeFilter) {
    employeeFilter = node("select");
    employeeFilter.id = "teamEmployeeFilter";
    employeeFilter.setAttribute("aria-label", uiText("员工筛选"));
    $("recordList").querySelector(".recordFilters").after(employeeFilter);
    employeeFilter.onchange = safe(load);
  }
  employeeFilter.hidden = !team;
  if (team) {
    const people = await loadEmployeeNames();
    employeeFilter.replaceChildren(new Option(uiText("全部员工"), ""), ...people.map(p => new Option(p.display_name, p.id)));
  }
  $("teamExports").hidden = team && !teamPermission("can_export_reports");
  $("monthPick").value = today().slice(0, 7);
  $("dayPick").value = today();
  view("records");
  await range("month");
}
async function load() {
  if (team && !teamPermission("can_view_team_reports")) return;
  const seq = ++loadSeq,
    from = $("from").value,
    to = $("to").value,
    isTeam = team;
  let q = db
    .from("work_reports")
    .select("*")
    .gte("work_date", from)
    .lte("work_date", to)
    .order("work_date", { ascending: false })
    .order("user_id");
  if (!isTeam) q = q.eq("user_id", me.id);
  else if ($("teamEmployeeFilter")?.value) q = q.eq("user_id", $("teamEmployeeFilter").value);
  $("export").disabled = $("shareReport").disabled = true;
  $("items").textContent = uiText("加载中…");
  $("total").textContent = "";
  rows = [];
  try {
  const localNames = isTeam
    ? Object.fromEntries(
        (await loadEmployeeNames()).map((p) => [
          p.id,
          p.display_name,
        ]),
      )
    : { [me.id]: me.display_name };
  const list = [];
  for (let i = 0; ; i += 500) {
    const page = check(await q.range(i, i + 499));
    if (seq !== loadSeq) return;
    list.push(...page);
    if (page.length < 500) break;
  }
  if (seq !== loadSeq) return;
  names = localNames;
  rows = list.sort((a,b)=>b.work_date.localeCompare(a.work_date)||Date.parse(a.effective_submitted_at ?? a.submitted_at)-Date.parse(b.effective_submitted_at ?? b.submitted_at)||a.user_id.localeCompare(b.user_id)).flatMap(expandReport);
  $("export").disabled = $("shareReport").disabled = !rows.length;
  $("total").textContent =
    uiText("共") + rows.length + uiText("项，共") + sumHours(rows) + uiText("小时");
  if (isTeam) {
    $("total").textContent = uiText("共记录")+new Set(rows.map(r=>r.work_date)).size+uiText("天，")+ $("total").textContent;
    const summary = $("total").textContent;
    const completed = rows.filter(r => r.status === "完成").length;
    $("total").append(node("div", uiText("完成 ") + completed + uiText("项，未完成 ") + (rows.length - completed) + uiText("项")));
    const grouped = new Map();
    for (const row of rows) {
      if (!grouped.has(row.user_id)) grouped.set(row.user_id, []);
      grouped.get(row.user_id).push(row);
    }
    for (const [id, items] of [...grouped].sort(([a], [b]) => compareEmployees(names[a] || a, a, names[b] || b, b, language)))
      $("total").append(node("div", (names[id] || id) + uiText("：共") + items.length + uiText("项，共") + sumHours(items) + uiText("小时")));
    const details=node("details"), heading=node("summary",summary);
    details.append(heading,...$("total").children);
    $("total").replaceChildren(details);
  }
  renderDays($("items"), rows, isTeam);
  } catch (error) {
    if (seq !== loadSeq) return;
    rows = [];
    $("total").textContent = "";
    $("items").textContent = translateError(error.message);
    throw error;
  }
}
function reportText(list, name) {
  const shifts = [...new Set(list.map((r) => r.shift).filter(Boolean))],
    mixed = shifts.length > 1;
  return [
    [name, shifts.join("、")].filter(Boolean).join("，"),
    copyDate(list[0].work_date) +
      "，共" +
      list.length +
      "项，共" +
      sumHours(list) +
      "小时",
    ...list.flatMap((r, i) => [
      i +
        1 +
        "、" +
        [
          r.status,
          fmtHours(r.hours) + "小时",
          mixed ? r.shift : "",
          r.area,
          r.line,
        ]
          .filter(Boolean)
          .join("，"),
      r.job,
      ...(r.note ? ["备注：" + r.note] : []),
    ]),
  ].join("\n");
}
async function copyDay(value) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const t = document.createElement("textarea");
    t.value = value;
    t.style.cssText = "position:fixed;left:0;top:0;opacity:0";
    document.body.append(t);
    t.select();
    t.setSelectionRange(0, t.value.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } finally {
      t.remove();
    }
    if (!ok) {
      msg(uiText("复制失败，请重试"));
      return;
    }
  }
  msg(uiText("已复制，可直接粘贴到微信"));
}
function bindCopy(card, value) {
  let timer,
    x,
    y,
    fired = false;
  const stop = () => {
    clearTimeout(timer);
    timer = null;
  };
  card.addEventListener("pointerdown", (e) => {
    if (
      e.target.closest("button,input,textarea,select,label") ||
      e.button !== 0
    )
      return;
    stop();
    fired = false;
    x = e.clientX;
    y = e.clientY;
    timer = setTimeout(() => {
      fired = true;
      copyDay(value);
    }, 550);
  });
  card.addEventListener("pointermove", (e) => {
    if (Math.abs(e.clientX - x) > 10 || Math.abs(e.clientY - y) > 10) stop();
  });
  for (const event of ["pointerup", "pointercancel", "pointerleave"])
    card.addEventListener(event, stop);
  card.addEventListener("contextmenu", (e) => {
    if (!e.target.closest("button,input,textarea,select,label")) {
      e.preventDefault();
      stop();
      if (!fired) copyDay(value);
      fired = true;
    }
  });
  card.addEventListener("keydown", (e) => {
    if (e.target === card && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      copyDay(value);
    }
  });
}
function renderDays(target, list, showTeam = false) {
  target.replaceChildren();
  if (!list.length) {
    target.textContent = uiText("暂无记录");
    return;
  }
  const groups = new Map();
  for (const r of list) {
    const key = r.work_date + "|" + r.user_id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const daySections = new Map();
  if (showTeam) {
    const byDate = new Map();
    for (const item of list) { if (!byDate.has(item.work_date)) byDate.set(item.work_date, []); byDate.get(item.work_date).push(item); }
    for (const [date, items] of byDate) {
      const section=node("section"); section.className="teamDateSection";
      const heading=node("div"); heading.className="dailyHead teamDateHead";
      heading.append(node("strong",fmtDate(date)),node("small",uiText("共")+new Set(items.map(r=>r.user_id)).size+uiText("人，共")+items.length+uiText("项，共")+sumHours(items)+uiText("小时")));
      section.append(heading); target.append(section); daySections.set(date,section);
    }
  }
  for (const group of groups.values()) {
    const name =
      group[0].user_id === me.id
        ? me.display_name
        : names[group[0].user_id] || uiText("未知员工");
    const shifts = [...new Set(group.map((r) => r.shift).filter(Boolean))];
    const wrap = document.createElement("div");
    wrap.className = "dayGroup";
    const head = document.createElement("div");
    head.className = "dailyHead";
    const title = document.createElement("strong");
    title.textContent = fmtDate(group[0].work_date);
    const total = document.createElement("small");
    total.textContent =
      uiText("共") + group.length + uiText("项，共") + sumHours(group) + uiText("小时");
    head.append(title, total);
    const card = document.createElement("article");
    card.className = "dayCard";
    card.append(head);
    card.tabIndex = 0;
    card.setAttribute("aria-label", uiText("长按或按回车复制当天记录"));
    if (showTeam) {
      const person = document.createElement("small");
      person.className = "dayPerson";
      const employee = node("strong", name);
      employee.className = "employeeName";
      person.append(employee);
      if (shifts.length) person.append(document.createTextNode("，" + shifts.map(uiText).join(", ")));
      card.append(person);
    }
    group.forEach((r, i) =>
      card.append(recordItem(r, i, showTeam, shifts.length > 1)),
    );
    bindCopy(card, reportText(group, name));
    wrap.append(card);
    (showTeam ? daySections.get(group[0].work_date) : target).append(wrap);
  }
}
function recordItem(r, i, showTeam, mixed) {
  const a = document.createElement("div");
  a.className = "recordItem";
  const head = document.createElement("div");
  head.className = "itemMeta";
  const num = document.createElement("strong");
  num.textContent = i + 1 + "、";
  const status = document.createElement("span");
  status.className = r.status === "完成" ? "statusDone" : "statusOpen";
  status.textContent = uiText(r.status);
  const meta = document.createElement("span");
  meta.textContent =
    "，" +
    [fmtHours(r.hours) + uiText("小时"), mixed ? uiText(r.shift) : "", areaLabel(r.area), r.line]
      .filter(Boolean)
      .join("，");
  head.append(num, status, meta);
  a.append(head);
  const p = document.createElement("div");
  p.className = "recordJob";
  p.textContent = r.job;
  a.append(p);
  if (r.note) {
    const note = document.createElement("small");
    note.className = "recordNote";
    note.textContent = uiText("备注：") + r.note;
    a.append(note);
  }
  return a;
}
let dailySeq = 0;
$("recordsTab").onclick = safe(() => openRecords(false));
$("teamTab").onclick = safe(() => openRecords(true));
$("monthMode").onclick = safe(() => range("month"));
$("dateMode").onclick = safe(() => range("day"));
$("monthPick").onchange = safe(() => range("month"));
$("dayPick").onchange = safe(() => range("day"));
async function makeReport() {
  if (team && !teamPermission("can_export_reports")) throw Error(uiText("没有导出权限"));
  const from = $("from").value, to = $("to").value;
  const isTeam = team, owner = me.id;
  let query = (isTeam ? db.rpc("exportable_work_reports") : db.from("work_reports").select("*").eq("user_id",owner)).gte("work_date",from).lte("work_date",to)
    .order("work_date").order("user_id");
  const selected = $("teamEmployeeFilter")?.value;
  if (isTeam && selected) query = query.eq("user_id", selected);
  const records = [];
  for (let start = 0; ; start += 500) {
    const page = check(await query.range(start,start+499));
    for (const report of page) { if (!isTeam && report.user_id !== owner) throw Error(uiText("没有导出权限")); records.push(...expandReport(report)); }
    if (page.length < 500) break;
  }
  if (!records.length) throw Error(uiText("所选范围没有可导出的报表"));
  return reportXlsx(records.map(r => ({...r,date:r.work_date,person:isTeam ? (names[r.user_id] || r.user_id) : me.display_name,notes:r.note})),from,to,language);
}
function downloadReport(f) {
  const u = URL.createObjectURL(f),
    a = document.createElement("a");
  a.href = u;
  a.download = f.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}
let exporting = false;
async function runExport(share) {
  if (exporting) return;
  exporting = true;
  const buttons = [$("export"), $("shareReport")];
  buttons.forEach(button=>button.setAttribute("aria-busy","true"));
  try {
    const f = await makeReport();
    if (!share) { downloadReport(f); return; }
    try {
      if (navigator.canShare?.({files:[f]})) {
        await navigator.share({files:[f],title:f.name});
        return;
      }
    } catch (e) {
      if (e.name === "AbortError") return;
    }
    downloadReport(f);
    msg(uiText("当前浏览器不支持直接分享，已下载 Excel 文件，可在微信中发送。"));
  } finally {
    exporting = false;
    buttons.forEach(button=>button.removeAttribute("aria-busy"));
  }
}
$("export").onclick = safe(()=>runExport(false));
$("shareReport").onclick = safe(()=>runExport(true));
const reportLabels = {
  can_write:uiText("工作录入"), can_view_team_reports:uiText("团队查看"), can_export_reports:uiText("团队导出"),
  can_approve_reports:uiText("报表审批"), can_assign_tasks:uiText("报表催办"), can_manage_reports:uiText("删除报表"),can_restore_reports:uiText("恢复报表"),can_set_deadline:uiText("设置全厂提交期限"),can_edit_catalog:uiText("维护全厂基础资料"),can_create_employees:uiText("创建团队员工"),can_set_employee_status:uiText("启用或停用员工"),can_retire_accounts:uiText("删除登录账号"),can_clean_test_data:uiText("清理关联测试资料"),can_read_logs:uiText("查看报表操作日志"),can_purge_reports:uiText("永久删除回收记录"),
  can_rename_accounts:uiText("修改员工账号"),can_rename_employees:uiText("修改员工姓名"),can_reset_passwords:uiText("重置员工密码"),
};
async function templateEditor() {
  const panel = $("permissionTemplates");
  panel.replaceChildren(node("summary",uiText("新人员默认权限模板")));
  for(const [role,title] of [["employee",uiText("员工")],["leader",uiText("领导")]]) {
    const saved = check(await db.rpc("report_permission_template",{target_role:role}));
    const group=node("fieldset");group.append(node("legend",title));
    const inputs=[];
    for(const [key,name] of Object.entries(reportLabels)){
      if(role==="employee" && key!=="can_write") continue;
      const label=node("label",name),input=node("input");input.type="checkbox";
      input.value=key;input.checked=saved.includes(key);label.prepend(input);group.append(label);inputs.push(input);
    }
    group.append(action(uiText("全选"),()=>inputs.forEach(i=>i.checked=true)),
      action(uiText("全不选"),()=>inputs.forEach(i=>i.checked=false)),
      action(uiText("保存模板"),async()=>{
        check(await db.rpc("save_report_template",{target_role:role,selected:inputs.filter(i=>i.checked).map(i=>i.value)}));
        msg(uiText("默认权限模板已保存"));
      }, "primary"));
    panel.append(group);
  }
}
function renderCatalog() {
  const panel=$("catalogPanel");
  const opened = new Set([...panel.querySelectorAll("details[open]")].map(el=>el.dataset.catalog));
  panel.replaceChildren();
  for(const [key,title] of [["areas",uiText("工序")],["lines",uiText("生产线")],["quick_words",uiText("快捷词")]]){
    const inactive="inactive_"+key;
    const group=node("details"),summary=node("summary",title);
    const list=node("div"),entry=node("input");
    entry.setAttribute("aria-label",uiText("新增")+title);
    group.dataset.catalog=key; group.open=opened.has(key);
    group.append(summary,list);
    const addRow=node("div"); addRow.className="catalogAdd"; addRow.append(entry);
    panel.append(group);
    const active=[...settings[key]], disabled=[...settings[inactive]];
    async function save(){
      settings=check(await db.rpc("save_catalog_choices",{kind:key,previous:settings[key],previous_inactive:settings[inactive],
        choices:active,inactive:disabled}).single());
      renderOptions();renderCatalog();

    }
    function controls(label,change,variant="secondary") {
      return action(label,async()=>{
        try {
          if(await change()!==false) await save();
        } catch(e) {renderCatalog(); throw e;}
      },variant);
    }
    for(const [enabled,values] of [[true,active],[false,disabled]]){
      if (!enabled && values.length) list.append(node("small",uiText("已停用")+" ("+values.length+")"));
      values.forEach((value,index)=>{
        const row=node("div");row.className="catalogRow"+(enabled?"":" catalogInactive");list.append(row);
        const buttons=node("div"); buttons.className="catalogActions";
        row.append(node("span",value),buttons); buttons.append(controls(uiText("改名"),async()=>{
          const renamed=(await askInput(uiText("修改")+title,value))?.trim();
          if (!renamed || renamed===value) return false;
          if ([...active,...disabled].includes(renamed)) throw Error(uiText("该名称已存在"));
          if(renamed.length>100) throw Error(uiText("名称不能超过100个字符"));
          values[index]=renamed;
          disabled.push(value);
        }));
        if(enabled) for(const [step,label] of [[-1,uiText("上移")],[1,uiText("下移")]]){
          const other=index+step;
          buttons.append(sortButton(controls(label,()=>{
            if(other<0 || other>=values.length) return false;
            [values[index],values[other]]=[values[other],values[index]];
          }),step,label,other<0 || other>=values.length));
        }
        if (!enabled) buttons.append(action(uiText("检查并删除"), async()=>{
          const args={kind:key,label:value};
          const count=check(await db.rpc("catalog_references",args));
          if (!count.text_only && Object.values(count).some(n=>n>0)) {
            msg(uiText("已保留停用资料。引用情况：草稿 ")+count.drafts+uiText("，有效报表 ")+count.reports+
              uiText("，版本 ")+count.versions+uiText("，申请 ")+count.requests+uiText("，回收记录 ")+count.recycled);
            return;
          }
          if (!await askConfirm(uiText("从基础资料移除“")+value+uiText("”？已有工作内容中的文字将保留。"))) return;
          check(await db.rpc("remove_inactive_catalog_value",args));
          await loadAdmin();
        }, "danger"));
        buttons.append(controls(enabled?uiText("停用"):uiText("启用"),()=>{
          values.splice(index,1);(enabled?disabled:active).push(value);
        },enabled?"danger":"success"));
      });
    }
    addRow.append(controls(uiText("新增"),()=>{
      const value=entry.value.trim();
      if (!value) throw Error(uiText("请输入名称"));
      if ([...active,...disabled].includes(value)) throw Error(uiText("名称已存在或已停用"));
      if(value.length>100 || active.length >= (key==="quick_words"?60:100)) throw Error(uiText("名称或选项数量超限"));
      active.push(value);
    },"primary")); group.append(addRow);
  }
}

function retireButton(id,name) {
  return action(uiText("删除登录账号"),async()=>{
    const confirmation=await askInput(uiText("删除「")+name+uiText("」的登录账号？现有设备将失去访问权限。原姓名、草稿、报表、工时和审批历史全部保留。请输入“删除账号”确认。"));
    if(confirmation!==uiText("删除账号")) return;
    check(await db.rpc("retire_employee_account",{employee:id,confirmation:"删除账号"}));
    await loadAdmin();msg(uiText("登录账号已删除，历史记录已保留"));
  }, "danger");
}
function employeeCard(name) {
  const card=node("article");
  const heading=node("div",name);
  heading.className="account-name";
  card.append(heading);
  return card;
}
async function loadScopedEmployees() {
  const panel=$("scopedEmployees");
  panel.replaceChildren();
  if(me.is_leader) panel.append(action(uiText("授权员工"),()=>editDelegations(panel)));
  const people=new Map();
  async function collect(rpc,kind) {
    for(let start=0;;start+=500){
      const page=check(await db.rpc(rpc).order("employee_id").range(start,start+499));
      for(const person of page){
        const item=people.get(person.employee_id)||{name:person.display_name};
        item[kind]=person;
        people.set(person.employee_id,item);
      }
      if(page.length<500) break;
    }
  }
  if(teamPermission("can_retire_accounts")) await collect("retirable_accounts","retire");
  if(teamPermission("can_set_employee_status")) await collect("employee_status_targets","status");
  await collect("employee_admin_targets","account");
  for(const [id,item] of people){
    const card=employeeCard(item.name);
    if(item.status) card.append(node("div",uiText(item.status.active?"已启用":"已停用")));
    if(item.account?.login_account) card.append(node("small",uiText("登录账号：")+item.account.login_account));
    const details=node("details");
    details.append(node("summary",uiText("修改")));
    card.append(details);
    if(item.status){
      const person=item.status,verb=uiText(person.active?"停用":"启用");
      details.append(action(verb,async()=>{
        if(!await askConfirm(verb+uiText("员工「")+item.name+"」？")) return;
        check(await db.rpc("set_managed_employee_status",{employee:id,expected:person.active,enabled:!person.active}));
        await loadScopedEmployees();
      }));
    }
    if(item.account) for(const [cap,label,key,initial] of [
      ["rename_account",uiText("修改登录账号"),"account",item.account.login_account],
      ["rename_name",uiText("修改姓名"),"name",item.name],
      ["reset_password",uiText("重置密码"),"password",""],
    ]){
      if(!item.account[cap]) continue;
      details.append(action(label,async()=>{
        if (key === "account") return renameLogin(id, initial, loadScopedEmployees);
        const value=await askInput(label,initial,key==="password"?"password":"text");
        if(value===null||value===initial) return;
        await manage({action:cap==="reset_password"?"reset":cap,id,[key]:value});
        await loadScopedEmployees();msg(uiText("已保存"));
      }));
    }
    if(item.retire) details.append(retireButton(id,item.name));
    panel.append(card);
  }
}
async function allById(query,column) {
  const rows=[];
  let last=null;
  for (;;) {
    let pageQuery=query().order(column).limit(500);
    if(last!==null) pageQuery=pageQuery.gt(column,last);
    const page=check(await pageQuery);
    if(!page.length) return rows;
    rows.push(...page);
    last=page[page.length-1][column];
  }
}
function memberIds(leader) {
  return allById(()=>db.from("team_members").select("employee_id").eq("leader_id",leader),"employee_id");
}
let adminLoadPromise = null;
async function loadAdmin() {
  view("admin");
  if (adminLoadPromise) return adminLoadPromise;
  const panel = $(me.is_admin ? "users" : "scopedEmployees");
  panel.textContent = uiText("加载中…");
  panel.setAttribute("aria-busy","true");
  adminLoadPromise = loadAdminContent();
  try { await adminLoadPromise; }
  catch(error) { panel.textContent = translateError(error.message); throw error; }
  finally { adminLoadPromise = null; panel.removeAttribute("aria-busy"); }
}
async function loadAdminContent() {
  $("scopedEmployees").hidden=me.is_admin;
  $("users").hidden=!me.is_admin;
  for(const section of $("admin").querySelectorAll(":scope > details")) section.hidden=!me.is_admin;
  $("employeeManagement").hidden=false;
  $("defaultPermissions").hidden=$("manageReset").hidden;
  settings=check(await db.from("system_settings").select("*").eq("id",1).single());
  $("deadline").value=settings.submission_deadline_days ?? "";
  $("systemForm").closest("details").hidden=!teamPermission("can_set_deadline");
  $("catalogPanel").closest("details").hidden=!teamPermission("can_edit_catalog");
  if(teamPermission("can_edit_catalog")) renderCatalog();
  $("createEmployeePanel").hidden=!teamPermission("can_create_employees");
  $("creationTeamLabel").hidden=me.is_admin;
  if (!me.is_admin && teamPermission("can_create_employees")) {
    const teams=check(await db.rpc("employee_creation_teams"));
    $("creationTeam").replaceChildren(...teams.map(t=>new Option(t.display_name,t.leader_id)));
  }
  $("manageClear").closest("details").hidden=!teamPermission("can_clean_test_data");
  $("manageClear").hidden=!me.is_admin;
  $("catalogCleanup").hidden=!teamPermission("can_clean_test_data");
  $("cleanupForm").hidden=true;
  if(!me.is_admin) return loadScopedEmployees();
  $("permissionTemplates").hidden = $("manageReset").hidden;
  if (!$("permissionTemplates").hidden) await templateEditor();

  const users = (await allById(()=>db.from("profiles").select("*"),"id")).filter(u=>!u.is_admin && u.id!==me.id).sort((a,b)=>a.display_name.localeCompare(b.display_name,language,{numeric:true})||a.id.localeCompare(b.id));
  const accounts = new Map();
  for (let start = 0; ; start += 500) {
    const page = check(await db.rpc("employee_login_accounts").order("employee_id").range(start, start + 499));
    for (const row of page) accounts.set(row.employee_id, row.login_account);
    if (page.length < 500) break;
  }
  $("users").replaceChildren();
  let visibleCount=0;
  function showNextEmployees() {
    const start=visibleCount;
    visibleCount=Math.min(start+50,users.length);
    for (const u of users.slice(start,visibleCount)) {
      const a = employeeCard(u.display_name);
      if(u.retired_at){a.append(node("small",uiText("账号已删除 · 历史记录保留")));$("users").append(a);continue;}
      const summary = document.createElement("div");
      summary.textContent =
        (u.is_admin ? uiText("管理员") : u.is_leader ? uiText("领导") : uiText("员工")) +
        " · " +
        (u.active ? uiText("启用") : uiText("停用")) +
        " · " +
        [
          u.can_write ? uiText("工作录入") : "",
          (u.is_leader && u.can_view_team_reports) || u.is_admin ? uiText("团队报表") : "",
          u.is_admin || (u.is_leader && u.can_manage_reports) ? uiText("报表管理") : "",
          u.is_admin || (u.is_leader && u.can_approve_reports) ? uiText("报表审批") : "",
        ]
          .filter(Boolean)
          .join(" / ");
      a.append(summary);
      if (accounts.has(u.id)) a.append(node("small", uiText("登录账号：") + accounts.get(u.id)));
      const details = document.createElement("details");
      const heading = document.createElement("summary");
      heading.textContent = uiText("修改");
      details.append(heading);
      a.append(details);
      const perms = document.createElement("div");
      perms.className = "permissions";
      details.append(perms);
      const fields = {};
      for (const [k, t] of Object.entries({
        active: uiText("启用"),
        is_leader: uiText("领导"),
        can_view_team_reports: uiText("团队报表查看"),
        can_export_reports: uiText("导出团队报表"),
        can_assign_tasks: uiText("发送修改或补交任务"),
        can_write: uiText("工作录入"),
        can_manage_reports: uiText("删除报表"),
        can_restore_reports: uiText("恢复报表"),
        can_set_deadline:uiText("设置全厂提交期限"),can_edit_catalog:uiText("维护全厂基础资料"),can_create_employees:uiText("创建团队员工"),can_set_employee_status:uiText("启用或停用员工"),can_retire_accounts:uiText("删除登录账号"),can_clean_test_data:uiText("清理关联测试资料"),can_read_logs:uiText("查看报表操作日志"),can_purge_reports:uiText("永久删除回收记录"),
        can_approve_reports: uiText("报表审批"),
        can_rename_accounts:uiText("修改员工账号"),can_rename_employees:uiText("修改员工姓名"),can_reset_passwords:uiText("重置员工密码"),
      })) {
        const l = document.createElement("label"),
          c = document.createElement("input");
        c.type = "checkbox";
        c.style.width = "auto";
        c.checked = u[k];
        c.disabled = u.id === me.id && k === "active";
        fields[k] = c;
        l.append(c, t);
        perms.append(l);
      }
      let templateVersion = 0;
      let saving = false;
      let applying = false;
      const resetFields = () => {
        templateVersion++;
        applying = false;
        for (const [key, field] of Object.entries(fields)) field.checked = !!u[key];
        b.disabled = false;
      };
      const applyTemplate = async () => {
        const version = ++templateVersion;
        applying = true;
        b.disabled = true;
        try {
        const defaults = check(await db.rpc("report_permission_template", {target_role:fields.is_leader.checked?"leader":"employee"}));
        if (version !== templateVersion || !details.open) return;
        for (const key of Object.keys(reportLabels)) fields[key].checked=defaults.includes(key);
        } finally { if (version === templateVersion) { applying = false; b.disabled = saving; } }
      };
      fields.is_leader.onchange=safe(applyTemplate);
      details.classList.add("employeePermissionEditor");
      const permissionActions = node("div");
      permissionActions.className = "permissionActions";
      const restore = action(uiText("恢复默认权限"),applyTemplate);
      styleButton(restore, "neutral");
      const cancel = action(uiText("取消"), () => { if (!saving) { resetFields(); details.open = false; } });
      styleButton(cancel, "neutral");
      permissionActions.append(restore, cancel);
      const b = styleButton(document.createElement("button"), "primary");
      b.textContent = uiText("保存权限");
      b.type = "button";
      b.onclick = safe(async () => {
        if (saving || applying) return;
        saving = true;
        b.disabled = cancel.disabled = restore.disabled = true;
        const disabledBefore = Object.values(fields).map(c => c.disabled);
        Object.values(fields).forEach(c => c.disabled = true);
        try {
        check(
          await db
            .from("profiles")
            .update(
              Object.fromEntries(
                Object.entries(fields).map(([k, c]) => [k, c.checked]),
              ),
            )
            .eq("id", u.id)
            .select("id")
            .single(),
        );
        for (const [key, field] of Object.entries(fields)) u[key] = field.checked;
        details.open = false;
        msg(uiText("权限已保存"));
        await loadAdmin();
        } finally {
          saving = false;
          b.disabled = cancel.disabled = restore.disabled = false;
          Object.values(fields).forEach((c,i) => c.disabled = disabledBefore[i]);
        }
      });
      permissionActions.append(b);
      details.append(permissionActions);

      if (!u.is_admin && u.id !== me.id) {
        const accountActions = node("div");
        accountActions.className = "employeeAccountActions";
        details.append(accountActions);
        for (const [label, key, initial] of [
          [uiText("修改登录账号"), "account", accounts.get(u.id)],
          [uiText("修改员工姓名"), "name", u.display_name],
        ]) {
          const rename = action(label, async () => {
            if (key === "account") return renameLogin(u.id, initial, loadAdmin);
            const value = await askInput(label, initial);
            if (value === null || value.trim() === initial) return;
            await manage({action: "rename_" + key, id: u.id, [key]: value});
            await loadAdmin();
            msg(uiText("已保存"));
          });
          rename.className = "secondary";
          accountActions.append(rename);
        }
        const reset = document.createElement("button");
        reset.textContent = uiText("重置密码");
        reset.onclick = safe(async () => {
          const password = await askInput(uiText("输入至少6位新密码"),"","password");
          if (password === null) return;
          await manage({ action: "reset", id: u.id, password });
          msg(uiText("密码已重置"));
        });
        reset.type = "button";
        reset.className = "secondary";
        const retire = retireButton(u.id,u.display_name);
        styleButton(retire, "danger");
        accountActions.append(reset,retire);
      }
      const memberList=node("div");
      memberList.className="member-list";
      details.append(memberList);
      let loading=false;
      details.ontoggle=safe(async()=>{
        if(!details.open) { if (!saving) resetFields(); return; }
        memberList.hidden=!u.is_leader;
        for(const other of $("users").querySelectorAll("details")) if(other!==details) other.open=false;
        if(loading) return;
        loading=true;
        memberList.textContent=uiText("正在读取下属名单…");
        try {
          const members=new Set((await memberIds(u.id)).map(row=>row.employee_id));
          memberList.replaceChildren();
          for (const v of users.filter((v) => v.id !== u.id && !v.retired_at)) {
            const l = document.createElement("label"),
              c = document.createElement("input");
            c.type = "checkbox";
            c.style.width = "auto";
            c.checked = members.has(v.id);
            c.onchange = safe(async () => {
              try {
                check(
                  await (c.checked
                    ? db
                        .from("team_members")
                        .insert({ leader_id: u.id, employee_id: v.id })
                    : db
                        .from("team_members")
                        .delete()
                        .eq("leader_id", u.id)
                        .eq("employee_id", v.id)),
                );
              } catch (e) {
                c.checked = !c.checked;
                throw e;
              }
            });
            l.append(c, uiText("下属：") + v.display_name);
            memberList.append(l);
          }
        } catch(error) {
          memberList.textContent=uiText("读取失败，请收起后重试");
          throw error;
        } finally { loading=false; }
      });
      $("users").append(a);
    }
    if(visibleCount<users.length) {
      const more=action(uiText("显示更多员工"),()=>{more.remove();showNextEmployees();});
      $("users").append(more);
    }
  }
  showNextEmployees();
}
$("adminTab").onclick = safe(loadAdmin);
async function renameLogin(id, initial, refresh) {
  const entered = await askInput(uiText("修改登录账号"), initial);
  if (entered === null) return;
  const account = entered.trim();
  if (!account || account === initial) throw Error(uiText("请填写不同的新登录账号"));
  await manage({action:"rename_account", id, account});
  const result = await db.rpc("employee_admin_targets").eq("employee_id", id).maybeSingle();
  if (result.error || result.data?.login_account !== account) throw Error(uiText("账号修改结果未能核实，请刷新列表。"));
  msg(uiText("登录账号已修改"));
  try { await refresh(); } catch { msg(uiText("已保存，列表刷新失败。")); }
}
function manage(body) {
  return invokeAccountFunction("manage-employees", body);
}
async function invokeAccountFunction(name, body) {
  const r = await db.functions.invoke(name, { body });
  if (r.error) {
    let detail;
    try {
      detail = await r.error.context.json();
    } catch {}
    if (r.error.context?.status === 429) throw Error("尝试过于频繁，请稍后重试");
    if (r.error.name === "FunctionsFetchError") throw Error("网络连接失败，请稍后重试。");
    throw Error(detail?.error || r.error.message);
  }
  return r.data;
}
$("newEmployee").onsubmit = safe(async () => {
  const button=$("newEmployee").querySelector("button");
  if(button.disabled)return;
  const accountField=$("newEmail");
  accountField.value=accountField.value.trim();
  if(!accountField.reportValidity()) return;
  button.disabled=true;
  try {
  await manage({
    action: "create",
    name: $("newName").value,
    account: $("newEmail").value.trim(),
    team: me.is_admin ? null : $("creationTeam").value,
    password: $("newPassword").value,
  });
  $("newEmployee").reset();
  $("createEmployeePanel").open = false;
  msg(uiText("员工账号已创建"));
  try {
    await loadAdmin();
  } catch (e) {
    console.error(e);
    msg(uiText("员工账号已创建，但列表刷新失败，请重新进入权限管理。"));
  }
  } finally {button.disabled=false;}
});
$("changePassword").onclick = safe(async () => {
  const dialog=node("dialog"), form=node("form");
  dialog.className="managementDialog passwordDialog";
  form.append(node("h3",uiText("修改密码")));
  const fields=[];
  for(const [title,autocomplete] of [["原密码","current-password"],["新密码","new-password"],["确认新密码","new-password"]]){
    const label=node("label",uiText(title)), row=node("div"), input=node("input");
    row.className="passwordField";
    input.type="password"; input.autocomplete=autocomplete; input.required=true;
    if(autocomplete==="new-password") input.minLength=6;
    const toggle=node("button",uiText("显示密码"));
    toggle.type="button"; toggle.className="secondary";
    toggle.onclick=()=>{const show=input.type==="password";input.type=show?"text":"password";toggle.textContent=uiText(show?"隐藏密码":"显示密码");};
    row.append(input,toggle);label.append(row);form.append(label);fields.push(input);
  }
  const error=node("p");error.className="passwordError";error.setAttribute("role","alert");
  const buttons=node("div");buttons.className="passwordActions";
  const cancel=node("button",uiText("取消")), submit=node("button",uiText("修改密码"));
  cancel.type="button";cancel.className="secondary";submit.type="submit";
  cancel.onclick=()=>dialog.close();
  buttons.append(cancel,submit);form.append(error,buttons);dialog.append(form);document.body.append(dialog);
  let busy=false;
  dialog.addEventListener("cancel",e=>{if(busy)e.preventDefault();});
  dialog.addEventListener("close",()=>{form.reset();dialog.remove();},{once:true});
  form.onsubmit=async e=>{
    e.preventDefault();if(busy)return;
    const [oldPassword,password,confirmation]=fields.map(f=>f.value);
    error.textContent="";
    if(password!==confirmation){error.textContent=uiText("两次新密码不一致");fields[2].focus();return;}
    if(password===oldPassword){error.textContent=uiText("新密码不能与原密码相同");fields[1].focus();return;}
    busy=true;submit.disabled=cancel.disabled=true;fields.forEach(f=>f.disabled=true);
    const verifier=createClient(projectUrl,publishableKey,{auth:{storageKey:"acf-password-verification",persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    let signedIn=false;
    try{
      const user=check(await db.auth.getUser()).user;
      const result=await verifier.auth.signInWithPassword({email:user.email,password:oldPassword});
      if(result.error){
        error.textContent=uiText(result.error.code==="invalid_credentials"?"原密码不正确":"暂时无法验证原密码，请稍后重试");
        return;
      }
      signedIn=true;
      if(result.data.user?.id!==user.id)throw Error(uiText("暂时无法验证原密码，请稍后重试"));
      check(await verifier.auth.updateUser({password}));
      dialog.close();msg(uiText("密码已修改"));
    }catch(e){error.textContent=errorText(e.message);}
    finally{
      if(signedIn)try{await verifier.auth.signOut({scope:"local"});}catch{}
      busy=false;submit.disabled=cancel.disabled=false;fields.forEach(f=>f.disabled=false);
      if(dialog.open&&error.textContent===uiText("原密码不正确")){fields[0].value="";fields[0].focus();}
    }
  };
  dialog.showModal();
});
// INITIALIZE
const itemFields = ["shift", "area", "line", "job", "hours", "status", "note"];
let eligibleDrafts = [];

function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}
function action(label, handler, variant = "secondary") {
  return createAction(label, handler, safe, variant);
}
function reasonField(label) {
  const field = node("textarea");
  field.placeholder = label;
  field.setAttribute("aria-label", label);
  field.rows = 2;
  return field;
}
function itemValues(read) {
  const item = Object.fromEntries(itemFields.map((key) => [key, read(key)]));
  item.hours = Number(item.hours);
  item.job = item.job.trim();
  return item;
}
function expandReport(report) {
  return report.items.map((item) => ({
    ...item,
    work_date: report.work_date,
    effective_submitted_at: report.effective_submitted_at ?? report.submitted_at,
    user_id: report.user_id,
  }));
}
function overdue(date) {
  const age = (Date.parse(today()) - Date.parse(date)) / 86400000;
  return (
    settings.submission_deadline_days !== null &&
    age >= settings.submission_deadline_days
  );
}
async function fetchDrafts(date) {
  const list = [];
  for (let offset = 0; ; offset += 500) {
    let query = db
      .from("work_drafts")
      .select("*")
      .eq("user_id", me.id)
      .order("work_date", { ascending: false })
      .order("created_at")
      .order("id");
    if (date) query = query.eq("work_date", date);
    const page = check(await query.range(offset, offset + 499));
    list.push(...page);
    if (page.length < 500) return list;
  }
}
let pendingDraftSave = null;
async function saveNewDraft(item) {
  const storageKey = "acf.pendingDraft."+me.id+"."+generation;
  const bytes = new TextEncoder().encode(JSON.stringify(item));
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
    byte=>byte.toString(16).padStart(2,"0")).join("");
  let attempt = pendingDraftSave?.key === storageKey ? pendingDraftSave : null;
  if (!attempt) {
    try { attempt=JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
  }
  if (attempt && attempt.digest !== digest &&
      !await askConfirm(uiText("上一次保存尚未确认。请核对草稿列表，确定要把当前内容作为新的一项保存吗？"))) {
    throw Error(uiText("已保留当前输入"));
  }
  if (!attempt || attempt.digest !== digest) attempt={key:storageKey,digest,id:crypto.randomUUID()};
  pendingDraftSave=attempt;
  try { sessionStorage.setItem(storageKey,JSON.stringify(attempt)); } catch {}
  const id=check(await db.rpc("save_new_work_draft",{request_id:attempt.id,item}));
  pendingDraftSave=null;
  try { sessionStorage.removeItem(storageKey); } catch {}
  return id;
}
$("workForm").onsubmit = safe(async () => {
  const button = $("workForm").querySelector("[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const work_date = $("date").value;
    const selectedShift = $("shift").value;
    settings = check(await db.from("system_settings").select("*").eq("id", 1).single());
    if (!work_date || work_date > today() || (!edit && overdue(work_date))) {
      syncEntryDate();
      throw Error(uiText("请选择允许录入的日期，超过期限请申请补交。"));
    }
    const item = { ...itemValues((key) => $(key).value), work_date };
    const drafts = db.from("work_drafts");
    const saved = edit
      ? check(await drafts.update(item).eq("change_token",edit).select("id").maybeSingle())
      : await saveNewDraft(item);
    if (!saved) {
      await refreshDaily();
      throw Error(uiText("云端草稿已变动，本次输入仍保留。请核对下方最新草稿再修改。"));
    }
    reset();
    syncEntryDate(work_date);
    $("shift").value = selectedShift;
    shiftStyle();
    await refreshDaily();
    msg(uiText("草稿已保存"));
  } finally {
    button.disabled = false;
  }
});
async function refreshDaily() {
  if (!me?.can_write) return;
  const seq = ++dailySeq;
  eligibleDrafts = [];
  $("submitReports").disabled = true;
  $("dailyItems").textContent = uiText("加载中…");
  try {
    const list = await fetchDrafts();
    if (seq !== dailySeq) return;
    eligibleDrafts = list.filter((row) => !overdue(row.work_date));
    $("submitReports").disabled = !eligibleDrafts.length;
    $("draftNotice").textContent = list.some((row) => overdue(row.work_date))
      ? uiText("您有超过提交期限的报表，可直接申请补交。")
      : list.some((row) => row.work_date < today())
        ? settings.submission_deadline_days
          ? uiText("您有之前日期的报表尚未提交，请在") +
            settings.submission_deadline_days +
            uiText("天提交期限内及时提交。")
          : uiText("您有之前日期的报表尚未提交。")
        : list.length ? uiText("您有") + list.length + uiText("项工作记录尚未提交，请及时提交报表。") : "";
    $("draftNotice").hidden = !list.length;
    $("draftNotice").style.color = list.some(row => overdue(row.work_date)) ? "#b91c1c" : "#a35b00";
    const target = $("dailyItems");
    renderDays(target, list);
    if (!list.length) target.textContent = uiText("暂无草稿");
    const dates = [...new Set(list.map((row) => row.work_date))];
    dates.forEach((date, index) => {
      const group = list.filter((row) => row.work_date === date);
      const card = target.children[index];
      card.querySelectorAll(".recordItem").forEach((element, i) => {
        const draft = group[i];
        element.append(
          action(uiText("修改"), () => editRecord(draft)),
          action(uiText("删除"), async () => {
            check(
              await db
                .from("work_drafts")
                .delete()
                .eq("change_token", draft.change_token)
                .select("id")
                .single(),
            );
            if (edit === draft.change_token) reset();
            await refreshDaily();
          }, "danger"),
        );
      });
      if (!overdue(date)) return;
      const badge = node("strong", uiText("已逾期"));
      badge.className = "warning";
      const reason = reasonField(uiText("补交原因"));
      card.append(
        badge,
        reason,
        action(uiText("申请补交"), async () => {
          if (!await askConfirm(uiText("确认申请补交 ") + fmtDate(date) + uiText(" 的报表？"))) return;
          const current = await effectiveReport(date);
          await sendRequest(
            date,
            current?.revision ?? 0,
            [
              ...(current?.items ?? []),
              ...group.map((row) => itemValues((key) => row[key])),
            ],
            reason.value,
            group,
          );
          await refreshDaily();
        }, "primary"),
      );
    });
  } catch (error) {
    if (seq !== dailySeq) return;
    eligibleDrafts = [];
    $("submitReports").disabled = true;
    $("dailyItems").textContent = translateError(error.message);
  }
}
$("submitReports").onclick = safe(async () => {
  const button = $("submitReports");
  if (button.disabled || !eligibleDrafts.length) return;
  const list = eligibleDrafts.slice();
  const dates = [...new Set(list.map((row) => fmtDate(row.work_date)))];
  const dialog = $("submissionDialog");
  $("submissionSummary").textContent =
    dates.join(language==="zh-CN"?"、":", ") +
    uiText("，共") +
    list.length +
    uiText("项，共") +
    sumHours(list) +
    uiText("小时");
  button.disabled = true;
  try {
    dialog.returnValue = "";
    const closed = new Promise((resolve) =>
      dialog.addEventListener("close", resolve, { once: true }),
    );
    dialog.showModal();
    await closed;
    if (dialog.returnValue !== "submit") return;
    check(
      await db.rpc("submit_work_reports", {
        tokens: list.map((row) => row.change_token),
      }),
    );
    msg(uiText("提交成功"));
  } finally {
    await refreshDaily();
  }
});
async function effectiveReport(date) {
  return check(
    await db
      .from("work_reports")
      .select("*")
      .eq("user_id", me.id)
      .eq("work_date", date)
      .maybeSingle(),
  );
}
async function sendRequest(date, revision, items, reason, drafts) {
  check(
    await db.rpc("request_report_change", {
      target_date: date,
      expected_revision: revision,
      proposed_items: items,
      reason,
      tokens: drafts.map((row) => row.change_token),
    }),
  );
  msg(uiText("申请已提交"));
  await pending();
}
function editItem(container, item, baseIds) {
  const fields = {};
  const section = node("div");
  section.className = "requestEditor";
  const labels = {
    shift: uiText("班次"),
    area: uiText("工序"),
    line: uiText("线号"),
    job: uiText("工作内容"),
    hours: uiText("工时"),
    status: uiText("完成情况"),
    note: uiText("备注"),
  };
  for (const key of itemFields) {
    const source = $(key);
    const field = document.createElement(source.tagName.toLowerCase());
    for (const attr of ["type", "min", "max", "step", "maxlength", "placeholder"]) {
      if (source.hasAttribute(attr)) field.setAttribute(attr, source.getAttribute(attr));
    }
    field.required = source.required;
    if (source.tagName === "SELECT") field.append(...[...source.options].map(option => option.cloneNode(true)));
    if (key === "hours") field.inputMode = "decimal";
    if (
      field.tagName === "SELECT" &&
      item[key] &&
      ![...field.options].some((option) => option.value === item[key])
    )
      field.add(new Option(item[key], item[key]));
    field.value = item[key] ?? field.value;
    const label = node("label", labels[key]);
    if(field.required){const marker=node("span","*");marker.className="requiredMark";label.append(" ",marker);}
    if (key === "hours") {
      const row = node("div"); row.className = "requestHours";
      const hint = node("small"); hint.setAttribute("aria-live", "polite");
      row.append(field, node("span", uiText("小时")));
      label.append(row, hint);
      field.addEventListener("input", () => updateHoursHint(field, hint));
      updateHoursHint(field, hint);
    } else label.append(field);
    section.append(label);
    fields[key] = field;
  }
  const remove = action(uiText("删除此项"), () => {
    if (container.children.length > 1) section.remove();
    syncRequestRemove(container);
  });
  remove.className = "requestRemove";
  section.prepend(remove);
  section.readItem = () => ({
    ...itemValues((key) => fields[key].value),
    ...(baseIds.has(item.item_id) ? { item_id: item.item_id } : {}),
  });
  container.append(section);
  syncRequestRemove(container);
}
function syncRequestRemove(container) {
  for (const button of container.querySelectorAll(".requestRemove")) button.hidden = container.children.length <= 1;
}
async function requestEditor(date, previous) {
  const current = await effectiveReport(date);
  const drafts = previous ? [] : await fetchDrafts(date);
  const panel = $("workflowPanel");
  setRecordAction(previous ? "applications" : "revision");
  panel.replaceChildren();
  const items = node("div");
  const form = node("form");
  const base = current?.revision ?? 0;
  const stale = previous && previous.base_revision !== base;
  if (stale) {
    panel.append(node("p", uiText("原报表已更新，请对照上次申请重新核对。")));
    appendReport(panel, uiText("上次申请"), previous, previous.items);
  }
  const contents =
    previous && !stale
      ? previous.items
      : [...(current?.items ?? []), ...drafts];
  const blank = {
    shift: prefs.default_shift,
    area: "",
    line: "",
    job: "",
    hours: "",
    status: "完成",
    note: "",
  };
  const baseIds = new Set((current?.items ?? []).map(item => item.item_id).filter(Boolean));
  (contents.length ? contents : [blank]).forEach((item) =>
    editItem(items, item, baseIds),
  );
  const kind = current ? uiText("修改") : uiText("补交");
  const reason = reasonField(current?uiText("修改原因"):uiText("补交原因"));
  reason.value = previous?.request_reason ?? "";
  const submit = node("button", current?uiText("提交修改申请"):uiText("提交补交申请"));
  submit.type = "submit";
  form.className = "requestForm";
  const snapshot = () => JSON.stringify([reason.value, [...items.querySelectorAll("input,select,textarea")].map(field => field.value)]);
  const initial = snapshot();
  const cancel = action(uiText("取消"), async () => {
    if (snapshot() !== initial && !await askConfirm(uiText("当前内容尚未提交，确定取消吗？"))) return;
    closeRecordAction();
  });
  form.canLeave = async () => !submit.disabled && (snapshot() === initial || await askConfirm(uiText("当前内容尚未提交，确定取消吗？")));
  cancel.className = "secondary";
  const add = action(uiText("增加工作项"), () => editItem(items, {...blank, shift:items.lastElementChild?.readItem().shift || blank.shift}, baseIds));
  add.className = "secondary requestAdd";
  const actions = node("div"); actions.className = "requestActions";
  actions.append(submit, cancel);
  form.append(node("h3", fmtDate(date) + uiText(" · 申请") + kind), items, add, reason, actions);
  panel.append(form);
  form.onsubmit = safe(async () => {
    if (submit.disabled) return;
    submit.disabled = cancel.disabled = true;
    try {
      if (!await askConfirm(submit.textContent)) return;
      await sendRequest(
        date,
        base,
        [...items.children].map((section) => section.readItem()),
        reason.value,
        drafts,
      );
      await applications(false);
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  });
}
function dateField() {
  const input = node("input");
  input.type = "date";
  input.value = input.max = today();
  input.required = true;
  input.setAttribute("aria-label", uiText("报表日期"));
  return input;
}
function selectRequestDate() {
  const date = dateField();
  const label = node("label", uiText("选择你要修改或补交的日期"));
  label.className = "requestDateLabel";
  label.append(date);
  const next = action(uiText("下一步"), () => {
    if (date.reportValidity()) return requestEditor(date.value);
  });
  next.className = "requestNext";
  $("workflowPanel").replaceChildren(label, next);
}
function appendReport(panel, title, application, items) {
  const container = node("div");
  renderDays(container, expandReport({ ...application, items }), true);
  panel.append(node("strong", title), container);
}
const requestStates = {
  pending: uiText("待审批"),
  approved: uiText("已通过"),
  returned: uiText("已退回"),
  cancelled: uiText("已取消"),
};
let applicationRenderSeq = 0;
async function applications(review, filter = "", requestId = null) {
  const seq = ++applicationRenderSeq;
  const owner = me.id;
  setRecordAction(review ? "approval" : "applications");
  const panel = $("workflowPanel");
  let query = db
    .from("report_requests")
    .select("*")
    .order("requested_at", { ascending: false })
    .order("id");
  query = review
    ? query.eq("status", "pending").neq("user_id", me.id)
    : query.eq("user_id", me.id).is("applicant_hidden_at", null);
  if (requestId) query = query.eq("id", requestId);
  if (!review && filter) query = query.eq("status", filter);
  const list = [];
  for (let offset = 0; ; offset += 500) {
    const page = check(await query.range(offset, offset + 499));
    list.push(...page);
    if (page.length < 500) break;
  }
  const people = review ? await loadEmployeeNames() : [];
  const current = () => seq === applicationRenderSeq && me?.id === owner && activeRecordAction === (review ? "approval" : "applications");
  if (!current()) return;
  for (const p of people) names[p.id] = p.display_name;
  panel.replaceChildren(node("h3", review ? uiText("报表审批") : uiText("我的申请")));
  if (!review) {
    const status = node("select");
    status.setAttribute("aria-label", uiText("申请状态"));
    status.append(new Option(uiText("全部状态"), ""), ...Object.entries(requestStates).map(([key, label]) => new Option(label, key)));
    status.value = filter;
    status.onchange = safe(() => applications(false, status.value));
    panel.append(status);
  }
  if (!list.length) panel.append(node("p", uiText("暂无申请")));
  if (!review) list.sort((a,b) => Number(b.status === "pending") - Number(a.status === "pending"));
  for (const application of list) {
    if (!current()) return;
    const card = node("div");
    card.className = "workflowCard";
    const kind = application.base_revision ? uiText("修改") : uiText("补交");
    if (review) panel.append(card);
    else {
      const wrapper = node("div");
      wrapper.className = "workflowCard";
      const details = node("details");
      details.open = Boolean(requestId);
      const summary = node("summary");
      summary.textContent = [fmtDate(application.work_date), kind, requestStates[application.status]].join(" · ");
      summary.style.cursor = "pointer";
      summary.style.fontWeight = "600";
      details.append(summary, card);
      wrapper.append(details);
      panel.append(wrapper);
      if (application.status !== "pending") {
        const clear = action(uiText("清除这条信息"), async () => {
          check(await db.rpc("hide_report_request", {request_id: application.id}));
          await applications(false, filter);
          await pending();
        });
        Object.assign(clear.style, {
          display: "block", width: "fit-content", minHeight: "0",
          height: "auto", padding: "3px 0", margin: "2px 0 0",
          border: "0", background: "transparent", boxShadow: "none",
          color: "#c46b6b", fontSize: "0.85rem", fontWeight: "400",
          lineHeight: "1.3", textAlign: "left", alignSelf: "flex-start"
        });
        wrapper.append(clear);
      }
    }
    card.append(
      node(
        "strong",
        (names[application.user_id] || me.display_name) +
          " · " +
          kind +
          " · " +
          requestStates[application.status],
      ),
    );
    const timeFormat = new Intl.DateTimeFormat(language, {timeZone: settings.factory_timezone, dateStyle: "short", timeStyle: "short"});
    card.append(node("small", uiText("申请时间：") + timeFormat.format(new Date(application.requested_at))));
    if (application.reviewed_at) card.append(node("small", uiText("处理时间：") + timeFormat.format(new Date(application.reviewed_at))));
    if (application.request_reason)
      card.append(node("p", uiText("原因：") + application.request_reason));
    if (application.cancellation_reason)
      card.append(node("p", uiText("取消原因：") + uiText(application.cancellation_reason)));
    if (application.return_reason)
      card.append(node("p", uiText("退回原因：") + application.return_reason));
    if (review && application.base_revision) {
      const original = check(
        await db.rpc("review_original_items", {request_id: application.id}),
      );
      if (!current()) return;
      appendReport(card, uiText("原报表"), application, original);
    }
    appendReport(
      card,
      kind === uiText("修改") ? uiText("修改后报表") : uiText("补交报表"),
      application,
      application.items,
    );
    let deciding = false;
    const decide = async (decision, reason = null) => {
      if (deciding) return;
      deciding = true;
      const controls = [...card.querySelectorAll("button")].filter(button => !button.disabled);
      controls.forEach(button => button.disabled = true);
      let committed = false;
      try {
        if (!(await askConfirm(uiText(decision==="approved"?"同意":decision==="returned"?"退回":"取消申请")))) return;
        check(
          await db.rpc("decide_report_request", {
            request_id: application.id,
            decision,
            reason,
          }),
        );
        committed = true;
        await showRecordActions();
        await applications(review, filter);
        await load();
        await pending();
      } finally {
        if (!committed) {
          controls.forEach(button => button.disabled = false);
          deciding = false;
        }
      }
    };
    if (review) {
      const reason = reasonField(uiText("退回原因"));
      card.append(
        action(uiText("同意"), () => decide("approved"), "success"),
        reason,
        action(uiText("退回"), () => decide("returned", reason.value), "danger"),
      );
    } else if (application.status === "pending")
      card.append(action(uiText("取消申请"), () => decide("cancelled"), "danger"));
    else if (application.items.length && ["returned", "cancelled"].includes(application.status))
      card.append(
        action(uiText("修改后重新申请"), () =>
          requestEditor(application.work_date, application),
        ),
      );
  }
}
async function loadEmployeeNames(activeEmployeesOnly = false) {
  const people = [];
  for (let start = 0; ; start += 500) {
    let query = db.from("profiles").select("id,display_name");
    if (activeEmployeesOnly) query = query.eq("active", true).neq("id", me.id);
    const page = check(await query.order("display_name").order("id").range(start, start + 499));
    people.push(...page);
    if (page.length < 500) return people;
  }
}
async function sentTasks() {
  for (const p of await loadEmployeeNames()) names[p.id] = p.display_name;
  const panel = $("workflowPanel");
  panel.replaceChildren(node("h3", uiText("催办记录")));
  const time = new Intl.DateTimeFormat(language, {
    timeZone: settings.factory_timezone, dateStyle: "short", timeStyle: "short",
  });
  for (let offset = 0; ; offset += 100) {
    let query = db.from("report_task_history").select("*")
      .order("created_at", { ascending: false }).order("id");
    if (!me.is_admin) query = query.eq("requested_by", me.id);
    const page = check(await query.range(offset, offset + 99));
    if (!offset && !page.length) panel.append(node("p", uiText("暂无催办记录")));
    for (const task of page) {
      const card = node("div");
      card.className = "workflowCard";
      card.append(node("strong", [names[task.user_id] || uiText("员工"), fmtDate(task.work_date),
        task.task_type === "revision" ? uiText("修改") : uiText("补交"), uiText(task.task_status)].join(" · ")),
        node("small", uiText("发送时间：") + time.format(new Date(task.created_at))));
      if (task.reason) card.append(node("p", task.reason));
      if (!task.completed_at) card.append(action(uiText("取消催办"), async () => {
        check(await db.rpc("cancel_report_task", { task_id: task.id }));
        await sentTasks();
      }));
      panel.append(card);
    }
    if (page.length < 100) break;
  }
}

async function editDelegations(destination) {
  const panel = destination instanceof HTMLElement ? destination : $("workflowPanel");
  const members = await memberIds(me.id);
  const ids = new Set(members.map(m => m.employee_id));
  const people = (await loadEmployeeNames(true)).filter(p => ids.has(p.id));
  const namesById = new Map(people.map(p => [p.id,p.display_name]));
  const labels = reportLabels;
  function field(label, choices) {
    const container = node("label",label), select = node("select");
    select.add(new Option("—",""));
    for (const [id,name] of choices) select.add(new Option(name,id));
    container.append(select); panel.append(container); return select;
  }
  panel.replaceChildren(node("h3",uiText("授权员工")));
  const recipient=field(uiText("获得权限的员工"),namesById);
  const subject=field(uiText("可管理哪位员工的报表"),namesById);
  const permission=field(uiText("授权事项"),reportCapabilities.filter(k=>labels[k]).map(k=>[k,labels[k]]));
  const globalChoice=()=>["can_set_deadline","can_edit_catalog","can_create_employees"].includes(permission.value);
  const hint=node("p");
  const grantButton=action(uiText("授予权限"),async()=>{
    if(!recipient.value || !permission.value || (!globalChoice() && (!subject.value || recipient.value===subject.value))) {
      msg(uiText("请选择不同的员工")); return;
    }
    check(await db.rpc("set_report_delegation",{recipient:recipient.value,subject:globalChoice()?recipient.value:subject.value,
      capability:permission.value,enabled:true}));
    await editDelegations(panel);
    msg(uiText("权限已保存"));
  });
  function syncGrant(){
    const previous=subject.value;
    const choices=[...namesById].filter(([id])=>id!==recipient.value);
    subject.replaceChildren(...choices.map(([id,name])=>new Option(name,id)));
    if(choices.some(([id])=>id===previous))subject.value=previous;
    subject.parentElement.hidden=globalChoice();
    hint.textContent=!recipient.value?uiText("暂无符合条件的授权人员"):globalChoice()||choices.length?"":uiText("授权人员和报表所属员工不能是同一人，请重新选择报表所属员工。");
    hint.hidden=!hint.textContent;
    grantButton.disabled=!recipient.value||!permission.value||(!globalChoice()&&!subject.value);
  }
  recipient.onchange=permission.onchange=syncGrant;
  panel.append(hint,grantButton);
  syncGrant();
  const grants=check(await db.rpc("sent_report_grants"));
  for(const grant of grants){
    const line=node("div",[namesById.get(grant.recipient),labels[grant.capability],namesById.get(grant.subject)].join(" · "));
    line.append(action(uiText("收回"),async()=>{
      check(await db.rpc("set_report_delegation",{recipient:grant.recipient,subject:grant.subject,capability:grant.capability,enabled:false}));
      await editDelegations(panel);
      msg(uiText("权限已保存"));
    }));
    panel.append(line);
  }
}
async function assignTasks() {
  const employees=node("fieldset");
  employees.className="reminderEmployees";
  employees.append(node("legend",uiText("选择员工（可多选）")));
  const checks=[];
  for(let start=0;;start+=500){
    const page=check(await db.rpc("task_recipients").order("display_name").order("employee_id").range(start,start+499));
    for(const person of page){
      const field=node("input"),label=node("label");
      field.type="checkbox";field.value=person.employee_id;
      label.append(field,node("span",person.display_name));
      employees.append(label);checks.push(field);
    }
    if(page.length<500) break;
  }
  if(!checks.length){
    $("workflowPanel").replaceChildren(node("p",uiText("暂无可选择的员工")));
    return;
  }
  const panel = $("workflowPanel"), form = node("div");
  form.className = "requestForm reminderForm";
  const dates = node("div");
  dates.className = "reminderDates";
  const reason = reasonField(uiText("要求修改或补交原因"));
  const dateInputs = () => [...dates.querySelectorAll("input")];
  let sending = false, sent = false;
  const cancel = action(uiText("取消"), async () => {
    if (!(await form.canLeave())) return;
    await openRecords(true);
  }, "neutral");
  const submit = action(uiText("发送通知"), async () => {
    if (sending) return;
    const chosen = checks.filter(field=>field.checked).map(field=>field.value);
    const inputs = dateInputs(), values = inputs.map(input=>input.value);
    if (!chosen.length || !inputs.every(input=>input.reportValidity())) return;
    if (new Set(values).size !== values.length) throw Error(uiText("日期不能重复"));
    sending = true;
    try {
      check(await db.rpc("assign_team_tasks", {employees:chosen, dates:values, reason:reason.value}));
      sent = true;
      await openRecords(true);
      msg(uiText("已通知员工"));
    } finally { sending = false; sync(); }
  }, "primary");
  function sync() {
    const inputs = dateInputs(), values = inputs.map(input=>input.value);
    submit.disabled = sending || !checks.some(field=>field.checked) || !inputs.every(input=>input.validity.valid) || new Set(values).size!==values.length;
    dates.querySelectorAll("button").forEach(button=>button.hidden=inputs.length===1);
  }
  function addDate() {
    const row=node("div"), input=dateField();
    row.className="reminderDateRow";
    input.addEventListener("input",sync);
    input.addEventListener("change",sync);
    const remove=action(uiText("移除日期"),()=>{if(dateInputs().length>1){row.remove();sync();}},"danger");
    remove.textContent="×";
    remove.setAttribute("aria-label",uiText("移除日期"));
    row.append(input,remove); dates.append(row); sync();
  }
  form.canLeave=async()=>!sending && (sent || !(checks.some(field=>field.checked)||reason.value||dateInputs().length>1||dateInputs().some(input=>input.value!==today())) || await askConfirm(uiText("当前内容尚未提交，确定取消吗？")));
  checks.forEach(field=>field.addEventListener("change",sync));
  const hint=node("div",uiText("选择要求员工修改或补交的日期"));
  hint.className="requestDateLabel";
  const actions=node("div"); actions.className="reminderActions"; actions.append(cancel,submit);
  form.append(employees,hint,dates,action(uiText("增加日期"),addDate),reason,actions);
  panel.replaceChildren(form); addDate();
}
let activeRecordAction = "";
function setTeamDisclosure(expanded) {
  const toggle = $("teamActionToggle"), group = $("recordActionGroup");
  toggle.hidden = !team;
  group.classList.toggle("uiDisclosure", team);
  if (!team) { group.classList.remove("expanded"); toggle.setAttribute("aria-expanded","false"); $("recordActions").hidden = false; return; }
  setDisclosure(toggle, $("recordActions"), expanded);
}
$("teamActionToggle").onclick = safe(async () => {
  const expanded = $("teamActionToggle").getAttribute("aria-expanded") === "true";
  if (!expanded) { setTeamDisclosure(true); return; }
  const form = $("workflowPanel").querySelector(".requestForm");
  if (form?.canLeave && !(await form.canLeave())) return;
  if (!teamPermission("can_view_team_reports")) return;
  if (activeRecordAction) await openRecords(true);
  else setTeamDisclosure(false);
});
function setRecordAction(key) {
  activeRecordAction = key;
  if (team) { if (key) setTeamDisclosure(true); }
  else $("recordActionGroup").classList.toggle("expanded", Boolean(key && key !== "team"));
  for (const button of $("recordActions").querySelectorAll("[data-record-action]")) {
    const selected = button.dataset.recordAction === key;
    button.classList.toggle("secondary", !selected);
    button.setAttribute("aria-expanded", String(selected));
  }
}
function closeRecordAction() {
  applicationRenderSeq++;
  $("workflowPanel").replaceChildren();
  $("managementPanel").replaceChildren();
  $("managementPanel").hidden = true;
  $("recordList").hidden = false;
  setRecordAction("");
}
function recordAction(key, label, handler) {
  const button = action(label, async () => {
    const form = $("workflowPanel").querySelector(".requestForm");
    if (form?.canLeave && !(await form.canLeave())) return;
    if (activeRecordAction === key) {
      if (team) return openRecords(true);
      closeRecordAction(); return;
    }
    closeRecordAction();
    setRecordAction(key);
    try { await handler(); }
    catch (error) { closeRecordAction(); throw error; }
  });
  styleButton(button, "navigation");
  button.dataset.recordAction = key;
  button.classList.toggle("secondary", activeRecordAction !== key);
  button.setAttribute("aria-expanded", String(activeRecordAction === key));
  return button;
}
async function showRecordActions() {
  const bar = $("recordActions");
  bar.replaceChildren();
  setTeamDisclosure(team && !teamPermission("can_view_team_reports"));
  $("teamActionCount").hidden = true;
  if (!team) {
    if (me.can_write) bar.append(recordAction("revision", uiText("修改与补交"), selectRequestDate));
    bar.append(recordAction("applications", uiText("我的申请"), () => applications(false)));
    return;
  }
  if (teamPermission("can_view_team_reports")) bar.append(recordAction("team", uiText("团队报表"), () => openRecords(true)));
  if (me.is_leader && reportCapabilities.length) bar.append(recordAction("delegations", uiText("授权员工"), editDelegations));
  if (teamPermission("can_assign_tasks")) bar.append(recordAction("assign", uiText("报表催办"), assignTasks),recordAction("sent", uiText("催办记录"), sentTasks));
  if (teamPermission("can_restore_reports")) bar.append(recordAction("recycle", uiText("回收站"),()=>openManagement("recycle")));
  if (teamPermission("can_read_logs")) bar.append(recordAction("logs", uiText("操作日志"),()=>openManagement("logs")));
  if (!me.is_admin && teamPermission("can_purge_reports") && !teamPermission("can_restore_reports")) bar.append(recordAction("purgePanel", uiText("永久删除"),()=>openManagement("purgePanel")));
  const manage = teamPermission("can_manage_reports");
  if (!teamPermission("can_approve_reports")) {
    if (manage) bar.append(recordAction("open", uiText("报表管理"), () => openManagement("open")));
    return;
  }
  bar.append(recordAction("approval", uiText("报表审批（") + (approvalOwner === me.id ? approvalCount : 0) + "）", () => {
    showApprovalPanel();
    return applications(true);
  }));
  $("teamActionCount").hidden = !(approvalOwner === me.id && approvalCount);
  if (manage) bar.append(recordAction("open", uiText("报表管理"), () => openManagement("open")));
  await refreshApprovalNotice();
}
function showApprovalPanel() {
  $("managementPanel").hidden = true;
  $("managementPanel").replaceChildren();
  $("recordList").hidden = true;
}
async function openManagement(section) {
  team = true;
  view("records");
  $("recordList").hidden = true;
  $("workflowPanel").replaceChildren();
  $("managementPanel").hidden = false;
  setRecordAction(section);
  await showRecordActions();
  await management[section]();
}
let approvalRefresh = 0, approvalCount = 0, approvalOwner = null;
async function refreshApprovalNotice() {
  const serial = ++approvalRefresh;
  const panel = $("approvalNotice");
  if (!me || !teamPermission("can_approve_reports")) { approvalCount = 0; approvalOwner = null; panel.hidden = true; $("teamActionCount").hidden = true; return; }
  const owner = me.id;
  const result = await db.from("report_requests").select("id", { count: "exact", head: true }).eq("status", "pending").neq("user_id", me.id);
  check(result);
  if (serial !== approvalRefresh || me?.id !== owner || !teamPermission("can_approve_reports")) return;
  approvalOwner = owner; approvalCount = result.count || 0;
  panel.hidden = !result.count;
  $("approvalCount").textContent = result.count || "";
  $("teamActionCount").textContent = result.count || "";
  $("teamActionCount").hidden = !team || !result.count;
  const approval = $("recordActions").querySelector('[data-record-action="approval"]');
  if (team && approval) approval.textContent = uiText("报表审批（") + result.count + "）";
}
$("approvalNotice").onclick = safe(async () => {
  const form = $("workflowPanel").querySelector(".requestForm");
  if (form?.canLeave && !(await form.canLeave())) return;
  await openRecords(true);
  showApprovalPanel();
  await applications(true);
});
async function pending() {
  await refreshApprovalNotice();
  const list = check(
    await db
      .from("report_task_history")
      .select("*")
      .eq("user_id", me.id)
      .eq("task_status", "待处理")
      .order("work_date"),
  );
  const panel = $("pendingNotice");
  panel.replaceChildren();
  panel.hidden = !list.length;
  for (const task of list) {

    panel.append(
      action(
        (task.task_type === "revision" ? uiText("要求修改：") : uiText("要求补交：")) +
          fmtDate(task.work_date) +
          (task.reason ? " · " + task.reason : ""),
        async () => {
          await openRecords(false);
          await requestEditor(task.work_date);
        },
      ),
    );
  }
  const results = check(await db.from("report_requests")
    .select("id,work_date,request_type,status,cancellation_reason,return_reason")
    .eq("user_id", me.id).is("result_read_at", null).is("applicant_hidden_at", null)
    .or("status.in.(approved,returned),and(status.eq.cancelled,cancellation_reason.not.is.null)")
    .order("reviewed_at", { ascending: false }).limit(50));
  for (const result of results) {
    const reason = result.return_reason || uiText(result.cancellation_reason);
    const label = [fmtDate(result.work_date), result.request_type === "revision" ? uiText("修改") : uiText("补交"),
      requestStates[result.status], reason].filter(Boolean).join(" · ");
    panel.hidden = false;
    panel.append(action(label, async () => {
      await openRecords(false);
      await applications(false, "", result.id);
      check(await db.rpc("read_report_result", { request_id: result.id }));
      await pending();
    }));
  }
}
const management = createReportManagement({
  db,
  profile: () => me,
  teamPermission,
  check,
  action,
  node,
  reasonField,
  today,
  notify: msg,
  renderReport: (container, report, name) => {
    names[report.user_id] = name;
    const content = node("div");
    renderDays(content, expandReport(report), true);
    container.append(content);
  },
  async reauthenticate(password, challenge, confirmation) {
    const email = check(await db.auth.getUser()).user.email;
    const verifier = createClient(projectUrl, publishableKey, {
      global: requestOptions,
      auth: {
        storageKey: "acf-reset-verification",
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    check(await verifier.auth.signInWithPassword({ email, password }));
    try {
      check(
        await verifier.rpc("reset_report_system", {
          challenge_id: challenge,
          confirmation,
        }),
      );
    } finally {
      await verifier.auth.signOut({ scope: "local" });
    }
  },
  onChanged: async () => { if(team && teamPermission("can_view_team_reports")) await load(); await pending(); },
  onReset: () => location.reload(),
});
$("manageRecycle").onclick = safe(() => openManagement("recycle"));
$("manageReports").onclick = safe(() => openManagement("open"));
$("catalogCleanup").onclick=safe(async()=>{
  const select=$("cleanupEmployee");
  select.replaceChildren();
  for(let start=0;;start+=500){
    const page=check(await db.rpc("cleanup_employees").order("employee_id").range(start,start+499));
    for(const person of page) select.add(new Option(person.display_name,person.employee_id));
    if(page.length<500) break;
  }
  $("cleanupForm").hidden=false;
});
$("cleanupForm").onsubmit=safe(async()=>{
  const select=$("cleanupEmployee");
  const args={employee:select.value,day:$("cleanupDay").value,field:$("cleanupKind").value,label:$("cleanupValue").value.trim()};
  const p=check(await db.rpc("preview_catalog_cleanup",args));
  if(!(p.drafts+p.versions+p.requests+p.recycled)){msg(uiText("该范围没有匹配记录"));return;}
  const impact=select.selectedOptions[0].text+" · "+args.day+" · "+args.label+uiText("\n草稿 ")+p.drafts+uiText(" 条，有效报表 ")+p.live_items+uiText(" 项，历史及当前版本 ")+p.versions+uiText(" 份，申请 ")+p.requests+uiText(" 份，回收记录 ")+p.recycled+uiText(" 条。")+
    (p.empty_report?uiText(" 清理后当天有效报表为空。"):"")+uiText(" 匹配的项目将永久移除，将取消 ")+p.pending_cancellations+uiText(" 份待审批申请。旧项目无编号且字段不匹配时保留。账号、其他人员和其他日期保留。");
  if(!await askConfirm(impact)) return;
  const confirmation=await askInput(uiText("输入「确认清理」执行本次清理"));
  if(confirmation!==uiText("确认清理")) return;
  check(await db.rpc("execute_catalog_cleanup",{...args,fingerprint:p.fingerprint,confirmation:"确认清理"}));
  location.reload();
});
$("manageClear").onclick = safe(() => openManagement("open"));
$("manageReset").onclick = safe(() => management.reset());
async function refreshVisibleReports() {
  if (!me || document.hidden) return;
  const profile = check(await db.from("profiles").select("*").eq("id", me.id).maybeSingle());
  if (profile && systemOwner) profile.can_write = true;
  if (!profile || ["active", "is_admin", "is_leader", "can_write", "can_view_team_reports",
    "can_approve_reports", "can_manage_reports"].some(key => profile[key] !== me[key])) {
    location.reload();
    return;
  }
  const permissions = check(await db.rpc("my_report_capabilities"));
  if (permissions.slice().sort().join() !== reportCapabilities.slice().sort().join()) {
    location.reload(); return;
  }
  const current = check(await db.rpc("report_generation"));
  if (current !== generation) {
    $("workForm").reset();
    location.reload();
    return;
  }
  if (!$("entry").hidden) {
    settings = check(await db.from("system_settings").select("*").eq("id", 1).single());
    syncEntryDate();
    await refreshDaily();
  }
  if (!$("records").hidden && !$("recordList").hidden) await load();
  await pending();
}
window.addEventListener("pageshow", (event) => {
  if (event.persisted)
    refreshVisibleReports().catch((error) => msg(translateError(error.message)));
});
document.addEventListener("visibilitychange", () =>
  refreshVisibleReports().catch((error) => msg(translateError(error.message))),
);
setInterval(() => {
  if (me && !document.hidden && !$("app").hidden) refreshApprovalNotice().catch(error => msg(translateError(error.message)));
}, 30000);
let entryCalendarDay = null;
setInterval(() => {
  if (!me || !settings || document.hidden || $("entry").hidden) return;
  const day = today();
  if (entryCalendarDay === day) return;
  entryCalendarDay = day;
  refreshVisibleReports().catch((error) => msg(translateError(error.message)));
}, 30000);
db.auth.getSession().then(async result => {
  if (result.error) throw result.error;
  if (result.data.session) await init();
  if ($("app").hidden) $("login").hidden = false;
}).catch(error => { $("login").hidden = false; msg(translateError(error.message)); });

let hasTypedInput = false;
document.addEventListener("input", event => {
  if (me && event.target.closest("#workForm, .requestForm, #newEmployee") && event.target.matches("input, textarea, select")) hasTypedInput = true;
});
$("interfaceLanguage").onchange=safe(async()=>{
  const picker=$("interfaceLanguage");
  if (hasTypedInput && !await askConfirm(uiText("切换语言会刷新页面，未保存的输入将丢失。继续吗？"))) {
    picker.value=language;
    return;
  }
  try {
    if(me) check(await db.rpc("set_interface_language",{selected:picker.value}));
    else sessionStorage.setItem("acf.loginLanguage",picker.value);
    if (me) {
      const tab = $("preferences").hidden ? document.querySelector("nav button.current")?.id : "preferencesTab";
      if (tab) sessionStorage.setItem("acf.languageReturnTab",tab);
    }
    rememberLanguage(picker.value);
    location.reload();
  } catch(e){picker.value=language;throw e;}
});

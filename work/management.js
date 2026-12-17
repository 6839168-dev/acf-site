import { styleButton, confirmDialog, createEmpty } from "./ui.js";
import { uiText, language, errorText } from "./i18n.js";
export function createReportManagement({
  db,
  profile,
  teamPermission,
  check,
  action,
  node,
  reasonField,
  today,
  renderReport,
  renderPlan,
  planRangeLabel,
  reauthenticate,
  notify,
  onReset,
  onChanged,
}) {
  const panel = document.getElementById("managementPanel");
  const operations = {
    delete_item: uiText("删除明细"),
    delete_report: uiText("删除报表"),
    delete_batch: uiText("批量删除"),
    clear_scope: uiText("清空筛选范围"),
    restore: uiText("恢复"),
    purge: uiText("永久删除"),
    catalog_cleanup: uiText("清理关联测试资料"),
    clear_bin: uiText("清空回收站"),
    expire: uiText("到期清理"),
    reset: uiText("重置报表"),
    reset_system: uiText("重置系统"),
    grant_management: uiText("授予报表管理权限"),
    revoke_management: uiText("取消报表管理权限"),
    plan_delete_item: uiText("删除计划明细"),
    plan_delete: uiText("删除计划"),
    plan_delete_batch: uiText("批量删除计划"),
    plan_clear_scope: uiText("清空计划筛选范围"),
    plan_restore: uiText("恢复计划"),
    plan_purge: uiText("永久删除计划"),
    plan_clear_bin: uiText("清空计划回收站"),
    plan_expire: uiText("计划到期清理"),
  };
  const employees = new Map();
  let sequence = 0;
  function section(title) {
    ++sequence;
    const body = node("div");
    panel.replaceChildren(node("h3", title), body);
    return body;
  }
  function checkbox(label) {
    const input = node("input");
    input.type = "checkbox";
    input.setAttribute("aria-label", label);
    return input;
  }
  function input(type, label, value = "") {
    const field = node("input");
    field.type = type;
    field.value = value;
    field.setAttribute("aria-label", label);
    return field;
  }
  function select(label, choices) {
    const field = node("select");
    field.setAttribute("aria-label", label);
    for (const [value, text] of choices) field.add(new Option(text, value));
    return field;
  }
  async function pages(query) {
    const rows = [];
    for (let start = 0; ; start += 500) {
      const page = check(await query.range(start, start + 499));
      rows.push(...page);
      if (page.length < 500) return rows;
    }
  }
  function confirmation(
    title,
    description,
    { reason, fields = [], label = uiText("确认"), variant = "primary" } = {},
  ) {
    return confirmDialog(title,description,{reason,fields,variant,cancelLabel:uiText("取消"),confirmLabel:label});
  }

  function summary(rows) {
    const dates = rows.map((row) => row.work_date).sort();
    const items = rows.flatMap((row) => row.items);
    return (
      uiText("涉及 ") +
      new Set(rows.map((row) => row.user_id)).size +
      uiText(" 位员工，") +
      dates[0] +
      uiText(" 至 ") +
      dates.at(-1) +
      uiText("，共 ") +
      rows.length +
      uiText(" 份报表、") +
      items.length +
      uiText(" 项、") +
      Number(items.reduce((n, item) => n + Number(item.hours), 0).toFixed(2)) +
      uiText(" 小时。")
    );
  }
  async function deleteReports(
    rows,
    refresh,
    { index = null, scope = false } = {},
  ) {
    if (!rows.length) return;
    const reason = reasonField(uiText("删除原因"));
    const selected =
      index === null
        ? rows
        : rows.map((row) => ({ ...row, items: [row.items[index]] }));
    if (
      !(await confirmation(
        scope ? uiText("清空当前筛选范围") : uiText("移入回收站"),
        summary(selected) + uiText(" 可在30天内恢复。"),
        { reason, label: uiText("确认删除"), variant:"danger-confirm" },
      ))
    )
      return;
    check(
      await db.rpc("delete_work_reports", {
        targets: rows.map(({ user_id, work_date, revision }) => ({
          user_id,
          work_date,
          revision,
          item_index: index,
        })),
        reason: reason.value,
        scope_action: scope ? "scope" : "selection",
      }),
    );
    await onChanged();
    notify(uiText("已移入回收站"));
    await refresh();
  }
  function selectionControls(rows, render, commands) {
    const checks = new Map(),
      toolbar = node("div"),
      list = node("div");
    toolbar.className = "managementSelection";
    const selected = () => rows.filter((row) => checks.get(row)?.checked);
    const buttons = commands.map(([label, fn, variant]) => action(label, () => fn(selected()), variant));
    const all = checkbox(uiText("全选")), allLabel = node("label"), count = node("small");
    allLabel.append(all, node("span",uiText("全选")));
    function sync() {
      const n=selected().length;
      all.checked=rows.length>0 && n===rows.length;
      all.indeterminate=n>0 && n<rows.length;
      all.disabled=!rows.length;
      count.textContent=uiText("已选")+ " "+n+" / "+rows.length;
      buttons.forEach(button => button.disabled=!n);
    }
    all.onchange=()=>{ checks.forEach(field=>field.checked=all.checked); sync(); };
    toolbar.append(allLabel,count,...buttons);
    rows.forEach((row) => {
      const field = checkbox(uiText("选择 ") + (row.work_date || planRangeLabel(row.period_start, row.period_end)));
      field.onchange = sync;
      checks.set(row, field);
      const card = node("article");
      card.className = "managementCard";
      card.append(field);
      render(card, row);
      list.append(card);
    });
    sync();
    if (!rows.length) list.append(createEmpty(uiText("暂无记录")));
    return [toolbar, list];
  }
  function toolbar(current) {
    const nav = node("div");
    nav.className = "managementNav";
    function add(label, handler, key) {
      const button=action(uiText(label),handler,"navigation");
      button.setAttribute("aria-pressed",String(current===key));
      nav.append(button);
    }
    if (teamPermission("can_manage_reports")) add("正式报表",open,"reports");
    if (teamPermission("can_manage_reports")) add("计划管理",openPlans,"planReports");
    if (teamPermission("can_read_logs")) add("操作日志",logs,"logs");
    if (!profile().is_admin && teamPermission("can_purge_reports")) add("报表永久删除",purgePanel,"purge");
    if (!profile().is_admin && teamPermission("can_purge_reports")) add("计划永久删除",planPurgePanel,"planPurge");
    if (teamPermission("can_restore_reports")) add("报表回收站",recycle,"recycle");
    if (teamPermission("can_restore_reports")) add("计划回收站",planRecycle,"planRecycle");
    return nav;
  }
  async function readEmployees() {
    employees.clear();
    const people = await pages(
      db.from("profiles").select("id,display_name").order("id"),
    );
    for (const person of people)
      if (profile().is_admin || person.id !== profile().id)
        employees.set(person.id, person.display_name);
  }
  const name = (row) =>
    employees.get(row.user_id) || row.employee_name || uiText("员工");
  async function open() {
    const body = section(uiText("报表管理"));
    await readEmployees();
    if (!body.isConnected) return;
    const employee = select(uiText("员工"), [["", uiText("全部员工")], ...employees]);
    const mode = select(uiText("日期筛选"), [
      ["current", uiText("当前月份")],
      ["month", uiText("指定月份")],
      ["day", uiText("指定日期")],
      ["range", uiText("指定日期范围")],
      ["all", uiText("全部日期")],
    ]);
    const month = input("month", uiText("月份"), today().slice(0, 7)),
      start = input("date", uiText("起始日期"), today()),
      end = input("date", uiText("结束日期"), today());
    const filters = node("div"),
      results = node("div");
    filters.className = "managementFilters";
    filters.append(employee, mode, month, start, end);
    body.append(toolbar("reports"), filters, results);
    async function refresh() {
      const request = ++sequence;
      month.hidden = mode.value !== "month";
      start.hidden = !["range", "day"].includes(mode.value);
      end.hidden = mode.value !== "range";
      results.replaceChildren(createEmpty(uiText("加载中…")));
      let query = db
        .rpc("manageable_work_reports")
        .select("*")
        .order("work_date", { ascending: false })
        .order("user_id");
      if (!profile().is_admin) query = query.neq("user_id", profile().id);
      if (employee.value) query = query.eq("user_id", employee.value);
      if (["current", "month"].includes(mode.value)) {
        const value =
          mode.value === "month" ? month.value : today().slice(0, 7);
        if (!value) {
          results.textContent = uiText("请选择月份");
          return;
        }
        const [year, m] = value.split("-").map(Number);
        query = query
          .gte("work_date", value + "-01")
          .lte("work_date", value + "-" + new Date(year, m, 0).getDate());
      } else if (["day", "range"].includes(mode.value)) {
        const last = mode.value === "day" ? start.value : end.value;
        if (!start.value || !last || start.value > last) {
          results.textContent = uiText("请选择有效日期范围");
          return;
        }
        query = query.gte("work_date", start.value).lte("work_date", last);
      }
      const rows = await pages(query);
      if (request !== sequence || !body.isConnected) return;
      const clear = action(uiText("清空当前筛选范围"), () =>
        deleteReports(rows, refresh, { scope: true }), "danger",
      );
      clear.disabled = !rows.length;
      const [controls, list] = selectionControls(
        rows,
        (card, row) => {
          const hours = Number(
            row.items.reduce((n, item) => n + Number(item.hours), 0).toFixed(2),
          );
          card.append(
            node("strong", name(row) + " · " + row.work_date),
            node("small", row.items.length + uiText("项，") + hours + uiText("小时")),
          );
          const detail = node("div");
          detail.hidden = true;
          detail.className = "managementDetail";
          card.append(
            action(uiText("查看"), () => {
              detail.hidden = !detail.hidden;
              if (detail.hidden) return;
              detail.replaceChildren();
              renderReport(detail, row, name(row));
              detail
                .querySelectorAll(".recordItem")
                .forEach((item, index) =>
                  item.append(
                    action(uiText("删除此项"), () =>
                      deleteReports([row], refresh, { index }), "danger",
                    ),
                  ),
                );
            }),
            action(uiText("删除"), () => deleteReports([row], refresh), "danger"),
            detail,
          );
        },
        [[uiText("批量删除"), (selected) => deleteReports(selected, refresh), "danger"]],
      );
      const scope=node("div"); scope.className="managementScope"; scope.append(clear);
      results.replaceChildren(controls, list, scope);
    }
    for (const field of [employee, mode, month, start, end])
      field.onchange = () => refresh().catch((error) => notify(errorText(error.message) ?? uiText("操作失败，请稍后重试或联系管理员。")));
    await refresh();
  }
  async function restore(rows) {
    if (!(await confirmation(uiText("恢复所选记录"), summary(rows)))) return;
    check(
      await db.rpc("restore_work_reports", {
        targets: rows.map((row) => ({ id: row.id })),
      }),
    );
    await onChanged();
    notify(uiText("已恢复"));
    await recycle();
  }
  async function reconcile(row, container) {
    const current = check(
      await db
        .rpc("restore_current_report", {entry_id:row.id})
        .maybeSingle(),
    );
    container.replaceChildren(node("strong", uiText("当前有效报表")));
    if (current) renderReport(container, current, name(row));
    else container.append(createEmpty(uiText("该日期暂无有效报表")));
    container.append(
      createEmpty(uiText("请选择要追加的回收项目。已存在的相同项目不能重复追加。")),
    );
    const choices = [];
    row.items.forEach((item, index) => {
      const label = node("label");
      const field = checkbox(uiText("恢复第") + (index + 1) + uiText("项"));
      field.disabled =
        current?.items.some((existing) =>
          Object.keys(item).every((key) => item[key] === existing[key]),
        ) ?? false;
      label.append(
        field,
        node(
          "span",
          index + 1 + "、" + item.job + (field.disabled ? uiText("（已存在）") : ""),
        ),
      );
      container.append(label);
      choices.push(field);
    });
    container.append(
      action(uiText("确认追加所选项目"), async () => {
        const positions = choices.flatMap((field, i) =>
          field.checked ? [i] : [],
        );
        if (!positions.length) throw Error(uiText("请选择要恢复的项目"));
        check(
          await db.rpc("restore_work_reports", {
            targets: [
              {
                id: row.id,
                expected_revision: current?.revision ?? 0,
                positions,
              },
            ],
          }),
        );
        await onChanged();
        await recycle();
      }),
    );
  }
  async function purge(rows, all = false) {
    if (
      !rows.length ||
      !(await confirmation(
        all ? uiText("清空回收站") : uiText("永久删除"),
        uiText("将永久移除 ") + rows.length + uiText(" 条回收记录，此操作不可恢复。"), {variant:"danger-confirm"},
      ))
    )
      return;
    check(
      await db.rpc("purge_work_reports", {
        ids: rows.map((row) => row.id),
        clear_bin: all,
      }),
    );
    await onChanged();
    if (profile().is_admin) await recycle();
    else await purgePanel();
  }
  async function purgePanel() {
    const body = section(uiText("永久删除回收记录"));
    const rows = await pages(db.rpc("purgeable_recycle_entries").order("deleted_at", {ascending:false}).order("id"));
    if (!body.isConnected) return;
    const [controls,list] = selectionControls(rows,(card,row)=>{
      renderReport(card,row,row.employee_name);
    },[[uiText("永久删除所选"),purge,"danger"]]);
    body.append(toolbar("purge"),controls,list);
  }
  async function recycle() {
    const body = section(uiText("报表回收站"));
    await readEmployees();
    const rows = await pages(
      db
        .from("report_recycle_bin")
        .select("*")
        .order("deleted_at", { ascending: false })
        .order("id"),
    );
    if (!body.isConnected) return;
    const commands = [[uiText("恢复所选"), restore,"success"]];
    if (profile().is_admin) commands.push([uiText("永久删除所选"), purge,"danger"]);
    const [controls, list] = selectionControls(
      rows,
      (card, row) => {
        card.append(
          node("strong", name(row) + " · " + row.work_date),
          node(
            "small",
            (row.deleted_by_name === "已删除员工" || !row.deleted_by_name ? uiText("已删除员工") : row.deleted_by_name) +
              uiText(" 删除于 ") +
              new Date(row.deleted_at).toLocaleString(language),
          ),
        );
        if (row.deletion_reason)
          card.append(node("p", uiText("删除原因：") + row.deletion_reason));
        const detail = node("div");
        detail.className = "managementDetail";
        renderReport(detail, row, name(row));
        const conflict = node("div");
        card.append(
          detail,
          action(uiText("恢复"), () => restore([row]),"success"),
          action(uiText("核对冲突"), () => reconcile(row, conflict)),
          conflict,
        );
        if (profile().is_admin)
          card.append(action(uiText("永久删除"), () => purge([row]),"danger"));
      },
      commands,
    );
    body.append(toolbar("recycle"), controls, list);
    if (profile().is_admin && rows.length)
      body.append(action(uiText("清空回收站"), () => purge(rows, true),"danger"));
  }

  function planSummary(rows) {
    const starts = rows.map((row) => row.period_start).sort();
    const ends = rows.map((row) => row.period_end).sort();
    const items = rows.flatMap((row) => row.items);
    return (
      uiText("涉及 ") +
      new Set(rows.map((row) => row.user_id)).size +
      uiText(" 位员工，") +
      starts[0] +
      uiText(" 至 ") +
      ends.at(-1) +
      uiText("，共 ") +
      rows.length +
      uiText(" 份计划、") +
      items.length +
      uiText(" 项。")
    );
  }
  async function deletePlans(rows, refresh, { index = null, scope = false } = {}) {
    if (!rows.length) return;
    const reason = reasonField(uiText("删除原因"));
    const selected =
      index === null
        ? rows
        : rows.map((row) => ({ ...row, items: [row.items[index]] }));
    if (
      !(await confirmation(
        scope ? uiText("清空当前筛选范围") : uiText("移入回收站"),
        planSummary(selected) + uiText(" 可在30天内恢复。"),
        { reason, label: uiText("确认删除"), variant:"danger-confirm" },
      ))
    )
      return;
    check(
      await db.rpc("delete_plan_reports", {
        targets: rows.map(({ user_id, period_start, period_end, revision }) => ({
          user_id,
          period_start,
          period_end,
          revision,
          item_index: index,
        })),
        reason: reason.value,
        scope_action: scope ? "scope" : "selection",
      }),
    );
    await onChanged();
    notify(uiText("已移入回收站"));
    await refresh();
  }
  async function openPlans() {
    const body = section(uiText("计划管理"));
    await readEmployees();
    if (!body.isConnected) return;
    const employee = select(uiText("员工"), [["", uiText("全部员工")], ...employees]);
    const mode = select(uiText("日期筛选"), [
      ["current", uiText("当前月份")],
      ["month", uiText("指定月份")],
      ["day", uiText("指定日期")],
      ["range", uiText("指定日期范围")],
      ["all", uiText("全部日期")],
    ]);
    const month = input("month", uiText("月份"), today().slice(0, 7)),
      start = input("date", uiText("起始日期"), today()),
      end = input("date", uiText("结束日期"), today());
    const filters = node("div"),
      results = node("div");
    filters.className = "managementFilters";
    filters.append(employee, mode, month, start, end);
    body.append(toolbar("planReports"), filters, results);
    async function refresh() {
      const request = ++sequence;
      month.hidden = mode.value !== "month";
      start.hidden = !["range", "day"].includes(mode.value);
      end.hidden = mode.value !== "range";
      results.replaceChildren(createEmpty(uiText("加载中…")));
      let query = db
        .rpc("manageable_plan_versions")
        .select("*")
        .order("period_start", { ascending: false })
        .order("period_end", { ascending: false })
        .order("user_id");
      if (!profile().is_admin) query = query.neq("user_id", profile().id);
      if (employee.value) query = query.eq("user_id", employee.value);
      // Periods intersect the filter range and are never split.
      let from = null, to = null;
      if (["current", "month"].includes(mode.value)) {
        const value = mode.value === "month" ? month.value : today().slice(0, 7);
        if (!value) {
          results.textContent = uiText("请选择月份");
          return;
        }
        const [year, m] = value.split("-").map(Number);
        from = value + "-01";
        to = value + "-" + new Date(year, m, 0).getDate();
      } else if (["day", "range"].includes(mode.value)) {
        from = start.value;
        to = mode.value === "day" ? start.value : end.value;
        if (!from || !to || from > to) {
          results.textContent = uiText("请选择有效日期范围");
          return;
        }
      }
      if (from) query = query.lte("period_start", to).gte("period_end", from);
      const rows = await pages(query);
      if (request !== sequence || !body.isConnected) return;
      const clear = action(uiText("清空当前筛选范围"), () =>
        deletePlans(rows, refresh, { scope: true }), "danger",
      );
      clear.disabled = !rows.length;
      const [controls, list] = selectionControls(
        rows,
        (card, row) => {
          card.append(
            node("strong", name(row) + " · " + planRangeLabel(row.period_start, row.period_end)),
            node("small", row.items.length + uiText("项")),
          );
          const detail = node("div");
          detail.hidden = true;
          detail.className = "managementDetail";
          card.append(
            action(uiText("查看"), () => {
              detail.hidden = !detail.hidden;
              if (detail.hidden) return;
              detail.replaceChildren();
              renderPlan(detail, row);
              detail
                .querySelectorAll(".recordItem")
                .forEach((item, index) =>
                  item.append(
                    action(uiText("删除此项"), () =>
                      deletePlans([row], refresh, { index }), "danger",
                    ),
                  ),
                );
            }),
            action(uiText("删除"), () => deletePlans([row], refresh), "danger"),
            detail,
          );
        },
        [[uiText("批量删除"), (selected) => deletePlans(selected, refresh), "danger"]],
      );
      const scope = node("div"); scope.className = "managementScope"; scope.append(clear);
      results.replaceChildren(controls, list, scope);
    }
    for (const field of [employee, mode, month, start, end])
      field.onchange = () => refresh().catch((error) => notify(errorText(error.message) ?? uiText("操作失败，请稍后重试或联系管理员。")));
    await refresh();
  }
  async function restorePlans(rows) {
    if (!(await confirmation(uiText("恢复所选记录"), planSummary(rows)))) return;
    check(
      await db.rpc("restore_plan_reports", {
        targets: rows.map((row) => ({ id: row.id })),
      }),
    );
    await onChanged();
    notify(uiText("已恢复"));
    await planRecycle();
  }
  async function reconcilePlan(row, container) {
    const current = check(
      await db.rpc("restore_current_plan", {entry_id: row.id}).maybeSingle(),
    );
    container.replaceChildren(node("strong", uiText("当前有效计划")));
    if (current) renderPlan(container, current);
    else container.append(createEmpty(uiText("该周期暂无有效计划")));
    container.append(
      createEmpty(uiText("请选择要追加的回收项目。已存在的相同项目不能重复追加。")),
    );
    const choices = [];
    row.items.forEach((item, index) => {
      const label = node("label");
      const field = checkbox(uiText("恢复第") + (index + 1) + uiText("项"));
      field.disabled =
        current?.items.some((existing) => existing.content === item.content) ?? false;
      label.append(
        field,
        node(
          "span",
          index + 1 + "、" + item.content + (field.disabled ? uiText("（已存在）") : ""),
        ),
      );
      container.append(label);
      choices.push(field);
    });
    container.append(
      action(uiText("确认追加所选项目"), async () => {
        const positions = choices.flatMap((field, i) =>
          field.checked ? [i] : [],
        );
        if (!positions.length) throw Error(uiText("请选择要恢复的项目"));
        check(
          await db.rpc("restore_plan_reports", {
            targets: [
              {
                id: row.id,
                expected_revision: current?.revision ?? 0,
                positions,
              },
            ],
          }),
        );
        await onChanged();
        await planRecycle();
      }),
    );
  }
  async function purgePlans(rows, all = false) {
    if (
      !rows.length ||
      !(await confirmation(
        all ? uiText("清空回收站") : uiText("永久删除"),
        uiText("将永久移除 ") + rows.length + uiText(" 条回收记录，此操作不可恢复。"), {variant:"danger-confirm"},
      ))
    )
      return;
    check(
      await db.rpc("purge_plan_reports", {
        ids: rows.map((row) => row.id),
        clear_bin: all,
      }),
    );
    await onChanged();
    if (profile().is_admin) await planRecycle();
    else await planPurgePanel();
  }
  async function planPurgePanel() {
    const body = section(uiText("永久删除计划回收记录"));
    const rows = await pages(db.rpc("purgeable_plan_recycle_entries").order("deleted_at", {ascending:false}).order("id"));
    if (!body.isConnected) return;
    const [controls, list] = selectionControls(rows, (card, row) => {
      card.append(node("strong", row.employee_name + " · " + planRangeLabel(row.period_start, row.period_end)));
      renderPlan(card, row);
    }, [[uiText("永久删除所选"), purgePlans, "danger"]]);
    body.append(toolbar("planPurge"), controls, list);
  }
  async function planRecycle() {
    const body = section(uiText("计划回收站"));
    await readEmployees();
    const rows = await pages(
      db
        .from("plan_recycle_bin")
        .select("*")
        .order("deleted_at", { ascending: false })
        .order("id"),
    );
    if (!body.isConnected) return;
    const commands = [[uiText("恢复所选"), restorePlans, "success"]];
    if (profile().is_admin) commands.push([uiText("永久删除所选"), purgePlans, "danger"]);
    const [controls, list] = selectionControls(
      rows,
      (card, row) => {
        card.append(
          node("strong", name(row) + " · " + planRangeLabel(row.period_start, row.period_end)),
          node(
            "small",
            (row.deleted_by_name === "已删除员工" || !row.deleted_by_name ? uiText("已删除员工") : row.deleted_by_name) +
              uiText(" 删除于 ") +
              new Date(row.deleted_at).toLocaleString(language),
          ),
        );
        if (row.deletion_reason)
          card.append(node("p", uiText("删除原因：") + row.deletion_reason));
        const detail = node("div");
        detail.className = "managementDetail";
        renderPlan(detail, row);
        const conflict = node("div");
        card.append(
          detail,
          action(uiText("恢复"), () => restorePlans([row]), "success"),
          action(uiText("核对冲突"), () => reconcilePlan(row, conflict)),
          conflict,
        );
        if (profile().is_admin)
          card.append(action(uiText("永久删除"), () => purgePlans([row]), "danger"));
      },
      commands,
    );
    body.append(toolbar("planRecycle"), controls, list);
    if (profile().is_admin && rows.length)
      body.append(action(uiText("清空回收站"), () => purgePlans(rows, true), "danger"));
  }
  async function logs() {
    const body = section(uiText("报表管理操作日志"));
    body.append(toolbar("logs"));
    const rows = await pages(
      db
        .from("report_management_logs")
        .select("*")
        .order("id", { ascending: false }),
    );
    if (!body.isConnected) return;
    if (!rows.length) body.append(createEmpty(uiText("暂无操作记录")));
    for (const row of rows) {
      const entry = node("article");
      entry.append(
        node("strong", operations[row.operation] || row.operation || "—"),
        node(
          "p",
          [row.actor_name === "已删除员工" ? uiText("已删除员工") : row.actor_name || (row.actor_id ? uiText("已删除员工") : null), row.occurred_at && Number.isFinite(Date.parse(row.occurred_at)) ? new Date(row.occurred_at).toLocaleString(language) : null].filter(Boolean).join(" · ") + uiText(" · 成功"),
        ),
      );
      if (row.employee_name)
        entry.append(
          node(
            "p",
            [row.employee_name, row.work_date].filter(Boolean).join(" · "),
          ),
        );
      if (row.report_count)
        entry.append(
          node(
            "small",
            row.operation?.startsWith("plan_")
              ? row.report_count + uiText("份计划，") + (row.item_count ?? "—") + uiText("项")
              : row.report_count +
                uiText("份，") +
                (row.item_count ?? "—") +
                uiText("项，") +
                (row.total_hours != null && Number.isFinite(Number(row.total_hours)) ? Number(row.total_hours) : "—") +
                uiText("小时"),
          ),
        );
      if (row.reason) entry.append(node("p", row.reason));
      body.append(entry);
    }
  }
  async function reset() {
    const ticket = check(await db.rpc("preview_report_reset")),
      counts = ticket.counts;
    const password = input("password", uiText("管理员密码")),
      phrase = input("text", uiText("确认重置"));
    password.placeholder = uiText("管理员密码");
    password.autocomplete = "current-password";
    phrase.placeholder = uiText("输入“确认重置”");
    const text =
      uiText("将清除 ") +
      counts.reports +
      uiText(" 份正式报表、") +
      counts.items +
      uiText(" 项工作、") +
      counts.drafts +
      uiText(" 条草稿、") +
      counts.requests +
      uiText(" 条申请、") +
      counts.tasks +
      uiText(" 项任务、") +
      counts.versions +
      uiText(" 个版本及 ") +
      counts.recycled +
      uiText(" 条回收记录。重置不可恢复。账号、设置及管理日志保留。");
    if (
      !(await confirmation(uiText("重置报表系统"), text, {
        fields: [password, phrase],
        label: uiText("验证身份并重置"), variant:"danger-confirm",
      }))
    )
      return;
    if (phrase.value !== uiText("确认重置") || !password.value)
      throw Error(uiText("请输入管理员密码及“确认重置”"));
    await reauthenticate(password.value, ticket.challenge, "确认重置");
    password.value = "";
    onReset();
  }
  return { open, recycle, reset, logs, purgePanel, openPlans, planRecycle, planPurgePanel };
}

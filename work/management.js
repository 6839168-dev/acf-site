import { node, bindAction, createInput, createSelect, createReasonField, createCard, styleButton, confirmDialog, createEmpty, createLoading, showLoading, clearLoading, createSegmentedNav, createCheckboxList } from "./ui.js";
import { uiText, language, errorText } from "./i18n.js";
import { monthRange, usDate, usDateTime } from "./dates.js";
export function createReportManagement({
  db,
  profile,
  teamPermission,
  check,
  safe,
  today,
  factoryTimeZone,
  renderReport,
  renderPlan,
  planRangeLabel,
  reauthenticate,
  loadEmployeeNames,
  notify,
  onReset,
  onChanged,
}) {
  const action = bindAction(safe), reasonField = createReasonField;
  // Recycle-bin and log timestamps read in factory time, like every other
  // page, never the device time zone.
  const dateTime = (value) => usDateTime(value, factoryTimeZone?.() || "America/New_York");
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
    employee_create: uiText("创建员工"),
    employee_enable: uiText("启用员工"),
    employee_disable: uiText("停用员工"),
    rename_account: uiText("修改登录账号"),
    reset_password: uiText("重置员工密码"),
    config_update: uiText("修改系统配置"),
  };
  const employees = new Map();
  let sequence = 0;
  function section(title) {
    ++sequence;
    const body = node("div");
    showLoading(body,uiText("加载中…"));
    panel.replaceChildren(body);
    return body;
  }
  // Content replaces the loading placeholder instead of appending after it,
  // so 加载中… never stays on a finished management page.
  function fill(body, ...nodes) { body.replaceChildren(...nodes); }
  // Any failure clears a stuck loading placeholder before surfacing.
  function guard(fn) {
    return async (...args) => {
      try { return await fn(...args); }
      catch (error) { clearLoading(panel, uiText("加载失败，请重试")); throw error; }
    };
  }
  const input = (type, label, value = "") => createInput(type, label, {value, ariaOnly:true});
  const select = (label, choices) => createSelect(label, choices, {ariaOnly:true});
  // Management lists page at 100 rows with a load-more button; the full
  // result is only fetched when a scope-wide action is clicked, so opening
  // a page never pulls the whole table. Query factories rebuild the
  // builder per fetch with the filter values captured at refresh time.
  const PAGE_SIZE = 100;
  async function pages(makeQuery) {
    const rows = [];
    for (let start = 0; ; start += 500) {
      const page = check(await makeQuery().range(start, start + 499));
      rows.push(...page);
      if (page.length < 500) return rows;
    }
  }
  const fetchPage = async (makeQuery, offset) =>
    check(await makeQuery().range(offset, offset + PAGE_SIZE - 1));
  function moreButton(makeQuery, firstPage, appendRows, isCurrent = () => true) {
    let offset = firstPage.length;
    const button = action(uiText("加载更多"), async () => {
      const page = await fetchPage(makeQuery, offset);
      if (!isCurrent()) return;
      offset += page.length;
      appendRows(page);
      button.hidden = page.length < PAGE_SIZE;
    });
    button.hidden = firstPage.length < PAGE_SIZE;
    return button;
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
      usDate(dates[0]) +
      uiText(" 至 ") +
      usDate(dates.at(-1)) +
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
  // Select-all covers loaded rows only, and says so: batch commands act
  // on the checked loaded rows, never on pages not yet fetched. Scope
  // actions (clear filter range / empty bin) fetch the full set at click
  // time instead. Appended pages are deduplicated by row identity.
  function selectionControls(rows, render, commands,
      keyOf = (row) => row.id ?? [row.user_id, row.work_date || row.period_start,
        row.period_end || "", row.revision].join("|")) {
    const selection = createCheckboxList(rows, {
      variant: "cards", safe,
      selectAll: {mode: "checkbox", label: uiText("全选已加载"), commands},
      count: (n, total) => uiText("已选") + " " + n + " / " + total,
      renderItem: (card, row, field) => {
        field.setAttribute("aria-label",
          uiText("选择 ") + (row.work_date ? usDate(row.work_date) : planRangeLabel(row.period_start, row.period_end)));
        render(card, row);
      },
      emptyText: uiText("暂无记录"),
    });
    return {controls: selection.toolbar, list: selection.list,
      appendRows: (more) => selection.append(more, keyOf)};
  }
  function toolbar(current) {
    const items=[];
    const add=(label,handler,key)=>items.push({key,title:uiText(label),
      button:action(uiText(label),handler,"navigation")});
    if (teamPermission("can_manage_reports")) add("正式报表",guard(open),"reports");
    if (teamPermission("can_manage_reports")) add("计划管理",guard(openPlans),"planReports");
    if (teamPermission("can_read_logs")) add("操作日志",guard(logs),"logs");
    if (!profile().is_admin && teamPermission("can_purge_reports")) add("报表永久删除",guard(purgePanel),"purge");
    if (!profile().is_admin && teamPermission("can_purge_reports")) add("计划永久删除",guard(planPurgePanel),"planPurge");
    if (teamPermission("can_restore_reports")) add("报表回收站",guard(recycle),"recycle");
    if (teamPermission("can_restore_reports")) add("计划回收站",guard(planRecycle),"planRecycle");
    const nav=createSegmentedNav(items,{});
    nav.select(current);
    return nav.root;
  }
  // Employee names come from the app's coalesced loader (injected);
  // management never queries profiles itself. The scope rule is
  // unchanged: a non-administrator's own row stays out of the map.
  async function readEmployees() {
    employees.clear();
    for (const person of await loadEmployeeNames())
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
    fill(body, toolbar("reports"), filters, results);
    async function refresh() {
      const request = ++sequence;
      month.hidden = mode.value !== "month";
      start.hidden = !["range", "day"].includes(mode.value);
      end.hidden = mode.value !== "range";
      showLoading(results,uiText("加载中…"));
      const employeeValue = employee.value;
      let bounds = null;
      if (["current", "month"].includes(mode.value)) {
        const value =
          mode.value === "month" ? month.value : today().slice(0, 7);
        if (!value) {
          results.textContent = uiText("请选择月份");
          return;
        }
        bounds = monthRange(value);
      } else if (["day", "range"].includes(mode.value)) {
        const last = mode.value === "day" ? start.value : end.value;
        if (!start.value || !last || start.value > last) {
          results.textContent = uiText("请选择有效日期范围");
          return;
        }
        bounds = {start: start.value, end: last};
      }
      const makeQuery = () => {
        let query = db
          .rpc("manageable_work_reports")
          .select("*")
          .order("work_date", { ascending: false })
          .order("user_id");
        if (!profile().is_admin) query = query.neq("user_id", profile().id);
        if (employeeValue) query = query.eq("user_id", employeeValue);
        if (bounds) query = query.gte("work_date", bounds.start).lte("work_date", bounds.end);
        return query;
      };
      const rows = await fetchPage(makeQuery, 0);
      if (request !== sequence || !body.isConnected) return;
      // Scope clear fetches the whole filtered set when clicked, not the
      // pages loaded so far; the confirmation counts that full set.
      const clear = action(uiText("清空当前筛选范围"), async () => {
        const all = await pages(makeQuery);
        if (request !== sequence || !body.isConnected) return;
        await deleteReports(all, refresh, { scope: true });
      }, "danger");
      clear.disabled = !rows.length;
      const selection = selectionControls(
        rows,
        (card, row) => {
          const hours = Number(
            row.items.reduce((n, item) => n + Number(item.hours), 0).toFixed(2),
          );
          card.append(
            node("strong", name(row) + " · " + usDate(row.work_date)),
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
      const more = moreButton(makeQuery, rows, selection.appendRows,
        () => request === sequence && body.isConnected);
      const scope=node("div"); scope.className="managementScope"; scope.append(clear);
      results.replaceChildren(selection.controls, selection.list, more, scope);
    }
    for (const field of [employee, mode, month, start, end])
      field.onchange = () => refresh().catch((error) => { clearLoading(results, uiText("加载失败，请重试")); notify(errorText(error.message) ?? uiText("操作失败，请稍后重试或联系管理员。")); });
    await refresh();
  }
  const expiredWarning = (rows) => {
    const expired = rows.filter((row) => Date.parse(row.deleted_at) <= Date.now() - 30 * 86400000).length;
    return expired ? "\n" + uiText("其中 ") + expired + uiText(" 条已超过30天保留期，恢复后可能被下一次定时清理永久删除。") : "";
  };
  async function restore(rows) {
    if (!(await confirmation(uiText("恢复所选记录"), summary(rows) + expiredWarning(rows), {label:uiText("恢复所选")}))) return;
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
    const choiceList = createCheckboxList(row.items.map((item, index) => {
      const disabled = current?.items.some((existing) =>
        Object.keys(item).every((key) => item[key] === existing[key])) ?? false;
      return {ariaLabel: uiText("恢复第") + (index + 1) + uiText("项"), disabled,
        label: index + 1 + "、" + item.job + (disabled ? uiText("（已存在）") : "")};
    }), {variant: "stack"});
    container.append(choiceList.root);
    const choices = choiceList.checks;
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
    const makeQuery = () => db.rpc("purgeable_recycle_entries").order("deleted_at", {ascending:false}).order("id");
    const rows = await fetchPage(makeQuery, 0);
    if (!body.isConnected) return;
    const selection = selectionControls(rows,(card,row)=>{
      renderReport(card,row,row.employee_name);
    },[[uiText("永久删除所选"),purge,"danger"]]);
    const more = moreButton(makeQuery, rows, selection.appendRows, () => body.isConnected);
    fill(body, toolbar("purge"),selection.controls,selection.list,more);
  }
  async function recycle() {
    const body = section(uiText("报表回收站"));
    await readEmployees();
    const makeQuery = () => db
        .from("report_recycle_bin")
        .select("*")
        .order("deleted_at", { ascending: false })
        .order("id");
    const rows = await fetchPage(makeQuery, 0);
    if (!body.isConnected) return;
    const commands = [[uiText("恢复所选"), restore,"success"]];
    if (profile().is_admin) commands.push([uiText("永久删除所选"), purge,"danger"]);
    const selection = selectionControls(
      rows,
      (card, row) => {
        card.append(
          node("strong", name(row) + " · " + usDate(row.work_date)),
          node(
            "small",
            (row.deleted_by_name === "已删除员工" || !row.deleted_by_name ? uiText("已删除员工") : row.deleted_by_name) +
              uiText(" 删除于 ") +
              dateTime(row.deleted_at),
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
    const more = moreButton(makeQuery, rows, selection.appendRows, () => body.isConnected);
    fill(body, toolbar("recycle"), selection.controls, selection.list, more);
    if (profile().is_admin && rows.length)
      body.append(action(uiText("清空回收站"), async () => {
        const all = await pages(makeQuery);
        if (!body.isConnected) return;
        await purge(all, true);
      },"danger"));
  }

  function planSummary(rows) {
    const starts = rows.map((row) => row.period_start).sort();
    const ends = rows.map((row) => row.period_end).sort();
    const items = rows.flatMap((row) => row.items);
    return (
      uiText("涉及 ") +
      new Set(rows.map((row) => row.user_id)).size +
      uiText(" 位员工，") +
      usDate(starts[0]) +
      uiText(" 至 ") +
      usDate(ends.at(-1)) +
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
    fill(body, toolbar("planReports"), filters, results);
    async function refresh() {
      const request = ++sequence;
      month.hidden = mode.value !== "month";
      start.hidden = !["range", "day"].includes(mode.value);
      end.hidden = mode.value !== "range";
      showLoading(results,uiText("加载中…"));
      const employeeValue = employee.value;
      // Periods intersect the filter range and are never split.
      let from = null, to = null;
      if (["current", "month"].includes(mode.value)) {
        const value = mode.value === "month" ? month.value : today().slice(0, 7);
        if (!value) {
          results.textContent = uiText("请选择月份");
          return;
        }
        ({start: from, end: to} = monthRange(value));
      } else if (["day", "range"].includes(mode.value)) {
        from = start.value;
        to = mode.value === "day" ? start.value : end.value;
        if (!from || !to || from > to) {
          results.textContent = uiText("请选择有效日期范围");
          return;
        }
      }
      const makeQuery = () => {
        let query = db
          .rpc("manageable_plan_versions")
          .select("*")
          .order("period_start", { ascending: false })
          .order("period_end", { ascending: false })
          .order("user_id");
        if (!profile().is_admin) query = query.neq("user_id", profile().id);
        if (employeeValue) query = query.eq("user_id", employeeValue);
        if (from) query = query.lte("period_start", to).gte("period_end", from);
        return query;
      };
      const rows = await fetchPage(makeQuery, 0);
      if (request !== sequence || !body.isConnected) return;
      const clear = action(uiText("清空当前筛选范围"), async () => {
        const all = await pages(makeQuery);
        if (request !== sequence || !body.isConnected) return;
        await deletePlans(all, refresh, { scope: true });
      }, "danger");
      clear.disabled = !rows.length;
      const selection = selectionControls(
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
      const more = moreButton(makeQuery, rows, selection.appendRows,
        () => request === sequence && body.isConnected);
      const scope = node("div"); scope.className = "managementScope"; scope.append(clear);
      results.replaceChildren(selection.controls, selection.list, more, scope);
    }
    for (const field of [employee, mode, month, start, end])
      field.onchange = () => refresh().catch((error) => { clearLoading(results, uiText("加载失败，请重试")); notify(errorText(error.message) ?? uiText("操作失败，请稍后重试或联系管理员。")); });
    await refresh();
  }
  async function restorePlans(rows) {
    if (!(await confirmation(uiText("恢复所选记录"), planSummary(rows) + expiredWarning(rows), {label:uiText("恢复所选")}))) return;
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
    const choiceList = createCheckboxList(row.items.map((item, index) => {
      const disabled = current?.items.some((existing) => existing.content === item.content) ?? false;
      return {ariaLabel: uiText("恢复第") + (index + 1) + uiText("项"), disabled,
        label: index + 1 + "、" + item.content + (disabled ? uiText("（已存在）") : "")};
    }), {variant: "stack"});
    container.append(choiceList.root);
    const choices = choiceList.checks;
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
    const makeQuery = () => db.rpc("purgeable_plan_recycle_entries").order("deleted_at", {ascending:false}).order("id");
    const rows = await fetchPage(makeQuery, 0);
    if (!body.isConnected) return;
    const selection = selectionControls(rows, (card, row) => {
      card.append(node("strong", row.employee_name + " · " + planRangeLabel(row.period_start, row.period_end)));
      renderPlan(card, row);
    }, [[uiText("永久删除所选"), purgePlans, "danger"]]);
    const more = moreButton(makeQuery, rows, selection.appendRows, () => body.isConnected);
    fill(body, toolbar("planPurge"), selection.controls, selection.list, more);
  }
  async function planRecycle() {
    const body = section(uiText("计划回收站"));
    await readEmployees();
    const makeQuery = () => db
        .from("plan_recycle_bin")
        .select("*")
        .order("deleted_at", { ascending: false })
        .order("id");
    const rows = await fetchPage(makeQuery, 0);
    if (!body.isConnected) return;
    const commands = [[uiText("恢复所选"), restorePlans, "success"]];
    if (profile().is_admin) commands.push([uiText("永久删除所选"), purgePlans, "danger"]);
    const selection = selectionControls(
      rows,
      (card, row) => {
        card.append(
          node("strong", name(row) + " · " + planRangeLabel(row.period_start, row.period_end)),
          node(
            "small",
            (row.deleted_by_name === "已删除员工" || !row.deleted_by_name ? uiText("已删除员工") : row.deleted_by_name) +
              uiText(" 删除于 ") +
              dateTime(row.deleted_at),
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
    const more = moreButton(makeQuery, rows, selection.appendRows, () => body.isConnected);
    fill(body, toolbar("planRecycle"), selection.controls, selection.list, more);
    if (profile().is_admin && rows.length)
      body.append(action(uiText("清空回收站"), async () => {
        const all = await pages(makeQuery);
        if (!body.isConnected) return;
        await purgePlans(all, true);
      }, "danger"));
  }
  async function logs() {
    const body = section(uiText("报表管理操作日志"));
    const loading = createLoading(uiText("加载中…"));
    fill(body, toolbar("logs"), loading);
    const makeQuery = () => db
        .from("report_management_logs")
        .select("*")
        .order("id", { ascending: false });
    const rows = await fetchPage(makeQuery, 0);
    if (!body.isConnected) return;
    loading.remove();
    const list = node("div");
    const seen = new Set();
    const appendRows = (page) => {
      for (const row of page) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        list.append(logEntry(row));
      }
    };
    if (!rows.length) list.append(createEmpty(uiText("暂无操作记录")));
    appendRows(rows);
    const more = moreButton(makeQuery, rows, appendRows, () => body.isConnected);
    body.append(list, more);
  }
  function logEntry(row) {
    const entry = node("article");
    entry.append(
      node("strong", operations[row.operation] || row.operation || "—"),
      node(
        "p",
        [row.actor_name === "已删除员工" ? uiText("已删除员工") : row.actor_name || (row.actor_id ? uiText("已删除员工") : null), row.occurred_at && Number.isFinite(Date.parse(row.occurred_at)) ? dateTime(row.occurred_at) : null].filter(Boolean).join(" · ") + uiText(" · 成功"),
      ),
    );
    if (row.employee_name)
      entry.append(
        node(
          "p",
          [row.employee_name, row.work_date && usDate(row.work_date)].filter(Boolean).join(" · "),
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
    return entry;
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
  return { open:guard(open), recycle:guard(recycle), reset, logs:guard(logs), purgePanel:guard(purgePanel), openPlans:guard(openPlans), planRecycle:guard(planRecycle), planPurgePanel:guard(planPurgePanel) };
}

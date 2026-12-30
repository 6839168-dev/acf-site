import {createRecycleExclusive,createOffsetPageLoader,recycleDeletionText} from "./recycle.js";
import { node, bindAction, createInput, wrapDateInput, createPasswordField, createSelect, createReasonField, confirmDialog, createEmpty, createLoading, showLoading, clearLoading, createCheckboxList, createActionRow } from "./ui.js";
import { uiText, errorText } from "./i18n.js";
import { businessMonthRange, businessDateRange, BUSINESS_START_DATE, usDate, usDateTime } from "./dates.js";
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
  recycleContainer,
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
    report_approve: uiText("报表审批通过"),
    report_return: uiText("报表审批退回"),
    plan_approve: uiText("计划审批通过"),
    plan_return: uiText("计划审批退回"),
    report_remind: uiText("报表催办"),
    report_remind_cancel: uiText("取消报表催办"),
    plan_remind: uiText("计划催办"),
    plan_remind_cancel: uiText("取消计划催办"),
    arrangement_publish: uiText("发布工作安排"),
    notice_publish: uiText("发布通知公告"),
    arrangement_withdraw: uiText("撤销工作安排"),
    notice_withdraw: uiText("撤销通知公告"),
  };
  const employees = new Map();
  let sequence = 0;
  function section(title,target=panel) {
    ++sequence;
    const body = node("div");
    showLoading(body,uiText("加载中…"));
    target.replaceChildren(body);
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
    const loadPage=createOffsetPageLoader({offset:firstPage.length,current:isCurrent,read:offset=>fetchPage(makeQuery,offset)});
    const exclusive=createRecycleExclusive(isCurrent);
    const button = action(uiText("加载更多"), () => exclusive(async () => {
      const page=await loadPage();
      if(!page||!isCurrent())return;
      appendRows(page.rows);
      button.hidden = page.rows.length < PAGE_SIZE;
      row.hidden = button.hidden;
    }));
    const row = createActionRow(button);
    button.hidden = firstPage.length < PAGE_SIZE;
    row.hidden = button.hidden;
    return row;
  }
  function confirmation(
    title,
    description,
    { reason, fields = [], label = uiText("确认"), variant = "primary", validate } = {},
  ) {
    return confirmDialog(title,description,{reason,fields,variant,validate,cancelLabel:uiText("取消"),confirmLabel:label});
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
  // Reports and plans run the same management flow (list, delete,
  // recycle, restore/reconcile, purge); only the RPCs, date fields,
  // summary wording and card rendering differ, so one parameterized
  // factory builds both. Every user-visible string stays a uiText
  // literal in the config below, evaluated when the page opens.
  function createFlow(cfg) {
    function summary(rows) {
      const starts = rows.map((row) => cfg.dates(row)[0]).sort();
      const ends = rows.map((row) => cfg.dates(row)[1]).sort();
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
        cfg.summaryTail(items)
      );
    }
    async function deleteRows(rows, refresh, { index = null, scope = false } = {}) {
      if (!rows.length) return;
      const reason = reasonField(uiText("删除原因"));
      const selected =
        index === null
          ? rows
          : rows.map((row) => ({ ...row, items: [row.items[index]] }));
      if (
        !(await confirmation(
          scope ? uiText("清空当前筛选范围") : uiText("移入回收站"),
          summary(selected) + uiText("已移入回收站"),
          { reason, label: uiText("确认删除"), variant:"danger-confirm" },
        ))
      )
        return;
      check(
        await db.rpc(cfg.deleteRpc, {
          targets: rows.map((row) => cfg.deleteTarget(row, index)),
          reason: reason.value,
          scope_action: scope ? "scope" : "selection",
        }),
      );
      await onChanged();
      notify(uiText("已移入回收站"));
      await refresh();
    }
    async function open() {
      const body = section(cfg.openTitle());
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
      filters.append(employee, mode, wrapDateInput(month), wrapDateInput(start), wrapDateInput(end));
      fill(body, filters, results);
      async function refresh() {
        const request = ++sequence;
        month.hidden = mode.value !== "month";
        start.hidden = !["range", "day"].includes(mode.value);
        end.hidden = mode.value !== "range";
        showLoading(results,uiText("加载中…"),{preserveExisting:true});
        const employeeValue = employee.value;
        let bounds = null;
        if (["current", "month"].includes(mode.value)) {
          const value =
            mode.value === "month" ? month.value : today().slice(0, 7);
          if (!value) {
            results.textContent = uiText("请选择月份");
            return;
          }
          try { bounds = businessMonthRange(value); }
          catch { results.textContent = uiText("请选择有效日期范围"); return; }
        } else if (["day", "range"].includes(mode.value)) {
          const last = mode.value === "day" ? start.value : end.value;
          if (!start.value || !last || start.value > last) {
            results.textContent = uiText("请选择有效日期范围");
            return;
          }
          try { bounds = businessDateRange(start.value,last); }
          catch { results.textContent = uiText("请选择有效日期范围"); return; }
        }
        // "All dates" also respects the permanent system business epoch.
        if(mode.value==="all")bounds={start:BUSINESS_START_DATE,end:"9999-12-31"};
        const makeQuery = () => cfg.listQuery(employeeValue, bounds);
        const rows = await fetchPage(makeQuery, 0);
        if (request !== sequence || !body.isConnected) return;
        // Scope clear fetches the whole filtered set when clicked, not the
        // pages loaded so far; the confirmation counts that full set.
        const clear = action(uiText("清空当前筛选范围"), async () => {
          const all = await pages(makeQuery);
          if (request !== sequence || !body.isConnected) return;
          await deleteRows(all, refresh, { scope: true });
        }, "danger");
        clear.disabled = !rows.length;
        const selection = selectionControls(
          rows,
          (card, row) => {
            card.append(
              node("strong", cfg.cardHead(row)),
              node("small", cfg.cardSub(row)),
            );
            const detail = node("div");
            detail.hidden = true;
            detail.className = "managementDetail";
            card.append(createActionRow(
              action(uiText("查看"), () => {
                detail.hidden = !detail.hidden;
                if (detail.hidden) return;
                detail.replaceChildren();
                cfg.renderDetail(detail, row);
                detail
                  .querySelectorAll(".recordItem")
                  .forEach((item, index) =>
                    item.append(
                      action(uiText("删除此项"), () =>
                        deleteRows([row], refresh, { index }), "danger",
                      ),
                    ),
                  );
              }),
              action(uiText("删除"), () => deleteRows([row], refresh), "danger")), detail);
          },
          [[uiText("批量删除"), (selected) => deleteRows(selected, refresh), "danger"]],
        );
        const more = moreButton(makeQuery, rows, selection.appendRows,
          () => request === sequence && body.isConnected);
        const scope = node("div"); scope.className = "managementScope"; scope.append(createActionRow(clear));
        results.replaceChildren(selection.controls, selection.list, more, scope);
      }
      for (const field of [employee, mode, month, start, end])
        field.onchange = () => refresh().catch((error) => { clearLoading(results, uiText("加载失败，请重试")); notify(errorText(error.message) ?? uiText("操作失败，请稍后重试或联系管理员。")); });
      await refresh();
    }
    async function restore(rows,current) {
      if(!current())return;
      if (!(await confirmation(uiText("恢复所选记录"), summary(rows), {label:uiText("恢复所选")}))) return;
      if(!current())return;
      check(
        await db.rpc(cfg.restoreRpc, {
          targets: rows.map((row) => ({ id: row.id })),
        }),
      );
      await refreshRecycleView(current,uiText("已恢复"));
    }
    async function refreshRecycleView(current,message){
      if(!current())return;
      await onChanged();
      if(!current())return;
      if(message)notify(message);
      await recycle();
    }
    function recycleViewGuard(body){
      const owner=profile()?.id;
      return ()=>Boolean(owner&&profile()?.id===owner&&profile()?.is_admin&&body.isConnected);
    }
    async function reconcile(row, container, currentView, exclusive) {
      if(!currentView())return;
      const current = check(
        await db.rpc(cfg.currentRpc, {entry_id: row.id}).maybeSingle(),
      );
      if(!currentView()||!container.isConnected)return;
      container.replaceChildren(node("strong", cfg.currentTitle()));
      if (current) cfg.renderCurrent(container, current, row);
      else container.append(createEmpty(cfg.currentEmpty()));
      container.append(
        createEmpty(uiText("请选择要追加的回收项目。已存在的相同项目不能重复追加。")),
      );
      const choiceList = createCheckboxList(row.items.map((item, index) => {
        const disabled = current?.items.some((existing) => cfg.sameItem(item, existing)) ?? false;
        return {ariaLabel: uiText("恢复第") + (index + 1) + uiText("项"), disabled,
          label: index + 1 + "、" + cfg.itemLabel(item) + (disabled ? uiText("（已存在）") : "")};
      }), {variant: "stack"});
      container.append(choiceList.root);
      const choices = choiceList.checks;
      container.append(createActionRow(
        action(uiText("确认追加所选项目"), () => exclusive(async () => {
          if(!container.isConnected)return;
          const positions = choices.flatMap((field, i) =>
            field.checked ? [i] : [],
          );
          if (!positions.length) throw Error(uiText("请选择要恢复的项目"));
          check(
            await db.rpc(cfg.restoreRpc, {
              targets: [
                {
                  id: row.id,
                  expected_revision: current?.revision ?? 0,
                  positions,
                },
              ],
            }),
          );
          await refreshRecycleView(currentView);
        }))));
    }
    async function purge(rows, all, current) {
      if (!current()) return;
      if (
        !rows.length ||
        !(await confirmation(
          all ? uiText("清空回收站") : uiText("永久删除"),
          uiText("将永久移除 ") + rows.length + uiText(" 条回收记录，此操作不可恢复。"), {variant:"danger-confirm"},
        ))
      )
        return;
      if(!current())return;
      check(
        await db.rpc(cfg.purgeRpc, {
          ids: rows.map((row) => row.id),
          clear_bin: all,
        }),
      );
      await refreshRecycleView(current);
    }
    async function purgePanel() {
      if (!profile().is_admin) return;
      const body = section(cfg.purgeTitle());
      const current=recycleViewGuard(body),exclusive=createRecycleExclusive(current);
      const makeQuery = cfg.purgeQuery;
      const rows = await fetchPage(makeQuery, 0);
      if (!body.isConnected) return;
      const selection = selectionControls(rows, (card, row) => {
        cfg.renderPurgeCard(card, row);
      }, [[uiText("永久删除所选"), rows=>exclusive(()=>purge(rows,false,current)), "danger"]]);
      const more = moreButton(makeQuery, rows, selection.appendRows, () => body.isConnected);
      fill(body, selection.controls, selection.list, more);
    }
    async function recycle() {
      if (!profile().is_admin) return;
      const target=recycleContainer?recycleContainer(cfg.recycleKey):panel;
      if(!target)return;
      const body = section(cfg.recycleTitle(),target);
      const current=recycleViewGuard(body),exclusive=createRecycleExclusive(current);
      const restoreRows=rows=>exclusive(()=>restore(rows,current));
      const purgeRows=rows=>exclusive(()=>purge(rows,false,current));
      await readEmployees();
      if(!current())return;
      const makeQuery = cfg.recycleQuery;
      const rows = await fetchPage(makeQuery, 0);
      if (!body.isConnected) return;
      const commands = [[uiText("恢复所选"), restoreRows, "success"],[uiText("永久删除所选"), purgeRows, "danger"]];
      const selection = selectionControls(
        rows,
        (card, row) => {
          card.append(
            node("strong", cfg.cardHead(row)),
            node(
              "small",
              recycleDeletionText(row,dateTime),
            ),
          );
          if (row.deletion_reason)
            card.append(node("p", uiText("删除原因：") + row.deletion_reason));
          const detail = node("div");
          detail.className = "managementDetail";
          cfg.renderDetail(detail, row);
          const conflict = node("div");
          card.append(detail,createActionRow(
            action(uiText("恢复"), () => restoreRows([row]), "success"),
            action(uiText("核对冲突"), () => exclusive(()=>reconcile(row,conflict,current,exclusive))),
            action(uiText("永久删除"), () => purgeRows([row]), "danger")),conflict);
        },
        commands,
      );
      const more = moreButton(makeQuery, rows, selection.appendRows, () => body.isConnected);
      fill(body, selection.controls, selection.list, more);
      if (profile().is_admin && rows.length)
        body.append(createActionRow(action(uiText("清空回收站"), () => exclusive(async () => {
          const all = await pages(makeQuery);
          if (!current()) return;
          await purge(all,true,current);
        }), "danger")));
    }
    return { open, recycle, purgePanel };
  }
  const reportFlow = createFlow({
    openTitle: () => uiText("报表管理"),
    recycleKey:"reports",
    recycleTitle: () => uiText("报表回收站"),
    purgeTitle: () => uiText("永久删除回收记录"),
    dates: (row) => [row.work_date, row.work_date],
    summaryTail: (items) => uiText(" 份报表、") + items.length + uiText(" 项、") +
      Number(items.reduce((n, item) => n + Number(item.hours), 0).toFixed(2)) + uiText(" 小时。"),
    deleteRpc: "delete_work_reports",
    deleteTarget: ({ user_id, work_date, revision }, index) => ({
      user_id, work_date, revision, item_index: index,
    }),
    listQuery: (employeeValue, bounds) => {
      let query = db
        .rpc("manageable_work_reports")
        .select("*")
        .order("work_date", { ascending: false })
        .order("user_id");
      if (!profile().is_admin) query = query.neq("user_id", profile().id);
      if (employeeValue) query = query.eq("user_id", employeeValue);
      if (bounds) query = query.gte("work_date", bounds.start).lte("work_date", bounds.end);
      return query;
    },
    cardHead: (row) => name(row) + " · " + usDate(row.work_date),
    cardSub: (row) => row.items.length + uiText("项，") +
      Number(row.items.reduce((n, item) => n + Number(item.hours), 0).toFixed(2)) + uiText("小时"),
    renderDetail: (container, row) => renderReport(container, row, name(row)),
    restoreRpc: "restore_work_reports",
    currentRpc: "restore_current_report",
    currentTitle: () => uiText("当前有效报表"),
    currentEmpty: () => uiText("该日期暂无有效报表"),
    renderCurrent: (container, current, row) => renderReport(container, current, name(row)),
    sameItem: (item, existing) =>
      Object.keys(item).every((key) => item[key] === existing[key]),
    itemLabel: (item) => item.job,
    purgeRpc: "purge_work_reports",
    purgeQuery: () => db.rpc("purgeable_recycle_entries").order("deleted_at", {ascending:false}).order("id"),
    renderPurgeCard: (card, row) => renderReport(card, row, row.employee_name),
    recycleQuery: () => db
      .from("report_recycle_bin")
      .select("*")
      .order("deleted_at", { ascending: false })
      .order("id"),
  });
  const planFlow = createFlow({
    openTitle: () => uiText("计划管理"),
    recycleKey:"plans",
    recycleTitle: () => uiText("计划回收站"),
    purgeTitle: () => uiText("永久删除计划回收记录"),
    dates: (row) => [row.period_start, row.period_end],
    summaryTail: (items) => uiText(" 份计划、") + items.length + uiText(" 项。"),
    deleteRpc: "delete_plan_reports",
    deleteTarget: ({ user_id, period_start, period_end, revision }, index) => ({
      user_id, period_start, period_end, revision, item_index: index,
    }),
    listQuery: (employeeValue, bounds) => {
      let query = db
        .rpc("manageable_plan_versions")
        .select("*")
        .order("period_start", { ascending: false })
        .order("period_end", { ascending: false })
        .order("user_id");
      if (!profile().is_admin) query = query.neq("user_id", profile().id);
      if (employeeValue) query = query.eq("user_id", employeeValue);
      // Periods intersect the filter range and are never split.
      if (bounds) query = query.lte("period_start", bounds.end).gte("period_end", bounds.start);
      return query;
    },
    cardHead: (row) => name(row) + " · " + planRangeLabel(row.period_start, row.period_end),
    cardSub: (row) => row.items.length + uiText("项"),
    renderDetail: (container, row) => renderPlan(container, row),
    restoreRpc: "restore_plan_reports",
    currentRpc: "restore_current_plan",
    currentTitle: () => uiText("当前有效计划"),
    currentEmpty: () => uiText("该周期暂无有效计划"),
    renderCurrent: (container, current) => renderPlan(container, current),
    sameItem: (item, existing) => existing.content === item.content,
    itemLabel: (item) => item.content,
    purgeRpc: "purge_plan_reports",
    purgeQuery: () => db.rpc("purgeable_plan_recycle_entries").order("deleted_at", {ascending:false}).order("id"),
    renderPurgeCard: (card, row) => {
      card.append(node("strong", row.employee_name + " · " + planRangeLabel(row.period_start, row.period_end)));
      renderPlan(card, row);
    },
    recycleQuery: () => db
      .from("plan_recycle_bin")
      .select("*")
      .order("deleted_at", { ascending: false })
      .order("id"),
  });
  const open = reportFlow.open, recycle = reportFlow.recycle,
    purgePanel = reportFlow.purgePanel, openPlans = planFlow.open,
    planRecycle = planFlow.recycle, planPurgePanel = planFlow.purgePanel;
  async function logs() {
    const body = section(uiText("报表管理操作日志"));
    const loading = createLoading(uiText("加载中…"));
    fill(body, loading);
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
    if (row.employee_name || row.work_date)
      entry.append(
        node(
          "p",
          [row.employee_name, row.work_date && usDate(row.work_date)].filter(Boolean).join(" · "),
        ),
      );
    // Daily operations count differently: publish/withdraw item_count is
    // the recipient count, report reminders count reminded dates, plan
    // reminders have no items. Everything else keeps the report counts.
    const operation = row.operation || "";
    if (operation.endsWith("_publish") || operation.endsWith("_withdraw"))
      entry.append(node("small", uiText("接收人：") + (row.item_count ?? 0)));
    else if (operation === "report_remind" || operation === "report_remind_cancel")
      entry.append(node("small", row.report_count + uiText("个日期")));
    else if (row.report_count)
      entry.append(
        node(
          "small",
          operation.startsWith("plan_")
            ? row.item_count
              ? row.report_count + uiText("份计划，") + row.item_count + uiText("项")
              : row.report_count + uiText("份计划")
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
    const ticket = check(await db.rpc("preview_business_reset"));
    if (ticket?.scope !== "business_v1" || !ticket.challenge || !ticket.counts) throw Error(uiText("报表系统已重置或页面版本已更新，请重新打开页面"));
    const counts = ticket.counts;
    const {root: passwordField, input: password} = createPasswordField();
    password.setAttribute("aria-label", uiText("管理员密码"));
    const phrase = input("text", uiText("确认重置"));
    password.placeholder = uiText("管理员密码");
    password.autocomplete = "current-password";
    phrase.placeholder = uiText("输入“确认重置”");
    const text =
      uiText("将永久清空全部业务记录，包括：") + "\n" +
      uiText("工作报表 ") + counts.reports + uiText(" 份；工作明细 ") + counts.items + uiText(" 项；报表草稿 ") + counts.drafts + uiText(" 条；报表申请 ") + counts.requests + uiText(" 条；报表任务 ") + counts.tasks + uiText(" 条；报表版本 ") + counts.versions + uiText(" 条；报表回收记录 ") + counts.recycled + uiText(" 条。") + "\n" +
      uiText("计划草稿 ") + counts.plan_drafts + uiText(" 条；计划版本 ") + counts.plan_versions + uiText(" 条；计划申请 ") + counts.plan_requests + uiText(" 条；计划任务 ") + counts.plan_tasks + uiText(" 条；计划回收记录 ") + counts.plan_recycled + uiText(" 条。") + "\n" +
      uiText("安排通知 ") + counts.publications + uiText(" 条；安排通知草稿 ") + counts.publication_drafts + uiText(" 条；阅读及接收记录 ") + counts.publication_receipts + uiText(" 条；其它业务记录 ") + counts.other_business + uiText(" 条。") + "\n" +
      uiText("员工账号、密码、授权、基础资料、系统设置及管理审计日志全部保留。操作不可撤销，请先完成备份。");
    if (
      !(await confirmation(uiText("重置业务数据"), text, {
        fields: [passwordField, phrase],
        label: uiText("验证身份并重置"), variant:"danger-confirm",
        validate:()=>phrase.value===uiText("确认重置")&&password.value?true:uiText("请输入管理员密码及“确认重置”"),
      }))
    )
      return;
    await reauthenticate(password.value, ticket.challenge, "确认重置");
    password.value = "";
    onReset();
  }
  return { open:guard(open), recycle:guard(recycle), reset, logs:guard(logs), purgePanel:guard(purgePanel), openPlans:guard(openPlans), planRecycle:guard(planRecycle), planPurgePanel:guard(planPurgePanel) };
}

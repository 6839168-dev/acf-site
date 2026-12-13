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
  reauthenticate,
  notify,
  onReset,
}) {
  const panel = document.getElementById("managementPanel");
  const operations = {
    delete_item: "删除明细",
    delete_report: "删除报表",
    delete_batch: "批量删除",
    clear_scope: "清空筛选范围",
    restore: "恢复",
    purge: "永久删除",
    catalog_cleanup: "清理关联测试资料",
    clear_bin: "清空回收站",
    expire: "到期清理",
    reset: "重置报表",
    reset_system: "重置系统",
    grant_management: "授予报表管理权限",
    revoke_management: "取消报表管理权限",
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
    { reason, fields = [], label = "确认" } = {},
  ) {
    const dialog = node("dialog"),
      form = node("form"),
      cancel = node("button", "取消"),
      submit = node("button", label);
    form.method = "dialog";
    cancel.type = "button";
    cancel.className = "secondary";
    cancel.onclick = () => dialog.close();
    form.append(node("h3", title), node("p", description), ...fields);
    if (reason) form.append(reason);
    form.append(cancel, submit);
    dialog.append(form);
    dialog.className = "managementDialog";
    document.body.append(dialog);
    form.onsubmit = (event) => {
      event.preventDefault();
      dialog.close("confirm");
    };
    const result = new Promise((resolve) =>
      dialog.addEventListener(
        "close",
        () => {
          const ok = dialog.returnValue === "confirm";
          dialog.remove();
          resolve(ok);
        },
        { once: true },
      ),
    );
    dialog.showModal();
    cancel.focus();
    return result;
  }
  function summary(rows) {
    const dates = rows.map((row) => row.work_date).sort();
    const items = rows.flatMap((row) => row.items);
    return (
      "涉及 " +
      new Set(rows.map((row) => row.user_id)).size +
      " 位员工，" +
      dates[0] +
      " 至 " +
      dates.at(-1) +
      "，共 " +
      rows.length +
      " 份报表、" +
      items.length +
      " 项、" +
      Number(items.reduce((n, item) => n + Number(item.hours), 0).toFixed(2)) +
      " 小时。"
    );
  }
  async function deleteReports(
    rows,
    refresh,
    { index = null, scope = false } = {},
  ) {
    if (!rows.length) return;
    const reason = reasonField("删除原因");
    const selected =
      index === null
        ? rows
        : rows.map((row) => ({ ...row, items: [row.items[index]] }));
    if (
      !(await confirmation(
        scope ? "清空当前筛选范围" : "移入回收站",
        summary(selected) + " 可在30天内恢复。",
        { reason, label: "确认删除" },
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
    notify("已移入回收站");
    await refresh();
  }
  function selectionControls(rows, render, commands) {
    const checks = new Map(),
      toolbar = node("div"),
      list = node("div");
    toolbar.className = "managementTools";
    const selected = () => rows.filter((row) => checks.get(row)?.checked);
    const buttons = commands.map(([label, fn]) =>
      action(label, () => fn(selected())),
    );
    function sync() {
      buttons.forEach((button) => (button.disabled = !selected().length));
    }
    toolbar.append(
      action("全选当前结果", () => {
        checks.forEach((field) => (field.checked = true));
        sync();
      }),
      action("取消全选", () => {
        checks.forEach((field) => (field.checked = false));
        sync();
      }),
      ...buttons,
    );
    rows.forEach((row) => {
      const field = checkbox("选择 " + row.work_date);
      field.onchange = sync;
      checks.set(row, field);
      const card = node("article");
      card.className = "managementCard";
      card.append(field);
      render(card, row);
      list.append(card);
    });
    sync();
    if (!rows.length) list.append(node("p", "暂无记录"));
    return [toolbar, list];
  }
  function toolbar() {
    const nav = node("div");
    nav.className = "managementTools";
    if (teamPermission("can_manage_reports")) nav.append(action("正式报表", open));
    if (teamPermission("can_read_logs")) nav.append(action("操作日志", logs));
    if (!profile().is_admin && teamPermission("can_purge_reports")) nav.append(action("永久删除", purgePanel));
    if (teamPermission("can_restore_reports")) nav.append(action("回收站", recycle));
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
    employees.get(row.user_id) || row.employee_name || "员工";
  async function open() {
    const body = section("报表管理");
    await readEmployees();
    if (!body.isConnected) return;
    const employee = select("员工", [["", "全部员工"], ...employees]);
    const mode = select("日期筛选", [
      ["current", "当前月份"],
      ["month", "指定月份"],
      ["day", "指定日期"],
      ["range", "指定日期范围"],
      ["all", "全部日期"],
    ]);
    const month = input("month", "月份", today().slice(0, 7)),
      start = input("date", "起始日期", today()),
      end = input("date", "结束日期", today());
    const filters = node("div"),
      results = node("div");
    filters.className = "managementFilters";
    filters.append(employee, mode, month, start, end);
    body.append(toolbar(), filters, results);
    async function refresh() {
      const request = ++sequence;
      month.hidden = mode.value !== "month";
      start.hidden = !["range", "day"].includes(mode.value);
      end.hidden = mode.value !== "range";
      results.replaceChildren(node("p", "加载中…"));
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
          results.textContent = "请选择月份";
          return;
        }
        const [year, m] = value.split("-").map(Number);
        query = query
          .gte("work_date", value + "-01")
          .lte("work_date", value + "-" + new Date(year, m, 0).getDate());
      } else if (["day", "range"].includes(mode.value)) {
        const last = mode.value === "day" ? start.value : end.value;
        if (!start.value || !last || start.value > last) {
          results.textContent = "请选择有效日期范围";
          return;
        }
        query = query.gte("work_date", start.value).lte("work_date", last);
      }
      const rows = await pages(query);
      if (request !== sequence || !body.isConnected) return;
      const clear = action("清空当前筛选范围", () =>
        deleteReports(rows, refresh, { scope: true }),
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
            node("small", row.items.length + "项，" + hours + "小时"),
          );
          const detail = node("div");
          detail.hidden = true;
          detail.className = "managementDetail";
          card.append(
            action("查看", () => {
              detail.hidden = !detail.hidden;
              if (detail.hidden) return;
              detail.replaceChildren();
              renderReport(detail, row, name(row));
              detail
                .querySelectorAll(".recordItem")
                .forEach((item, index) =>
                  item.append(
                    action("删除此项", () =>
                      deleteReports([row], refresh, { index }),
                    ),
                  ),
                );
            }),
            action("删除", () => deleteReports([row], refresh)),
            detail,
          );
        },
        [["批量删除", (selected) => deleteReports(selected, refresh)]],
      );
      results.replaceChildren(controls, clear, list);
    }
    for (const field of [employee, mode, month, start, end])
      field.onchange = () => refresh().catch((error) => notify(error.message));
    await refresh();
  }
  async function restore(rows) {
    if (!(await confirmation("恢复所选记录", summary(rows)))) return;
    check(
      await db.rpc("restore_work_reports", {
        targets: rows.map((row) => ({ id: row.id })),
      }),
    );
    notify("已恢复");
    await recycle();
  }
  async function reconcile(row, container) {
    const current = check(
      await db
        .rpc("restore_current_report", {entry_id:row.id})
        .maybeSingle(),
    );
    container.replaceChildren(node("strong", "当前有效报表"));
    if (current) renderReport(container, current, name(row));
    else container.append(node("p", "该日期暂无有效报表"));
    container.append(
      node("p", "请选择要追加的回收项目。已存在的相同项目不能重复追加。"),
    );
    const choices = [];
    row.items.forEach((item, index) => {
      const label = node("label");
      const field = checkbox("恢复第" + (index + 1) + "项");
      field.disabled =
        current?.items.some((existing) =>
          Object.keys(item).every((key) => item[key] === existing[key]),
        ) ?? false;
      label.append(
        field,
        node(
          "span",
          index + 1 + "、" + item.job + (field.disabled ? "（已存在）" : ""),
        ),
      );
      container.append(label);
      choices.push(field);
    });
    container.append(
      action("确认追加所选项目", async () => {
        const positions = choices.flatMap((field, i) =>
          field.checked ? [i] : [],
        );
        if (!positions.length) throw Error("请选择要恢复的项目");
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
        await recycle();
      }),
    );
  }
  async function purge(rows, all = false) {
    if (
      !rows.length ||
      !(await confirmation(
        all ? "清空回收站" : "永久删除",
        "将永久移除 " + rows.length + " 条回收记录，此操作不可恢复。",
      ))
    )
      return;
    check(
      await db.rpc("purge_work_reports", {
        ids: rows.map((row) => row.id),
        clear_bin: all,
      }),
    );
    if (profile().is_admin) await recycle();
    else await purgePanel();
  }
  async function purgePanel() {
    const body = section("永久删除回收记录");
    const rows = await pages(db.rpc("purgeable_recycle_entries").order("deleted_at", {ascending:false}).order("id"));
    if (!body.isConnected) return;
    const [controls,list] = selectionControls(rows,(card,row)=>{
      renderReport(card,row,row.employee_name);
    },[["永久删除所选",purge]]);
    body.append(toolbar(),controls,list);
  }
  async function recycle() {
    const body = section("报表回收站");
    await readEmployees();
    const rows = await pages(
      db
        .from("report_recycle_bin")
        .select("*")
        .order("deleted_at", { ascending: false })
        .order("id"),
    );
    if (!body.isConnected) return;
    const commands = [["恢复所选", restore]];
    if (profile().is_admin) commands.push(["永久删除所选", purge]);
    const [controls, list] = selectionControls(
      rows,
      (card, row) => {
        card.append(
          node("strong", name(row) + " · " + row.work_date),
          node(
            "small",
            row.deleted_by_name +
              " 删除于 " +
              new Date(row.deleted_at).toLocaleString(),
          ),
        );
        if (row.deletion_reason)
          card.append(node("p", "删除原因：" + row.deletion_reason));
        const detail = node("div");
        detail.className = "managementDetail";
        renderReport(detail, row, name(row));
        const conflict = node("div");
        card.append(
          detail,
          action("恢复", () => restore([row])),
          action("核对冲突", () => reconcile(row, conflict)),
          conflict,
        );
        if (profile().is_admin)
          card.append(action("永久删除", () => purge([row])));
      },
      commands,
    );
    body.append(toolbar(), controls, list);
    if (profile().is_admin && rows.length)
      body.append(action("清空回收站", () => purge(rows, true)));
  }
  async function logs() {
    const body = section("报表管理操作日志");
    body.append(toolbar());
    const rows = await pages(
      db
        .from("report_management_logs")
        .select("*")
        .order("id", { ascending: false }),
    );
    if (!body.isConnected) return;
    if (!rows.length) body.append(node("p", "暂无操作记录"));
    for (const row of rows) {
      const entry = node("article");
      entry.append(
        node("strong", operations[row.operation] || row.operation),
        node(
          "p",
          row.actor_name +
            " · " +
            new Date(row.occurred_at).toLocaleString() +
            " · 成功",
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
            row.report_count +
              "份，" +
              row.item_count +
              "项，" +
              Number(row.total_hours) +
              "小时",
          ),
        );
      if (row.reason) entry.append(node("p", row.reason));
      body.append(entry);
    }
  }
  async function reset() {
    const ticket = check(await db.rpc("preview_report_reset")),
      counts = ticket.counts;
    const password = input("password", "管理员密码"),
      phrase = input("text", "确认重置");
    password.placeholder = "管理员密码";
    password.autocomplete = "current-password";
    phrase.placeholder = "输入“确认重置”";
    const text =
      "将清除 " +
      counts.reports +
      " 份正式报表、" +
      counts.items +
      " 项工作、" +
      counts.drafts +
      " 条草稿、" +
      counts.requests +
      " 条申请、" +
      counts.tasks +
      " 项任务、" +
      counts.versions +
      " 个版本及 " +
      counts.recycled +
      " 条回收记录。重置不可恢复。账号、设置及管理日志保留。";
    if (
      !(await confirmation("重置报表系统", text, {
        fields: [password, phrase],
        label: "验证身份并重置",
      }))
    )
      return;
    if (phrase.value !== "确认重置" || !password.value)
      throw Error("请输入管理员密码及“确认重置”");
    await reauthenticate(password.value, ticket.challenge, phrase.value);
    password.value = "";
    onReset();
  }
  return { open, recycle, reset, logs, purgePanel };
}

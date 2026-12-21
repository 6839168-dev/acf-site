import {uiText} from "./i18n.js";
import {node,createCheckboxList,styleButton} from "./ui.js";
import {accountRole,grantGroups,grantGroupByCapability,grantGroupChecked} from "./permissions.js";

// The employee card owns layout; this editor owns role/grant state and atomic save.
export function mountEmployeePermissionEditor({details,u,summary,grants,db,check,action,msg,refresh}){
  const permList = createCheckboxList(Object.entries({
    is_leader: uiText("领导"),
  }).map(([k,t])=>({value:k,label:t,checked:u[k],disabled:false})),
    {variant:"plain"});
  details.append(permList.root);
  const fields = Object.fromEntries(permList.entries.map(e=>[e.item.value,e.field]));
  const granted = new Set(grants || []);
  const grantList = createCheckboxList(
    grantGroups.map(group=>({value:group.id,label:uiText(group.label),
      checked:grantGroupChecked(granted,group),
      note:group.leaderFixed?uiText("领导自带"):undefined})),
    {legend:uiText("额外授权")});
  details.append(grantList.root);
  const grantFields = Object.fromEntries(grantList.entries.map(e=>[e.item.value,e.field]));
  const grantRows = Object.fromEntries(grantList.entries.map(e=>[e.item.value,e.row]));
  // Leader state drives the first five groups: checked, locked and
  // labelled 领导自带; unchecking leader restores each group to its
  // extra-grant state (a legacy partial grant shows checked, saving
  // completes the group). Identity groups stay locked for ordinary
  // employees, who can never hold account-identity powers.
  // Snapshot the extra-grant state of leader-fixed groups before the
  // leader toggle forces them checked, so toggling back restores it.
  let leaderFixedSnapshot = null;
  const syncLeaderGrants = () => {
    const leader = fields.is_leader.checked;
    if (leader && !leaderFixedSnapshot)
      leaderFixedSnapshot = Object.fromEntries(grantGroups.filter(g=>g.leaderFixed)
        .map(g=>[g.id,grantFields[g.id].checked]));
    if (!leader && leaderFixedSnapshot) {
      for (const group of grantGroups.filter(g=>g.leaderFixed))
        grantFields[group.id].checked = leaderFixedSnapshot[group.id];
      leaderFixedSnapshot = null;
    }
    for (const group of grantGroups) {
      const field = grantFields[group.id], row = grantRows[group.id];
      const locked = (leader && group.leaderFixed) || (!leader && group.identity);
      if (leader && group.leaderFixed) field.checked = true;
      field.disabled = locked;
      row.classList.toggle("uiCheckChoice--fixed", locked);
      const note = row.querySelector(".uiCheckNote");
      if (note) note.textContent = leader && group.leaderFixed ? uiText("领导自带")
        : !leader && group.identity ? uiText("仅领导") : "";
    }
  };
  fields.is_leader.addEventListener("change", syncLeaderGrants);
  syncLeaderGrants();
  let saving = false;
  const resetFields = () => {
    for (const [key, field] of Object.entries(fields)) field.checked = !!u[key];
    for (const group of grantGroups) grantFields[group.id].checked = grantGroupChecked(granted,group);
    leaderFixedSnapshot = null;
    syncLeaderGrants();
    b.disabled = false;
  };
  details.classList.add("employeePermissionEditor");
  const permissionActions = node("div");
  permissionActions.className = "permissionActions uiActions uiActionRow";
  const cancel = action(uiText("取消"), () => { if (!saving) { resetFields(); details.open = false; } });
  styleButton(cancel, "secondary");
  permissionActions.append(cancel);
  const b = action(uiText("保存权限"), async () => {
    if (saving) return;
    saving = true;
    b.disabled = cancel.disabled = true;
    // Capture the payload before disabling fields for the save.
    const grantGroupIds = grantGroups
      .filter(group=>grantFields[group.id].checked && !grantFields[group.id].disabled)
      .map(group=>group.id);
    const allFields = [...Object.values(fields), ...Object.values(grantFields)];
    const disabledBefore = allFields.map(c => c.disabled);
    allFields.forEach(c => c.disabled = true);
    try {
    // One transaction: active/leader plus the whole extra-grant set.
    // Locked groups (leader-fixed, or identity for ordinary employees)
    // are never sent; the server stores exactly the sent groups.
    check(await db.rpc("save_employee_permissions",{
      employee_id:u.id,
      employee_active:true,
      employee_leader:fields.is_leader.checked,
      grant_groups:grantGroupIds,
    }));
    // Locked groups keep their pre-existing extra grants server-side;
    // mirror that locally so a failed refresh cannot resurrect or
    // drop grants on the next save.
    const preserved=[...granted].filter(capability=>{
      const group=grantGroupByCapability[capability];
      return group&&((fields.is_leader.checked&&group.leaderFixed)
        ||(!fields.is_leader.checked&&group.identity&&group.id!=="employee_delete"));
    });
    granted.clear();
    for(const capability of preserved)granted.add(capability);
    for(const group of grantGroups)
      if(grantGroupIds.includes(group.id))
        for(const capability of group.capabilities)granted.add(capability);
    for (const [key, field] of Object.entries(fields)) u[key] = field.checked;
    summary.textContent = uiText(accountRole(u,false)) + " · " + uiText(u.active ? "启用" : "停用");
    details.open = false;
    msg(uiText("权限已保存"));
    await refresh();
    } finally {
      saving = false;
      b.disabled = cancel.disabled = false;
      allFields.forEach((c,i) => c.disabled = disabledBefore[i]);
    }
  }, "primary");
  permissionActions.append(b);
  details.append(permissionActions);

  details.dataset.employeeEditor="true";
  details.hasUnsavedChanges=()=>saving
    || Object.entries(fields).some(([key,field])=>field.checked!==!!u[key])
    || grantGroups.some(group=>!grantFields[group.id].disabled
        && grantFields[group.id].checked!==grantGroupChecked(granted,group));
  details.isSaving=()=>saving;
  details.ontoggle=()=>{
    if(!details.open) { if(!saving) resetFields(); return; }
    // Native named details keeps employee editors mutually exclusive.
  };
}

import {uiText} from "./i18n.js";
import {node,createCard,createFoldCard,createInput,createField,createPasswordField,confirmDialog} from "./ui.js";

// Shared employee actions. The app owns session state and list refresh;
// this module owns the dialogs, cards and account mutations.
export function createEmployeeActions({db,action,check,askInput,askConfirm,askDiscard,manage,translateError,msg,loadAdmin,refreshRecycleCounts}) {
  function retireButton(id,name) {
    return action(uiText("删除员工"),async()=>{
      const confirmation=await askInput(uiText("删除「")+name+uiText("」的登录账号？现有设备将失去访问权限。原姓名、草稿、报表、工时和审批历史全部保留。请输入“删除账号”确认。")+"\n"+uiText("管理员可从回收站恢复员工账号。"),"",{cancelLabel:uiText("保留账号"),confirmLabel:uiText("删除账号"),variant:"danger"});
      if(confirmation!==uiText("删除账号")) return;
      check(await db.rpc("retire_employee_account",{employee:id,confirmation:"删除账号"}));
      await loadAdmin(true);await refreshRecycleCounts();msg(uiText("登录账号已删除，历史记录已保留"));
    }, "danger");
  }
  function employeeStatusButton(id,name,active,refresh=()=>loadAdmin(true)) {
    const verb=uiText(active?"停用":"启用");
    return action(verb,async()=>{
      if(!await askConfirm(verb+uiText("员工「")+name+"」？",{confirmLabel:verb,variant:active?"danger":"primary"}))return;
      check(await db.rpc("set_managed_employee_status",{employee:id,expected:active,enabled:!active}));
      await refresh();
    });
  }
  // Both manager roles use the same credential reset action.
  function employeeResetPasswordButton(id) {
    return action(uiText("重置密码"),async()=>{
      const field=createPasswordField(null,{autocomplete:"new-password",minLength:6,
        showLabel:uiText("显示密码"),hideLabel:uiText("隐藏密码")});
      field.input.setAttribute("aria-label",uiText("输入至少6位新密码"));
      const saved=await confirmDialog(uiText("重置密码"),uiText("输入至少6位新密码"),{
        fields:[field.root],cancelLabel:uiText("取消"),confirmLabel:uiText("重置密码"),
        onConfirm:async()=>{
          try{await manage({action:"reset",id,password:field.input.value});return true;}
          catch(error){return translateError(error.message);}
        }
      });
      if(saved)msg(uiText("密码已重置"));
    });
  }
  function employeeCard(name) { return createCard({variant:"employee", title:name, tag:"article"}); }
  function employeeDetails(card) {
    const details=createFoldCard(uiText("修改"),{name:"employee-management-editor"});
    card.append(details);
    return details;
  }
  async function editEmployeeProfile(id,originalName,originalAccount,canName,canAccount,refresh) {
    const name=createInput("text",uiText("姓名"),{value:originalName??"",ariaOnly:true});
    const account=createInput("text",uiText("登录账号"),{value:originalAccount??"",ariaOnly:true});
    name.maxLength=100;name.required=Boolean(canName);name.readOnly=!canName;
    account.maxLength=254;account.required=Boolean(canAccount);account.readOnly=!canAccount;
    account.autocomplete="off";account.autocapitalize="none";account.spellcheck=false;
    const changedName=()=>canName&&name.value.trim()!==originalName;
    const changedAccount=()=>canAccount&&account.value.trim()!==originalAccount;
    const changed=()=>changedName()||changedAccount();
    const saved=await confirmDialog(uiText("修改员工资料"),
      canAccount?uiText("修改登录账号后，该员工需要使用新账号重新登录。"):"",
      {fields:[createField(uiText("姓名"),name),createField(uiText("登录账号"),account)],
       cancelLabel:uiText("取消"),confirmLabel:uiText("保存修改"),canSubmit:changed,
       canClose:()=>!changed()||askDiscard(),validate:()=>{
         if(changedName()&&!name.value.trim())return uiText("请检查员工姓名");
         if(changedAccount()&&!account.value.trim())return uiText("请输入登录账号");
         return true;
       },
       onConfirm:async()=>{
         const data={action:"edit_profile",id,expected_name:originalName,expected_account:originalAccount??null,
           name:changedName()?name.value.trim():null,account:changedAccount()?account.value.trim():null};
         try{await manage(data);}catch(error){
           // A lost network receipt may follow a committed transaction. Verify
           // actual fields before claiming failure or sending another update.
           const result=await db.rpc("employee_admin_targets").eq("employee_id",id).maybeSingle();
           if(!result.error&&result.data&&(data.name===null||result.data.display_name===data.name)
             &&(data.account===null||result.data.login_account===data.account))return true;
           return translateError(error.message);
         }
         return true;
       }});
    if(!saved)return;
    msg(uiText("已保存"));
    try{await refresh();}catch{msg(uiText("已保存，列表刷新失败。"));}
  }
  function employeeCardHeader(name,{status=null,account=null}={}){
    const card=employeeCard(name);
    const summary=status===null?null:node("div",status);
    if(summary)card.append(summary);
    if(account!==null)card.append(node("small",uiText("登录账号：")+account));
    return {card,summary};
  }
  function activeEmployeeActions(id,name,{account,canStatus,canName,canAccount,canReset,refresh}){
    const buttons=[];
    if(canStatus)buttons.push(employeeStatusButton(id,name,true,refresh));
    if(canName||canAccount)buttons.push(action(uiText("修改资料"),()=>editEmployeeProfile(id,name,account,canName,canAccount,refresh)));
    if(canReset)buttons.push(employeeResetPasswordButton(id));
    return buttons;
  }
  return {retireButton, employeeStatusButton, employeeResetPasswordButton, employeeCard, employeeDetails, editEmployeeProfile,employeeCardHeader,activeEmployeeActions};
}

// Ordered employee RPC paging: fetch all rows without the server row cap.
export async function collectEmployeePages(readPage){
  const rows=[];
  for(let start=0;;start+=500){
    const page=await readPage(start,start+499);
    rows.push(...page);
    if(page.length<500)return rows;
  }
}

// Both roles share list layout, inactive folding and incremental card rendering.
export function renderEmployeeList(panel,rows,{isDisabled,renderEmployee,action}){
  const active=[],disabled=[];
  for(const row of rows)(isDisabled(row)?disabled:active).push(row);
  function appendPages(target,group){
    let offset=0;
    function next(){
      const page=group.slice(offset,offset+50);
      offset+=page.length;
      target.append(...page.map(renderEmployee));
      if(offset<group.length){
        const more=action(uiText("显示更多员工"),()=>{more.remove();next();});
        target.append(more);
      }
    }
    next();
  }
  const activePanel=document.createElement("div");
  appendPages(activePanel,active);
  const children=[activePanel];
  if(disabled.length){
    const folded=createFoldCard(uiText("已停用账号")+" ("+disabled.length+")");
    appendPages(folded,disabled);
    children.push(folded);
  }
  panel.replaceChildren(...children);
}

// Independent permission-scoped RPCs run concurrently. Merge in source order
// to retain the original deterministic card order regardless of latency.
export async function collectScopedEmployees(sources,readPage){
  const lists=await Promise.all(sources.map(([rpc])=>collectEmployeePages((start,end)=>readPage(rpc,start,end))));
  const people=new Map();
  for(const [index,[,kind]] of sources.entries()){
    for(const person of lists[index]){
      const item=people.get(person.employee_id)||{name:person.display_name};
      item[kind]=person;
      people.set(person.employee_id,item);
    }
  }
  return people;
}

// Display-only ordering for employee administration. Other business reports
// deliberately continue using compareEmployees() by name / submission time.
export function compareEmployeeManagement(a,b,locale="zh-CN"){
  const rankA=a.display_order==null?Number.MAX_SAFE_INTEGER:Number(a.display_order);
  const rankB=b.display_order==null?Number.MAX_SAFE_INTEGER:Number(b.display_order);
  return rankA-rankB
    || String(a.display_name||"").localeCompare(String(b.display_name||""),locale,{numeric:true})
    || String(a.id||"").localeCompare(String(b.id||""));
}

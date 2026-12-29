// Admin catalog presentation: processes, lines and quick words share the
// same fold cards and action controls. The caller owns identity, settings
// snapshots, permissions, RPC errors and refresh. There is no separate state
// or per-language ordering to drift out of sync.
import {node,createInput,createFoldCard,createField,confirmDialog,sortButton} from "./ui.js";
import {uiText} from "./i18n.js";

export function renderCatalogPanel({
  panel,settings,db,action,check,msg,askInput,askConfirm,
  isCurrent,isSaving,setSaving,onSaved,reloadAdmin
}) {
  const current=isCurrent;
  const opened = new Set([...panel.querySelectorAll("details[open]")].map(el=>el.dataset.catalog));
  panel.replaceChildren();
  for(const [key,title] of [["areas",uiText("工序")],["lines",uiText("生产线")],["quick_words",uiText("快捷词")]]){
    const inactive="inactive_"+key;
    const group=createFoldCard(title);
    const list=node("div"),entry=key==="areas"?null:createInput("text",uiText("新增")+title,{ariaOnly:true});
    group.dataset.catalog=key; group.open=opened.has(key);
    group.append(list);
    const addRow=node("div"); addRow.className="catalogAdd";
    if(entry)addRow.append(entry);
    panel.append(group);
    const active=[...settings[key]], disabled=[...settings[inactive]];
    const translations={...(settings.area_translations||{})};
    async function editArea(initial=""){
      const labels=["中文","English","Español"];
      const values=[initial,translations[initial]?.en||"",translations[initial]?.es||""];
      const inputs=labels.map((label,i)=>{
        const field=createInput("text",label,{ariaOnly:true,value:values[i]});
        field.maxLength=100;
        if(i===0)field.required=true;
        return field;
      });
      const [zh,en,es]=inputs;
      const confirmed=await confirmDialog(uiText(initial?"修改":"新增")+uiText("工序"),"",{
        fields:inputs.map((field,i)=>createField(labels[i],field)),
        cancelLabel:uiText("取消"),confirmLabel:uiText("保存"),
        validate:()=>{
          const name=zh.value.trim();
          if(!name)return uiText("请输入名称");
          if([...active,...disabled].includes(name)&&name!==initial)return uiText("该名称已存在");
          if([name,en.value.trim(),es.value.trim()].some(v=>v.length>100))return uiText("名称不能超过100个字符");
          return true;
        }
      });
      return confirmed?{name:zh.value.trim(),en:en.value.trim(),es:es.value.trim()}:null;
    }
    async function save(){
      if(!current()||!group.isConnected)return;
      const args={previous:settings[key],previous_inactive:settings[inactive],
        choices:active,inactive:disabled};
      const request=key==="areas"
        ?db.rpc("save_area_catalog",{...args,previous_translations:settings.area_translations||{},translations})
        :db.rpc("save_catalog_choices",{kind:key,...args});
      const saved=check(await request.single());
      if(!current())return;
      onSaved(saved);
    }
    function controls(label,change,variant="secondary") {
      return action(label,async()=>{
        if(isSaving()||!current()||!group.isConnected)return;
        setSaving(true);
        try {
          if(await change()!==false) await save();
        } catch(e) {if(current())renderCatalog(); throw e;}
        finally{setSaving(false);}
      },variant);
    }
    for(const [enabled,values] of [[true,active],[false,disabled]]){
      if (!enabled && values.length) list.append(node("small",uiText("已停用")+" ("+values.length+")"));
      values.forEach((value,index)=>{
        const row=node("div");row.className="uiRow"+(enabled?"":" catalogInactive");list.append(row);
        const buttons=node("div"); buttons.className="uiActions uiActions--inline";
        row.append(node("span",value),buttons); buttons.append(controls(key==="areas"?uiText("修改"):uiText("改名"),async()=>{
          if(key==="areas"){
            const result=await editArea(value);
            if(!result)return false;
            if(result.name!==value){
              // Keep the original translations for historical records.
              values[index]=result.name;
              disabled.push(value);
            }
            translations[result.name]={en:result.en,es:result.es};
            return true;
          }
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
          if(isSaving()||!current()||!group.isConnected)return;
          setSaving(true);
          try{
          const args={kind:key,label:value};
          const count=check(await db.rpc("catalog_references",args));
          if (!count.text_only && Object.values(count).some(n=>n>0)) {
            msg(uiText("已保留停用资料。引用情况：草稿 ")+count.drafts+uiText("，有效报表 ")+count.reports+
              uiText("，版本 ")+count.versions+uiText("，申请 ")+count.requests+uiText("，回收记录 ")+count.recycled);
            return;
          }
          if (!await askConfirm(uiText("从基础资料移除“")+value+uiText("”？已有工作内容中的文字将保留。"),{cancelLabel:uiText("保留"),confirmLabel:uiText("移除"),variant:"danger"})) return;
          if(!current()||!group.isConnected)return;
          check(await db.rpc("remove_inactive_catalog_value",args));
          }finally{setSaving(false);}
          if(current())await reloadAdmin();
        }, "danger"));
        buttons.append(controls(enabled?uiText("停用"):uiText("启用"),()=>{
          values.splice(index,1);(enabled?disabled:active).push(value);
        },enabled?"danger":"success"));
      });
    }
    addRow.append(controls(uiText("新增"),async()=>{
      if(key==="areas"){
        const result=await editArea();
        if(!result)return false;
        if(active.length>=100)throw Error(uiText("名称或选项数量超限"));
        active.push(result.name);
        translations[result.name]={en:result.en,es:result.es};
        return true;
      }
      const value=entry.value.trim();
      if (!value) throw Error(uiText("请输入名称"));
      if ([...active,...disabled].includes(value)) throw Error(uiText("名称已存在或已停用"));
      if(value.length>100 || active.length >= (key==="quick_words"?60:100)) throw Error(uiText("名称或选项数量超限"));
      active.push(value);
    },"primary")); group.append(addRow);
  }
}

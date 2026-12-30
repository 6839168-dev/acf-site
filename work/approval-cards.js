// Shared approval presentation; callers retain their own queries,
// permission checks, decision RPCs and business-specific content.
import {createCard,createFoldCard,createEmpty,node,styleClearAction,appendPendingCount} from "./ui.js";
import {uiText} from "./i18n.js";

export function createApprovalGroup(title,count,{showCount=true,pending=false}={}){
  const group=createFoldCard(title);
  if(showCount){
    const summary=group.querySelector("summary");
    const number=appendPendingCount(summary,count);
    if(!pending)number.classList.remove("uiActionCount");
  }
  if(!count)group.append(createEmpty(uiText("暂无申请")));
  return group;
}

export function createFoldedApprovalCard(parts,{open=false,innerCard=false}={}){
  const card=createCard(),details=createFoldCard(parts.join(" · "),{open});
  const content=innerCard?createCard():details;
  if(innerCard)details.append(content);
  card.append(details);
  return {card,details,content};
}

export function appendApprovalReasons(container,entries){
  for(const [label,value] of entries){
    if(value)container.append(node("p",uiText(label)+value));
  }
}

export function appendApprovalClear(container,action,handler,{all=false}={}){
  const button=action(uiText(all?"一键清除显示":"清除这条信息"),handler);
  styleClearAction(button);
  container.append(button);
  return button;
}

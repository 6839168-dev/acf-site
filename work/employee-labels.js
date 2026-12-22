import {uiText} from "./i18n.js";
export function employeePickerLabel(person,locale) {
 const name=person.display_name||uiText("员工",undefined,locale);
 if(person.retired_at)return name+uiText("（账号已删除）",undefined,locale);
 if(person.active===false)return name+uiText("（已停用）",undefined,locale);
 return name;
}

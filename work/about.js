import {brand} from "./brand.js";
import {language,uiText} from "./i18n.js";
import {usDate} from "./dates.js";
import {createFoldCard,node} from "./ui.js";

// Fixed product identity, not the configurable deployment name.
export function createSoftwareAbout(locale=language){
  const about=createFoldCard(uiText("关于软件",undefined,locale),{name:"personal-settings"});
  about.id="aboutPanel";
  const name=node("p");
  name.append(node("strong",brand.names[locale]||brand.names["zh-CN"]));
  const website=node("p",uiText("官方网站：",undefined,locale));
  const link=node("a",new URL(brand.website).hostname);
  link.href=brand.website;
  website.append(link);
  about.append(
    name,
    node("p",uiText("版本：",undefined,locale)+"v"+brand.version),
    node("p",uiText("发布日期：",undefined,locale)+usDate(brand.released)),
    node("p",uiText("面向企业及团队的日常工作管理软件，支持工作记录、工作计划、工作安排、通知公告、审批与催办、报表统计及数据备份。各角色按相应权限使用功能。",undefined,locale)),
    node("p",uiText("支持语言：简体中文、英语、西班牙语。",undefined,locale)),
    website
  );
  return about;
}

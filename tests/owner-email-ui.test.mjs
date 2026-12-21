import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
const [html,app,messagesSource,edge]=await Promise.all([
 read("cloud-work.html"),read("work/app.js"),read("work/messages.js"),read("supabase/functions/change-owner-email/index.ts")
]);
const {messages}=await import("data:text/javascript;base64,"+Buffer.from(messagesSource).toString("base64"));
const panel=html.match(/<details\b[^>]*id="ownerEmailPanel"[^>]*>/)?.[0]??"";
assert.match(panel,/\bhidden\b/,"Panel must start hidden");
assert.doesNotMatch(panel,/\bopen\b/,"Panel must start collapsed");
assert.ok(html.indexOf('id="changePassword"')<html.indexOf('id="ownerEmailPanel"'),"Keep ordinary password change above email change");
assert.match(app,/\$\("ownerEmailPanel"\)\.hidden\s*=\s*!owner/);
const section=app.slice(app.indexOf("// Owner-only credential change"),app.indexOf("// INITIALIZE",app.indexOf("// Owner-only credential change")));
assert.ok(section.length>1000,"Owner form missing");
const fields=[...section.matchAll(/\["(oldEmail|oldPassword|newEmail|confirmEmail|newPassword|confirmPassword)","([^"]+)","(email|password)","([^"]+)"\]/g)];
assert.deepEqual(fields.map(x=>x[1]),["oldEmail","oldPassword","newEmail","confirmEmail","newPassword","confirmPassword"]);
assert.deepEqual(fields.map(x=>x[3]),["email","password","email","email","password","password"]);
assert.match(section,/input\.required=true/);
assert.match(section,/minLength:autocomplete==="new-password"\?6:undefined/);
assert.match(section,/createPasswordField\(uiText\(title\)/);
assert.match(section,/if\(ownerEmailBusy\|\|!systemOwner\|\|!me\?\.active\)return/);
assert.match(section,/if\(!settingsCurrent\(owner,\(\)=>systemOwner\)\)return;\s*const result=await invokeAccountFunction/);
assert.match(section,/ownerEmailForm\.reset\(\)/);
assert.match(section,/field\.resetVisibility\?\.\(\)/);
assert.match(section,/if\(!systemOwner\)\{ownerEmailPanel\.open=false;return;\}/);
assert.match(section,/if\(!await askConfirm/);
assert.match(section,/invokeAccountFunction\("change-owner-email",body\)/);
assert.match(section,/location\.reload\(\)/);
const keys=new Set(["更换邮箱","修改密码","确认","取消","请重新登录","尝试过于频繁，请稍后重试",...fields.map(x=>x[2])]);
for(const source of [section,edge]){
 for(const match of source.matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g))keys.add(match[1]);
}
for(const key of keys){
 const value=messages[key];
 assert.ok(Array.isArray(value)&&value.length===2,"Missing translation: "+key);
 for(const translated of value){
  assert.ok(typeof translated==="string"&&translated.trim().length>0,"Empty translation: "+key);
  assert.doesNotMatch(translated,/[\u4e00-\u9fff]/,"Untranslated text: "+key);
 }
}
console.log("Owner email form structure, role gate and Chinese/English/Spanish translation coverage passed");

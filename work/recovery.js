import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";
import { projectUrl, publishableKey } from "./config.js";
import { localizePage, rememberLanguage, uiText } from "./i18n.js";

localizePage();
const el = id => document.getElementById(id);
const say = message => { el("status").textContent = uiText(message); };
const fragment = new URLSearchParams(location.hash.slice(1));
const db = createClient(projectUrl, publishableKey, {
  auth: { persistSession: false, detectSessionInUrl: false, storageKey: "acf-recovery" }
});
el("interfaceLanguage").onchange = event => {
  rememberLanguage(event.target.value);
  location.reload();
};
if (fragment.size) {
  history.replaceState(null, "", location.pathname);
  const tokens = { access_token: fragment.get("access_token"), refresh_token: fragment.get("refresh_token") };
  if (fragment.get("type") === "recovery" && tokens.access_token && tokens.refresh_token &&
      !(await db.auth.setSession(tokens)).error) {
    el("request").hidden = true;
    el("reset").hidden = false;
    // Switching language should preserve this in-memory recovery session.
    el("interfaceLanguage").onchange = event => {
      rememberLanguage(event.target.value);
      location.replace(location.pathname + "#" + fragment.toString());
      location.reload();
    };
  } else say("链接已失效，请重新申请。");
}
async function submit(event, action) {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try { await action(); }
  catch { say("操作失败，请稍后重试。"); }
  finally { button.disabled = false; }
}
el("request").onsubmit = event => submit(event, async () => {
  const result = await db.auth.resetPasswordForEmail(el("address").value.trim(), {
    redirectTo: location.origin + location.pathname
  });
  if (result.error) throw result.error;
  say("如邮箱已注册，请查看重置邮件。");
});
el("reset").onsubmit = event => submit(event, async () => {
  if (el("first").value !== el("second").value) return say("两次密码不同。");
  const {error} = await db.auth.updateUser({password: el("first").value});
  if (error) throw error;
  el("reset").reset();
  el("reset").hidden = true;
  await db.auth.signOut({scope: "local"});
  say("密码已更新，请重新登录。");
});

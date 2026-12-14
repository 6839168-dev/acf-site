import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";
import { projectUrl, publishableKey } from "./config.js";

const el = id => document.getElementById(id);
const status = message => { el("status").textContent = message; };
const requestTitle = el("heading").textContent;
const db = createClient(projectUrl, publishableKey, {
  auth: { persistSession: false, detectSessionInUrl: false, storageKey: "acf-recovery" }
});
function setMode(reset) {
  el("request").hidden = reset;
  el("reset").hidden = !reset;
  document.title = el("heading").textContent = reset
    ? "设置新密码 / Set a new password / Crear una nueva contraseña" : requestTitle;
}
function fieldError(id, message) {
  el(id + "Error").textContent = message;
  el(id).setAttribute("aria-invalid", String(Boolean(message)));
  if (message) el(id).focus();
}
for (const id of ["address", "first", "second"]) {
  el(id).oninput = () => fieldError(id, "");
}
for (const button of document.querySelectorAll("[data-toggle]")) {
  button.onclick = () => {
    const input = el(button.dataset.toggle);
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    button.setAttribute("aria-pressed", String(show));
    button.setAttribute("aria-label", show ? "隐藏密码 / Hide password / Ocultar contraseña" : "显示密码 / Show password / Mostrar contraseña");
  };
}
function expired() {
  setMode(false);
  el("reset").reset();
  status("链接已失效，请输入邮箱重新申请。 / Link expired. Enter your email to request another. / El enlace ha caducado. Introduce tu correo para solicitar otro.");
  el("request").querySelector("button").textContent = "重新发送邮件 / Resend email / Reenviar correo";
}
function failure(error) {
  if (error.code === "same_password") return fieldError("first", "新密码与当前密码相同，请换一个，或返回登录。 / Choose a different password or return to sign-in. / La contraseña es la actual. Elige otra o vuelve al inicio de sesión.");
  if (error.code === "weak_password") return fieldError("first", "密码强度不足，请使用更长且更复杂的密码。 / Choose a longer, stronger password. / Elige una contraseña más larga y segura.");
  if (["otp_expired","session_expired","session_not_found","bad_jwt","refresh_token_not_found"].includes(error.code) || error.status === 401 || error.name === "AuthSessionMissingError") return expired();
  status(error.status === 429 ? "请求过于频繁，请稍后再试。 / Too many requests. Try again later. / Demasiadas solicitudes. Inténtalo más tarde." : "请求失败，请检查网络后重试。 / Request failed. Check your connection and try again. / Error de solicitud. Comprueba tu conexión y vuelve a intentarlo.");
}
function handle(form, action) {
  el(form).onsubmit = async event => {
    event.preventDefault();
    const button = el(form).querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    status("");
    try { await action(); } catch (error) { failure(error); }
    finally { button.disabled = false; }
  };
}
const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.size || new URLSearchParams(location.search).has("error")) {
  history.replaceState(null, "", location.pathname);
  const tokens = { access_token: fragment.get("access_token"), refresh_token: fragment.get("refresh_token") };
  if (fragment.get("type") === "recovery" && tokens.access_token && tokens.refresh_token) {
    try {
      const {error} = await db.auth.setSession(tokens);
      if (error) expired(); else setMode(true);
    } catch { expired(); }
  } else expired();
}
handle("request", async () => {
  if (!el("address").validity.valid || el("address").value.trim().toLowerCase().endsWith("@login.acf.invalid")) return fieldError("address","请输入有效邮箱。 / Enter a valid email address. / Introduce un correo válido.");
  const {error} = await db.auth.resetPasswordForEmail(el("address").value.trim(), {redirectTo: location.origin + location.pathname});
  if (error) throw error;
  status("如该邮箱可用于找回，请查看邮件。 / If eligible, check your inbox. / Si el correo permite la recuperación, revisa tu bandeja de entrada.");
});
handle("reset", async () => {
  if (el("first").value.length < 6) return fieldError("first","密码至少需要 6 个字符。 / Use at least 6 characters. / Usa al menos 6 caracteres.");
  if (el("first").value !== el("second").value) return fieldError("second","两次密码不同。 / Passwords do not match. / Las contraseñas no coinciden.");
  const {error} = await db.auth.updateUser({password: el("first").value});
  if (error) throw error;
  el("reset").reset();
  el("reset").hidden = true;
  status("密码已更新，请重新登录。 / Password updated. Sign in again. / Contraseña actualizada. Vuelve a iniciar sesión.");
  await db.auth.signOut({scope:"local"}).catch(() => {});
});

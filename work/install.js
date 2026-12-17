import { uiText } from "./i18n.js";

const button = document.getElementById("installApp");
const standalone = matchMedia("(display-mode: standalone)");
let installPrompt;
let installed = false;

function updateButton() {
  button.hidden = installed || standalone.matches || navigator.standalone === true;
}
function instructions() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1))
    return "在 Safari 中点「分享」→「添加到主屏幕」→「添加」。";
  if (/Android/.test(ua)) return "打开浏览器菜单，选择「安装应用」或「添加到主屏幕」。";
  if (/Edg\//.test(ua)) return "在 Edge 菜单中打开「应用」，选择安装此网站。";
  if (/Chrome\//.test(ua)) return "在 Chrome 菜单中打开「投放、保存和分享」，选择安装网页应用或创建快捷方式。";
  if (/Macintosh.*Safari\//.test(ua)) return "在 Safari 的「文件」菜单中选择「添加到程序坞」。";
  return "可使用 Chrome 或 Edge 打开 ACF，再点「添加到桌面」。";
}
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener("appinstalled", () => {
  installed = true;
  installPrompt = null;
  updateButton();
});
if (standalone.addEventListener) standalone.addEventListener("change", updateButton);
else standalone.addListener?.(updateButton);
button.querySelector("span:last-child").textContent = uiText("添加到桌面");
updateButton();
button.onclick = async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    try {
      await prompt.prompt();
      return;
    } catch { /* The browser menu is available if the native prompt expires. */ }
  }
  let help = document.getElementById("installInstructions");
  if (!help) {
    help = document.createElement("p");
    help.id = "installInstructions";
    help.setAttribute("role", "status");
    // The home page has no <header> around the button; fall back to the button itself.
    (button.closest("header") ?? button).after(help);
  }
  help.textContent = uiText(instructions());
  help.scrollIntoView({block:"nearest"});
};

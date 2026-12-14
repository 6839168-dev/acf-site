export function styleButton(button, variant = "secondary") {
  button.dataset.variant = variant;
  return button;
}
export function createAction(label, handler, safe, variant = "secondary") {
  const button = styleButton(document.createElement("button"), variant);
  button.type = "button";
  button.textContent = label;
  let busy = false;
  button.onclick = safe(async () => {
    if (button.disabled || busy) return;
    busy = true;
    button.setAttribute("aria-busy", "true");
    try { await handler(); } finally {
      busy = false;
      button.removeAttribute("aria-busy");
    }
  });
  return button;
}
export function sortButton(button, direction, label, disabled) {
  styleButton(button, "icon");
  button.textContent = direction < 0 ? "↑" : "↓";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.disabled = disabled;
  return button;
}

export function setDisclosure(button, content, expanded) {
  button.setAttribute("aria-expanded", String(expanded));
  content.hidden = !expanded;
  button.closest(".uiDisclosure")?.classList.toggle("expanded", expanded);
}

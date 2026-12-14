// The drawer lives outside #app so opening it never replaces an active composer.
export function createDrawer({ app, getContent, canOpen }) {
  const layer = document.createElement("div");
  layer.className = "navigation-layer";
  layer.inert = true;
  layer.setAttribute("aria-hidden", "true");
  layer.innerHTML = '<div class="navigation-scrim"></div><aside id="navigation-drawer" class="navigation-drawer" role="dialog" aria-modal="true"></aside>';
  const edge = document.createElement("div");
  edge.className = "navigation-edge";
  edge.hidden = true;
  edge.setAttribute("aria-hidden", "true");
  document.body.append(edge, layer);
  const panel = layer.querySelector("aside"), scrim = layer.firstElementChild;
  let opened = false, focusBefore, html = "", gesture, suppressClick = false;

  function refresh() {
    const content = getContent();
    panel.setAttribute("aria-label", content.label);
    if (content.html === html) return;
    const scroll = panel.querySelector(".navigation-list")?.scrollTop || 0;
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    const action = focused?.dataset.action, id = focused?.dataset.id;
    html = content.html;
    panel.innerHTML = html;
    const list = panel.querySelector(".navigation-list");
    if (list) list.scrollTop = scroll;
    if (focused && opened) {
      const replacement = [...panel.querySelectorAll("[data-action]")].find(n => n.dataset.action === action && n.dataset.id === id);
      (replacement || panel.querySelector("button"))?.focus({ preventScroll: true });
    }
  }
  function clearDrag() {
    panel.style.transform = "";
    scrim.style.opacity = "";
    layer.classList.remove("is-dragging");
  }
  function open() {
    if (!canOpen()) return;
    if (!opened) focusBefore = app.contains(document.activeElement) ? document.activeElement : app.querySelector('[data-action="open-navigation"]');
    refresh();
    opened = true;
    layer.inert = false;
    layer.removeAttribute("aria-hidden");
    clearDrag();
    layer.classList.add("is-open");
    app.querySelector('[data-action="open-navigation"]')?.setAttribute("aria-expanded", "true");
    panel.querySelector("button")?.focus({ preventScroll: true });
    app.inert = true;
    app.setAttribute("aria-hidden", "true");
  }
  function close({ restoreFocus = true } = {}) {
    if (!opened && !layer.classList.contains("is-dragging")) return false;
    opened = false;
    gesture = null;
    app.inert = false;
    app.removeAttribute("aria-hidden");
    if (panel.contains(document.activeElement)) document.activeElement.blur();
    if (restoreFocus) {
      const target = focusBefore?.isConnected ? focusBefore : app.querySelector('[data-action="open-navigation"]');
      // Do not summon the software keyboard when dismissing navigation.
      const focus = target?.matches("input,textarea") ? app.querySelector('[data-action="open-navigation"]') : target;
      focus?.focus({ preventScroll: true });
    }
    layer.classList.remove("is-open");
    clearDrag();
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    app.querySelector('[data-action="open-navigation"]')?.setAttribute("aria-expanded", "false");
    return true;
  }
  scrim.addEventListener("click", () => close());
  layer.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key !== "Tab" || !opened) return;
    const targets = [...panel.querySelectorAll("button,summary,a[href],input,select")]
      .filter(n => !n.disabled && n.getClientRects().length && n.checkVisibility());
    const first = targets[0], last = targets.at(-1);
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  });
  document.addEventListener("click", e => {
    if (suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener("pointerdown", e => {
    if (!canOpen() || e.button !== 0 || !e.isPrimary) return;
    if (opened ? !layer.contains(e.target) : e.target !== edge) return;
    gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, opened, active: false };
    e.target.setPointerCapture(e.pointerId);
  });
  document.addEventListener("pointermove", e => {
    if (!gesture || gesture.id !== e.pointerId) return;
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
    if (!gesture.active) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { gesture = null; return; }
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      if ((gesture.opened && dx > 0) || (!gesture.opened && dx < 0)) { gesture = null; return; }
      gesture.active = true;
      if (!gesture.opened) refresh();
      layer.classList.add("is-dragging");
      edge.setPointerCapture(e.pointerId);
    }
    e.preventDefault();
    gesture.dx = dx;
    const width = panel.getBoundingClientRect().width;
    const offset = Math.max(-width, Math.min(0, gesture.opened ? dx : dx - width));
    panel.style.transform = `translateX(${offset}px)`;
    scrim.style.opacity = String(1 + offset / width);
  }, { passive: false });
  function endGesture(e, cancelled = false) {
    if (!gesture || gesture.id !== e.pointerId) return;
    const last = gesture;
    gesture = null;
    if (edge.hasPointerCapture(e.pointerId)) edge.releasePointerCapture(e.pointerId);
    if (!last.active) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    const threshold = Math.min(64, panel.getBoundingClientRect().width * 0.25);
    const keepOpen = cancelled ? last.opened : last.opened ? last.dx > -threshold : last.dx > threshold;
    if (keepOpen) open(); else close();
  }
  document.addEventListener("pointerup", e => endGesture(e));
  document.addEventListener("pointercancel", e => endGesture(e, true));
  return {
    open, close,
    get isOpen() { return opened; },
    refresh() { if (opened) refresh(); },
    setEnabled(enabled) { edge.hidden = !enabled; if (!enabled) close({ restoreFocus: false }); },
  };
}

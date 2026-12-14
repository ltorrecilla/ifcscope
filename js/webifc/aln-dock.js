// ============================================================
// js/webifc/aln-dock.js - Structure check as a bottom panel (P10 A9b)
// ------------------------------------------------------------
// Additional tools > "Structure check" shows the Structure check panel
// under the live 3D view, as Compare and Model Insights do. There is one
// panel (aln-panel.js, made by cls-mode.js inside Clash Detection): its
// area node moves into #aln-dock-mount and back, so filters, the walk
// position, selection and the 3D view stay the same in both places.
//
// Contract: initAlnDock({ ensureClashPanel, clashSection }) once, from
//           coo-boot.js. ensureClashPanel() loads cls-panel.js (and with it
//           the mode switch, clashSection.__clsMode).
// Exposes:  window.__alnHideSection(which) for main.js showSection(): keeps
//           the dock when `which` is "viewer", hides it otherwise.
//           window.__alnDock { open, close, isOpen }.
// Rules:    one bottom panel at a time (window.__bottomDock, owner
//           "structure"); any left-nav entry but the 3D viewer closes the
//           dock and puts the panel back on the Clash page; closing parks
//           the 3D view (it comes back with the panel). Hidden on tablet.
// ============================================================

import { isVisible } from "./viewer-layout.js";

export const ALN_DOCK_BUILD = 2; // v2: close button looks like the Compare / Insights one (.cmp-x / .ins-x values); v1: first version (P10 A9b)

const $ = (id) => document.getElementById(id);

// Dock layout, resizer, compact panel, tablet and dark rules. Always
// injected, so the tablet rule holds before the panel exists.
const CSS = `
#alnDockSection.aln-dock{flex:0 0 var(--aln-dock-h,42vh)!important;height:var(--aln-dock-h,42vh)!important;min-height:160px;max-height:85vh;border-top:2px solid #cbd5e1}
#aln-dock-resizer{display:none}
#alnDockSection.aln-dock #aln-dock-resizer{display:block;position:absolute;top:-3px;left:0;right:0;height:8px;cursor:ns-resize;z-index:80;background:transparent}
#alnDockSection.aln-dock #aln-dock-resizer:hover{background:rgba(79,70,229,.25)}
#aln-dock-head{display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:700;color:#0f172a}
#aln-dock-close{display:inline-flex;align-items:center;justify-content:center;padding:2px;border:none;background:transparent;color:#94a3b8;cursor:pointer}
#aln-dock-close:hover{color:#475569}
#aln-dock-close svg{width:16px;height:16px}
#aln-dock-mount{flex:1 1 auto;min-height:0;overflow:auto;padding:10px 12px}
#aln-dock-mount [data-cls-area="structure"]{display:block!important}
.viewer-tablet #alnDockSection,.viewer-tablet #aln-btn-dock{display:none!important}
html.dark #alnDockSection{background:var(--viewer-ui-surface,#171717);border-color:var(--viewer-ui-border,#404040)}
html.dark #alnDockSection.aln-dock{border-top-color:#404040}
html.dark #aln-dock-head{color:#f5f5f5;border-bottom-color:#404040}
html.dark #aln-dock-close{color:#a3a3a3}
html.dark #aln-dock-close:hover{color:#f5f5f5}
`;

/** main.js showSection(which): only the 3D viewer keeps the dock. */
export function keepDockOn(which, docked) {
  return !docked || which === "viewer";
}

export function initAlnDock({ ensureClashPanel, clashSection }) {
  const section = $("alnDockSection");
  const mount = $("aln-dock-mount");
  const btn = $("aln-btn-dock");
  if (!section || !mount) return null;
  if (!$("aln-dock-css")) {
    const st = document.createElement("style");
    st.id = "aln-dock-css";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  let docked = false;
  let busy = null;
  const modeApi = () => clashSection?.__clsMode || null;

  function setButton(on) {
    if (!btn) return;
    btn.toggleAttribute("active", on);
    btn.setAttribute("aria-checked", on ? "true" : "false");
  }

  /** Put the panel under the 3D view. Resolves true when shown. */
  async function open() {
    if (docked) return true;
    if (!isVisible($("viewer-3d-section"))) return false;
    await ensureClashPanel();
    const m = modeApi();
    if (!m) return false;
    // the previous bottom panel undocks first; a later claim undocks us
    await window.__bottomDock?.claim?.("structure", () => close());
    if (m.mode() !== "structure") m.setMode("structure");
    const panel = await m.structurePanel();
    const area = m.structureArea();
    if (!panel || !area) { window.__bottomDock?.release?.("structure"); return false; }
    mount.appendChild(area);
    docked = true;
    section.classList.remove("hidden");
    section.classList.add("flex", "aln-dock");
    section.style.display = "flex";
    setButton(true);
    panel.setDocked?.(true);
    panel.show();
    window.lucide?.createIcons?.();
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
    return true;
  }

  /** Hide the dock, park the 3D view, put the panel back on the Clash page. */
  function close() {
    if (!docked) return;
    docked = false;
    const m = modeApi();
    const panel = m?.structurePanelNow?.();
    panel?.park?.();
    panel?.setDocked?.(false);
    const area = m?.structureArea?.();
    if (area) m.restoreArea();
    section.classList.add("hidden");
    section.classList.remove("flex", "aln-dock");
    section.style.display = "";
    setButton(false);
    window.__bottomDock?.release?.("structure");
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  }

  if (btn) {
    btn.addEventListener("click", () => {
      document.getElementById("v3d-tools-menu")?.classList.add("closed");
      if (busy) return;
      if (docked) { close(); return; }
      busy = open().catch((err) => console.warn("[aln] dock failed", err)).finally(() => { busy = null; });
    });
  }
  $("aln-dock-close")?.addEventListener("click", () => close());

  window.__alnHideSection = (which) => {
    try { if (!keepDockOn(which, docked)) close(); } catch (err) { console.warn("[aln] dock hide failed", err); }
  };
  // any other nav entry closes the dock; the Clash page gets its panel back
  document.querySelectorAll("#app-sidebar nav .tab-btn").forEach((b) => {
    b.addEventListener("click", () => {
      if (!docked || b.disabled || b.id === "nav-viewer") return;
      close();
    });
  });
  window.addEventListener("viewer-mode-changed", (e) => { if (e.detail?.tablet) close(); });

  // drag the top edge to resize (same mechanics as the Compare dock)
  const handle = $("aln-dock-resizer");
  if (handle) {
    let startY = 0, startH = 0, dragging = false;
    handle.addEventListener("pointerdown", (e) => {
      if (!docked) return;
      dragging = true; startY = e.clientY; startH = section.getBoundingClientRect().height;
      try { handle.setPointerCapture(e.pointerId); } catch (_) { /* not capturable */ }
      e.preventDefault();
    });
    window.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const h = Math.max(160, Math.min(window.innerHeight * 0.85, startH + (startY - e.clientY)));
      section.style.setProperty("--aln-dock-h", h + "px");
    });
    window.addEventListener("pointerup", (e) => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch (_) { /* released */ }
      window.dispatchEvent(new Event("resize"));
    });
  }

  const api = { open, close, isOpen: () => docked };
  window.__alnDock = api;
  return api;
}

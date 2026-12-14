// ============================================================
// js/webifc/cls-mode.js - Clash Detection mode switch (P10 A6, D114)
// ------------------------------------------------------------
// "Clash | Structure check" next to the panel title, as the tabs in
// Compare. cls-panel.js only marks its page ([data-cls-page]), header row
// ([data-cls-head]), switch slot ([data-cls-modes]) and clash-only header
// buttons ([data-cls-clash-only]) and calls initClsMode(host).
//
// Areas are toggled by CSS on [data-cls-mode-now], so no clash element's
// own hidden state is touched: in Structure check mode every page child
// except the header row and the structure area is hidden; switching back
// shows the clash page exactly as it was. Both results stay in the store.
//
// The Structure check panel (aln-panel.js) is imported on first use; if it
// fails, the area shows the error and the clash mode works as before.
// Mode kept in this browser (liteaeco.cls.mode). Tablet: switch hidden.
// Event: window "cls-mode-changed" { mode }.
// Bridge (A9): window.__alnRestoreIssue(link | null), called by coo-bcf.js
// after an issue view is restored. link { pairKey, clashKey, kind }: switch
// to Structure check, load its panel, paint that finding (camera kept).
// null: take a finding painted for an earlier issue away.
// Bottom panel (A9b, aln-dock.js): api.structureArea() is the panel's node,
// moved under the 3D view and back with api.restoreArea();
// api.structurePanel() loads the panel, structurePanelNow() does not.
// ============================================================

export const CLS_MODE_BUILD = 3; // v3: structureArea / structurePanel / restoreArea for the bottom panel (aln-dock.js, P10 A9b); v2: window.__alnRestoreIssue (an issue raised on a Structure check finding repaints it; P10 A9); v1: first version (P10 A6)
export const CLS_MODES = ["clash", "structure"];
const LS_KEY = "liteaeco.cls.mode";
const STYLE_ID = "cls-mode-style";

function t(key, fallback, vars) {
  const d = (typeof window !== "undefined" && window.BASE_PAGE) || {};
  let v = d[key] || fallback;
  if (vars) v = String(v).replace(/\{(\w+)\}/g, (m, x) => (vars[x] != null ? String(vars[x]) : m));
  return v;
}
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Switch look copied from Compare (.cmp-seg, coo-diff-boot.js): that CSS is
// only injected with Compare, so it cannot be borrowed.
const CSS = `
[data-cls-page][data-cls-mode-now="structure"] > :not([data-cls-head]):not([data-cls-area="structure"]){display:none!important}
[data-cls-page]:not([data-cls-mode-now="structure"]) > [data-cls-area="structure"]{display:none!important}
[data-cls-page][data-cls-mode-now="structure"] [data-cls-clash-only]{display:none!important}
.cls-mode-seg{display:inline-flex;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden}
.cls-mode-seg button{border:0;border-right:1px solid #cbd5e1;background:#fff;color:#334155;font-size:12px;font-weight:600;padding:4px 10px;cursor:pointer;white-space:nowrap}
.cls-mode-seg button:last-child{border-right:0}
.cls-mode-seg button:hover{background:#f8fafc}
.cls-mode-seg button.cls-mode-on{background:#eff6ff;color:#1d4ed8}
html.dark .cls-mode-seg{border-color:#404040}
html.dark .cls-mode-seg button{background:#262626;color:#e5e5e5;border-color:#404040}
html.dark .cls-mode-seg button:hover{background:#1f1f1f}
html.dark .cls-mode-seg button.cls-mode-on{background:#1e3a5f;color:#bfdbfe}
.viewer-tablet [data-cls-modes]{display:none!important}
`;

export function savedMode(storage) {
  try {
    const v = (storage || globalThis.localStorage)?.getItem(LS_KEY);
    return CLS_MODES.includes(v) ? v : "clash";
  } catch { return "clash"; }
}

export function initClsMode(host) {
  const page = host.querySelector("[data-cls-page]");
  const slot = host.querySelector("[data-cls-modes]");
  if (!page || !slot) return null;
  if (!document.getElementById(STYLE_ID)) {
    const st = document.createElement("style");
    st.id = STYLE_ID;
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const LABEL = { clash: ["clsModeClash", "Clash"], structure: ["clsModeStructure", "Structure check"] };
  slot.innerHTML = `<div class="cls-mode-seg" role="tablist" aria-label="${esc(t("clsModeLabel", "Mode"))}" data-i18n-aria="clsModeLabel">${CLS_MODES.map((m) =>
    `<button type="button" role="tab" data-cls-mode="${m}" data-i18n="${LABEL[m][0]}">${esc(t(LABEL[m][0], LABEL[m][1]))}</button>`).join("")}</div>`;
  const area = document.createElement("div");
  area.setAttribute("data-cls-area", "structure");
  page.appendChild(area);

  let mode = null;
  let panel = null, loading = null;
  function ensurePanel() {
    if (panel || loading) return loading;
    loading = import("./aln-panel.js")
      .then((m) => { panel = m.initAlnPanel(area); return panel; })
      .catch((err) => {
        console.warn("[cls] Structure check failed to load", err);
        area.innerHTML = `<div class="px-3 py-2 rounded border border-red-200 bg-red-50 text-[11px] text-red-700">${esc(t("alnLoadFailed", "The Structure check could not load: {msg}", { msg: err?.message || err }))}</div>`;
        return null;
      })
      .finally(() => { loading = null; });
    return loading;
  }
  function setMode(next, { save = true } = {}) {
    if (!CLS_MODES.includes(next)) next = "clash";
    mode = next;
    page.setAttribute("data-cls-mode-now", next);
    for (const b of slot.querySelectorAll("[data-cls-mode]")) {
      const on = b.dataset.clsMode === next;
      b.classList.toggle("cls-mode-on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
    if (save) { try { localStorage.setItem(LS_KEY, next); } catch { /* private mode */ } }
    if (next === "structure") {
      const p = ensurePanel();
      if (panel) panel.show();
      else if (p) p.then((x) => x && mode === "structure" && x.show());
    }
    window.dispatchEvent(new CustomEvent("cls-mode-changed", { detail: { mode: next } }));
  }
  slot.addEventListener("click", (e) => {
    const b = e.target.closest("[data-cls-mode]");
    if (b && b.dataset.clsMode !== mode) setMode(b.dataset.clsMode);
  });
  setMode(savedMode(), { save: false });
  window.__alnRestoreIssue = async (link) => {
    if (!link) { if (panel) await panel.restoreIssue?.(null); return false; }
    if (mode !== "structure") setMode("structure");
    const p = panel || (await ensurePanel());
    return p ? !!(await p.restoreIssue?.(link)) : false;
  };
  const api = {
    mode: () => mode,
    setMode,
    structureArea: () => area,
    structurePanel: async () => panel || (await ensurePanel()) || panel,
    structurePanelNow: () => panel,
    // the node back as the last child of the Clash page (its own place)
    restoreArea: () => { if (area.parentNode !== page) page.appendChild(area); },
  };
  host.__clsMode = api;
  return api;
}

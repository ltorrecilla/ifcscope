// ============================================================
// coo-diff-panel.js — Compare models: the panel in #compareSection
// ------------------------------------------------------------
// C6: the former modal dialog moved inline; coo-diff-boot.js shows the
// section as a page (left nav) or a bottom dock (Additional tools).
// C7: header (A, B, Run, three 3D views, colour scheme D89, Clear, Close)
// and three tabs (D86):
//   Overview  kind cards, class, text, "Hide empty-value changes" (D85,
//             on), "Types" (D90, off); groups per kind, rows expand to
//             Property set / Name / Original value / New value with
//             Locate in Tree, Display properties, Show in 3D. Pages of
//             PAGE_SIZE rows per group.
//   Element   A and B side by side, every set and property; changed rows
//             tinted in the scheme's changed colour.
//   Tree      spatial trees of A and B side by side, coloured by kind,
//             lazily opened; a click shows the Element tab.
// Data:     coo-diff-model.js (pure). 3D: coo-diff-view.js.
// Contract: initDiffPanel(mount, { bridge, onClose, onShow3d }) once, from
//           coo-diff-boot.js. Returns { setLayout, show, refreshModels,
//           docked, clearView, focusTarget }.
// 3D:       only while docked. A run on the page keeps its report; the
//           dock paints the chosen view. Row click (dock) and Show in 3D
//           pick the view that shows the element, then frame it (D13).
// Exposes:  diffView() (one coo-diff-view.js instance per page; registers
//           the "compare" pick guard). Pure helper pickPair.
// ============================================================

import { runDiff } from "./coo-diff-run.js";
import { createDiffView, DIFF_SCHEMES, DIFF_VIEWS } from "./coo-diff-view.js";
import { buildDiffWorkbook, diffFileName } from "./coo-diff-excel.js";
import {
  KINDS, DEFAULT_FILTERS, UNPLACED, PAGE_SIZE,
  kindIndex, filterEntries, cardCounts, classOptions, changeRows,
  elementView, targetFor, treeRows, ancestorsOf,
  runBlock, runWarnings, runStale, elementSections, pickedElement,
} from "./coo-diff-model.js";

export const DIFF_PANEL_BUILD = 10; // v10: schemes DACH (was Swiss), US NCS, UK (P9 U7); v9: v9: 3D selection in step with the panel: a pick on model A or B selects the element in the trees, the Element tab and the Overview; a panel click makes a real viewer selection before framing (P9 U6); v8: v8: Overview kind groups as cards with a band in the kind colour (P9 U4b); v7: Element cards in the Structure Inspector look (MODEL banner, class line, grey set bands with counts), tree selection scrolled to the top of both trees, Overview kind headers as coloured badges, tabs Overview / Tree / Element (P9 U4); v6: Tree tab like the Structure Inspector (bands, class badges, tinted changed rows, selection and folding in step on both trees, expand / collapse all) and Element tab as two aligned cards with foldable property sets and Only changes (P9 U2, U3); v5: header like Model Insights (title, tab switch and summary left; 3D view, Clear, Export, X right; pair row below; X in the dock only) (P9 U1); v4: Excel export of the Overview (P9 C9, D88); v3: guards (Run disabled with its reason, D14), GlobalId churn and models-apart warnings, unloaded model, language switch (P9 C8); v2: header with 3D views and colour scheme, Overview / Element / Tree tabs, filters (P9 C7); v1: dialog content moved into #compareSection, page and dock layouts (P9 C6)

/** Model pair for the A / B selects: previous choice kept while loaded and distinct. */
export function pickPair(models, prev) {
  const ids = (models || []).map((m) => m.id);
  let a = prev && ids.includes(prev.a) ? prev.a : null;
  let b = prev && ids.includes(prev.b) && prev.b !== a ? prev.b : null;
  if (a == null) a = ids.find((id) => id !== b) ?? null;
  if (b == null) b = ids.find((id) => id !== a) ?? null;
  return { a, b };
}

// i18n: window.t (common.js) with the English text as fallback
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

function escH(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function guidsToLocal(model, guids) {
  if (!guids.length) return [];
  try {
    if (typeof model.getLocalIdsByGuids === "function") {
      const res = await model.getLocalIdsByGuids(guids);
      return (res || []).filter((v) => v !== null && v !== undefined);
    }
  } catch (err) {
    console.warn("[coo-diff] getLocalIdsByGuids failed", err);
  }
  return [];
}

// ------------------------------------------------------------
// 3D views (coo-diff-view.js), one per page. The pick guard registers on
// the shared bridge (C3); queued if main.js has not created it yet.
// ------------------------------------------------------------
let _view = null;
let _onViewReleased = () => { };
export function diffView() {
  if (_view) return _view;
  _view = createDiffView({
    bridge: window.__cooModels,
    paintOwner: window.__paintOwner,
    storage: (() => { try { return window.localStorage; } catch { return null; } })(),
    onReleased: () => _onViewReleased(),
  });
  if (window.__pickGuard) window.__pickGuard.set("compare", _view.pickGuard);
  else (window.__pendingPickGuards = window.__pendingPickGuards || []).push(["compare", _view.pickGuard]);
  return _view;
}

const KIND_TITLE = {
  added: () => tt("diffAddedB", "Added (only in B)"),
  removed: () => tt("diffRemovedA", "Removed (only in A)"),
  modified: () => tt("diffModified", "Modified"),
};
const KIND_LABEL = {
  added: () => tt("diffAdded", "Added"),
  removed: () => tt("diffRemoved", "Removed"),
  modified: () => tt("diffModified", "Modified"),
};
const VIEW_LABEL = {
  a: () => tt("diffViewA", "Model A"),
  b: () => tt("diffViewB", "Model B"),
  overlap: () => tt("diffViewOverlap", "Overlap"),
};

// status and warning texts by key: literal tt() calls so the English scan
// sees every key (messages travel as { key, fb, vars }, coo-diff-model.js)
const MSG = {
  diffNeedTwo: (v) => tt("diffNeedTwo", "Load at least two models (IFC Coordination mode) to compare.", v),
  diffPickTwo: (v) => tt("diffPickTwo", "Pick two different models.", v),
  diffNoFile: (v) => tt("diffNoFile", "File contents unavailable for one of the models (loaded from .frag?).", v),
  diffReadingA: (v) => tt("diffReadingA", "Reading A: {file}", v),
  diffReadingB: (v) => tt("diffReadingB", "Reading B: {file}", v),
  diffComparing: (v) => tt("diffComparing", "Comparing...", v),
  diffCounts: (v) => tt("diffCounts", "{a} elements in A, {b} in B.", v),
  diffFailed: (v) => tt("diffFailed", "Compare failed: {msg}", v),
  diffChurnWarn: (v) => tt("diffChurnWarn", "{pct} % of the elements exist in one model only. The GlobalIds may have been regenerated on export, so most changes show as removed and added.", v),
  diffOffsetWarn: (v) => tt("diffOffsetWarn", "A and B are {gap} m apart in 3D, so Overlap will not line up. Check the model positions.", v),
  diffExcelDone: (v) => tt("diffExcelDone", "Exported {file}.", v),
  diffExcelNoLib: (v) => tt("diffExcelNoLib", "Excel export is not available (SheetJS not loaded).", v),
  diffExcelFailed: (v) => tt("diffExcelFailed", "Excel export failed: {msg}", v),
  diffStale: (v) => tt("diffStale", "A model of this compare was unloaded. Run again to see the result in 3D.", v),
};
const msgText = (m) => (MSG[m.key] ? MSG[m.key](m.vars) : tt(m.key, m.fb, m.vars));

const VIEW_KEY = { a: "diffViewA", b: "diffViewB", overlap: "diffViewOverlap" };
const TAB_KEY = { overview: "diffTabOverview", element: "diffTabElement", tree: "diffTabTree" };
// U4: tab order Overview, Tree, Element
const TAB_LABEL = {
  overview: () => tt("diffTabOverview", "Overview"),
  tree: () => tt("diffTabTree", "Tree"),
  element: () => tt("diffTabElement", "Element"),
};
// literal keys so the English scan sees them (nameKey in coo-diff-view.js)
const SCHEME_NAME = {
  "swiss-standard": () => tt("diffSchemeDefault", "Default"), // id kept: stored choices stay valid
  swiss: () => tt("diffSchemeDach", "DACH"), // id kept: stored choices stay valid
  "us-ncs": () => tt("diffSchemeUsNcs", "US NCS"),
  uk: () => tt("diffSchemeUk", "UK"),
};

const BTN = "px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50";

export function initDiffPanel(mount, { bridge, onClose = () => { }, onShow3d = async () => false } = {}) {
  const view = diffView();
  let layout = "page";
  let pair = null;          // { a, b } chosen in the selects
  let last = null;          // { report, idA, idB, kinds } of the latest run
  let runCtl = null;        // AbortController of the running compare
  let tab = "overview";
  let filters = { ...DEFAULT_FILTERS, kinds: new Set(KINDS) };
  let pages = { added: 1, removed: 1, modified: 1 };
  let expanded = new Set(); // Overview rows open
  let current = null;       // guid shown in the Element tab
  let wantView = "overlap"; // 3D view to paint when docked
  const openA = new Set();
  const openB = new Set();
  const foldedSets = new Set(); // U3: property sets folded in the Element cards (both sides)
  let onlyChanges = false;      // U3: Element cards show changed rows only
  let status = null;        // { key, fb, vars, block? } shown in the status line (C8: re-rendered on a language switch)
  let warnings = [];        // [{ key, fb, vars }] of the latest run, plus the stale note

  mount.innerHTML = `
    <div class="cmp-panel flex flex-col flex-1 min-h-0 w-full">
      <!-- U1: header like Model Insights. Row 1: title, tabs, summary, 3D
           view, actions, X (dock only). Row 2: the pair to compare. -->
      <div class="cmp-head shrink-0" data-part="head">
        <div data-l="diffTitle" class="cmp-title">${escH(tt("diffTitle", "Compare models"))}</div>
        <div data-tabs class="cmp-seg hidden" role="tablist">
          ${Object.entries(TAB_LABEL).map(([k, label]) => `<button type="button" data-tab="${k}" data-l="${TAB_KEY[k]}" role="tab">${escH(label())}</button>`).join("")}
        </div>
        <div data-status class="cmp-sub" role="status"></div>
        <div class="cmp-spacer"></div>
        <div data-views class="cmp-seg" role="group" data-la="diffView3d" aria-label="${escH(tt("diffView3d", "3D view"))}">
          ${DIFF_VIEWS.map((v) => `<button type="button" data-view="${v}" data-l="${VIEW_KEY[v]}" disabled>${escH(VIEW_LABEL[v]())}</button>`).join("")}
        </div>
        <button type="button" data-clear class="cmp-btn hidden" disabled><i data-lucide="eraser"></i><span data-l="diffClear3d">${escH(tt("diffClear3d", "Clear 3D colors"))}</span></button>
        <button type="button" data-excel data-lt="diffExcelTip" class="cmp-btn" disabled
          title="${escH(tt("diffExcelTip", "Export the Overview (every filtered element and change) as an Excel file"))}"
          aria-label="${escH(tt("diffExcelTip", "Export the Overview (every filtered element and change) as an Excel file"))}"><i data-lucide="file-output"></i><span data-l="tbExport">${escH(tt("tbExport", "Export"))}</span></button>
        <button type="button" data-close data-lt="insClose" class="cmp-x hidden"
          title="${escH(tt("insClose", "Close"))}" aria-label="${escH(tt("insClose", "Close"))}"><i data-lucide="x"></i></button>
      </div>
      <div class="cmp-setup shrink-0" data-part="setup">
        <span class="cmp-side">A</span>
        <select data-a class="cmp-select cmp-model"></select>
        <span data-l="diffVs" class="cmp-sub">${escH(tt("diffVs", "vs"))}</span>
        <span class="cmp-side">B</span>
        <select data-b class="cmp-select cmp-model"></select>
        <button type="button" data-run class="cmp-btn cmp-primary"><i data-lucide="git-compare"></i><span data-l="diffCompare">${escH(tt("diffCompare", "Compare"))}</span></button>
        <div class="cmp-spacer"></div>
        <label class="inline-flex items-center gap-2"><span data-l="diffSchemeLabel" class="cmp-sub">${escH(tt("diffSchemeLabel", "Colours"))}</span>
          <select data-scheme class="cmp-select">
            ${DIFF_SCHEMES.map((s) => `<option value="${s.id}" data-l="${s.nameKey}">${escH(SCHEME_NAME[s.id]?.() ?? tt(s.nameKey, s.name))}</option>`).join("")}
          </select>
        </label>
      </div>
      <div data-warn class="px-4 py-1 text-[11px] shrink-0 hidden flex flex-col gap-0.5 text-amber-700 bg-amber-50 border-y border-amber-200"></div>
      <div data-pane="overview" class="flex-1 min-h-0 flex flex-col hidden">
        <div data-filters class="px-4 py-2 flex items-center gap-2 flex-wrap shrink-0 text-xs"></div>
        <div data-list class="flex-1 min-h-0 overflow-y-auto px-4 pb-2"></div>
      </div>
      <div data-pane="element" class="cmp-el-pane flex-1 min-h-0 overflow-y-auto hidden"></div>
      <!-- U2: two trees like the Structure Inspector (header band, class
           badge first, footer band); rows reuse its .tree-* classes -->
      <div data-pane="tree" class="flex-1 min-h-0 flex flex-col hidden">
        <div class="cmp-trees flex-1 min-h-0">
          ${["A", "B"].map((side) => `<div class="cmp-tree-col">
            <div class="cmp-band">
              <div class="cmp-band-title"><i data-lucide="folder-tree"></i><span data-l="${side === "A" ? "diffViewA" : "diffViewB"}">${escH(side === "A" ? tt("diffViewA", "Model A") : tt("diffViewB", "Model B"))}</span></div>
              <div data-tree-head="${side}" class="cmp-band-sub"></div>
            </div>
            <div data-tree="${side}" class="tree-pane cmp-tree-pane"></div>
          </div>`).join("")}
        </div>
        <div class="cmp-foot">
          <button type="button" data-tree-expand data-lt="treeExpandAll" class="cmp-foot-btn" title="${escH(tt("treeExpandAll", "Expand all"))}" aria-label="${escH(tt("treeExpandAll", "Expand all"))}"><i data-lucide="plus"></i></button>
          <button type="button" data-tree-collapse data-lt="treeCollapseAll" class="cmp-foot-btn" title="${escH(tt("treeCollapseAll", "Collapse all"))}" aria-label="${escH(tt("treeCollapseAll", "Collapse all"))}"><i data-lucide="minus"></i></button>
          <span class="cmp-spacer"></span>
          <span data-l="diffTreeHint" class="cmp-sub">${escH(tt("diffTreeHint", "Click a node to select it in both trees. Double-click for its properties."))}</span>
        </div>
      </div>
      <div class="px-4 py-1.5 border-t border-slate-200 shrink-0 text-xs">
        <span data-legend class="text-slate-400 flex items-center gap-3"></span>
      </div>
    </div>`;
  const $q = (s) => mount.querySelector(s);
  const scheme = () => view.scheme();
  const colorOf = (kind) => (kind ? scheme()[kind] : null);
  const dot = (hex) => `<span class="w-2 h-2 rounded-full shrink-0 inline-block" style="background:${hex || "transparent"}"></span>`;

  // ---------------- header ----------------
  const renderLegend = () => {
    const s = scheme();
    const item = (hex, label) => `<span class="inline-flex items-center gap-1">${dot(hex)}${escH(label)}</span>`;
    $q("[data-legend]").innerHTML = item(s.added, KIND_LABEL.added()) + item(s.removed, KIND_LABEL.removed()) + item(s.modified, KIND_LABEL.modified());
    $q("[data-scheme]").value = s.id;
  };
  const renderViews = () => {
    const cur = layout === "dock" ? view.current() : null;
    mount.querySelectorAll("[data-view]").forEach((b) => {
      b.disabled = !last || !!last.stale;
      const on = b.dataset.view === cur;
      b.classList.toggle("cmp-on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  };

  // ---------------- status, warnings, Run state (C8) ----------------
  function say(msg) { status = msg; renderStatus(); }
  function renderStatus() {
    $q("[data-status]").textContent = status ? msgText(status) : "";
  }
  function renderWarnings() {
    const el = $q("[data-warn]");
    el.innerHTML = warnings.map((w) => `<div>${escH(msgText(w))}</div>`).join("");
    el.classList.toggle("hidden", !warnings.length);
  }
  // D14 and same model: Run disabled with the reason as its title and status
  function updateRun() {
    const block = runBlock(pair, pair?.a ? bridge.raw(pair.a) : null, pair?.b ? bridge.raw(pair.b) : null);
    const run = $q("[data-run]");
    run.disabled = !!block || !!runCtl;
    if (block) {
      run.title = msgText(block);
      if (!runCtl) say({ ...block, block: true });
    } else {
      run.removeAttribute("title");
      if (status?.block) say(last ? countsMsg(last.report) : null);
    }
  }
  const countsMsg = (r) => ({ key: "diffCounts", fb: "{a} elements in A, {b} in B.", vars: { a: r.a.elements, b: r.b.elements } });

  function refreshModels() {
    const models = bridge?.list?.() || [];
    pair = pickPair(models, pair);
    const opts = (sel) => models.map((m) =>
      `<option value="${escH(m.id)}" ${m.id === sel ? "selected" : ""}>${escH(m.fileName)}${m.tag ? " [" + escH(m.tag) + "]" : ""}</option>`).join("");
    $q("[data-a]").innerHTML = opts(pair.a);
    $q("[data-b]").innerHTML = opts(pair.b);
    // a compared model was unloaded: 3D off, the lists stay readable
    if (last && !last.stale && runStale(models, last)) {
      last.stale = true;
      view.clear().catch((err) => console.warn("[coo-diff] clearing 3D after an unload failed", err));
      $q("[data-clear]").disabled = true;
      warnings = [...warnings, { key: "diffStale", fb: "A model of this compare was unloaded. Run again to see the result in 3D." }];
      renderWarnings();
    }
    updateRun();
    renderViews();
  }
  $q("[data-a]").addEventListener("change", (e) => { pair = { ...pair, a: e.target.value }; updateRun(); });
  $q("[data-b]").addEventListener("change", (e) => { pair = { ...pair, b: e.target.value }; updateRun(); });
  $q("[data-close]").addEventListener("click", () => onClose());
  $q("[data-clear]").addEventListener("click", async () => {
    await view.clear();
    $q("[data-clear]").disabled = true;
    renderViews();
  });
  // another tool took the paint: the view cleared itself
  _onViewReleased = () => { $q("[data-clear]").disabled = true; renderViews(); };

  $q("[data-scheme]").addEventListener("change", async (e) => {
    await view.setScheme(e.target.value); // repaints the shown view, kept per browser
    renderLegend();
    renderBody();
  });

  async function showView(v) {
    if (!last || last.stale) return false;
    wantView = v;
    if (layout !== "dock" && !(await onShow3d())) return false; // docking paints wantView
    view.setRun(last.report, last.idA, last.idB);
    const ok = await view.show(v);
    $q("[data-clear]").disabled = !view.current();
    renderViews();
    return ok;
  }
  $q("[data-views]").addEventListener("click", (e) => {
    const b = e.target.closest("[data-view]");
    if (b && !b.disabled) showView(b.dataset.view);
  });

  async function paintIfDocked() {
    if (layout !== "dock" || !last || last.stale) { renderViews(); return false; }
    view.setRun(last.report, last.idA, last.idB);
    const ok = await view.show(view.current() || wantView);
    $q("[data-clear]").disabled = !ok;
    renderViews();
    return ok;
  }

  // ---------------- run ----------------
  $q("[data-run]").addEventListener("click", async () => {
    const idA = $q("[data-a]").value;
    const idB = $q("[data-b]").value;
    const recA = bridge.raw(idA), recB = bridge.raw(idB);
    const block = runBlock({ a: idA, b: idB }, recA, recB);
    if (block) { say({ ...block, block: true }); return; }
    $q("[data-run]").disabled = true;
    try {
      runCtl = new AbortController();
      const phaseMsg = (p) =>
        p.phase === "a" ? { key: "diffReadingA", fb: "Reading A: {file}", vars: { file: p.fileName || "" } }
          : p.phase === "b" ? { key: "diffReadingB", fb: "Reading B: {file}", vars: { file: p.fileName || "" } }
            : { key: "diffComparing", fb: "Comparing..." };
      const report = await runDiff(recA.file, recB.file, {
        signal: runCtl.signal,
        onProgress: (p) => say(phaseMsg(p)),
      });
      last = { report, idA, idB, kinds: kindIndex(report) };
      pages = { added: 1, removed: 1, modified: 1 };
      expanded = new Set();
      current = null;
      openA.clear(); openB.clear();
      for (const g of report.a.tree?.roots || []) openA.add(g);
      for (const g of report.b.tree?.roots || []) openB.add(g);
      say(countsMsg(report));
      // GlobalId churn and models apart in 3D (C8)
      let gap = null;
      try { gap = bridge.pairGap?.(idA, idB) ?? null; } catch { gap = null; }
      warnings = runWarnings(report, gap);
      renderWarnings();
      $q("[data-tabs]").classList.remove("hidden");
      $q("[data-excel]").disabled = false;
      setTab("overview");
      // a new run replaces the old one in 3D too
      if (view.current()) await view.clear();
      await paintIfDocked();
    } catch (err) {
      if (err?.name === "AbortError") return; // panel closed: nothing to report
      console.error("[coo-diff] compare failed", err);
      say({ key: "diffFailed", fb: "Compare failed: {msg}", vars: { msg: err?.message || err } });
    } finally {
      runCtl = null;
      updateRun();
    }
  });

  // ---------------- tabs ----------------
  function setTab(next) {
    tab = next;
    mount.querySelectorAll("[data-tab]").forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("cmp-on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    mount.querySelectorAll("[data-pane]").forEach((p) => p.classList.toggle("hidden", !last || p.dataset.pane !== tab));
    renderBody();
  }
  $q("[data-tabs]").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (b) setTab(b.dataset.tab);
  });
  function renderBody() {
    if (!last) return;
    if (tab === "overview") { renderFilters(); renderList(); }
    else if (tab === "element") renderElement();
    else renderTrees();
  }

  // ---------------- 3D and navigation ----------------
  // frame one element: the view that shows it (D13), then its side
  async function frame(guid) {
    if (!last || last.stale) return;
    const kind = last.kinds.get(guid) || "unchanged";
    if (layout !== "dock") {
      wantView = targetFor(kind, null).view;
      if (!(await onShow3d())) return;
    }
    const t = targetFor(kind, view.current());
    if (view.current() !== t.view) await showView(t.view);
    await focusTarget({ modelId: t.side === "A" ? last.idA : last.idB, guid });
  }
  // U6: the element becomes the viewer selection in the model that shows
  // it (active model switched first, as Model Insights does), so the
  // Structure Inspector and Properties follow; then the camera frames it.
  // The pick guard may refuse an element the view does not paint: the
  // frame still happens.
  async function focusTarget({ modelId, guid }) {
    const rec = bridge.raw(modelId);
    if (!rec?.model) return;
    const ids = await guidsToLocal(rec.model, [guid]);
    if (!ids.length) return;
    if (typeof window.selectByExpressID === "function") {
      const active = (bridge.list?.() || []).find((m) => m.active);
      if (active?.id !== modelId && bridge.setActive) {
        bridge.setActive(modelId);
        await bridge.activeSettled?.();
      }
      window.selectByExpressID(ids[0], "coo-diff");
    }
    bridge.focus(modelId, ids);
  }
  // U6: 3D -> panel. A pick in the 3D view (enriched qcp-selection: model
  // and GlobalId) on model A or B of the run selects that element here:
  // both trees (path opened, row on top), the Element tab, the Overview
  // row. Dock only (the page has no 3D). The echo of the panel's own
  // selection names the element already current and changes nothing.
  function showPicked(guid) {
    current = guid;
    if (tab === "tree") { selectInTrees(guid); return; }
    // the trees open its path now, so the Tree tab shows it later
    for (const side of ["A", "B"]) ancestorsOf(treeOf(side), guid)?.forEach((g) => openOf(side).add(g));
    if (tab === "element") { renderElement(); return; }
    renderList();
    $q(`[data-list] [data-row][data-guid="${CSS.escape(guid)}"]`)?.scrollIntoView({ block: "nearest" });
  }
  window.addEventListener("qcp-selection", (e) => {
    if (layout !== "dock" || !mount.isConnected || !mount.offsetParent) return;
    const hit = pickedElement(last, e.detail);
    if (!hit || hit.guid === current) return;
    showPicked(hit.guid);
  });
  function showProps(guid) { current = guid; setTab("element"); }
  // Locate in Tree: the Tree tab with the element selected and shown on both sides
  function locate(guid) {
    setTab("tree");
    selectInTrees(guid);
  }

  // ---------------- Overview ----------------
  function activeFilters() {
    return { ...filters, kinds: filters.kinds.size === KINDS.length ? null : filters.kinds };
  }
  function cardsHtml() {
    const counts = cardCounts(last.report, activeFilters());
    const card = (k) => {
      const on = filters.kinds.has(k);
      const c = counts[k];
      const n = c.shown === c.all ? `${c.shown}` : `${c.shown} / ${c.all}`;
      return `<button data-card="${k}" aria-pressed="${on}" title="${escH(tt("diffCardTip", "{shown} shown, {all} in total", c))}"
        class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border ${on ? "border-slate-400 bg-white" : "border-slate-200 opacity-50"}">
        ${dot(colorOf(k))}<span class="font-semibold text-slate-700">${escH(KIND_LABEL[k]())}</span><span class="text-slate-500">${n}</span></button>`;
    };
    return KINDS.map(card).join("");
  }
  // the text box keeps its focus: only the cards follow the typing
  const updateCards = () => { const c = $q("[data-cards]"); if (c) c.innerHTML = cardsHtml(); };
  function renderFilters() {
    const r = last.report;
    const f = activeFilters();
    const classes = classOptions(r, f);
    if (filters.cls && !classes.includes(filters.cls)) filters.cls = "";
    $q("[data-filters]").innerHTML = `
      <span data-cards class="inline-flex items-center gap-2 flex-wrap">${cardsHtml()}</span>
      <select data-cls class="bg-white border border-slate-300 rounded p-1 text-xs max-w-[12rem]">
        <option value="">${escH(tt("diffAllClasses", "All classes"))}</option>
        ${classes.map((c) => `<option value="${escH(c)}" ${c === filters.cls ? "selected" : ""}>${escH(c)}</option>`).join("")}
      </select>
      <input data-text type="search" value="${escH(filters.text)}" placeholder="${escH(tt("diffSearchPh", "Search name, class or GlobalId"))}"
        class="bg-white border border-slate-300 rounded px-2 py-1 text-xs flex-1 min-w-[10rem] max-w-[18rem]">
      <label class="inline-flex items-center gap-1 text-slate-600" title="${escH(tt("diffHideEmptyTip", "Hide changes where both values are empty or a placeholder such as UNDEFINED"))}">
        <input data-hide-empty type="checkbox" ${filters.hideEmpty ? "checked" : ""}>${escH(tt("diffHideEmpty", "Hide empty-value changes"))}</label>
      <label class="inline-flex items-center gap-1 text-slate-600" title="${escH(tt("diffTypesTip", "Show type objects (no shape, not in the spatial tree)"))}">
        <input data-types type="checkbox" ${filters.types ? "checked" : ""}>${escH(tt("diffTypes", "Types"))}</label>`;
  }
  const filtersEl = $q("[data-filters]");
  filtersEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-card]");
    if (!b) return;
    const k = b.dataset.card;
    if (filters.kinds.has(k)) filters.kinds.delete(k); else filters.kinds.add(k);
    renderFilters(); renderList();
  });
  filtersEl.addEventListener("change", (e) => {
    if (e.target.matches("[data-cls]")) filters.cls = e.target.value;
    else if (e.target.matches("[data-hide-empty]")) filters.hideEmpty = e.target.checked;
    else if (e.target.matches("[data-types]")) filters.types = e.target.checked;
    else return;
    pages = { added: 1, removed: 1, modified: 1 };
    renderFilters(); renderList();
  });
  filtersEl.addEventListener("input", (e) => {
    if (!e.target.matches("[data-text]")) return;
    filters.text = e.target.value;
    pages = { added: 1, removed: 1, modified: 1 };
    updateCards();
    renderList();
  });

  function changesTable(guid) {
    const rows = changeRows(last.report, guid, { hideEmpty: filters.hideEmpty });
    if (!rows.length) return `<p class="text-slate-400 italic text-[11px] py-1">${escH(tt("diffNoChanges", "No property changes (only empty values)."))}</p>`;
    return `
      <table class="w-full text-[11px] text-slate-600 table-fixed">
        <thead><tr class="text-left text-[10px] uppercase text-slate-400">
          <th class="py-0.5 pr-2 w-1/4">${escH(tt("diffColSet", "Property set"))}</th><th class="py-0.5 pr-2 w-1/4">${escH(tt("diffColName", "Name"))}</th>
          <th class="py-0.5 pr-2 w-1/4">${escH(tt("diffColOld", "Original value"))}</th><th class="py-0.5 w-1/4">${escH(tt("diffColNew", "New value"))}</th></tr></thead>
        <tbody>${rows.map((c) => `
          <tr class="border-t border-slate-100 align-top">
            <td class="py-0.5 pr-2 truncate" title="${escH(c.set)}">${escH(c.set)}</td>
            <td class="py-0.5 pr-2 truncate font-medium" title="${escH(c.prop)}">${escH(c.prop)}</td>
            <td class="py-0.5 pr-2 break-words">${escH(c.a ?? "")}</td>
            <td class="py-0.5 break-words">${escH(c.b ?? "")}</td>
          </tr>`).join("")}</tbody>
      </table>`;
  }

  function renderList() {
    const host = $q("[data-list]");
    const groups = filterEntries(last.report, activeFilters());
    const parts = [];
    for (const k of KINDS) {
      if (!filters.kinds.has(k)) continue;
      const arr = groups[k];
      const limit = pages[k] * PAGE_SIZE;
      const rows = arr.slice(0, limit).map((e) => {
        const open = expanded.has(e.guid);
        return `
        <div class="border-b border-slate-100" data-entry="${escH(e.guid)}">
          <div data-row data-guid="${escH(e.guid)}" class="flex items-center gap-2 px-2 py-1 text-xs hover:bg-slate-50 cursor-pointer ${current === e.guid ? "bg-slate-100" : ""}">
            <i data-lucide="${open ? "chevron-down" : "chevron-right"}" class="w-3 h-3 text-slate-400 shrink-0"></i>
            ${dot(colorOf(k))}
            <span class="flex-1 min-w-0 truncate font-medium text-slate-700">${escH(e.name || tt("diffUnnamed", "(unnamed)"))}</span>
            <span class="text-[10px] text-slate-400 shrink-0 max-w-[10rem] truncate">${escH(e.cls)}</span>
            ${k === "modified" ? `<span class="text-[10px] text-slate-400 shrink-0">${escH(tt("diffNChanges", "{n} change(s)", { n: e.changeCount }))}</span>` : ""}
          </div>
          ${open ? `<div class="pl-7 pr-2 pb-2">
            ${k === "modified" ? changesTable(e.guid) : ""}
            <div class="flex items-center gap-2 pt-1 text-[11px]">
              <button data-locate="${escH(e.guid)}" class="${BTN}">${escH(tt("diffLocate", "Locate in Tree"))}</button>
              <button data-props="${escH(e.guid)}" class="${BTN}">${escH(tt("diffShowProps", "Display properties"))}</button>
              ${e.isType ? "" : `<button data-show3d="${escH(e.guid)}" class="${BTN}">${escH(tt("diffShow3d", "Show in 3D"))}</button>`}
            </div></div>` : ""}
        </div>`;
      }).join("");
      const more = arr.length - limit;
      parts.push(`
        <div class="cmp-kind-card" style="--k:${colorOf(k)}">
          <div class="cmp-kind-head">${dot(colorOf(k))}<span class="truncate">${escH(KIND_TITLE[k]())}</span><span class="cmp-kind-n">${arr.length}</span></div>
          <div>${rows || `<p class="text-slate-400 italic text-xs px-3 py-2">${escH(tt("diffNone", "None."))}</p>`}</div>
          ${more > 0 ? `<div class="px-3 py-1.5"><button data-more="${k}" class="${BTN} text-[11px]">${escH(tt("diffShowMore", "Show {n} more", { n: Math.min(more, PAGE_SIZE) }))}</button></div>` : ""}
        </div>`);
    }
    host.innerHTML = parts.join("") || `<p class="text-slate-400 italic text-xs py-2">${escH(tt("diffNoMatch", "No elements match the filters."))}</p>`;
    window.lucide?.createIcons?.();
  }
  $q("[data-list]").addEventListener("click", async (e) => {
    const t = e.target;
    const more = t.closest("[data-more]");
    if (more) { pages[more.dataset.more]++; renderList(); return; }
    const loc = t.closest("[data-locate]");
    if (loc) { locate(loc.dataset.locate); return; }
    const pr = t.closest("[data-props]");
    if (pr) { showProps(pr.dataset.props); return; }
    const s3 = t.closest("[data-show3d]");
    if (s3) { await frame(s3.dataset.show3d); return; }
    const row = t.closest("[data-row]");
    if (!row) return;
    const g = row.dataset.guid;
    if (expanded.has(g)) expanded.delete(g); else expanded.add(g);
    current = g;
    renderList();
    // dock: the row frames its element (D13); the page only expands
    const entry = [...last.report.added, ...last.report.removed, ...last.report.modified].find((x) => x.guid === g);
    if (layout === "dock" && !entry?.isType) await frame(g);
  });

  // ---------------- Element (U3) ----------------
  // Header (name, class and GlobalId, kind badge) and two cards side by
  // side, one grid so the A and B rows stay aligned and scroll together.
  // Property sets fold on both sides; changed rows carry a bar and a tint
  // in the scheme's changed colour.
  const TOP_LABEL = {
    globalId: () => tt("diffGlobalId", "GlobalId"),
    class: () => tt("diffClass", "Class"),
    name: () => tt("diffColName", "Name"),
  };
  function renderElement() {
    const host = mount.querySelector('[data-pane="element"]');
    const ev = current ? elementView(last.report, current) : null;
    if (!ev) {
      host.innerHTML = `<p class="text-slate-400 italic text-xs py-2">${escH(tt("diffPickElement", "Pick an element in the Overview or the Tree."))}</p>`;
      return;
    }
    const sec = elementSections(ev, { onlyChanges });
    const hex = scheme().modified;
    const kindHex = colorOf(ev.kind === "unchanged" ? null : ev.kind);
    const badge = ev.kind === "unchanged"
      ? `<span class="cmp-badge">${escH(tt("diffUnchanged", "Unchanged"))}</span>`
      : `<span class="cmp-badge" style="background:${kindHex}26;color:${kindHex};border-color:${kindHex}66">${escH(KIND_LABEL[ev.kind]())}</span>`;
    const notSet = `<span class="cmp-prop-empty">${escH(tt("diffNotSet", "Not set"))}</span>`;
    const val = (v) => (v == null ? notSet : escH(v));
    // one aligned row: a cell for A and a cell for B
    const cells = (key, a, b, changed, first = false) => ["A", "B"].map((side) => {
      const has = side === "A" ? sec.inA : sec.inB;
      const v = side === "A" ? a : b;
      const style = changed && has ? ` style="--cmp-ch:${hex}"` : "";
      const body = has ? `<span class="cmp-prop-key" title="${escH(key)}">${escH(key)}</span><span class="cmp-prop-val" title="${escH(v ?? "")}">${val(v)}</span>`
        : first ? `<span class="cmp-prop-missing">${escH(side === "A" ? tt("diffNotInA", "Not in A") : tt("diffNotInB", "Not in B"))}</span>` : "";
      return `<div class="cmp-cell cmp-prop-row${changed && has ? " cmp-prop-changed" : ""}"${style}>${body}</div>`;
    }).join("");
    // U4: the Structure Inspector's Element Properties look: grey MODEL
    // banner, then one card per group (identity rows, then each property set
    // with a grey title band and its row count), cards spaced apart
    const pair = (html) => html + html;
    const parts = [];
    parts.push(["A", "B"].map((side) => {
      const file = side === "A" ? last.report.a.fileName : last.report.b.fileName;
      return `<div class="cmp-banner"><span class="cmp-banner-side" data-l="${side === "A" ? "diffViewA" : "diffViewB"}">${escH(side === "A" ? tt("diffViewA", "Model A") : tt("diffViewB", "Model B"))}</span><span class="cmp-banner-file" title="${escH(file)}">${escH(file)}</span></div>`;
    }).join(""));
    sec.top.forEach((r, i) => parts.push(cells(TOP_LABEL[r.key](), r.a, r.b, r.changed, i === 0).split('class="cmp-cell cmp-prop-row').join(`class="cmp-cell${i === 0 ? " cmp-sec-open" : ""} cmp-prop-row`)));
    parts.push(pair(`<div class="cmp-cell cmp-sec-end"></div>`));
    for (const s of sec.sections) {
      const closed = foldedSets.has(s.set);
      parts.push(pair(`<div class="cmp-gap"></div>`));
      parts.push(pair(`<button type="button" data-fold="${escH(s.set)}" class="cmp-cell cmp-sec-open cmp-prop-set${closed ? " cmp-folded" : ""}" aria-expanded="${!closed}"><span class="cmp-caret">&#9662;</span><span class="cmp-prop-set-name" title="${escH(s.set)}">${escH(s.set)}</span><span class="cmp-prop-set-count">(${s.rows.length})</span>${s.changed ? `<span class="cmp-prop-set-n" style="background:${hex}26;color:${hex}">${s.changed}</span>` : ""}</button>`));
      if (!closed) for (const r of s.rows) parts.push(cells(r.prop, r.a, r.b, r.changed));
      parts.push(pair(`<div class="cmp-cell cmp-sec-end${closed ? " cmp-sec-end-folded" : ""}"></div>`));
    }
    host.innerHTML = `
      <div class="cmp-el-head">
        <div class="min-w-0">
          <div class="cmp-el-class">${escH(ev.clsB ?? ev.clsA ?? "")}</div>
          <div class="cmp-el-name" title="${escH(ev.nameB ?? ev.nameA ?? "")}">${escH(ev.nameB ?? ev.nameA ?? tt("diffUnnamed", "(unnamed)"))}</div>
          <div class="cmp-el-sub">${escH(ev.guid)}</div>
        </div>
        <span class="cmp-spacer"></span>
        ${badge}
      </div>
      <div class="cmp-el-tools">
        <label class="inline-flex items-center gap-1 cmp-sub"><input data-only-changes type="checkbox" ${onlyChanges ? "checked" : ""}><span>${escH(tt("diffOnlyChanges", "Only changes"))}</span></label>
        <span class="cmp-spacer"></span>
        <button type="button" data-locate="${escH(ev.guid)}" class="cmp-btn"><i data-lucide="list-tree"></i>${escH(tt("diffLocate", "Locate in Tree"))}</button>
        <button type="button" data-show3d="${escH(ev.guid)}" class="cmp-btn"><i data-lucide="box"></i>${escH(tt("diffShow3d", "Show in 3D"))}</button>
      </div>
      <div class="cmp-cards">${parts.join("")}</div>`;
    window.lucide?.createIcons?.();
  }
  mount.querySelector('[data-pane="element"]').addEventListener("change", (e) => {
    if (e.target.matches("[data-only-changes]")) { onlyChanges = e.target.checked; renderElement(); }
  });
  mount.querySelector('[data-pane="element"]').addEventListener("click", async (e) => {
    const fold = e.target.closest("[data-fold]");
    if (fold) {
      const s = fold.dataset.fold;
      if (foldedSets.has(s)) foldedSets.delete(s); else foldedSets.add(s);
      renderElement();
      return;
    }
    const loc = e.target.closest("[data-locate]");
    if (loc) { locate(loc.dataset.locate); return; }
    const s3 = e.target.closest("[data-show3d]");
    if (s3) await frame(s3.dataset.show3d);
  });

  // ---------------- Tree (U2) ----------------
  // Two trees like the Structure Inspector. A click selects the element in
  // both trees (path opened, scrolled into view); opening or closing a
  // node does the same on the other side when it has that node; a
  // double-click shows the Element tab (in the dock the click also frames).
  const treeOf = (side) => (side === "A" ? last.report.a.tree : last.report.b.tree);
  const openOf = (side) => (side === "A" ? openA : openB);
  const shortCls = (cls) => String(cls || "").replace(/^IFC/, "");
  function renderTrees() {
    const rep = last.report;
    for (const side of ["A", "B"]) {
      $q(`[data-tree-head="${side}"]`).textContent = side === "A" ? rep.a.fileName : rep.b.fileName;
      const rows = treeRows(treeOf(side), {
        report: rep, kinds: last.kinds, side, open: openOf(side),
        types: filters.types, hideEmpty: filters.hideEmpty,
      });
      $q(`[data-tree="${side}"]`).innerHTML = rows.map((r) => {
        const placed = r.guid !== UNPLACED;
        const label = placed ? (r.name || r.cls) : tt("diffNotPlaced", "Not in the spatial tree");
        const sel = r.guid === current;
        const hex = colorOf(r.kind);
        const tint = hex && !sel ? `background:${hex}24;` : "";
        return `<div data-guid="${escH(r.guid)}" class="tree-row cmp-tree-row${sel ? " selected" : ""}${r.kind ? " cmp-changed" : ""}" style="padding-left:${6 + r.depth * 16}px;${tint}">
          <span ${r.hasChildren ? "data-toggle" : ""} class="tree-toggle ${r.hasChildren ? "has-children" : "empty"}${r.open ? " expanded" : ""}">&#9654;</span>
          ${placed && r.cls ? `<span class="tree-type" title="${escH(r.cls)}">${escH(shortCls(r.cls))}</span>` : ""}
          <span class="tree-name${placed ? "" : " tree-group-name"}"${hex ? ` style="color:${hex}"` : ""} title="${escH(label)}">${escH(label)}</span>
          ${r.below && !r.open ? `<span class="tree-type tree-count cmp-below" title="${escH(tt("diffChangedBelow", "{n} changed below", { n: r.below }))}">${r.below}</span>` : ""}
        </div>`;
      }).join("");
    }
  }
  // open the element's path in both trees, render, scroll both rows into view
  // U4: the selected row is scrolled to the top of both trees
  function selectInTrees(guid) {
    current = guid;
    for (const side of ["A", "B"]) {
      const path = ancestorsOf(treeOf(side), guid);
      if (path) path.forEach((g) => openOf(side).add(g));
    }
    renderTrees();
    for (const side of ["A", "B"]) {
      const pane = $q(`[data-tree="${side}"]`);
      const row = pane.querySelector(`[data-guid="${CSS.escape(guid)}"]`);
      if (row) pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - 4;
    }
  }
  // a node opened or closed on one side follows on the other when it exists there
  function toggleNode(side, g) {
    const open = openOf(side);
    const willOpen = !open.has(g);
    for (const s of ["A", "B"]) {
      if (s !== side && g !== UNPLACED && !treeOf(s)?.nodes?.has(g)) continue;
      if (willOpen) openOf(s).add(g); else openOf(s).delete(g);
    }
    renderTrees();
  }
  for (const side of ["A", "B"]) {
    const host = $q(`[data-tree="${side}"]`);
    host.addEventListener("click", (e) => {
      const row = e.target.closest("[data-guid]");
      if (!row) return;
      const g = row.dataset.guid;
      if (e.target.closest("[data-toggle]") || g === UNPLACED) { toggleNode(side, g); return; }
      selectInTrees(g);
      if (layout === "dock") frame(g); // the page has no 3D
    });
    host.addEventListener("dblclick", (e) => {
      const row = e.target.closest("[data-guid]");
      if (!row || row.dataset.guid === UNPLACED || e.target.closest("[data-toggle]")) return;
      current = row.dataset.guid;
      setTab("element");
    });
  }
  $q("[data-tree-expand]").addEventListener("click", () => {
    if (!last) return;
    for (const side of ["A", "B"]) {
      const tree = treeOf(side);
      for (const [g, nd] of tree?.nodes || []) if (nd.children?.length) openOf(side).add(g);
      if (tree?.unplaced?.length) openOf(side).add(UNPLACED);
    }
    renderTrees();
  });
  $q("[data-tree-collapse]").addEventListener("click", () => {
    if (!last) return;
    openA.clear(); openB.clear();
    renderTrees();
  });

  // ---------------- Excel (C9, D88) ----------------
  // every element the Overview filters keep, with A and B values; the
  // report stays readable after a model is unloaded, so export does too
  $q("[data-excel]").addEventListener("click", async () => {
    if (!last) return;
    const XLSX = window.XLSX;
    if (!XLSX?.utils || typeof XLSX.writeFile !== "function") { say({ key: "diffExcelNoLib" }); return; }
    try {
      let projectRows = [];
      try { projectRows = (await import("./coo-excel-info.js")).projectInfoRows(); } catch (err) { console.warn("[coo-diff] project info for Excel failed", err); }
      const info = window.__cooProject?.getInfo?.() || {};
      const project = [info.number, info.title].filter((x) => x && String(x).trim()).join("_");
      const date = new Date();
      const wb = buildDiffWorkbook(XLSX, {
        report: last.report,
        filters: activeFilters(),
        scheme: view.scheme(),
        info: { date },
        projectRows,
        labels: { t: tt },
      });
      const file = diffFileName({ date, project, a: last.report.a.fileName, b: last.report.b.fileName });
      XLSX.writeFile(wb, file, { bookType: "xlsx", compression: true });
      say({ key: "diffExcelDone", vars: { file } });
    } catch (err) {
      console.error("[coo-diff] Excel export failed", err);
      say({ key: "diffExcelFailed", vars: { msg: err?.message || err } });
    }
  });

  // ---------------- language switch (C8) ----------------
  function relabel() {
    mount.querySelectorAll("[data-l]").forEach((el) => { el.textContent = tt(el.dataset.l, el.textContent); });
    mount.querySelectorAll("[data-la]").forEach((el) => el.setAttribute("aria-label", tt(el.dataset.la, el.getAttribute("aria-label"))));
    mount.querySelectorAll("[data-lt]").forEach((el) => {
      const s = tt(el.dataset.lt, el.title);
      el.title = s;
      el.setAttribute("aria-label", s);
    });
    renderStatus();
    renderWarnings();
    renderLegend();
    updateRun();
    renderBody();
  }
  document.addEventListener("languageLoaded", () => { if (mount.isConnected) relabel(); });

  renderLegend();
  refreshModels();
  renderViews();

  return {
    /** "page" (left nav, full width) or "dock" (bottom panel over the viewer). */
    async setLayout(next) {
      layout = next === "dock" ? "dock" : "page";
      mount.querySelector(".cmp-panel").classList.toggle("cmp-layout-dock", layout === "dock");
      $q("[data-close]").classList.toggle("hidden", layout !== "dock"); // like Insights: the page closes through the left nav
      $q("[data-clear]").classList.toggle("hidden", layout !== "dock"); // no 3D on the page: nothing to clear
      if (layout === "dock") await paintIfDocked();
      else renderViews();
    },
    show() { refreshModels(); renderLegend(); renderViews(); window.lucide?.createIcons?.(); },
    refreshModels,
    docked: () => layout === "dock",
    /** Compare closed: cancel a running compare, clear the 3D view (D84). */
    async clearView() {
      runCtl?.abort();
      await view.clear();
      $q("[data-clear]").disabled = true;
      renderViews();
    },
    focusTarget,
  };
}

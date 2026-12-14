// ============================================================
// js/webifc/aln-panel.js - Structure check area of Clash Detection
// (P10 A6)
// ------------------------------------------------------------
// Shown by cls-mode.js when the "Structure check" mode is on. Contract:
//   initAlnPanel(area) -> { show() }   once; show() refreshes on each switch
//
// Setup: ARC and STR pickers (D106: defaults from discipline tags or file
// names, swap button), tolerance (D8: 20 mm minimum), openings under a size
// ignored (D117), "Only load-bearing walls" (D101). Run reads both IFC
// files in the worker (aln-run.js), checks them (aln-check.js) and merges
// the findings into the clash store (cls-store.js mergeStructureRun), so
// statuses survive reruns. Settings fold behind a gear (summary line).
// Results (P10 U1-U6): three group tiles (aln-groups.js; a tile filters
// the list; the storey x kind table behind "By storey"), the 3D bar
// (colours in the view tooltips; Review findings primary) and Findings
// ("..." menu: Create issues, Export .xlsx; Group + Storey, the rest under
// "More filters"; rows: kind dot, element, storey, measure, status tag;
// status is set in the review walk). A new run opens on the first group
// with open findings.
//
// View-only projects (clsSeeOnly) may look and filter, not run or decide.
// 3D (A7, aln-view.js): Off / Architecture / Structure / Overlap paints the
// listed findings that are not Resolved; a row click frames the finding; a
// picked element marks its rows. Leaving the mode clears the paint, coming
// back shows the same view again.
// Review (A8, aln-review.js): "Review findings" opens the viewer and walks
// the listed findings; the Overview counts "reviewed" per storey
// (cls-review.js rule).
// Bottom panel (A9b, aln-dock.js): the same area moves under the 3D view;
// setDocked(true) hides the options card (run from the Clash page);
// park() takes the 3D view away until the next show(). The toolbar's
// Clash Review opens the walk through toggleReview() in this mode.
// Issues (A10b): "Create issues" groups the listed findings (D109) into
// issues made in one batch with view, snapshot and the "Structure check"
// label; edit rights (D110). A run notes linked issues whose findings
// vanished (D111).
// Bridges: window.__cooModels (list, raw(id).file), __paintOwner, __alnMarks,
// __pickGuard, __clsZonesView.projectOffset. Events: cls-changed,
// coo-models-changed, cls-mode-changed, qcp-selection, languageLoaded.
// ============================================================

import { readModels } from "./aln-run.js";
import { checkStructure, overviewTable, measureText, defaultRoles, ALN_DEFAULTS, ALN_KINDS, issueDraft, ALN_ISSUE_LABEL } from "./aln-check.js";
import { openIssueBatch, noteVanishedIssues } from "./cls-issues-ui.js";
import { ALN_GROUPS, groupOf, groupCounts, defaultGroup } from "./aln-groups.js";
import { statusMap } from "./cls-issues.js";
import { ALN_MIN_TOLERANCE } from "./aln-openings.js";
import { getClsStore, structureKeyOf, CLS_STATUSES } from "./cls-store.js";
import { ensureEditorStyle } from "./cls-rules-editor.js";
import { clsSeeOnly } from "./cls-panel.js";
import { createStructureView, ALN_COLORS } from "./aln-view.js";
import { initAlnReview } from "./aln-review.js";
import { reviewProgress, liveIssueIndex, issueKeyOf } from "./cls-review.js";

const PANEL_CSS = `
.aln-row{cursor:pointer}
.aln-in-dock [data-aln-opts],.aln-in-dock [data-aln-help-box],.aln-in-dock [data-aln-gear]{display:none!important}
.aln-in-dock [data-aln-opts-sum]{display:block!important}
[data-aln-gear][aria-expanded="true"]{background:#f1f5f9}
.aln-tile{border:1px solid #e2e8f0;border-radius:6px;padding:8px 12px;text-align:left;background:transparent}
.aln-tile:hover:not(:disabled){border-color:#93c5fd}
.aln-tile[aria-pressed="true"]{border-color:#3b82f6;background:#eff6ff}
.aln-tile:disabled{opacity:.5;cursor:default}
html.dark .aln-tile{border-color:#404040}
html.dark .aln-tile[aria-pressed="true"]{border-color:#3b82f6;background:#1e3a5f}
[data-aln-bystorey] svg{transition:transform .15s}
.aln-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:0}
.aln-tag{display:inline-block;padding:0 4px;border-radius:4px;border:1px solid;font-size:10px;line-height:15px;margin-left:4px}
[data-aln-acts][aria-expanded="true"],[data-aln-more-f][aria-expanded="true"]{background:#f1f5f9}
html.dark [data-aln-acts][aria-expanded="true"],html.dark [data-aln-more-f][aria-expanded="true"]{background:#262626}
[data-aln-more-pop]{left:0;right:auto;top:30px;min-width:230px;padding:10px}
[data-aln-more-pop] .cre-input{width:100%}
[data-aln-more-pop] [data-f-reset]{display:inline-block;width:auto;border:1px solid #cbd5e1}
html.dark [data-aln-more-pop] [data-f-reset]{border-color:#525252}
[data-aln-bystorey][aria-expanded="true"] svg{transform:rotate(90deg)}
html.dark [data-aln-gear][aria-expanded="true"]{background:#262626}
.aln-in-dock [data-aln]>*+*{margin-top:10px!important}
.aln-in-dock [data-aln] .p-4{padding:10px 12px}
.aln-row:hover{background:#f8fafc}
.aln-row.aln-row-sel{background:#eff6ff}
html.dark .aln-row:hover{background:#262626}
html.dark .aln-row.aln-row-sel{background:#1e3a5f}
`;
function ensurePanelStyle() {
  if (document.getElementById("aln-panel-style")) return;
  const st = document.createElement("style");
  st.id = "aln-panel-style";
  st.textContent = PANEL_CSS;
  document.head.appendChild(st);
}
const VIEW_LABEL = {
  "": ["alnViewOff", "Off"],
  arc: ["alnViewArc", "Architecture"],
  str: ["alnViewStr", "Structure"],
  overlap: ["alnViewOverlap", "Overlap"],
};
// D123: the legend lives in the tooltips; colours as aln-view.js paints them
const VIEW_TIP = {
  "": ["alnViewOffTip", "No check colours in 3D."],
  arc: ["alnViewArcTip", "Load-bearing ARC elements. Red: missing in STR. Yellow: opening differs."],
  str: ["alnViewStrTip", "STR model. Green: extra in STR. Yellow: opening differs."],
  overlap: ["alnViewOverlapTip", "Both models. Red: missing in STR. Green: extra in STR. Yellow: opening differs."],
};

export const ALN_PANEL_BUILD = 12; // v12: finding rows without the status select (status set in the review walk) and without the Class column; colour dot per kind (3D colours), status tag when not New, GlobalId and class in the row tooltip (P10 U6, D126); v11: findings card: "..." menu (Create issues, Export .xlsx), filter line Group + Storey, "More filters" popover (kind, class, status, assumed, reset) with a dot when set, list opens on the first group with open findings after a run or a pair change (P10 U5, D119, D124, D125); v10: 3D bar without legend and hint (colours in the view button tooltips), Review findings the one primary button after a run, Run check outlined while its result is current (P10 U4, D123, D124); v9: three group tiles (structure, penetrations, details; aln-groups.js) filter the list, storey table behind "By storey" (P10 U3, D119, D122); v8: check settings folded behind a gear button, one-line summary of the values (P10 U2, D120); v7: Architecture view isolates the compared ARC elements (stats.arcCheckedIds), note next to the view bar; v6: "Create issues" for the listed findings (cls-issues-ui.js, D109-D113), rerun note on issues of vanished findings (D111) (P10 A10b); v5: setDocked / park / toggleReview for the bottom panel and the toolbar (P10 A9b); v4: restoreIssue (an issue's finding painted alone, camera kept; P10 A9); v3: review walk (aln-review.js), Reviewed column (P10 A8); v2: 3D views, row focus, selection sync (P10 A7); v1: first version (P10 A6)

const LS_OPTS = "liteaeco.aln.options";
const PAGE = 100;

function t(key, fallback, vars) {
  const d = (typeof window !== "undefined" && window.BASE_PAGE) || {};
  let v = d[key] || fallback;
  if (typeof v === "function") return v(vars);
  if (vars) v = String(v).replace(/\{(\w+)\}/g, (m, x) => (vars[x] != null ? String(vars[x]) : m));
  return v;
}
const tm = (m) => (m ? t(m.key, m.fb, m.vars) : "");
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const KIND_LABEL = {
  missing: ["alnKindMissing", "Missing in STR"],
  extra: ["alnKindExtra", "Extra in STR"],
  "opening-missing": ["alnKindOpeningMissing", "Opening missing in STR"],
  "opening-extra": ["alnKindOpeningExtra", "Opening extra in STR"],
  "opening-provision": ["alnKindOpeningProvision", "MEP provision in STR"],
  "opening-moved": ["alnKindOpeningMoved", "Opening moved"],
  "opening-resized": ["alnKindOpeningResized", "Opening resized"],
};
const KIND_SHORT = {
  missing: ["alnKindMissingShort", "Missing"],
  extra: ["alnKindExtraShort", "Extra"],
  "opening-missing": ["alnKindOpeningMissingShort", "Opening missing"],
  "opening-extra": ["alnKindOpeningExtraShort", "Opening extra"],
  "opening-provision": ["alnKindOpeningProvisionShort", "MEP provision"],
  "opening-moved": ["alnKindOpeningMovedShort", "Moved"],
  "opening-resized": ["alnKindOpeningResizedShort", "Resized"],
};
// the colour each kind gets in 3D (aln-view.js markColor): red missing in
// STR, green extra in STR (MEP provision too), yellow moved or resized
const kindColor = (k) => (k === "missing" || k === "opening-missing" ? ALN_COLORS.missing
  : k === "extra" || k === "opening-extra" || k === "opening-provision" ? ALN_COLORS.extra
    : ALN_COLORS.opening);
const STATUS_TAG = {
  Active: "bg-blue-50 text-blue-700 border-blue-200",
  Accepted: "bg-emerald-50 text-emerald-700 border-emerald-200",
  Expected: "bg-slate-50 text-slate-600 border-slate-200",
  Resolved: "text-slate-400 border-slate-200",
};
const kindLabel = (k, short) => t(...((short ? KIND_SHORT : KIND_LABEL)[k] || [k, k]));
const STATUS_KEY = { New: "alnStatusNew", Active: "alnStatusActive", Accepted: "alnStatusAccepted", Expected: "alnStatusExpected", Resolved: "alnStatusResolved" };
const statusLabel = (s) => t(STATUS_KEY[s] || s, s);
const clsLabel = (c) => {
  const n = String(c || "").replace(/^IFC/, "").toLowerCase();
  return n ? n[0].toUpperCase() + n.slice(1) : "";
};

function loadOpts() {
  try {
    const o = JSON.parse(localStorage.getItem(LS_OPTS) || "{}");
    return {
      tolerance: Number.isFinite(o.tolerance) ? Math.max(o.tolerance, ALN_MIN_TOLERANCE) : ALN_DEFAULTS.tolerance,
      minOpening: Number.isFinite(o.minOpening) && o.minOpening >= 0 ? o.minOpening : ALN_DEFAULTS.minOpening,
      onlyLoadBearingWalls: o.onlyLoadBearingWalls !== false,
    };
  } catch { return { ...ALN_DEFAULTS }; }
}
function saveOpts(o) { try { localStorage.setItem(LS_OPTS, JSON.stringify(o)); } catch { /* private mode */ } }

export function initAlnPanel(area) {
  ensureEditorStyle();
  ensurePanelStyle();
  const store = () => getClsStore() || window.__clsStore || null;
  const bridge = () => window.__cooModels || null;
  let opts = loadOpts();
  let roles = { arc: "", str: "" }; // model ids
  let userPicked = false;
  let running = null; // AbortController
  let filter = { group: "", kind: "", band: "", cls: "", status: "open", assumed: false };
  let byStorey = false;   // storey table open (D122: closed by default)
  let groupSeed = "";     // pair + run the default group was picked for (D119)
  let limit = PAGE;
  let message = null; // { text, tone }
  let view3dOn = "";      // "" | arc | str | overlap
  let resumeView = "";    // view to show again when the mode comes back
  let view3d = null;      // aln-view.js, made on first use
  let painted = "";       // signature of what is painted
  let lastRows = [];      // the filtered findings (all pages)
  let selGuids = new Set(); // GlobalIds picked in the viewer
  let review = null;      // aln-review.js, made on first use
  let pinned = "";        // key of a finding painted alone for an issue (A9)

  area.innerHTML = `
  <div class="space-y-4" data-aln>
    <div data-aln-viewonly class="hidden px-3 py-2 rounded border border-amber-200 bg-amber-50 text-[11px] text-amber-800"></div>
    <div class="bg-white rounded border border-slate-200 shadow-sm p-4 space-y-3">
      <div class="flex items-center justify-between gap-3 flex-wrap">
        <div class="flex items-center gap-2 text-[11px]">
          <button data-aln-help class="w-5 h-5 rounded-full border border-slate-300 text-slate-500 hover:bg-slate-100 text-[11px] font-bold leading-none" title="${esc(t("alnHelpTip", "What does the Structure check do?"))}" data-i18n-title="alnHelpTip">?</button>
          <span class="text-slate-500 font-semibold" data-i18n="alnSetup">${esc(t("alnSetup", "Architecture against structure"))}</span>
        </div>
        <div class="flex items-center gap-1.5 text-[11px]">
          <button type="button" data-aln-gear aria-expanded="false" class="p-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50" title="${esc(t("alnSettingsTip", "Check settings"))}" data-i18n-title="alnSettingsTip" aria-label="${esc(t("alnSettingsTip", "Check settings"))}" data-i18n-aria="alnSettingsTip"><i data-lucide="settings" style="width:14px;height:14px"></i></button>
          <button data-aln-run class="px-2.5 py-1 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-40" data-i18n="alnRun">${esc(t("alnRun", "Run check"))}</button>
          <button data-aln-cancel class="hidden px-2.5 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50" data-i18n="btnCancel">${esc(t("btnCancel", "Cancel"))}</button>
        </div>
      </div>
      <div data-aln-help-box class="hidden p-3 rounded border border-blue-200 bg-blue-50/60 text-[11px] text-slate-700 leading-relaxed space-y-1.5">
        <p data-i18n="alnHelpWhat">${t("alnHelpWhat", "Finds structure the architecture needs but the structural model lacks, structure with no architecture, and openings that are missing, moved or a different size. Listed by ARC storey.")}</p>
        <p data-i18n="alnHelpFiles">${t("alnHelpFiles", "Both models must be loaded from IFC files. Elements are matched by position, not by GlobalId.")}</p>
        <p data-i18n="alnHelpWalls">${t("alnHelpWalls", "<b>Only load-bearing walls</b>: ARC walls marked not load-bearing are not checked. Elements without the flag are checked and marked \"assumed\".")}</p>
      </div>
      <div class="flex items-center gap-2 flex-wrap text-xs">
        <span class="font-semibold text-slate-600" data-i18n="alnArc">${esc(t("alnArc", "Architecture"))}</span>
        <select data-aln-arc class="cre-input" style="width:auto;max-width:260px"></select>
        <button type="button" data-aln-swap class="px-1.5 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50" title="${esc(t("alnSwap", "Swap the two models"))}" data-i18n-title="alnSwap" aria-label="${esc(t("alnSwap", "Swap the two models"))}" data-i18n-aria="alnSwap"><i data-lucide="arrow-left-right" style="width:14px;height:14px"></i></button>
        <span class="font-semibold text-slate-600" data-i18n="alnStr">${esc(t("alnStr", "Structure"))}</span>
        <select data-aln-str class="cre-input" style="width:auto;max-width:260px"></select>
      </div>
      <div data-aln-opts-sum class="text-[11px] text-slate-500"></div>
      <div class="cre-card hidden" data-aln-opts>
        <div class="cre-opt-row">
          <span class="cre-opt-label" data-i18n="alnTolerance">${esc(t("alnTolerance", "Tolerance"))}</span>
          <input data-aln-tol type="number" min="${ALN_MIN_TOLERANCE * 1000}" step="1" class="cre-input cre-num" style="width:80px"/>
          <span>mm</span>
        </div>
        <div class="cre-opt-row">
          <span class="cre-opt-label" data-i18n="alnMinOpening">${esc(t("alnMinOpening", "Ignore openings thinner than"))}</span>
          <input data-aln-minop type="number" min="0" step="1" class="cre-input cre-num" style="width:80px"/>
          <span>mm</span>
        </div>
        <label class="cre-opt-row" style="cursor:pointer">
          <span class="cre-opt-label" data-i18n="alnOnlyLb">${esc(t("alnOnlyLb", "Only load-bearing walls"))}</span>
          <input type="checkbox" role="switch" data-aln-lb class="cre-switch">
        </label>
      </div>
      <div data-aln-status class="text-[11px] text-slate-500" role="status"></div>
    </div>
    <div data-aln-results class="hidden space-y-4">
      <div class="bg-white rounded border border-slate-200 shadow-sm px-4 py-3 flex items-center gap-3 flex-wrap text-[11px]">
        <span class="text-slate-500 font-semibold" data-i18n="alnView3d">${esc(t("alnView3d", "Show in 3D"))}</span>
        <div class="cls-mode-seg" role="tablist" data-aln-views aria-label="${esc(t("alnView3d", "Show in 3D"))}" data-i18n-aria="alnView3d"></div>
        <span class="text-slate-500 hidden" data-aln-view-note></span>
        <button type="button" data-aln-review class="ml-auto px-2.5 py-1 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700" title="${esc(t("alnReviewTip", "Open the 3D viewer and step through the listed findings"))}" data-i18n-title="alnReviewTip" data-i18n="alnReviewBtn">${esc(t("alnReviewBtn", "Review findings"))}</button>
      </div>
      <div class="bg-white rounded border border-slate-200 shadow-sm p-4">
        <div data-aln-tiles class="grid grid-cols-3 gap-2"></div>
        <button type="button" data-aln-bystorey aria-expanded="false" class="mt-2 inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-700"><i data-lucide="chevron-right" style="width:12px;height:12px"></i><span data-i18n="alnByStorey">${esc(t("alnByStorey", "By storey"))}</span></button>
        <div data-aln-overview class="overflow-x-auto mt-2 hidden"></div>
      </div>
      <div class="bg-white rounded border border-slate-200 shadow-sm p-4" data-aln-findings-card>
        <div class="flex items-center justify-between gap-2 flex-wrap mb-2">
          <div class="text-[11px] text-slate-500 font-semibold"><span data-i18n="alnFindings">${esc(t("alnFindings", "Findings"))}</span> <span data-aln-count class="font-normal"></span></div>
          <div class="relative">
            <button type="button" data-aln-acts aria-haspopup="menu" aria-expanded="false" class="p-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50" title="${esc(t("alnActionsTip", "More actions"))}" data-i18n-title="alnActionsTip" aria-label="${esc(t("alnActionsTip", "More actions"))}" data-i18n-aria="alnActionsTip"><i data-lucide="ellipsis" style="width:14px;height:14px"></i></button>
            <div data-aln-acts-menu class="cre-menu hidden" role="menu">
              <button type="button" role="menuitem" data-aln-issues title="${esc(t("alnIssuesTip", "Create issues for the listed findings"))}" data-i18n-title="alnIssuesTip"><i data-lucide="message-square-plus" style="width:14px;height:14px"></i><span data-i18n="alnIssuesBtn">${esc(t("alnIssuesBtn", "Create issues..."))}</span></button>
              <button type="button" role="menuitem" data-aln-xlsx title="${esc(t("clsExportXlsxTip", "Clashes and Structure check findings, with linked issue numbers"))}" data-i18n-title="clsExportXlsxTip"><i data-lucide="file-spreadsheet" style="width:14px;height:14px"></i><span data-i18n="clsExportXlsx">${esc(t("clsExportXlsx", "Export .xlsx"))}</span></button>
            </div>
          </div>
        </div>
        <div data-aln-filterbar class="flex items-center gap-2 flex-wrap text-xs mb-2">
          <div data-aln-filters class="contents"></div>
          <div class="relative">
            <button type="button" data-aln-more-f aria-haspopup="dialog" aria-expanded="false" class="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50"><i data-lucide="list-filter" style="width:13px;height:13px"></i><span data-i18n="alnMoreFilters">${esc(t("alnMoreFilters", "More filters"))}</span><span data-aln-more-dot class="hidden w-1.5 h-1.5 rounded-full bg-blue-600" title="${esc(t("alnMoreFiltersSet", "Some of these filters are set"))}" data-i18n-title="alnMoreFiltersSet"></span></button>
            <div data-aln-more-pop class="cre-menu hidden" role="dialog" aria-label="${esc(t("alnMoreFilters", "More filters"))}" data-i18n-aria="alnMoreFilters"><div data-aln-more-body class="space-y-2"></div></div>
          </div>
        </div>
        <div data-aln-list class="overflow-x-auto"></div>
        <div class="mt-2 text-center"><button data-aln-more class="hidden px-3 py-1 rounded border border-slate-300 text-slate-600 text-[11px] hover:bg-slate-50"></button></div>
      </div>
    </div>
  </div>`;
  const $ = (sel) => area.querySelector(sel);
  if (window.lucide) window.lucide.createIcons();

  // ---------------- setup ----------------
  const models = () => bridge()?.list?.() || [];
  function fillPickers() {
    const list = models();
    if (!userPicked || !list.some((m) => m.id === roles.arc) || !list.some((m) => m.id === roles.str)) {
      roles = defaultRoles(list);
      userPicked = false;
    }
    for (const [sel, id] of [["[data-aln-arc]", roles.arc], ["[data-aln-str]", roles.str]]) {
      $(sel).innerHTML = list.length
        ? list.map((m) => `<option value="${esc(m.id)}"${m.id === id ? " selected" : ""}>${esc(m.tag ? `[${m.tag}] ${m.fileName}` : m.fileName)}</option>`).join("")
        : `<option value="">${esc(t("alnNoModels", "No models loaded"))}</option>`;
    }
  }
  $("[data-aln-arc]").addEventListener("change", (e) => { roles.arc = e.target.value; userPicked = true; render(); });
  $("[data-aln-str]").addEventListener("change", (e) => { roles.str = e.target.value; userPicked = true; render(); });
  $("[data-aln-swap]").addEventListener("click", () => {
    roles = { arc: roles.str, str: roles.arc };
    userPicked = true;
    fillPickers();
    render();
  });
  $("[data-aln-help]").addEventListener("click", () => $("[data-aln-help-box]").classList.toggle("hidden"));
  function fillOpts() {
    $("[data-aln-tol]").value = Math.round(opts.tolerance * 1000);
    $("[data-aln-minop]").value = Math.round(opts.minOpening * 1000);
    $("[data-aln-lb]").checked = opts.onlyLoadBearingWalls;
    // D120: the values in one grey line; the card opens from the gear
    $("[data-aln-opts-sum]").textContent = t("alnOptsSummary", "Tolerance {tol} mm · openings from {minop} mm · {walls}", {
      tol: Math.round(opts.tolerance * 1000),
      minop: Math.round(opts.minOpening * 1000),
      walls: opts.onlyLoadBearingWalls ? t("alnOptsLbOnly", "load-bearing walls only") : t("alnOptsAllWalls", "all walls"),
    });
  }
  $("[data-aln-gear]").addEventListener("click", (e) => {
    const open = $("[data-aln-opts]").classList.toggle("hidden") === false;
    e.currentTarget.setAttribute("aria-expanded", open ? "true" : "false");
    $("[data-aln-opts-sum]").classList.toggle("hidden", open); // the card shows the values
  });
  $("[data-aln-tol]").addEventListener("change", (e) => {
    const v = Number(e.target.value) / 1000;
    opts.tolerance = Number.isFinite(v) && v > ALN_MIN_TOLERANCE ? v : ALN_MIN_TOLERANCE; // D8: 20 mm minimum
    fillOpts(); saveOpts(opts);
  });
  $("[data-aln-minop]").addEventListener("change", (e) => {
    const v = Number(e.target.value) / 1000;
    opts.minOpening = Number.isFinite(v) && v >= 0 ? v : ALN_DEFAULTS.minOpening;
    fillOpts(); saveOpts(opts);
  });
  $("[data-aln-lb]").addEventListener("change", (e) => { opts.onlyLoadBearingWalls = !!e.target.checked; fillOpts(); saveOpts(opts); });

  // ---------------- run ----------------
  const metaOf = (id) => {
    const m = models().find((x) => x.id === id);
    const file = bridge()?.raw?.(id)?.file || null;
    return m ? { fileName: m.fileName, size: m.size ?? file?.size ?? null, lastModified: file?.lastModified ?? null, file } : null;
  };
  function runBlock() {
    if (models().length < 2) return t("alnNeedTwo", "Load the architecture and the structural model to run the check.");
    if (!roles.arc || !roles.str || roles.arc === roles.str) return t("alnPickTwo", "Pick two different models.");
    const a = metaOf(roles.arc), s = metaOf(roles.str);
    if (!a?.file || !s?.file) return t("alnNoFile", "File contents unavailable for one of the models (loaded from .frag?). Load it from the IFC file.");
    return "";
  }
  $("[data-aln-run]").addEventListener("click", async () => {
    if (running) return;
    if (clsSeeOnly()) return;
    const block = runBlock();
    if (block) { message = { text: block, tone: "warn" }; renderStatus(); return; }
    const arcMeta = metaOf(roles.arc), strMeta = metaOf(roles.str);
    running = new AbortController();
    const started = Date.now();
    renderStatus();
    const say = (text) => { message = { text, tone: "busy" }; renderStatus(); };
    try {
      say(t("alnReadingArc", "Reading the architecture: {file}", { file: arcMeta.fileName }));
      const read = await readModels(arcMeta.file, strMeta.file, {
        signal: running.signal,
        onProgress: (p) => say(p.phase === "str"
          ? t("alnReadingStr", "Reading the structure: {file}", { file: strMeta.fileName })
          : t("alnReadingArc", "Reading the architecture: {file}", { file: arcMeta.fileName })),
      });
      say(t("alnChecking", "Checking..."));
      await new Promise((r) => setTimeout(r, 0)); // let the message paint
      const res = checkStructure(read, opts);
      const st = store();
      if (!st) throw new Error("clash store not ready");
      const prevSet = st.getStructureSet?.(structureKeyOf(arcMeta.fileName, strMeta.fileName));
      const before = prevSet ? statusMap(prevSet) : null;
      const out = st.mergeStructureRun(arcMeta, strMeta, {
        findings: res.findings,
        tolerance: res.options.tolerance,
        options: res.options,
        stats: { ...res.stats, bands: res.bands, ms: Date.now() - started },
      });
      message = { text: t("alnRunDone", "{n} findings, {open} open. {added} new, {resolved} resolved since the last run.", { n: out.counts.total, open: out.counts.open, added: out.delta.added, resolved: out.delta.resolved }), tone: "ok" };
      const noted = await noteVanishedIssues(st.getStructureSet?.(out.pairKey), before);
      if (noted) message.text += " " + t("alnRunNoted", "Linked issues noted as not found: {n}.", { n: noted });
      limit = PAGE;
    } catch (err) {
      message = err?.name === "AbortError"
        ? { text: t("alnCancelled", "Structure check cancelled."), tone: "warn" }
        : { text: t("alnRunFailed", "The structure check failed: {msg}", { msg: err?.message || err }), tone: "error" };
      if (err?.name !== "AbortError") console.warn("[aln] run failed", err);
    } finally {
      running = null;
      render();
    }
  });
  $("[data-aln-cancel]").addEventListener("click", () => running?.abort());

  // ---------------- issues for many findings (A10b) ----------------
  const nameOf = (c) => { const s = c.a || c.b || {}; return s.hostName || s.name || s.host || s.guid || ""; };
  const draftHelpers = (pairKey) => ({
    t, kindLabel: (k) => kindLabel(k), clsLabel, measure: (r) => tm(measureText(r)), pairKey,
    bandName: (key) => bandName(currentSet()?.stats?.bands || [], key),
  });
  $("[data-aln-issues]").addEventListener("click", async () => {
    if (!currentSet() || clsSeeOnly() || running) return;
    review?.close();
    if (pinned) { pinned = ""; painted = ""; }
    const ix = liveIssueIndex();
    await openIssueBatch({
      mode: "structure",
      rows: () => { const s = currentSet(); return s ? currentRows().map((c) => ({ set: s, c })) : []; },
      issueOf: (s, c) => ix.get(issueKeyOf(s.pairKey, c.key)) || null,
      single: (s, c) => issueDraft(c, draftHelpers(s.pairKey)),
      nameOf,
      labels: [ALN_ISSUE_LABEL],
      people: () => [...(window.__cooBcf?.contacts?.() || []), ...(window.__cooProject?.listContacts?.() || [])],
      // each issue shows its finding: Overlap, framed and marked blue
      prepare: async (g) => {
        if (!view3dOn) setView("overlap");
        const v = getView();
        if (v) await v.focus(g.rows[0]);
      },
      markerOf: async (g) => (await getView()?.markerOf?.(g.rows[0])) || null,
    });
    later();
  });

  // ---------------- results ----------------
  const pairKey = () => {
    const a = models().find((m) => m.id === roles.arc), s = models().find((m) => m.id === roles.str);
    return a && s ? structureKeyOf(a.fileName, s.fileName) : "";
  };
  const currentSet = () => {
    const pk = pairKey();
    return pk ? store()?.getStructureSet?.(pk) || null : null;
  };
  function renderStatus() {
    const el = $("[data-aln-status]");
    const seeOnly = clsSeeOnly();
    $("[data-aln-run]").disabled = !!running || seeOnly;
    $("[data-aln-run]").title = seeOnly ? t("alnViewOnlyRun", "Running the check needs edit access to this federation.") : "";
    $("[data-aln-cancel]").classList.toggle("hidden", !running);
    const ib = $("[data-aln-issues]");
    ib.disabled = !!running || seeOnly || !currentSet();
    ib.title = seeOnly ? t("alnViewOnlyIssues", "Creating issues for many findings needs edit access to this federation.") : t("alnIssuesTip", "Create issues for the listed findings");
    const vo = $("[data-aln-viewonly]");
    vo.classList.toggle("hidden", !seeOnly);
    vo.textContent = seeOnly ? t("alnViewOnly", "View-only access: you can review and filter the findings. Running the check and changing statuses need edit access.") : "";
    const set = currentSet();
    const parts = [];
    let stale = false;
    if (message) {
      const tone = { ok: "text-emerald-700", warn: "text-amber-700", error: "text-red-700", busy: "text-blue-700" }[message.tone] || "";
      parts.push(`<span class="${tone}">${esc(message.text)}</span>`);
    }
    if (set && !running) {
      const when = new Date(set.ranAt || 0).toLocaleString();
      parts.push(esc(t("alnLastRun", "Last run: {when}, tolerance {tol} mm.", { when, tol: Math.round((set.tolerance || 0) * 1000) })));
      const meta = {};
      for (const id of [roles.arc, roles.str]) { const m = metaOf(id); if (m) meta[m.fileName] = m; }
      stale = !!store()?.isStructureStale?.(set.pairKey, meta);
      if (stale) parts.push(`<span class="text-amber-700">${esc(t("alnStale", "A model changed since this check. Run it again."))}</span>`);
    } else if (!set && !running && !message) {
      parts.push(esc(t("alnNotRun", "Not checked yet for this pair.")));
    }
    el.innerHTML = parts.join(" ");
    // D124: one primary button; with a current result it is Review findings
    const quiet = !!set && !stale;
    const run = $("[data-aln-run]");
    for (const c of ["bg-blue-600", "text-white", "hover:bg-blue-700"]) run.classList.toggle(c, !quiet);
    for (const c of ["border", "border-slate-300", "text-slate-700", "hover:bg-slate-50"]) run.classList.toggle(c, quiet);
  }

  const bandName = (bands, key) => {
    if (key === "below") return t("alnBandBelow", "Below ARC storeys");
    if (key === "above") return t("alnBandAbove", "Above ARC storeys");
    if (!key) return t("alnBandNone", "No storey");
    return (bands || []).find((b) => b.key === key)?.name || key;
  };
  const records = (set) => [...set.clashes.values()];
  function matches(r) {
    if (filter.group && groupOf(r.kind) !== filter.group) return false;
    if (filter.kind && r.kind !== filter.kind) return false;
    if (filter.band !== "" && filter.band !== "*" && (r.band || "") !== filter.band) return false;
    if (filter.cls && r.cls !== filter.cls) return false;
    if (filter.status === "open" && !(r.status === "New" || r.status === "Active")) return false;
    if (filter.status && filter.status !== "open" && filter.status !== "all" && r.status !== filter.status) return false;
    if (filter.assumed && !r.assumed) return false;
    return true;
  }

  // D119 / D122: one tile per review group (open / total); a click lists
  // that group, a second click lists all again
  function renderTiles(set) {
    const all = records(set);
    const tiles = $("[data-aln-tiles]");
    $("[data-aln-bystorey]").classList.toggle("hidden", !all.length);
    if (!all.length) {
      tiles.innerHTML = `<p class="col-span-3 text-[11px] text-slate-500">${esc(t("alnNoFindings", "No findings: the two models agree."))}</p>`;
      return;
    }
    const counts = groupCounts(all);
    tiles.innerHTML = ALN_GROUPS.map((g) => {
      const c = counts[g.key];
      const on = filter.group === g.key && !filter.kind;
      const kinds = g.kinds.map((k) => kindLabel(k, true)).join(", ");
      return `<button type="button" class="aln-tile" data-aln-group="${g.key}" aria-pressed="${on ? "true" : "false"}"${c.total ? "" : " disabled"} title="${esc(t("alnCellTip", "{open} open of {total}. Click to list them.", { open: c.open, total: c.total }))}">
        <div class="text-[11px] font-semibold text-slate-600">${esc(t(g.labelKey, g.label))}</div>
        <div><span class="text-lg font-semibold ${c.open ? "text-slate-800" : "text-slate-400"}">${c.open}</span> <span class="text-[11px] text-slate-400">${esc(t("alnTileOf", "of {total}", { total: c.total }))}</span></div>
        <div class="text-[10px] text-slate-400 truncate">${esc(kinds)}</div>
      </button>`;
    }).join("");
  }
  $("[data-aln-tiles]").addEventListener("click", (e) => {
    const b = e.target.closest("[data-aln-group]");
    if (!b || b.disabled) return;
    pinned = "";
    const g = b.dataset.alnGroup;
    const again = filter.group === g && !filter.kind;
    filter = { ...filter, group: again ? "" : g, kind: "", band: "", status: "open", cls: "", assumed: false };
    limit = PAGE;
    render();
    if (!again) $("[data-aln-findings-card]").scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
  $("[data-aln-bystorey]").addEventListener("click", (e) => {
    byStorey = !byStorey;
    e.currentTarget.setAttribute("aria-expanded", byStorey ? "true" : "false");
    $("[data-aln-overview]").classList.toggle("hidden", !byStorey);
  });

  function renderOverview(set, bands) {
    renderTiles(set);
    const rows = overviewTable(records(set), bands);
    const used = ALN_KINDS.filter((k) => rows.some((r) => r.cells[k]));
    const ix = liveIssueIndex();
    const issueOf = (r) => ix.get(issueKeyOf(set.pairKey, r.key)) || null;
    const byBand = new Map();
    for (const r of records(set)) { const k = r.band || ""; if (!byBand.has(k)) byBand.set(k, []); byBand.get(k).push(r); }
    const head = `<tr><th class="text-left font-semibold py-1 pr-3" data-i18n="alnStorey">${esc(t("alnStorey", "Storey"))}</th>${used.map((k) => `<th class="text-right font-semibold py-1 px-2" title="${esc(kindLabel(k))}">${esc(kindLabel(k, true))}</th>`).join("")}<th class="text-right font-semibold py-1 pl-3" title="${esc(t("alnReviewedTip", "Findings decided by a person or with an issue, of those not resolved"))}" data-i18n-title="alnReviewedTip" data-i18n="alnReviewed">${esc(t("alnReviewed", "Reviewed"))}</th></tr>`;
    const reviewedCell = (key) => {
      const p = reviewProgress(byBand.get(key || "") || [], issueOf);
      return `<td class="text-right pl-3 ${p.total && p.reviewed === p.total ? "text-emerald-700 font-semibold" : "text-slate-600"}">${p.reviewed}<span class="text-slate-400"> / ${p.total}</span></td>`;
    };
    const body = rows.filter((r) => Object.keys(r.cells).length).map((r) => `<tr class="border-t border-slate-100">
      <td class="py-1 pr-3">${esc(bandName(bands, r.band.key))}</td>
      ${used.map((k) => {
        const c = r.cells[k];
        if (!c) return `<td class="text-right px-2 text-slate-300">-</td>`;
        return `<td class="text-right px-2"><button type="button" data-aln-cell data-band="${esc(r.band.key)}" data-kind="${esc(k)}" class="hover:underline ${c.open ? "text-slate-800 font-semibold" : "text-slate-400"}" title="${esc(t("alnCellTip", "{open} open of {total}. Click to list them.", { open: c.open, total: c.total }))}">${c.open}<span class="text-slate-400 font-normal"> / ${c.total}</span></button></td>`;
      }).join("")}
      ${reviewedCell(r.band.key)}
    </tr>`).join("");
    $("[data-aln-overview]").innerHTML = used.length
      ? `<table class="w-full text-[11px]"><thead class="text-slate-500">${head}</thead><tbody>${body}</tbody></table><p class="text-[10px] text-slate-400 mt-1" data-i18n="alnOverviewHint">${esc(t("alnOverviewHint", "Open / all findings. Click a number to list them."))}</p>`
      : `<p class="text-[11px] text-slate-500">${esc(t("alnNoFindings", "No findings: the two models agree."))}</p>`;
  }
  $("[data-aln-overview]").addEventListener("click", (e) => {
    const b = e.target.closest("[data-aln-cell]");
    if (!b) return;
    pinned = "";
    filter = { ...filter, group: "", band: b.dataset.band, kind: b.dataset.kind, status: "open", cls: "", assumed: false };
    limit = PAGE;
    render();
    $("[data-aln-findings-card]").scrollIntoView({ block: "start", behavior: "smooth" });
  });

  function renderFilters(set, bands) {
    const all = records(set);
    const kinds = ALN_KINDS.filter((k) => all.some((r) => r.kind === k));
    const bandKeys = [...new Set(all.map((r) => r.band || ""))];
    const order = (bands || []).map((b) => b.key);
    bandKeys.sort((x, y) => (order.indexOf(x) + 1 || 999) - (order.indexOf(y) + 1 || 999));
    const classes = [...new Set(all.map((r) => r.cls).filter(Boolean))].sort();
    const opt = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(label)}</option>`;
    const groups = ALN_GROUPS.filter((g) => all.some((r) => groupOf(r.kind) === g.key));
    $("[data-aln-filters]").innerHTML = `
      <select data-f="group" class="cre-input" style="width:auto" aria-label="${esc(t("alnAllGroups", "All groups"))}">${opt("", t("alnAllGroups", "All groups"), filter.group)}${groups.map((g) => opt(g.key, t(g.labelKey, g.label), filter.group)).join("")}</select>
      <select data-f="band" class="cre-input" style="width:auto" aria-label="${esc(t("alnAllStoreys", "All storeys"))}">${opt("*", t("alnAllStoreys", "All storeys"), filter.band === "" ? "*" : filter.band)}${bandKeys.map((k) => opt(k, bandName(bands, k), filter.band)).join("")}</select>`;
    // D125: the rarer filters wait in the popover; a dot says one is set
    $("[data-aln-more-body]").innerHTML = `
      <select data-f="kind" class="cre-input" aria-label="${esc(t("alnAllKinds", "All kinds"))}">${opt("", t("alnAllKinds", "All kinds"), filter.kind)}${kinds.map((k) => opt(k, kindLabel(k), filter.kind)).join("")}</select>
      <select data-f="cls" class="cre-input" aria-label="${esc(t("alnAllClasses", "All classes"))}">${opt("", t("alnAllClasses", "All classes"), filter.cls)}${classes.map((c) => opt(c, clsLabel(c), filter.cls)).join("")}</select>
      <select data-f="status" class="cre-input" aria-label="${esc(t("alnColStatus", "Status"))}">${opt("open", t("alnStatusOpen", "Open (New, Active)"), filter.status)}${opt("all", t("alnStatusAll", "All statuses"), filter.status)}${CLS_STATUSES.map((s) => opt(s, statusLabel(s), filter.status)).join("")}</select>
      <label class="flex items-center gap-1.5 cursor-pointer text-[12px]"><input type="checkbox" data-f="assumed"${filter.assumed ? " checked" : ""}><span data-i18n="alnOnlyAssumed">${esc(t("alnOnlyAssumed", "Only assumed"))}</span></label>
      <div class="flex justify-end"><button type="button" data-f-reset class="px-2 py-0.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 text-[11px]" data-i18n="alnResetFilters">${esc(t("alnResetFilters", "Reset"))}</button></div>`;
    const moreSet = !!(filter.kind || filter.cls || filter.status !== "open" || filter.assumed);
    $("[data-aln-more-dot]").classList.toggle("hidden", !moreSet);
  }
  // one popup at a time; a click outside or Escape closes them
  const POPUPS = [["[data-aln-acts]", "[data-aln-acts-menu]"], ["[data-aln-more-f]", "[data-aln-more-pop]"]];
  function closePopups(except) {
    for (const [btn, pop] of POPUPS) {
      if (btn === except) continue;
      $(pop).classList.add("hidden");
      $(btn).setAttribute("aria-expanded", "false");
    }
  }
  for (const [btn, pop] of POPUPS) {
    $(btn).addEventListener("click", (e) => {
      e.stopPropagation();
      closePopups(btn);
      const open = $(pop).classList.toggle("hidden") === false;
      $(btn).setAttribute("aria-expanded", open ? "true" : "false");
    });
  }
  document.addEventListener("click", (e) => {
    if (!area.isConnected) return;
    if (e.target.closest?.("[data-aln-acts-menu], [data-aln-more-pop]") && !e.target.closest("[data-aln-acts-menu] button")) return;
    closePopups();
  });
  area.addEventListener("keydown", (e) => { if (e.key === "Escape") closePopups(); });
  $("[data-aln-xlsx]").addEventListener("click", () => {
    // the shared workbook (cls-panel.js header button, both modes)
    document.querySelector("#clashSection [data-xlsx-export]")?.click();
  });
  $("[data-aln-filterbar]").addEventListener("change", (e) => {
    const f = e.target.dataset.f;
    if (!f) return;
    pinned = "";
    if (f === "assumed") filter.assumed = e.target.checked;
    else if (f === "band") filter.band = e.target.value === "*" ? "" : e.target.value;
    else filter[f] = e.target.value;
    if (f === "kind") filter.group = ""; // a kind is narrower than its group
    if (f === "group") filter.kind = "";
    limit = PAGE;
    render();
  });
  $("[data-aln-filterbar]").addEventListener("click", (e) => {
    if (!e.target.closest("[data-f-reset]")) return;
    pinned = "";
    filter = { group: "", kind: "", band: "", cls: "", status: "open", assumed: false };
    limit = PAGE;
    render();
  });

  // the listed findings in list order (D108: storey bottom up, kind, number)
  function listRows(set, bands) {
    const order = (bands || []).map((b) => b.key);
    return records(set).filter(matches).sort((x, y) =>
      ((order.indexOf(x.band) + 1 || 999) - (order.indexOf(y.band) + 1 || 999))
      || (ALN_KINDS.indexOf(x.kind) - ALN_KINDS.indexOf(y.kind))
      || ((x.num || 0) - (y.num || 0)));
  }
  const currentRows = () => { const set = currentSet(); return set ? listRows(set, set.stats?.bands || []) : []; };
  function renderList(set, bands) {
    const rows = listRows(set, bands);
    const total = set.clashes.size;
    $("[data-aln-count]").textContent = t("alnCount", "{n} of {total}", { n: rows.length, total });
    const shown = rows.slice(0, limit);
    lastRows = rows;
    const picked = (r) => selGuids.size && [r.a?.guid, r.a?.host, r.b?.guid, r.b?.host].some((g) => g && selGuids.has(g));
    const elementText = (r) => {
      const e = r.a || r.b;
      if (!e) return "";
      if (r.kind.startsWith("opening-")) return e.hostName || e.host || ""; // host element; the second line is the opening
      return e.name || e.guid;
    };
    const guidOf = (r) => (r.a || r.b)?.guid || "";
    // D126: status is decided in the review walk; the row only says it
    // when it is not New. Class and GlobalId wait in the tooltip.
    const tipOf = (r) => [elementText(r), [clsLabel(r.cls), guidOf(r)].filter(Boolean).join(" · "), t("alnRowTip", "Click to frame it in 3D")].filter(Boolean).join("\n");
    const statusTag = (r) => (r.status && r.status !== "New"
      ? `<span class="aln-tag ${STATUS_TAG[r.status] || STATUS_TAG.Expected}">${esc(statusLabel(r.status))}</span>` : "");
    $("[data-aln-list]").innerHTML = rows.length ? `<table class="w-full text-[11px]">
      <thead class="text-slate-500"><tr>
        <th class="text-left font-semibold py-1 pr-2">#</th>
        <th class="text-left font-semibold py-1 pr-2" data-i18n="alnColKind">${esc(t("alnColKind", "Kind"))}</th>
        <th class="text-left font-semibold py-1 pr-2" data-i18n="alnColElement">${esc(t("alnColElement", "Element"))}</th>
        <th class="text-left font-semibold py-1 pr-2" data-i18n="alnStorey">${esc(t("alnStorey", "Storey"))}</th>
        <th class="text-left font-semibold py-1" data-i18n="alnColMeasure">${esc(t("alnColMeasure", "Measure"))}</th>
      </tr></thead>
      <tbody>${shown.map((r) => `<tr data-aln-row="${esc(r.key)}" class="aln-row border-t border-slate-100 align-top${r.status === "Resolved" ? " text-slate-400" : ""}${picked(r) ? " aln-row-sel" : ""}" title="${esc(tipOf(r))}">
        <td class="py-1 pr-2 text-slate-400">${r.num || ""}</td>
        <td class="py-1 pr-2 whitespace-nowrap"><span class="aln-dot" style="background:${kindColor(r.kind)}"></span>${esc(kindLabel(r.kind))}${r.assumed ? `<span class="aln-tag bg-amber-50 text-amber-700 border-amber-200" title="${esc(t("alnAssumedTip", "LoadBearing is not set in the ARC model: checked as load-bearing."))}">${esc(t("alnAssumed", "assumed"))}</span>` : ""}${statusTag(r)}</td>
        <td class="py-1 pr-2 max-w-[320px]"><div class="truncate">${esc(elementText(r))}</div></td>
        <td class="py-1 pr-2 whitespace-nowrap">${esc(bandName(bands, r.band))}</td>
        <td class="py-1 whitespace-nowrap">${esc(tm(measureText(r)))}</td>
      </tr>`).join("")}</tbody></table>`
      : `<p class="text-[11px] text-slate-500">${esc(t("alnNoMatch", "No finding matches the filters."))}</p>`;
    const more = $("[data-aln-more]");
    more.classList.toggle("hidden", rows.length <= limit);
    more.textContent = t("alnShowMore", "Show more ({n} left)", { n: rows.length - limit });
  }
  $("[data-aln-more]").addEventListener("click", () => { limit += PAGE; render(); });

  // ---------------- 3D ----------------
  function getView() {
    if (view3d) return view3d;
    if (!window.__cooModels) return null;
    view3d = createStructureView({
      bridge: window.__cooModels,
      paintOwner: window.__paintOwner,
      marks: window.__alnMarks,
      getOffset: () => window.__clsZonesView?.projectOffset?.() || null,
      onReleased: () => { view3dOn = ""; resumeView = ""; painted = ""; renderViewBar(); },
      onError: (err) => console.warn("[aln] 3D", err),
    });
    if (window.__pickGuard) window.__pickGuard.set("structure", view3d.pickGuard);
    else (window.__pendingPickGuards = window.__pendingPickGuards || []).push(["structure", view3d.pickGuard]);
    return view3d;
  }
  function renderViewBar() {
    renderViewNote();
    const bar = $("[data-aln-views]");
    if (!bar) return;
    bar.innerHTML = Object.entries(VIEW_LABEL).map(([v, [key, fb]]) =>
      `<button type="button" role="tab" data-aln-view="${v}" aria-selected="${v === view3dOn}" class="${v === view3dOn ? "cls-mode-on" : ""}" data-i18n="${key}" title="${esc(t(...VIEW_TIP[v]))}">${esc(t(key, fb))}</button>`).join("");
  }
  // paint what the list shows (not Resolved); repaint only on a change
  function sync3d(force = false) {
    if (!view3dOn) return;
    const v = getView();
    const set = currentSet();
    if (!v || !set || !roles.arc || !roles.str) { setView(""); return; }
    const pin = pinned ? set.clashes.get(pinned) : null;
    const list = pin ? [pin] : currentRows().filter((r) => r.status !== "Resolved");
    const keep = Array.isArray(set.stats?.arcCheckedIds) ? set.stats.arcCheckedIds : null;
    const sig = [view3dOn, roles.arc, roles.str, keep ? keep.length : "-", list.map((r) => r.key).join(",")].join("|");
    if (!force && sig === painted) return;
    painted = sig;
    v.setData({ arc: roles.arc, str: roles.str }, list, { arcKeep: keep });
    v.show(view3dOn).then(renderViewNote, (err) => console.warn("[aln] 3D view failed", err));
  }
  // Architecture view: what it shows (only the compared elements), or that
  // a run from before this version has no list yet.
  function renderViewNote() {
    const el = $("[data-aln-view-note]");
    if (!el) return;
    let text = "";
    if (view3dOn === "arc") {
      const n = view3d?.isolated?.() || 0;
      if (n) text = t("alnViewIsolated", "Architecture: load-bearing elements and finding hosts only ({n}).", { n: Math.max(n, 0) });
      else if (!Array.isArray(currentSet()?.stats?.arcCheckedIds)) text = t("alnViewRunAgain", "Run the check again to show only the load-bearing elements.");
    }
    el.textContent = text;
    el.classList.toggle("hidden", !text);
  }
  function setView(next) {
    pinned = ""; // the user's choice ends an issue's single paint
    view3dOn = next;
    painted = "";
    renderViewBar();
    if (next) sync3d(true);
    else view3d?.clear().catch((err) => console.warn("[aln] 3D clear failed", err));
  }
  $("[data-aln-views]").addEventListener("click", (e) => {
    const b = e.target.closest("[data-aln-view]");
    if (!b) return;
    resumeView = "";
    setView(b.dataset.alnView);
  });
  $("[data-aln-list]").addEventListener("click", (e) => {
    if (e.target.closest("select, button, a, input")) return;
    const tr = e.target.closest("[data-aln-row]");
    const set = currentSet();
    if (!tr || !set) return;
    const f = set.clashes.get(tr.dataset.alnRow);
    if (!f) return;
    if (pinned) { pinned = ""; painted = ""; sync3d(true); }
    if (!view3dOn) setView("overlap");
    // the paint is queued first: focus runs after it
    getView()?.focus(f).catch((err) => console.warn("[aln] focus failed", err));
  });
  window.addEventListener("qcp-selection", (e) => {
    const d = e.detail || {};
    if (!d.enriched && (d.localIds || []).length) return; // wait for the GlobalIds
    const next = new Set((d.items || []).map((x) => x.guid).filter(Boolean));
    if (next.size === selGuids.size && [...next].every((g) => selGuids.has(g))) return;
    selGuids = next;
    if (!visible()) return;
    render();
    area.querySelector(".aln-row-sel")?.scrollIntoView({ block: "nearest" });
  });
  function getReview() {
    if (review) return review;
    review = initAlnReview({
      rows: currentRows,
      set: currentSet,
      view: async () => { if (!view3dOn) setView("overlap"); return getView(); },
      bandName: (key) => bandName(currentSet()?.stats?.bands || [], key),
      kindLabel: (k) => kindLabel(k),
      clsLabel,
      measure: (r) => tm(measureText(r)),
      seeOnly: () => clsSeeOnly(),
      onDecided: () => later(),
    });
    return review;
  }
  $("[data-aln-review]").addEventListener("click", () => {
    if (!currentSet()) return;
    if (pinned) { pinned = ""; painted = ""; }
    // the viewer first: switching sections closes any left dock
    document.getElementById("nav-viewer")?.click();
    setTimeout(() => { getReview().open().catch((err) => console.warn("[aln] review failed", err)); }, 50);
  });
  window.addEventListener("cls-mode-changed", (e) => {
    if (e.detail?.mode !== "structure") review?.close();
    if (e.detail?.mode === "structure" || !view3dOn) return;
    // only the active mode paints in 3D
    resumeView = view3dOn;
    setView("");
  });

  function render() {
    if (!area.isConnected) return;
    renderStatus();
    const set = currentSet();
    const res = $("[data-aln-results]");
    res.classList.toggle("hidden", !set);
    if (!set) { if (view3dOn) setView(""); return; }
    const bands = set.stats?.bands || [];
    // D119: a new run or another pair opens on the first group with work
    const seed = set.pairKey + "|" + (set.ranAt || 0);
    if (seed !== groupSeed) {
      groupSeed = seed;
      if (!pinned) { filter = { ...filter, group: defaultGroup(groupCounts(records(set))), kind: "" }; limit = PAGE; }
    }
    renderOverview(set, bands);
    renderFilters(set, bands);
    renderList(set, bands);
    sync3d();
  }

  // ---------------- wiring ----------------
  let pend = 0;
  const visible = () => area.isConnected && area.offsetParent !== null;
  const later = () => { if (pend) return; pend = requestAnimationFrame(() => { pend = 0; if (visible()) render(); }); };
  window.addEventListener("cls-changed", later);
  window.addEventListener("coo-models-changed", () => { fillPickers(); later(); });
  document.addEventListener("languageLoaded", () => {
    if (!area.isConnected) return;
    if (typeof window.applyI18n === "function") window.applyI18n(area);
    fillPickers();
    fillOpts();
    render();
    renderViewBar(); // tooltips and the note
  });

  fillPickers();
  fillOpts();
  renderViewBar();
  const api = {
    /**
     * Issue reopen (A9, through cls-mode.js): pick the pair of the link,
     * paint its finding alone in Overlap, mark it; the camera stays where
     * the issue put it. null: end an issue's single paint. Resolves true
     * when the finding was painted.
     */
    async restoreIssue(link) {
      if (!link) {
        if (pinned) { pinned = ""; setView(""); }
        return false;
      }
      const [arcFile, strFile] = String(link.pairKey || "").split("\u001F");
      const list = models();
      const a = list.find((m) => m.fileName === arcFile), s = list.find((m) => m.fileName === strFile);
      if (!a || !s) return false;
      roles = { arc: a.id, str: s.id };
      userPicked = true;
      fillPickers();
      const set = currentSet();
      const rec = set?.clashes.get(link.clashKey);
      if (!rec) return false;
      view3dOn = "overlap";
      renderViewBar();
      pinned = link.clashKey;
      painted = "";
      sync3d(true);
      const v = getView();
      if (!v) return false;
      await v.focus(rec, { camera: false });
      if (visible()) render();
      return true;
    },
    /** Bottom panel (A9b): compact layout while docked. */
    setDocked(on) { area.classList.toggle("aln-in-dock", !!on); },
    /** The dock closes: the walk closes, the 3D view waits for show(). */
    park() {
      review?.close();
      if (!view3dOn) return;
      resumeView = view3dOn;
      setView("");
    },
    /**
     * Toolbar Clash Review in Structure check mode: open the walk on the
     * listed findings, or close it. Resolves true when open.
     */
    async toggleReview() {
      if (review?.isOpen()) { review.close(); return false; }
      if (!currentSet()) return false;
      if (pinned) { pinned = ""; painted = ""; }
      await getReview().open();
      return true;
    },
    show() {
      fillPickers();
      render();
      if (resumeView && !view3dOn) { const v = resumeView; resumeView = ""; setView(v); }
    },
  };
  return api;
}

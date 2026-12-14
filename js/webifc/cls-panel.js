// ============================================================
// cls-panel.js — Clash detection: Model Coordination section (C3)
// ------------------------------------------------------------
// Renders into #clashSection:
//   - pair MATRIX over the loaded models (upper triangle): tick
//     the pairs to test; cells show open/total counts and a
//     "model changed" stale badge from the stored fingerprints
//   - run controls: tolerance (mm), Run selected, Cancel,
//     progress line; element collection is cached per model for
//     the session
//   - clash LIST: pair + status filters, depth in mm, inline
//     status select, Accept shortcut; a row click emits
//     "cls-focus" (3D tint/zoom hooks in via C4)
//   - "Last run" line in the run card's progress slot when idle
//     (stored whole-run record, cls-last-run.js) and the "Run details" log at the very bottom
//     (one row per pair; phase timings go to the console only)
//
// Data through cls-engine.js + cls-store.js only; models through
// window.__cooModels. Re-renders on cls-changed / coo-models-changed.
// ============================================================

import {
  collectClashElements,
  runPairClash,
  CLS_DEFAULT_TOLERANCE,
  CLS_ENGINE_VERSION,
  CLS_NARROW_BUILD,
  CLS_SUGGESTED_SKIP_PAIRS,
  pairTransform,
  transformBox,
  applyMat4Point,
  mat4Signature,
} from "./cls-engine.js";
import { poolSelfTest, releaseClashMemory, trimClashCaches, clashCacheTris, memoryBudgets } from "./cls-narrow.js";
import { turnedBoxesFor, matrixHasRotation } from "./cls-turned.js";
import { yieldToHost } from "./cls-yield.js";
// federation clash preset (project mode): .ltf clash block <-> panel state
import { presetFromLtf, clashBlockFromUi } from "./cls-ltf.js";
// shared clash results (project mode, M3): compact snapshot in the folder
import { encodeSnapshot, decodeSnapshot, signatureKey } from "./cls-snapshot.js";
import { cdeToast } from "./coo-cde.js";
import { initClsDecisions } from "./cls-decisions.js";
import { initClsZoneShare } from "./cls-zone-share.js";
import { initClsZonesPanel } from "./cls-zones-panel.js";
import { zoneToScene, zoneScopeSig, zoneScopeRecord, zoneScopeChanged, itemsInZones, scopeKeyOf } from "./cls-zones.js";
import { createZoneTags, NO_ZONE } from "./cls-zone-tags.js";
import { defaultRules } from "./cls-rules.js";
import { priorityOfDepth, defaultWeights } from "./cls-severity.js";
import { clashTypeOf, CLASH_TYPES } from "./cls-type.js";
import { ruleSentence, weightSentence, sentenceText } from "./cls-rule-sentence.js";
import {
  REL_NONE, allViews, viewById, viewFilterOf, applyViewFilter, sameFilter, DEFAULT_VIEW_ID, newViewId,
} from "./cls-views.js";
import { mountRulesEditor, mountWeightsEditor, ensureEditorStyle } from "./cls-rules-editor.js";
// "Last run" record and its text (top strip, run details times)
import { lastRunDetail, formatRunDate, formatRunDuration } from "./cls-last-run.js";
import { parseNameTerms, nameTermsSig, nameTermsText, makeNameMatcher } from "./cls-names.js";
import { parentMapFromTree, selfRulesSig, selfSkipListText, CLS_SELF_SPATIAL } from "./cls-self.js";
import { initClsMode } from "./cls-mode.js";
import { reviewKeyAction, reviewProgress, liveIssueIndex, issueKeyOf } from "./cls-review.js";
import { openIssueBatch, noteVanishedIssues } from "./cls-issues-ui.js";
import { statusMap } from "./cls-issues.js";
import {
  initClsStore, getClsStore, pairKeyOf, splitPairKey, setCounts, CLS_STATUSES,
  isClashableClass,
  cachedElementsGet, cachedElementsPut, fingerprintsMatch,
} from "./cls-store.js";

export const CLS_BUILD = 67; // v67: clash within one model S6: Last run counts self pairs (selfPairs), .ltf preset / save carry selfClash; v66: clash within one model S5: Advanced switch "Clashes within each model" (project setting), tickable matrix diagonal, one-model matrix, run lists include self pairs only when on, a self pair collects its model once; v65: clash within one model S4 (.claude/cls-self-clash-plan.md): parent links per model for self pairs (parentLinksOf), skip-unchanged rule compares the self rules; v64: federation preset (.ltf clash.excludedNames) applies and saves the excluded names; project names load under the preset rule like the classes; v63: excluded names reporting: run log line + per-model left-out count + per-pair "resolved by excluded names", names in the Last run record; v62: Excluded names (Advanced options): per-project terms (cls-names.js), run filter on name or type, pair reruns when the terms change, extent key; v61: review dock copy icon next to the label: GlobalIds of the open clash (A, B), hidden in Show all / with no clash; v60: review dock filters in the user's order (model, against, levels, grouping, relation, type; zone last), two columns; v59: review dock labels: "Previous clash" / "Next clash" tooltips, full class names in the Cls A / Cls B tooltips, view mode tooltip names all three modes, Lucide carets on the dock model filters; v58: review dock rows: badges, number, type, storey / zone and depth on line 1; element A and B on their own lines (teal / amber dot, class on the right); v57: review dock filters in a fold ("Filters (n)" next to the View select, closed by default, kept in the browser; n = filters changed from the defaults); v56: review dock display row: view mode + settings menu (context radius, Show all style); Show all next to the View select; v55: review dock step control (Lucide prev / next around "20 / 164"), position left out of the label, Lucide close icon, Show all message one line (hint in the tooltip); v54: GlobalId line in each clash row (click copies it, row stays closed) and "Copy GlobalIds" for the filtered clashes (resolved left out); v53: Export .xlsx shown in both modes (last in the header), workbook carries linked issue numbers and the Structure check sheet (cls-excel.js v11, P10 A11); v52: "Create issues" for the listed clashes (cls-issues-ui.js, P10 A10b), clash issue text and marker shared with the dock (clashIssueText, clashMarkerOf), rerun note on issues of vanished clashes (D111); v51: review keys, reviewed count, comment in the dock (P10 A8); v50: "Clash | Structure check" switch next to the title (cls-mode.js, P10 A6, D114): header marks data-cls-page / data-cls-head / data-cls-modes / data-cls-clash-only, nothing else changed; v49: full clash repaint after a model switch passed to the paint owner (claim repaint, P9 C4) instead of window.__clsRepaintAll; v48: clash picking registers on the shared pick guard (window.__pickGuard, P9 C3) instead of __clsPickGuard / __clsPickActive; v47: clash paint takes the shared paint owner (one painter at a time); another tool painting closes the review dock; v46: results by zone (Zone column and filter in list and dock, zone in Excel / CSV and the issue text, zones of the focused clash drawn, zone run scope kept in snapshots); v45: zone runs (Run scope from the Zones card: elements touching a ticked zone, skip rule per scope, outside clashes kept, Last run zones / zone changed, scope chip); v44: Zones card (cls-zones-panel.js) under Priority weights; v43: clash zones state owner started with the panel (cls-zone-share.js, no UI yet); v42: large-run notice above 300 pairs to test (Force choices applied after it), shared choiceDialog; v41: pause between pairs through yieldToHost (background tabs not throttled); v40: run details append one row per entry (full rebuild only on run start, toggle, language, preset); v39: quiet pair merges during a run (one redraw per 2 s, one save per 30 s, flush at the end); v38: review-bubble element boxes kept for at most 8 models (LRU), a paint holds its own boxes, pre-warm stops at the cap; v37: exclusions adopted after the store record loads (skip-unchanged never matched), each pair stores the exclusions its run used; v36: apart pairs (tested-element extents per model do not meet by the tolerance) recorded empty without collect or test, "apart" run row; stored clashes on classes no longer tested (IFCSITE) rerun the pair; v35: element-box cache keyed by the real project offset + frame tag (cls-store key v4); v34: "models changed, run again" on the Last run line, "Run selected (N)" (off at zero), Run details row filters the list to its pair, Pair column as discipline tags ([SAN]-[MEP]), dashboard tiles and resolution bar in one card, short help text without em dashes; v33: "Last run" line in the run card's progress slot, shown when idle (stored record, cls-last-run.js, minutes past 60 s), run details moved to the bottom as one row per pair, phase timings to the console; v32: issue restore paints the linked clash (filtered out or not) with the saved camera, one paint at a time and only the latest; v31: sentence rule / weight editors, Advanced options / rules / weights as cre-* cards, "Show" focus filter with chip (list and dock); v30: dock "Show all (N)" follows list filter changes and status changes (overview repaints); v29: priority and type choices kept in the browser, active view grouping restored; saved views (cls-views.js): View dropdown in list and dock, built-in views, save / update / rename / delete user views, "(modified)" mark; v28: clash type (cls-type.js): Type column, filter in list and dock, tag in dock rows; v27: duplicates hidden by default (relation filter saved, Default button), dashboard "Filtered out" card (Expected + open duplicates), hatched duplicates bar segment, list count names hidden duplicates; v26: relation filter (inside / crossing / duplicate / not checked) in list and dock, Priority weights card spacing; v25: status filter defaults to New + Active (ticked = shown, kept in the browser, Default button, "(2 of 5)"), list count shows clashes hidden by status; v24: priority = depth shifted by class-pair weights (badges with explanation, filter, sort, dock label, issue text), Priority weights card; v23: rule editor suggests the IFC classes of the clash results; v22: rules editor in the coordination card (cls-rules-editor.js), project rule file read-only when opened from project-core; v21: status filter as checkbox dropdown (list + dock, untick to exclude), black checkboxes in dropdowns, advanced options and rules card, "inside" tag in rule rows; v20: status Expected (dashboard, badges, group "Expected N"), expected-clash rules card (built-in rules, on/off), run log rule count; v19: level filter (either side), group by element identity (model + GlobalId) with partner classes, Accept per group, shared filter/group helpers for list and dock; v18: relation tag in the clash lists (inside / dup); v17: clash focus touches only models near the clash (others hidden whole), no first-click box load for far models; v16: scoped viewer theme and persistent theme-toggle menus; v15: scaled first model (unit fix): tolerance in, depths out in real metres; v14: min. depth filter (Depth header, view only, no re-run), matrix marks pairs whose models do not overlap; v13: pair trim by mesh-cache size, heap % log only; v12: heap guard keeps the worker pool and the shared model's meshes; v11: chain pair order (pool + meshes survive a whole matrix) and next pair collected while this one verifies; v10: building-grid boxes on rotated buildings (cls-turned.js); v9: v9: memory hygiene between pairs of a queue (whole matrix froze, pair by pair worked); v8: federation-scoped store + snapshot limited to this federation's models; v7: see-only gating (run, status, import);  v6: shared left-dock slot;  v5: element-box cache frame tag (engine v13 un-baked boxes); v4: duplicate-guid-safe resolution

// Element boxes are stored UN-BAKED (data space) since engine v13. Older
// persisted caches may hold world-baked boxes captured under a pose: this
// frame tag in the cache keys (element boxes, building-grid boxes) keeps
// them apart.
const ELEMENT_BOX_FRAME = "f2";

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function mm(n) {
  return Math.round((n || 0) * 1000) + " mm";
}
// UI text: page dictionary (lang/<code>/ifcscope.js), English
// fallback; {name} placeholders filled from vars
function t(key, fallback, vars) {
  const d = (typeof window !== "undefined" && window.BASE_PAGE) || {};
  let v = d[key] || fallback;
  if (typeof v === "function") return v(vars);
  if (vars) v = String(v).replace(/\{(\w+)\}/g, (m, x) => (vars[x] != null ? String(vars[x]) : m));
  return v;
}
/* See-only (M3 step 3 of the handoff): a project opened without edit
 * rights may review, filter, export and raise issues. It may not run the
 * detection, change a status or import statuses/comments: those would
 * diverge from the team (nothing is published) and stick in this
 * browser's clash store. Read live: the panel can open before the project
 * handoff finished. */
export function clsSeeOnly(win) {
  const w = win || (typeof window !== "undefined" ? window : null);
  const c = w && w.__cdeCtx;
  return !!(c && c.readOnly);
}
export const CLS_SEE_ONLY_TEXT = {
  banner: ["clsViewOnlyBanner", "View-only access: you can review, filter and export clashes and raise issues. Running the detection, changing statuses and importing need edit access."],
  run: ["clsViewOnlyRun", "Running the clash detection needs edit access to this federation."],
  status: ["clsViewOnlyStatus", "Changing clash statuses needs edit access to this federation."],
  import: ["clsViewOnlyImport", "Importing statuses and comments needs edit access to this federation."],
  issues: ["clsViewOnlyIssues", "Creating issues for many clashes needs edit access to this federation."],
};
const seeOnlyText = (k) => t(CLS_SEE_ONLY_TEXT[k][0], CLS_SEE_ONLY_TEXT[k][1]);
// Depth-only priority (steps 1-4), kept for callers outside the clash
// review; the lists use sevOf(): depth shifted by the class-pair weight.
export function priorityOf(depth) {
  return priorityOfDepth(depth);
}
// Severity of a list row ({set, c}): store-cached, depth + class weight
// (cls-severity.js). Falls back to depth only before the store exists.
function sevOf(c, set) {
  return getClsStore()?.severityOf?.(c, set) || { priority: priorityOfDepth(c.depth), base: priorityOfDepth(c.depth), weight: "medium", row: null, rank: 0 };
}
// tooltip: how the priority came about
function sevTip(sev, c) {
  const mmTxt = Math.round((c.depth || 0) * 1000) + " mm";
  if (!sev.row || sev.weight === "medium") return t("clsPrioTipBase", "Depth {mm} → {p}", { mm: mmTxt, p: sev.base });
  const name = sev.row.nameKey ? t(sev.row.nameKey, sev.row.name) : sev.row.name || "";
  const w = sev.weight === "high" ? t("clsWeightHigh", "High") : t("clsWeightLow", "Low");
  if (!name) return t("clsPrioTipWeightNoName", "Depth {mm} → {base} · weight {w} → {p}", { mm: mmTxt, base: sev.base, w, p: sev.priority });
  return t("clsPrioTipWeight", "Depth {mm} → {base} · weight {w} ({row}) → {p}", { mm: mmTxt, base: sev.base, w, row: name, p: sev.priority });
}
// priority badge for list and dock rows
function prioBadge(c, set, cls) {
  const sev = sevOf(c, set);
  return `<span class="${cls} rounded font-bold ${prioCls(sev.priority)}" data-prio="${sev.priority}" title="${esc(sevTip(sev, c))}">${sev.priority}</span>`;
}
function prioCls(p) {
  if (p === "High") return "bg-red-100 text-red-700";
  if (p === "Medium") return "bg-amber-100 text-amber-700";
  return "bg-slate-100 text-slate-500";
}
// Copy plain text to the clipboard. Resolves true on success. The async
// Clipboard API needs a secure context; plain http and older browsers use
// a hidden textarea + execCommand. No side effect besides the clipboard.
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* denied or insecure context: try the fallback */ }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}
// Element cell of a clash row: name, class / storey, and the GlobalId as
// a small button (click copies it; the host click handler keeps the row
// from opening the clash). No GlobalId: no third line.
function elementCell(side) {
  const primary = side.name || side.type || side.cls || "-";
  const sub = [side.cls !== primary ? side.cls : "", side.storey ? "· " + side.storey : ""]
    .filter(Boolean)
    .join(" ");
  return (
    `<div class="font-semibold truncate max-w-[200px]" title="${esc(primary)} (${esc(side.guid || "")})">${esc(primary)}</div>` +
    (sub ? `<div class="text-[9px] text-slate-400 truncate max-w-[200px]">${esc(sub)}</div>` : "") +
    (side.guid
      ? `<button type="button" data-copy-guid="${esc(side.guid)}" class="block w-full font-mono text-[9px] text-slate-400 hover:text-blue-700 hover:underline truncate max-w-[200px] text-left" title="${esc(t("clsCopyGuidTip", "Click to copy this GlobalId"))}">${esc(side.guid)}</button>`
      : "")
  );
}
// Small list tag for the stored clash relation (engine v17). Crossing,
// the common case, and unknown (box-only or older run) show no tag.
function relationTag(c, pad = "py-0.5") {
  let label, tip;
  if (c.relation === "embedded") {
    label = t("clsRelEmbedded", "inside");
    tip = c.inner === "a"
      ? t("clsRelEmbeddedATip", "Element A is fully inside element B")
      : t("clsRelEmbeddedBTip", "Element B is fully inside element A");
  } else if (c.relation === "duplicate") {
    label = t("clsRelDuplicate", "dup");
    tip = t("clsRelDuplicateTip", "Same shape in both models (duplicate)");
  } else return "";
  return ` <span class="px-1 ${pad} rounded text-[9px] font-bold bg-violet-100 text-violet-700" data-relation="${esc(c.relation)}" title="${esc(tip)}">${esc(label)}</span>`;
}
// Clash type (cls-type.js): label and small tag. Colours: amber = a
// missing opening to request, red = services against each other, slate
// for the rest.
const TYPE_STYLE = {
  opening: "bg-amber-100 text-amber-800", embedded: "bg-violet-100 text-violet-700",
  mep: "bg-red-100 text-red-700", soft: "bg-slate-100 text-slate-500", other: "bg-slate-100 text-slate-600",
};
function typeLabel(v) {
  if (v === "opening") return t("clsTypeOpening", "Missing opening");
  if (v === "embedded") return t("clsTypeEmbedded", "Inside structure");
  if (v === "mep") return t("clsTypeMep", "MEP × MEP");
  if (v === "soft") return t("clsTypeSoft", "Soft host");
  return t("clsTypeOther", "Other");
}
function typeTip(v) {
  if (v === "opening") return t("clsTypeOpeningTip", "A service crosses a wall, slab, column or beam with no modelled opening (modelled openings are already subtracted)");
  if (v === "embedded") return t("clsTypeEmbeddedTip", "A service sits fully inside a structural element");
  if (v === "mep") return t("clsTypeMepTip", "Services against each other (pipes, ducts, cables, equipment)");
  if (v === "soft") return t("clsTypeSoftTip", "A covering or furniture is involved: usually minor");
  return t("clsTypeOtherTip", "Any other combination (architecture against structure, doors...)");
}
function typeTag(c, pad = "py-0.5") {
  const v = clashTypeOf(c);
  return `<span class="px-1 ${pad} rounded text-[9px] font-bold whitespace-nowrap ${TYPE_STYLE[v]}" data-type="${v}" title="${esc(typeTip(v))}">${esc(typeLabel(v))}</span>`;
}
// chip for the rule / weight focus ("Rule: … ×"), list and dock
function focusChipHtml() {
  const f = navFilter.focus;
  if (!f) return "";
  const label = f.kind === "rule" ? t("clsRuleFocusChip", "Rule: {name}", { name: f.label }) : t("clsWeightFocusChip", "Priority row: {name}", { name: f.label });
  return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-violet-300 bg-violet-50 text-violet-700 text-[11px] max-w-full">
    <span class="truncate" title="${esc(label)}">${esc(label)}</span>
    <button type="button" data-focus-clear class="shrink-0 hover:text-violet-900" title="${esc(t("clsFocusClearTip", "Back to the filters"))}"><i data-lucide="x" class="pointer-events-none" style="width:12px;height:12px"></i></button>
  </span>`;
}
// "Accept N" / "Expected N" buttons on a group header (section and dock).
// attr gets the group key, data-gstatus the status to set. Hidden when the
// group has nothing open; disabled, never hidden, under see-only access.
function groupAcceptHtml(key, openCount, locked, attr) {
  if (!openCount) return "";
  const btn = (status, label, tipKey, tipFb, cls) => {
    const tip = locked ? seeOnlyText("status") : t(tipKey, tipFb);
    return `<button type="button" ${attr}="${esc(key)}" data-gstatus="${status}" ${locked ? "disabled" : ""} title="${esc(tip)}"
    class="shrink-0 px-1.5 py-0.5 rounded border ${cls} text-[10px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed">${esc(label)} ${openCount}</button>`;
  };
  return btn("Expected", t("clsExpected", "Expected"), "clsExpectGroupTip", "Mark the open clashes of this group as Expected",
    "border-violet-300 text-violet-700 hover:bg-violet-50 mr-1") +
    btn("Accepted", t("clsAccept", "Accept"), "clsAcceptGroupTip", "Mark the open clashes of this group as Accepted",
      "border-emerald-300 text-emerald-700 hover:bg-emerald-50 mr-2");
}
// Group action: confirm, then set the open clashes of a group to
// "Accepted" or "Expected" as a human decision. Returns the count changed.
function setGroupStatus(store, rows, status) {
  if (status !== "Accepted" && status !== "Expected") return 0;
  const open = (rows || []).filter(({ c }) => isOpenClash(c));
  if (!open.length) return 0;
  const ask = status === "Expected"
    ? t("clsCfExpectGroup", "Mark {n} open clash(es) of this group as Expected?", { n: open.length })
    : t("clsCfAcceptGroup", "Mark {n} open clash(es) of this group as Accepted?", { n: open.length });
  if (!window.confirm(ask)) return 0;
  return store.setStatusMany(open.map(({ set, c }) => ({ pairKey: set.pairKey, clashKey: c.key })), status);
}
// display name of an expected-clash rule id, from the current rule list
// (built-in names are translated; a deleted rule shows its id)
function ruleNameOf(id) {
  const r = getClsStore()?.ruleById?.(id);
  return r ? (r.nameKey ? t(r.nameKey, r.name) : r.name) || String(id) : String(id || "");
}
function statusCls(s) {
  if (s === "Accepted") return "bg-emerald-100 text-emerald-700";
  if (s === "Expected") return "bg-violet-100 text-violet-700";
  if (s === "Resolved") return "bg-slate-100 text-slate-400";
  if (s === "Active") return "bg-sky-100 text-sky-700";
  return "bg-amber-100 text-amber-700"; // New
}

// generic checkbox-dropdown filter. Options resolved by INDEX (values never
// enter DOM attributes). getOptions() -> string[]; selected: Set<string>;
// labelOf(value) -> display text (values stay language-independent).
// extra.defaults: a "Default" button restores that selection;
// extra.storeKey: the selection is saved in the browser (saveCheckFilter);
// extra.ofTotal: the count reads "(2 of 5)".
function wireCheckDropdown(root, key, getOptions, selected, onChange, labelOf = (v) => v, extra = {}) {
  const btn = root.querySelector(`[data-dd-btn="${key}"]`);
  const pop = root.querySelector(`[data-dd-pop="${key}"]`);
  if (!btn || !pop) return { refresh: () => { } };
  const changed = () => {
    if (extra.storeKey) saveCheckFilter(extra.storeKey, selected);
    onChange();
  };
  const refresh = () => {
    const opts = getOptions();
    btn.querySelector("[data-dd-count]").textContent = !selected.size ? ""
      : extra.ofTotal ? t("clsDdOfTotal", "({n} of {total})", { n: selected.size, total: opts.length }) : `(${selected.size})`;
    pop.innerHTML = opts.length
      ? opts
        .map(
          (n, i) => `<label class="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-slate-50 cursor-pointer">
          <input type="checkbox" data-dd-idx="${i}" ${selected.has(n) ? "checked" : ""} class="accent-black shrink-0">
          <span class="truncate text-[11px]" title="${esc(labelOf(n))}">${esc(labelOf(n))}</span></label>`,
        )
        .join("") +
      (extra.defaults
        ? `<button data-dd-default class="w-full mt-1 px-2 py-1 rounded border border-slate-200 text-[10px] text-slate-500 hover:bg-slate-50" title="${esc(t("clsDdDefaultTip", "Back to the default selection"))}">${esc(t("clsDdDefault", "Default"))}</button>`
        : "") +
      `<button data-dd-clear class="w-full mt-1 px-2 py-1 rounded border border-slate-200 text-[10px] text-slate-500 hover:bg-slate-50">${esc(t("clsClear", "Clear"))}</button>`
      : `<p class="text-[11px] text-slate-400 italic px-1">${esc(t("clsNoOptions", "No options."))}</p>`;
    pop.__opts = opts;
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    document.querySelectorAll("[data-dd-pop]").forEach((p) => { if (p !== pop) p.classList.add("hidden"); });
    refresh();
    pop.classList.toggle("hidden");
  });
  pop.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-dd-idx]");
    if (!cb) return;
    const v = (pop.__opts || [])[Number(cb.dataset.ddIdx)];
    if (v == null) return;
    cb.checked ? selected.add(v) : selected.delete(v);
    refresh();
    changed();
  });
  pop.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.target.closest("[data-dd-clear]")) {
      selected.clear();
      refresh();
      changed();
    } else if (extra.defaults && e.target.closest("[data-dd-default]")) {
      selected.clear();
      for (const v of extra.defaults) selected.add(v);
      refresh();
      changed();
    }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("[data-theme-toggle], #theme-toggle")) pop.classList.add("hidden"); });
  // a saved selection (status, relation) shows its count before any click
  if (extra.storeKey && selected.size) refresh();
  return { refresh };
}

// "group by" options, shared by the section list and the review dock.
// "element" = element identity (model + GlobalId); "elementA/B" group by
// name or type (several elements can share one group).
function groupOptionsHtml() {
  return [["", "clsNoGrouping", "No grouping"], ["element", "clsGroupByElement", "Group by element"],
  ["storey", "clsGroupByLevel", "Group by level"],
  ["elementA", "clsGroupByA", "Group by name/type A"], ["elementB", "clsGroupByB", "Group by name/type B"]]
    .map(([v, k, fb]) => `<option value="${v}" data-i18n="${k}">${esc(t(k, fb))}</option>`).join("");
}
// keys = [labelKey, titleKey]: common.js retranslates them on a language switch
function ddHtml(key, label, title = "", small = false, block = false, keys = []) {
  const pad = small ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-1.5";
  const width = block ? " w-full flex items-center justify-between gap-1 text-left" : "";
  const lbl = keys[0] ? `<span data-i18n="${keys[0]}">${esc(label)}</span>` : esc(label);
  const tip = keys[1] ? ` data-i18n-title="${keys[1]}"` : "";
  const inner = block
    ? `<span class="truncate">${lbl} <span data-dd-count class="text-slate-400"></span></span><span class="text-slate-400 shrink-0">▾</span>`
    : `${lbl} <span data-dd-count class="text-slate-400"></span> ▾`;
  return `<div class="relative${block ? " w-full min-w-0" : ""}">
    <button data-dd-btn="${key}" type="button" title="${esc(title)}"${tip}
      class="${pad}${width} border border-slate-200 rounded bg-white hover:border-slate-400">
      ${inner}
    </button>
    <div data-dd-pop="${key}"
      class="hidden absolute z-40 mt-1 left-0 w-56 max-h-56 overflow-y-auto bg-white border border-slate-200 rounded shadow-lg p-2 space-y-1"></div>
  </div>`;
}

export function initClsPanel(host) {
  console.log(
    `%c[cls] engine v${CLS_ENGINE_VERSION} — ${CLS_NARROW_BUILD}`,
    "background:#2563eb;color:#fff;padding:2px 6px;border-radius:3px;font-weight:bold",
  );
  if (!host || host.dataset.clsPanel) return null;
  host.dataset.clsPanel = "1";
  ensureEditorStyle(); // cre-* card and editor styles
  // worker pool self-test: a broken worker deployment must be loud
  poolSelfTest().then((r) => {
    if (r.ok) console.info(`[cls] worker pool OK: up to ${r.workers} worker(s)`);
    else console.warn(`[cls] worker pool UNAVAILABLE (runs stay single-threaded): ${r.error}`);
  });
  const store = initClsStore();

  // ---- session state ----
  const ticked = new Set(); // pairKeys selected in the matrix
  const selectedModels = new Set(); // fileNames ticked next to their name
  const elementCache = new Map(); // modelId -> items (session cache)
  let runToken = null;
  let sumOpen = false;
  // clash zones (S2-S4): set at the end of init, read by the run and the Last run line
  let zoneShare = null;
  let zonesPanel = null;
  // model/status/class/priority filters are SHARED with the left clash
  // review dock (navFilter): changing them in either place filters both
  const listClsA = navFilter.clsA;
  const listClsB = navFilter.clsB;
  const listPrio = navFilter.prio;
  let listGroup = "";
  const listSelected = new Set(); // "pairKey\u0000clashKey" ticked in the list (bulk accept)
  const selKey = (row) => row.set.pairKey + "\u0000" + row.c.key;
  let selAnchor = null; // last clicked row index (focusRows order) for shift-range
  let selShift = false; // shift held on the mousedown that produced the change
  const excludedCls = new Set(); // classes skipped by the ENGINE run
  // name / type terms skipped by the run (cls-names.js), per project in
  // the store; .claude/cls-excluded-names-plan.md E3
  let excludedNames = [];
  // clash within one model (self-clash plan S5): the matrix diagonal is a
  // pair only while this is on; follows the project setting
  let selfOn = false;
  const isSelfPk = (pk) => { const { a, b } = splitPairKey(pk); return a === b; };
  // one column template drives BOTH the clash table (colgroup + table-fixed)
  // and the second filter row (CSS grid), so filters sit over their columns:
  // ID | Status | Element A | Element B | Priority | Type | Depth | Pair | (Zone) | actions
  // The Zone column shows only while the project has zones (zones plan S5).
  const LIST_COL_W = ["56px", "110px", "", "", "96px", "104px", "72px", "100px", "84px"];
  const ZONE_COL_W = "96px";
  const listColWidths = () => (zoneTags.zones().length
    ? [...LIST_COL_W.slice(0, 8), ZONE_COL_W, LIST_COL_W[8]] : LIST_COL_W);
  const LIST_GRID = "56px 110px minmax(0,1fr) minmax(0,1fr) 96px 104px 72px 100px 84px";
  const listGrid = () => listColWidths().map((w) => w || "minmax(0,1fr)").join(" ");
  const listColgroup = () =>
    "<colgroup>" +
    listColWidths().map((w) => (w ? `<col style="width:${w}">` : "<col>")).join("") +
    "</colgroup>";
  // Excluded by default on a fresh project: sites (terrain) and spaces
  // (room volumes) clash with everything and drown real conflicts.
  const CLS_DEFAULT_EXCLUDED = ["IFCSITE", "IFCSPACE"];
  let listOpen = true;     // open by default
  let listLimit = 50;      // pagination window
  let focusRows = [];      // snapshot for prev/next stepping
  let focusIndex = -1;

  host.innerHTML = `
  <div class="flex-1 min-h-0 overflow-y-auto w-full">
    <div class="max-w-5xl mx-auto p-6 space-y-4" data-cls-page>
      <div class="flex items-center justify-between" data-cls-head>
        <div class="flex items-center gap-3">
          <h2 class="text-base font-bold text-slate-800" data-i18n="clsTitle">${t("clsTitle", "Model Coordination")}</h2>
          <div data-cls-modes></div>
        </div>
        <div class="flex items-center gap-2 text-xs">
        <div class="flex items-center gap-2" data-cls-clash-only>
          <button data-ltf-save class="hidden px-3 py-1.5 rounded border border-blue-200 text-blue-600 font-semibold hover:bg-blue-50" title="${esc(t("clsSaveFedTip", "Store the ticked pairs, tolerance and exclusions in the federation (.ltf) for the whole team"))}" data-i18n-title="clsSaveFedTip" data-i18n="clsSaveFed">${t("clsSaveFed", "Save to federation")}</button>
          <button data-issues-batch class="px-3 py-1.5 rounded border border-slate-300 text-slate-600 font-semibold hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed" title="${esc(t("clsIssuesTip", "Create issues for the clashes listed below"))}" data-i18n-title="clsIssuesTip" data-i18n="clsIssuesBtn">${t("clsIssuesBtn", "Create issues...")}</button>
          <button data-xlsx-import class="px-3 py-1.5 rounded border border-slate-300 text-slate-600 font-semibold hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed" data-i18n="clsImportXlsx">${t("clsImportXlsx", "Import .xlsx")}</button>
        </div>
          <button data-xlsx-export class="px-3 py-1.5 rounded border border-slate-300 text-slate-600 font-semibold hover:bg-slate-50" title="${esc(t("clsExportXlsxTip", "Clashes and Structure check findings, with linked issue numbers"))}" data-i18n-title="clsExportXlsxTip" data-i18n="clsExportXlsx">${t("clsExportXlsx", "Export .xlsx")}</button>
        </div>
      </div>
      <div data-cls-viewonly class="hidden px-3 py-2 rounded border border-amber-200 bg-amber-50 text-[11px] text-amber-800"></div>

      <div class="bg-white rounded border border-slate-200 shadow-sm p-4">
        <div class="flex items-center justify-between gap-3 flex-wrap mb-3">
          <div class="flex items-center gap-2 text-[11px]">
            <button data-cls-help class="w-5 h-5 rounded-full border border-slate-300 text-slate-500 hover:bg-slate-100 text-[11px] font-bold leading-none" title="${esc(t("clsHelpTip", "What do these options do?"))}" data-i18n-title="clsHelpTip">?</button>
            <span class="text-slate-500 font-semibold" data-i18n="clsMatrix">${t("clsMatrix", "Clash matrix")}</span>
          </div>
          <div class="flex items-center gap-1.5 text-[11px]">
            <span data-zonescope class="hidden max-w-[240px] truncate px-2 py-0.5 rounded-full border border-blue-200 bg-blue-50 text-blue-700"></span>
            <button data-run class="px-2.5 py-1 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-40"><span data-i18n="clsRunSelected">${t("clsRunSelected", "Run selected")}</span><span data-runcount></span></button>
            <button data-runall class="px-2.5 py-1 rounded border border-blue-300 text-blue-700 font-semibold hover:bg-blue-50 disabled:opacity-40" data-i18n="clsRunAll">${t("clsRunAll", "Run whole matrix")}</button>
            <button data-cancel class="hidden px-2.5 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50" data-i18n="btnCancel">${t("btnCancel", "Cancel")}</button>
          </div>
        </div>
        <div data-cls-help-box class="hidden mb-3 p-3 rounded border border-blue-200 bg-blue-50/60 text-[11px] text-slate-700 leading-relaxed space-y-1.5">
          <p data-i18n="clsHelpTolerance">${t("clsHelpTolerance", "<b>Tolerance (mm)</b>: the minimum overlap that counts as a clash. 10&nbsp;mm is the usual default.")}</p>
          <p data-i18n="clsHelpExcluded">${t("clsHelpExcluded", "<b>Excluded classes</b>: IFC classes left out of the run, such as spaces. Sites are never tested.")}</p>
          <p data-i18n="clsHelpExclNames">${t("clsHelpExclNames", "<b>Excluded names</b>: elements whose name or type contains a term are left out on both sides. Commas between terms; * is a wildcard. Clashes already found on them turn Resolved at the next run.")}</p>
          <p data-i18n="clsHelpSelf">${t("clsHelpSelf", "<b>Clashes within each model</b>: also tests each model against itself (the matrix diagonal). Parts of one element, such as a stair and its railing, and the pairs in the switch tooltip are not tested.")}</p>
          <p data-i18n="clsHelpSkipPairs">${t("clsHelpSkipPairs", "<b>Ignore furniture &amp; railing pairs</b>: skips noisy class pairs (list in the checkbox tooltip). They are not tested at all, so leave this off for final checks.")}</p>
          <p data-i18n="clsHelpForce">${t("clsHelpForce", "<b>Force re-run</b>: re-tests pairs even when nothing changed. Use after odd results.")}</p>
          <p data-i18n="clsHelpRun">${t("clsHelpRun", "<b>Run selected</b>: only the ticked pairs. <b>Run whole matrix</b>: every pair. Above 300 pairs to test, the run asks first.")}</p>
          <p data-i18n="clsHelpMatrix">${t("clsHelpMatrix", "<b>Matrix</b>: a row or column box ticks every pair of that model; a cell ticks one pair.")}</p>
          <p data-i18n="clsHelpLog">${t("clsHelpLog", "<b>Last run</b>: when, how many pairs and clashes, and how long. Saved with the results and in the Excel export. <b>Run details</b>: one row per pair at the bottom; click a row to list that pair.")}</p>
        </div>
        <p class="text-[11px] text-slate-500 mb-2" data-i18n="clsMatrixHint">${t("clsMatrixHint", "Tick a row or column box to select every pair of that model, or tick single pairs.")}</p>
        <!-- horizontal scroll lives on the matrix wrapper only: an overflow
             on the card would clip the Advanced-options popups below it -->
        <div data-matrix class="overflow-x-auto"></div>
        <!-- run options: collapsed by default, below the matrix -->
        <!-- run options, expected-clash rules and priority weights: three
             collapsible cards in the sentence-editor style (cre-* classes,
             cls-rules-editor.js); open state kept in the browser -->
        <div class="mt-3 space-y-2">
          <div class="cre-card" data-optcard>
            <button type="button" data-opttoggle class="cre-card-head">
              <i data-lucide="chevron-right" class="cre-chev pointer-events-none" style="width:14px;height:14px"></i>
              <span data-i18n="clsAdvanced">${t("clsAdvanced", "Advanced options")}</span>
            </button>
            <div data-optbody class="cre-card-body hidden">
              <div class="cre-opt-row">
                <span class="cre-opt-label" data-i18n="clsTolerance">${t("clsTolerance", "Tolerance")}</span>
                <input data-tol type="number" min="0" step="1" value="${CLS_DEFAULT_TOLERANCE * 1000}" class="cre-input cre-num"/>
                <span>mm</span>
              </div>
              <div class="cre-opt-row">
                <span class="cre-opt-label" data-i18n="clsExcluded">${t("clsExcluded", "Excluded classes")}</span>
                ${ddHtml("excl", t("clsExcludedChoose", "Choose classes"), t("clsExcludedTip", "IFC classes skipped by the clash run (e.g. furniture). Non-3D classes (annotations, grids) are never tested."), true, false, ["clsExcludedChoose", "clsExcludedTip"])}
              </div>
              <div class="cre-opt-row">
                <span class="cre-opt-label" data-i18n="clsExclNames">${t("clsExclNames", "Excluded names")}</span>
                <input data-exclnames type="text" spellcheck="false" autocomplete="off" class="cre-input" style="flex:1.4;width:auto;min-width:0"
                  placeholder="${esc(t("clsExclNamesPh", "e.g. ballast, temp*"))}" data-i18n-placeholder="clsExclNamesPh"
                  title="${esc(t("clsExclNamesTip", "Elements whose name or type contains one of these terms are left out of the run, on both sides. Separate terms with commas. Not case-sensitive. * is a wildcard: temp* = starts with temp."))}" data-i18n-title="clsExclNamesTip"
                  aria-label="${esc(t("clsExclNames", "Excluded names"))}"/>
              </div>
              <label class="cre-opt-row" style="cursor:pointer" data-selfcls-label>
                <span class="cre-opt-label" data-i18n="clsSelfClash">${t("clsSelfClash", "Clashes within each model")}</span>
                <input type="checkbox" role="switch" data-selfcls class="cre-switch">
              </label>
              <label class="cre-opt-row" style="cursor:pointer" data-skipcls-label>
                <span class="cre-opt-label" data-i18n="clsSkipPairs">${t("clsSkipPairs", "Ignore furniture &amp; railing pairs")}</span>
                <input type="checkbox" role="switch" data-skipcls class="cre-switch">
              </label>
              <label class="cre-opt-row" style="cursor:pointer" title="${esc(t("clsForceTip", "Re-test pairs even when neither model changed"))}" data-i18n-title="clsForceTip">
                <span class="cre-opt-label" data-i18n="clsForce">${t("clsForce", "Force re-run")}</span>
                <input type="checkbox" role="switch" data-force class="cre-switch">
              </label>
            </div>
          </div>
          <div class="cre-card" data-rulescard>
            <button type="button" data-rulestoggle class="cre-card-head">
              <i data-lucide="chevron-right" class="cre-chev pointer-events-none" style="width:14px;height:14px"></i>
              <span data-i18n="clsRules">${t("clsRules", "Expected-clash rules")}</span>
              <span data-rulessum class="cre-sum"></span>
            </button>
            <div data-rulesbody class="cre-card-body hidden"></div>
          </div>
          <div class="cre-card" data-weightscard>
            <button type="button" data-weightstoggle class="cre-card-head">
              <i data-lucide="chevron-right" class="cre-chev pointer-events-none" style="width:14px;height:14px"></i>
              <span data-i18n="clsWeights">${t("clsWeights", "Priority weights")}</span>
              <span data-weightssum class="cre-sum"></span>
            </button>
            <div data-weightsbody class="cre-card-body hidden"></div>
          </div>
          <div class="cre-card" data-zonescard>
            <button type="button" data-zonestoggle class="cre-card-head">
              <i data-lucide="chevron-right" class="cre-chev pointer-events-none" style="width:14px;height:14px"></i>
              <span data-i18n="clsZones">${t("clsZones", "Zones")}</span>
              <span data-zonessum class="cre-sum"></span>
            </button>
            <div data-zonesbody class="cre-card-body hidden"></div>
          </div>
        </div>
        <!-- fixed-height progress block: the bar fades in/out without
             changing layout, so the controls above never jump. The
             "Last run" line shares the slot and shows when it is idle. -->
        <div class="mt-2 h-7 relative">
          <p data-progress class="text-[11px] text-slate-500 h-4 truncate"></p>
          <p data-lastrun class="hidden absolute inset-x-0 top-0 text-[11px] text-slate-600 truncate"></p>
          <div data-bar-wrap class="w-full h-1.5 rounded-full bg-slate-100 overflow-hidden opacity-0 transition-opacity duration-150">
            <div data-bar class="h-full bg-blue-500 transition-all duration-200" style="width:0%"></div>
          </div>
        </div>
      </div>

      <!-- dashboard: status count tiles and the resolution bar in one card -->
      <div class="bg-white rounded border border-slate-200 shadow-sm p-4 space-y-3">
        <div data-dash class="grid grid-cols-2 md:grid-cols-6 gap-3"></div>
        <div>
        <div class="flex items-center justify-between mb-2">
          <p class="text-xs font-bold text-slate-600" data-i18n="clsProgress">${t("clsProgress", "Resolution progress")}</p>
          <p data-dash-label class="text-xs font-semibold text-slate-500"></p>
        </div>
        <div class="w-full h-4 rounded-full bg-slate-100 overflow-hidden flex">
          <div data-dash-accepted class="h-full bg-emerald-500 transition-all duration-500" style="width:0%" title="Accepted"></div>
          <div data-dash-expected class="h-full bg-violet-500 transition-all duration-500" style="width:0%" title="Expected"></div>
          <div data-dash-resolved class="h-full bg-slate-400 transition-all duration-500" style="width:0%" title="Resolved"></div>
          <div data-dash-dups class="h-full transition-all duration-500" style="width:0%;background:repeating-linear-gradient(135deg,#a78bfa 0 4px,transparent 4px 8px)" title="${esc(t("clsDashDupsTip", "Duplicates: not counted as progress, fix them in the models"))}" data-i18n-title="clsDashDupsTip"></div>
        </div>
        <p class="text-[10px] text-slate-400 mt-1" data-i18n="clsProgressHint">${t("clsProgressHint", "100% = all clashes, filled = accepted (green) + expected (violet) + resolved (grey); hatched = duplicates, not counted")}</p>
        </div>
      </div>

      <div class="bg-white rounded border border-slate-200 shadow-sm">
        <button data-listtoggle
          class="w-full flex items-center justify-between px-3 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50">
          <span><span data-i18n="clsList">${t("clsList", "Clash list")}</span> <span data-listcount class="font-normal text-slate-400"></span></span>
          <span data-caret class="text-slate-400">▾</span>
        </button>
        <div data-listbody>
          <div class="p-3 border-t border-b border-slate-100 text-[11px] space-y-2">
            <div class="flex items-center gap-2 flex-wrap">
              ${viewSelectHtml("data-clsview", "mr-2")}
              <span data-focuschip class="contents"></span>
              <div class="relative">
                <button data-mfilter-btn="a" type="button" title="${esc(t("clsModelATip", "Show clashes of ONE model (against everything, or against the models chosen next to it)"))}" data-i18n-title="clsModelATip"
                  class="px-1.5 py-0.5 text-[11px] border border-slate-200 rounded bg-white hover:border-slate-400 max-w-[220px] truncate">
                  <span data-i18n="clsModelLbl">${t("clsModelLbl", "Model:")}</span> <span data-mfilter-label-a class="font-semibold">${t("clsAny", "any")}</span> ▾
                </button>
                <div data-mfilter-pop="a"
                  class="hidden absolute z-40 mt-1 left-0 w-72 max-h-56 overflow-y-auto bg-white border border-slate-200 rounded shadow-lg p-2 space-y-1">
                </div>
              </div>
              <span class="text-slate-400 text-[10px]" data-i18n="clsAgainst">${t("clsAgainst", "against")}</span>
              <div class="relative">
                <button data-mfilter-btn="b" type="button" title="${esc(t("clsModelBTip", "Partner models (several allowed). Empty = any partner"))}" data-i18n-title="clsModelBTip"
                  class="px-1.5 py-0.5 text-[11px] border border-slate-200 rounded bg-white hover:border-slate-400">
                  <span data-mfilter-label-b>${t("clsAnyModel", "any model")}</span> ▾
                </button>
                <div data-mfilter-pop="b"
                  class="hidden absolute z-40 mt-1 left-0 w-72 max-h-56 overflow-y-auto bg-white border border-slate-200 rounded shadow-lg p-2 space-y-1">
                </div>
              </div>
              <select data-group class="bg-white px-1.5 py-0.5 text-[11px] border border-slate-200 rounded" title="${esc(t("clsGroupTip", "Group clashes"))}" data-i18n-title="clsGroupTip">
                ${groupOptionsHtml()}
              </select>
              ${ddHtml("lvl", t("clsLevels", "Levels"), t("clsLevelTip", "Level filter: a clash matches when either element is on a ticked level"), true, false, ["clsLevels", "clsLevelTip"])}
              <span data-zonedd class="hidden">${ddHtml("zone", t("clsZoneCol", "Zone"), t("clsZoneFilterTip", "Zone filter: a clash matches when its centre is inside a ticked zone"), true, false, ["clsZoneCol", "clsZoneFilterTip"])}</span>
              ${ddHtml("rel", t("clsRelFilter", "Relation"), t("clsRelFilterTip", "Relation filter: inside, crossing or duplicate (same shape in both models)"), true, false, ["clsRelFilter", "clsRelFilterTip"])}
              <!-- read-only list action: GlobalIds of the filtered clashes -->
              <button data-copy-guids type="button"
                class="ml-auto px-1.5 py-0.5 text-[11px] rounded border border-slate-300 text-slate-600 font-semibold hover:bg-slate-50 whitespace-nowrap"
                title="${esc(t("clsCopyGuidsTip", "Copy the GlobalIds of all filtered clashes (each once, resolved left out)"))}" data-i18n-title="clsCopyGuidsTip" data-i18n="clsCopyGuids">
                ${t("clsCopyGuids", "Copy GlobalIds")}
              </button>
            </div>
            <!-- second row: same column template as the table below, so
                 every filter sits exactly over its column -->
            <div data-listgrid class="items-center" style="display:grid;grid-template-columns:${LIST_GRID};column-gap:0;">
              <span class="px-3 text-[10px] uppercase text-slate-400" data-i18n="clsFilter">${t("clsFilter", "Filter")}</span>
              <div class="pr-2 min-w-0">${ddHtml("status", t("clsColStatus", "Status"), t("clsStatusFilterTip", "Status filter (shared with the Clash review panel)"), true, true, ["clsColStatus", "clsStatusFilterTip"])}</div>
              <div class="pr-2 min-w-0">${ddHtml("clsa", t("clsClassesA", "Classes A"), t("clsClassATip", "Classes A: class filter, side 1 (order-agnostic)"), true, true, ["clsClassesA", "clsClassATip"])}</div>
              <div class="pr-2 min-w-0">${ddHtml("clsb", t("clsClassesB", "Classes B"), t("clsClassBTip", "Classes B: class filter, side 2 (order-agnostic)"), true, true, ["clsClassesB", "clsClassBTip"])}</div>
              <div class="pr-2">${ddHtml("prio", t("clsPriority", "Priority"), t("clsPrioTip", "Priority filter"), true, true, ["clsPriority", "clsPrioTip"])}</div>
              <div class="pr-2 min-w-0">${ddHtml("type", t("clsColType", "Type"), t("clsTypeFilterTip", "Clash type filter: missing opening, MEP × MEP, soft host..."), true, true, ["clsColType", "clsTypeFilterTip"])}</div>
              <span></span>
              <span></span>
              <span data-zonecol class="hidden"></span>
              <span class="flex items-center gap-1 justify-end">
                <button data-accept-selected disabled
                  class="px-1.5 py-0.5 text-[11px] rounded border border-emerald-300 text-emerald-700 font-semibold hover:bg-emerald-50 disabled:opacity-40 whitespace-nowrap"
                  title="${esc(t("clsAcceptSelTip", "Mark the ticked clashes as Accepted"))}" data-i18n-title="clsAcceptSelTip">
                  ${t("clsAcceptSelected", "Accept selected")}
                </button>
                <button data-accept-filtered
                  class="px-1.5 py-0.5 text-[11px] rounded border border-emerald-300 text-emerald-700 font-semibold hover:bg-emerald-50 disabled:opacity-40 whitespace-nowrap"
                  title="${esc(t("clsAcceptFiltTip", "Mark every clash matching the current filters as Accepted"))}" data-i18n-title="clsAcceptFiltTip" data-i18n="clsAcceptFiltered">
                  ${t("clsAcceptFiltered", "Accept filtered")}
                </button>
              </span>
            </div>
          </div>
          <div data-list class="overflow-x-auto"></div>
          <div class="p-2 text-center border-t border-slate-50">
            <button data-more class="hidden px-3 py-1 rounded border border-slate-300 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
              ${t("clsLoadMore", "Load more")}
            </button>
          </div>
        </div>
      </div>

      <!-- run details: the per-pair log of the latest run, kept last -->
      <div data-summary class="hidden bg-white rounded border border-slate-200 shadow-sm">
        <button data-sumtoggle class="w-full flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50">
          <span><span data-i18n="clsRunDetails">${t("clsRunDetails", "Run details")}</span> <span data-sumcount class="font-normal text-slate-400"></span></span>
          <span data-sumcaret class="text-slate-400">▾</span>
        </button>
        <div data-sumbody class="px-3 pb-2 text-[11px]"></div>
      </div>
    </div>
  </div>`;

  const $ = (s) => host.querySelector(s);

  // ---- helpers over the bridge ----
  const loadedModels = () =>
    (window.__cooModels?.list?.() || [])
      .slice()
      .sort((a, b) =>
        a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: "base" }),
      );
  const metaOf = (m) => {
    const raw = window.__cooModels?.raw?.(m.id);
    return {
      fileName: m.fileName,
      size: raw?.file?.size ?? m.size ?? null,
      lastModified: raw?.file?.lastModified ?? null,
    };
  };
  const metaByFileName = () => {
    const out = {};
    for (const m of loadedModels()) out[m.fileName] = metaOf(m);
    return out;
  };

  // ---- matrix ----
  // models whose boxes do not overlap at all cannot clash: tell, before a run
  function farPairText(mA, mB) {
    const gap = window.__cooModels?.pairGap?.(mA.id, mB.id);
    if (!(gap > 0)) return "";
    const d = gap >= 1000 ? (gap / 1000).toFixed(1) + " km" : Math.round(gap) + " m";
    return t("clsApartTip", "These models do not overlap ({d} apart): no clash possible. Check their position.", { d });
  }
  function renderMatrix() {
    const models = loadedModels();
    const hostEl = $("[data-matrix]");
    // clashes within each model: one model is enough (its diagonal cell)
    if (models.length < (selfOn ? 1 : 2)) {
      hostEl.innerHTML = selfOn
        ? `<p class="text-slate-400 italic text-xs py-3">${esc(t("clsNeedOne", "Load a model (IFC Coordination) to build the matrix."))}</p>`
        : `<p class="text-slate-400 italic text-xs py-3">${esc(t("clsNeedTwo", "Load at least two models (IFC Coordination) to build the matrix."))}</p>`;
      return;
    }
    const short = (n) => (n.length > 22 ? n.slice(0, 20) + "…" : n);
    const meta = metaByFileName();
    // label: DISCIPLINE first, then the (shortened) file name
    const labelOf = (m) => `${m.tag ? "<b>[" + esc(m.tag) + "]</b> " : ""}${esc(short(m.fileName))}`;
    const titleOf = (m) => `${m.tag ? "[" + m.tag + "] " : ""}${m.fileName}`;
    // column j is "fully ticked" when every pair (i>j) with it is ticked
    // (i>=j with clashes within each model: the diagonal is a pair too)
    const d0 = selfOn ? 0 : 1;
    const colAll = (j) => {
      let any = false;
      for (let i = j + d0; i < models.length; i++) {
        any = true;
        if (!ticked.has(pairKeyOf(models[i].fileName, models[j].fileName))) return false;
      }
      return any;
    };
    // classic matrix layout: LOWER-LEFT triangle active, diagonal darker,
    // column headers rotated 90° so more models fit
    // column header: the column checkbox sits ON TOP, before the rotated
    // name (only columns with pairs below the diagonal get one)
    let html =
      '<table class="text-xs border-collapse"><tr><th class="p-1"></th>' +
      models
        .map(
          (m, j) =>
            `<th class="p-1 align-bottom font-semibold text-slate-500" title="${esc(titleOf(m))}">` +
            // rotated names read bottom-to-top, so "before the name" means
            // BELOW it, right above the matrix cells
            `<div class="flex flex-col items-center gap-1">` +
            `<div style="writing-mode:vertical-rl;transform:rotate(180deg);max-height:150px;overflow:hidden;white-space:nowrap;">` +
            `${labelOf(m)}</div>` +
            (j < models.length - d0
              ? `<input type="checkbox" data-col-idx="${j}" ${colAll(j) ? "checked" : ""} class="accent-blue-600" title="${esc(t("clsColTip", "Check every pair in this column (below the diagonal)"))}">`
              : `<span class="block h-[13px]"></span>`) +
            `</div></th>`,
        )
        .join("") +
      "</tr>";
    for (let i = 0; i < models.length; i++) {
      const label = labelOf(models[i]);
      html += `<tr><th class="p-1 text-left font-semibold text-slate-500" title="${esc(titleOf(models[i]))}">
        ${i > 0 || selfOn
          ? `<label class="flex items-center gap-1.5 cursor-pointer max-w-[190px]">
              <input type="checkbox" data-model-idx="${i}"
                ${selectedModels.has(models[i].fileName) ? "checked" : ""} class="accent-blue-600 shrink-0"
                title="${esc(t("clsRowTip", "Check every pair in this row (up to the diagonal)"))}">
              <span class="truncate">${label}</span>
            </label>`
          : `<span class="block max-w-[190px] truncate pl-5">${label}</span>`}
      </th>`;
      for (let j = 0; j < models.length; j++) {
        if (i === j && !selfOn) {
          html += '<td class="p-1 bg-slate-300/60 border border-slate-200"></td>';
          continue;
        }
        if (j > i) {
          html += '<td class="p-1 bg-slate-50"></td>';
          continue;
        }
        const pk = pairKeyOf(models[i].fileName, models[j].fileName);
        const set = store.getSet(pk);
        // min. depth filter: the cell counts what the list shows
        const shownSet = set && navFilter.minDepth > 0
          ? { ...set, clashes: new Map([...set.clashes].filter(([, c]) => depthPasses(c))) }
          : set;
        const counts = shownSet ? setCounts(shownSet) : null;
        const stale = set && store.isStale(pk, meta);
        // a model against itself: never apart; the cell is tinted (D2)
        const apart = i === j ? "" : farPairText(models[i], models[j]);
        html += `<td class="p-1 border ${i === j ? "border-indigo-200 bg-indigo-50" : "border-slate-100"} align-top"${i === j ? ` title="${esc(t("clsSelfCellTip", "{m} against itself", { m: models[i].fileName }))}"` : ""}>
          <label class="flex items-center gap-1 cursor-pointer">
            <input type="checkbox" data-pk="${esc(pk)}" ${ticked.has(pk) ? "checked" : ""} class="accent-blue-600">
            ${counts
            ? `<span class="px-1 rounded text-[10px] font-bold ${counts.open ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}"
                   title="${esc(t("clsOpenOfTotal", "{open} to review of {total}", { open: counts.open, total: counts.total }))}">${counts.open}</span>`
            : '<span class="text-slate-300">-</span>'}
          </label>
          ${stale ? `<div class="text-[9px] text-red-500 font-bold mt-0.5">${esc(t("clsStale", "model changed, re-run"))}</div>` : ""}
          ${apart ? `<div class="text-[9px] text-amber-600 font-bold mt-0.5" title="${esc(apart)}">${esc(t("clsApartShort", "apart"))}</div>` : ""}
        </td>`;
      }
      html += "</tr>";
    }
    hostEl.innerHTML = html + "</table>";
    renderRunCount(); // every tick change ends in a matrix render
  }

  // ---- list ----
  function renderModelFilter() {
    const names = allModelNamesSorted(store);
    const la = $("[data-mfilter-label-a]"), lb = $("[data-mfilter-label-b]");
    if (la) la.textContent = navFilter.modelA ? shortModel(navFilter.modelA) : t("clsAny", "any");
    if (lb) lb.textContent = navFilter.modelsB.size ? t("clsNModels", "{n} model(s)", { n: navFilter.modelsB.size }) : t("clsAnyModel", "any model");
    const pa = $("[data-mfilter-pop='a']"), pb = $("[data-mfilter-pop='b']");
    if (pa) { pa.innerHTML = modelMenuHtml("mfilter", "single", names, "sec"); pa.__names = names; }
    if (pb) { pb.innerHTML = modelMenuHtml("mfilter", "multi", names, "sec"); pb.__names = names; }
  }

  function rowsForList() {
    let sets = store.listSets();
    if (navFilter.modelA || navFilter.modelsB.size) {
      sets = sets.filter((s) => {
        const { a, b } = splitPairKey(s.pairKey);
        return modelPairMatches(a, b);
      });
    }
    const rows = [];
    for (const set of sets) {
      for (const c of set.clashes.values()) {
        if (clashPassesFilters(c, set)) rows.push({ set, c });
      }
    }
    // priority (depth + class weight), then depth, then overlap volume
    rows.sort((x, y) => sevOf(y.c, y.set).rank - sevOf(x.c, x.set).rank);
    return rows;
  }

  function classesInSets() {
    const classes = new Set();
    for (const s of store.listSets())
      for (const c of s.clashes.values()) {
        if (c.a.cls) classes.add(c.a.cls);
        if (c.b.cls) classes.add(c.b.cls);
      }
    return [...classes].sort();
  }

  // classes available across LOADED models (for run exclusions); cached
  const _modelClassCache = new Map();
  async function classesInLoadedModels() {
    const out = new Set();
    for (const m of loadedModels()) {
      if (!_modelClassCache.has(m.id)) {
        try {
          const raw = window.__cooModels?.raw?.(m.id);
          const cats = await raw?.model?.getItemsOfCategories?.([/^IFC/i]);
          _modelClassCache.set(m.id, Object.keys(cats || {}).map((n) => n.toUpperCase()).sort());
        } catch (e) { _modelClassCache.set(m.id, []); }
      }
      for (const n of _modelClassCache.get(m.id)) {
        if (isClashableClass(n)) out.add(n); // only true 3D element classes
      }
    }
    return [...out].sort();
  }
  let _loadedClassList = [];
  async function refreshLoadedClassList() {
    _loadedClassList = await classesInLoadedModels();
    dd.excl.refresh();
  }

  // notifies the OTHER view (section list <-> review dock) that the shared
  // filters changed; each side refreshes its own widgets and list
  const emitFilterSync = () =>
    window.dispatchEvent(new CustomEvent("cls-filter-sync", { detail: { source: "section" } }));
  const onFilterChange = () => { listLimit = 50; renderList(); emitFilterSync(); };
  // a view sets the grouping of the list (and the dock: navFilter.group)
  function setListGroup(g) {
    listGroup = g || "";
    const gs = $("[data-group]");
    if (gs) gs.value = listGroup;
    collapsedGroups.clear();
  }
  // after a view pick: every filter widget, the list and the dock follow
  function afterViewChange() {
    Object.values(dd).forEach((x) => x?.refresh?.());
    renderModelFilter();
    listLimit = 50;
    renderList();
    window.dispatchEvent(new CustomEvent("cls-filter-sync", { detail: { source: "section", view: true } }));
  }
  const dd = {};

  const collapsedGroups = new Set();
  let listGroups = new Map(); // group key -> rows, as last rendered (group Accept)

  /* See-only gating: disable, never hide, so the user sees what exists
   * and why it is off. Re-applied on every render and after a run (the
   * run re-enables its buttons). */
  const gateBtn = (b, off, why) => {
    if (!b) return;
    if (!("clsTitle" in b.dataset)) b.dataset.clsTitle = b.getAttribute("title") || "";
    b.disabled = off || (b.hasAttribute("data-run") || b.hasAttribute("data-runall") ? !!runToken : false) ||
      (b.hasAttribute("data-run") && !runnableTicked().length);
    if (off) b.setAttribute("title", why);
    else if (b.dataset.clsTitle) b.setAttribute("title", b.dataset.clsTitle);
    else b.removeAttribute("title");
  };
  // ticked pairs whose two models are loaded: what "Run selected" runs
  function runnableTicked() {
    const names = new Set(loadedModels().map((m) => m.fileName));
    // a diagonal pair runs only while "Clashes within each model" is on
    return [...ticked].filter((pk) => { const { a, b } = splitPairKey(pk); return names.has(a) && names.has(b) && (selfOn || a !== b); });
  }
  // "Run selected (3)": count of runnable ticked pairs; off at zero
  function renderRunCount() {
    const n = runnableTicked().length;
    const c = $("[data-runcount]");
    if (c) c.textContent = n ? ` (${n})` : "";
    gateBtn($("[data-run]"), clsSeeOnly(), seeOnlyText("run"));
  }
  function applySeeOnly() {
    const on = clsSeeOnly();
    host.toggleAttribute("data-cls-see-only", on);
    const ban = $("[data-cls-viewonly]");
    if (ban) {
      ban.classList.toggle("hidden", !on);
      ban.textContent = on ? seeOnlyText("banner") : "";
    }
    gateBtn($("[data-run]"), on, seeOnlyText("run"));
    gateBtn($("[data-runall]"), on, seeOnlyText("run"));
    gateBtn($("[data-xlsx-import]"), on, seeOnlyText("import"));
    gateBtn($("[data-issues-batch]"), on, seeOnlyText("issues"));
    gateBtn($("[data-accept-filtered]"), on, seeOnlyText("status"));
    return on;
  }
  // one log line per blocked action kind, not one per click
  const seeOnlyLogged = new Set();
  function blockSeeOnly(kind) {
    if (!clsSeeOnly()) return false;
    applySeeOnly();
    if (!seeOnlyLogged.has(kind)) {
      seeOnlyLogged.add(kind);
      logLine("[federation] " + seeOnlyText(kind), "text-amber-600");
    }
    return true;
  }

  function refreshSelectionUi() {
    const btn = $("[data-accept-selected]");
    if (btn) {
      gateBtn(btn, clsSeeOnly(), seeOnlyText("status"));
      btn.disabled = btn.disabled || listSelected.size === 0;
      btn.textContent = listSelected.size
        ? t("clsAcceptSelectedN", "Accept selected ({n})", { n: listSelected.size })
        : t("clsAcceptSelected", "Accept selected");
    }
    const all = $("[data-sel-all]");
    if (all) {
      const rows = rowsForList();
      const n = rows.filter((r) => listSelected.has(selKey(r))).length;
      all.checked = rows.length > 0 && n === rows.length;
      all.indeterminate = n > 0 && n < rows.length;
    }
  }

  function renderList() {
    renderViewUi(host, "data-clsview", store, listGroup);
    const fc = $("[data-focuschip]");
    if (fc) { fc.innerHTML = focusChipHtml(); if (navFilter.focus) window.lucide?.createIcons?.(); }
    const rows = rowsForList();
    focusRows = rows; // prev/next steps through the CURRENT filter view
    const totalAll = store.listSets().reduce((n, s) => n + s.clashes.size, 0);
    // what the status and relation filters hide, over every stored clash
    // (a duplicate counts here only when its status is shown). A rule /
    // weight focus replaces those filters: nothing to report then.
    const st = navFilter.statuses, rel = navFilter.relations;
    let hiddenByStatus = 0, hiddenDups = 0;
    if (!navFilter.focus) for (const s of store.listSets())
      for (const c of s.clashes.values()) {
        if (st.size && !st.has(c.status)) hiddenByStatus++;
        else if (rel.size && !rel.has("duplicate") && relationOf(c) === "duplicate") hiddenDups++;
      }
    const parts = [];
    if (hiddenByStatus) parts.push(t("clsHiddenByStatus", "{n} hidden by status", { n: hiddenByStatus }));
    if (hiddenDups) parts.push(t("clsHiddenDups", "{n} duplicates hidden", { n: hiddenDups }));
    $("[data-listcount]").textContent = !totalAll
      ? t("clsListEmpty", "(empty)")
      : parts.length
        ? t("clsListCountParts", "({n} shown filter-wise of {total} · {parts})", { n: rows.length, total: totalAll, parts: parts.join(" · ") })
        : t("clsListCount", "({n} shown filter-wise of {total})", { n: rows.length, total: totalAll });
    const more = $("[data-more]");
    more.classList.toggle("hidden", rows.length <= listLimit);
    more.textContent = t("clsLoadMoreOf", "Load more ({n} of {rest} remaining)", { n: Math.min(50, Math.max(0, rows.length - listLimit)), rest: rows.length - Math.min(listLimit, rows.length) });
    renderZoneColumnUi();
    if (listGroup) { renderGroupedList(rows); return; }
    $("[data-list]").innerHTML = rows.length
      ? `<table class="w-full text-xs" style="table-layout:fixed;">
        ${listColgroup()}
        <thead><tr class="text-left text-[10px] uppercase text-slate-400 border-b border-slate-100">
          <th class="px-3 py-2"><label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" data-sel-all class="accent-black" title="${esc(t("clsSelAllTip", "Select every clash currently listed (all pages)"))}">${t("clsColId", "ID")}</label></th><th class="px-3 py-2">${t("clsColStatus", "Status")}</th><th class="px-3 py-2">${t("clsColElemA", "Element A")}</th>
          <th class="px-3 py-2">${t("clsColElemB", "Element B")}</th><th class="px-3 py-2">${t("clsPriority", "Priority")}</th><th class="px-3 py-2">${t("clsColType", "Type")}</th><th class="px-3 py-2">${depthHeaderHtml()}</th>
          <th class="px-3 py-2">${t("clsColPair", "Pair")}</th>${zoneTags.zones().length ? `<th class="px-3 py-2">${esc(t("clsZoneCol", "Zone"))}</th>` : ""}<th class="px-3 py-2"></th>
        </tr></thead><tbody>
        ${rows
        .slice(0, listLimit)
        .map((row, i) => rowHtml(row, i))
        .join("")}
        </tbody></table>`
      : `<p class="text-slate-400 italic text-center py-6 text-xs">${esc(t("clsNoMatchRun", "No clashes match. Tick pairs in the matrix and run."))}</p>`;
    refreshSelectionUi();
  }

  // Zone column (zones plan S5): filter row grid and spacer follow it;
  // the zone filters show only while the project has zones
  function renderZoneColumnUi() {
    const on = zoneTags.zones().length > 0;
    const grid = $("[data-listgrid]");
    if (grid) grid.style.gridTemplateColumns = listGrid();
    $("[data-zonecol]")?.classList.toggle("hidden", !on);
    showZoneFilters(on);
  }

  // Depth column header: opens the min. depth filter
  function depthHeaderHtml() {
    const on = navFilter.minDepth > 0;
    return `<button type="button" data-depth-filter class="inline-flex items-center gap-1 uppercase ${on ? "text-blue-600 font-bold" : "hover:text-slate-600"}" title="${esc(t("clsDepthFilterTip", "Hide clashes shallower than a depth (mm). No new run needed."))}">${esc(t("clsColDepth", "Depth"))}${on ? " ≥ " + navFilter.minDepth + " mm" : ""} ▾</button>`;
  }
  function openDepthFilter(anchor) {
    document.querySelector("[data-depth-pop]")?.remove();
    const pop = document.createElement("div");
    pop.setAttribute("data-viewer-theme", "");
    pop.setAttribute("data-viewer-data-theme", "");
    pop.setAttribute("data-viewer-coordination-theme", "");
    pop.setAttribute("data-depth-pop", "");
    pop.className = "fixed z-[400] bg-white border border-slate-300 rounded-md shadow-xl p-2 text-xs flex flex-col gap-1.5 w-56";
    pop.innerHTML = `<div class="font-semibold text-slate-700">${esc(t("clsDepthFilter", "Min. depth"))}</div>
      <div class="text-[10px] text-slate-400">${esc(t("clsDepthFilterTip", "Hide clashes shallower than a depth (mm). No new run needed."))}</div>
      <div class="flex items-center gap-1"><input type="number" min="0" step="1" data-depth-val class="flex-1 min-w-0 px-2 py-1 border border-slate-300 rounded focus:outline-none focus:border-blue-400" value="${navFilter.minDepth || ""}" placeholder="0"><span class="text-slate-500">mm</span></div>
      <div class="flex gap-1"><button type="button" data-depth-apply class="flex-1 px-2 py-1 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700">${esc(t("clsApply", "Apply"))}</button>
      <button type="button" data-depth-clear class="flex-1 px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50">${esc(t("clsClear", "Clear"))}</button></div>`;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = Math.min(r.bottom + 4, window.innerHeight - 160) + "px";
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 240)) + "px";
    const input = pop.querySelector("[data-depth-val]");
    const close = () => {
      pop.remove();
      document.removeEventListener("pointerdown", outside, true);
    };
    const set = (mm) => {
      navFilter.minDepth = Number.isFinite(mm) && mm > 0 ? mm : 0;
      close();
      onFilterChange();
      renderMatrix?.();
    };
    const outside = (e) => { if (e.target.closest("[data-theme-toggle], #theme-toggle")) return; if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
    pop.addEventListener("pointerdown", (e) => e.stopPropagation());
    pop.querySelector("[data-depth-apply]").addEventListener("click", () => set(parseFloat(String(input.value).replace(",", "."))));
    pop.querySelector("[data-depth-clear]").addEventListener("click", () => set(0));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") set(parseFloat(String(input.value).replace(",", ".")));
      else if (e.key === "Escape") close();
    });
    document.addEventListener("pointerdown", outside, true);
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }

  function rowHtml(row, idx) {
    const { set, c } = row;
    const { a, b } = splitPairKey(set.pairKey);
    const resolved = c.status === "Resolved";
    const locked = clsSeeOnly();
    return `<tr data-row="${idx}"
      class="border-b border-slate-50 hover:bg-slate-50 cursor-pointer ${resolved ? "opacity-50" : ""}">
      <td class="px-3 py-1.5 font-mono text-[10px] text-slate-500" title="${esc(t("clsTrackingTip", "Tracking ID (permanent for this project)"))}">
        <label class="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" data-sel class="accent-black" ${listSelected.has(selKey(row)) ? "checked" : ""}>#${c.num || "?"}
        </label></td>
      <td class="px-3 py-1.5">
        <select data-status class="bg-white border border-slate-200 rounded p-0.5 text-[10px] disabled:opacity-60 disabled:cursor-not-allowed ${statusCls(c.status)}"${locked ? ` disabled title="${esc(seeOnlyText("status"))}"` : c.rule ? ` title="${esc(t("clsRuleTip", "Rule: {name}", { name: ruleNameOf(c.rule) }))}"` : ""}>
          ${CLS_STATUSES.map((s) => `<option ${s === c.status ? "selected" : ""}>${s}</option>`).join("")}
        </select>${c.rule ? ` <span class="text-[9px] text-violet-600" data-rule-mark title="${esc(t("clsRuleTip", "Rule: {name}", { name: ruleNameOf(c.rule) }))}">${esc(t("clsRuleShort", "rule"))}</span>` : ""}
      </td>
      <td class="px-3 py-1.5 text-slate-700">${elementCell(c.a)}</td>
      <td class="px-3 py-1.5 text-slate-700">${elementCell(c.b)}</td>
      <td class="px-3 py-1.5">${prioBadge(c, set, "px-1.5 py-0.5 text-[10px]")}${c.method !== "tri"
        ? ` <span class="px-1 py-0.5 rounded text-[9px] font-bold bg-slate-200 text-slate-500" title="${esc(t("clsBoxTip", "Geometry unavailable: box-level result, not triangle-verified"))}">${esc(t("clsBox", "box"))}</span>`
        : ""
      }${relationTag(c)}</td>
      <td class="px-3 py-1.5">${typeTag(c)}</td>
      <td class="px-3 py-1.5 font-semibold ${resolved ? "text-slate-400" : "text-slate-700"}">${mm(c.depth)}</td>
      <td class="px-3 py-1.5 text-[10px] font-semibold text-slate-500 truncate" title="${esc(a)} × ${esc(b)}">${esc(pairDisciplineLabel(a, b))}</td>
      ${zoneTags.zones().length ? zoneCellHtml(c, set) : ""}
      <td class="px-3 py-1.5 text-right">
        ${c.status !== "Accepted" && !resolved && !locked
        ? `<button data-accept class="px-2 py-0.5 rounded border border-emerald-300 text-emerald-700 text-[10px] font-semibold hover:bg-emerald-50">${esc(t("clsAccept", "Accept"))}</button>`
        : ""}
      </td>
    </tr>`;
  }

  function renderGroupedList(rows) {
    const sorted = clashGroups(rows, listGroup);
    listGroups = new Map(sorted.map((g) => [g.key, g.rows]));
    const locked = clsSeeOnly();
    let shown = 0;
    let html = "";
    for (const { key: gk, label, sub, rows: grows } of sorted) {
      if (shown >= listLimit) break;
      const collapsed = collapsedGroups.has(gk);
      const openCount = grows.filter((r) => isOpenClash(r.c)).length;
      html += `<div class="border-b border-slate-100">
        <div class="flex items-center hover:bg-slate-50">
        <button data-group-h="${esc(gk)}" class="flex-1 min-w-0 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold text-slate-600">
          <span class="text-slate-400">${collapsed ? "▸" : "▾"}</span>
          <span class="flex-1 min-w-0 truncate text-left" title="${esc(sub ? label + " · " + sub : label)}">${esc(label)}${sub ? ` <span class="font-normal text-[10px] text-slate-400">${esc(sub)}</span>` : ""}</span>
          <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${openCount ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}">${openCount}/${grows.length}</span>
        </button>
        ${groupAcceptHtml(gk, openCount, locked, "data-group-accept")}
        </div>`;
      if (!collapsed) {
        html += `<table class="w-full text-xs" style="table-layout:fixed;">${listColgroup()}<tbody>${grows
          .slice(0, 200)
          .map((row) => rowHtml(row, focusRows.indexOf(row)))
          .join("")}</tbody></table>`;
      }
      html += "</div>";
      shown++;
    }
    const more = $("[data-more]");
    more.classList.toggle("hidden", sorted.length <= listLimit);
    more.textContent = t("clsLoadMoreGroups", "Load more groups ({rest} remaining)", { rest: sorted.length - Math.min(listLimit, sorted.length) });
    $("[data-list]").innerHTML =
      html || `<p class="text-slate-400 italic text-center py-6 text-xs">${esc(t("clsNoMatch", "No clashes match."))}</p>`;
  }

  function dashCard(label, value, cls, sub = "") {
    // tile inside the dashboard card: border only, no second shadow
    return `<div class="rounded border border-slate-200 p-3">
      <p class="text-[10px] font-semibold text-slate-400 uppercase">${label}</p>
      <p class="text-xl font-bold ${cls}">${value}</p>${sub ? `<p class="text-[10px] text-slate-400">${sub}</p>` : ""}</div>`;
  }

  // dashboard over ALL stored clashes of the project (unfiltered, like the
  // BCF board): the bar reaches 100% when everything is accepted or resolved.
  // "Filtered out" = Expected + open duplicates (New / Active with the
  // duplicate relation): those leave the New and Active cards, so the
  // cards still add up to the total. Duplicates are model errors, not
  // decisions: a hatched bar segment, outside the percentage.
  function renderDash() {
    // statuses are data values (Excel, BCF): they stay English
    const tot = { total: 0, New: 0, Active: 0, Accepted: 0, Expected: 0, Resolved: 0, dupNew: 0, dupActive: 0 };
    for (const s of store.listSets()) {
      const c = setCounts(s);
      tot.total += c.total; tot.New += c.New; tot.Active += c.Active;
      tot.Accepted += c.Accepted; tot.Expected += c.Expected; tot.Resolved += c.Resolved;
      for (const x of s.clashes.values()) {
        if (!isOpenDuplicate(x)) continue;
        if (x.status === "New") tot.dupNew++; else tot.dupActive++;
      }
    }
    const dups = tot.dupNew + tot.dupActive;
    const newN = tot.New - tot.dupNew, activeN = tot.Active - tot.dupActive;
    const filtered = tot.Expected + dups;
    $("[data-dash]").innerHTML =
      dashCard(esc(t("clsTotal", "Total")), tot.total, "text-slate-800") +
      dashCard("New", newN, newN ? "text-amber-600" : "text-slate-300") +
      dashCard("Active", activeN, activeN ? "text-sky-600" : "text-slate-300") +
      dashCard("Accepted", tot.Accepted, "text-emerald-600") +
      dashCard(esc(t("clsDashFiltered", "Filtered out")), filtered, filtered ? "text-violet-600" : "text-slate-300",
        esc(t("clsDashFilteredSub", "{e} expected · {d} duplicates", { e: tot.Expected, d: dups }))) +
      dashCard("Resolved", tot.Resolved, "text-slate-500");
    // the bar counts Expected as done, like Accepted; duplicates hatched
    const pct = (n) => (tot.total ? (n / tot.total) * 100 : 0);
    const pctA = pct(tot.Accepted), pctE = pct(tot.Expected), pctR = pct(tot.Resolved);
    $("[data-dash-accepted]").style.width = pctA + "%";
    $("[data-dash-expected]").style.width = pctE + "%";
    $("[data-dash-resolved]").style.width = pctR + "%";
    const dupBar = $("[data-dash-dups]");
    if (dupBar) dupBar.style.width = pct(dups) + "%";
    const label = t("clsDashLabelExp", "{a} accepted + {e} expected + {r} resolved of {n} ({p}%)", { a: tot.Accepted, e: tot.Expected, r: tot.Resolved, n: tot.total, p: Math.round(pctA + pctE + pctR) });
    $("[data-dash-label]").textContent = tot.total
      ? label + (dups ? " · " + t("clsDashDupsLabel", "{d} duplicates (fix in the models)", { d: dups }) : "")
      : t("clsDashEmpty", "No clashes yet. Run the matrix.");
  }

  // ---- expected-clash rules card (shared editor, cls-rules-editor.js) ----
  // Opened from project-core: the project's rule file applies, read-only
  // here (admins edit it in project-core, Settings > Clash rules).
  // Standalone: the clash store's own list, edited here. See-only access
  // keeps the card read-only as well.
  let projectRulesNote = ""; // why the project rules are what they are
  const rulesReadOnly = () => store.rulesFromProject() || clsSeeOnly();
  let rulesEditor = null;
  function renderRules() {
    const body = $("[data-rulesbody]");
    const sum = $("[data-rulessum]");
    if (!body) return;
    const rules = store.getRules();
    const on = rules.filter((r) => r.on);
    const hits = rules.reduce((n, r) => n + r.hits, 0);
    if (sum) sum.textContent = t("clsRulesSum", "({on} of {n} on, {hits} expected)", { on: on.length, n: rules.length, hits });
    const ro = rulesReadOnly();
    const opts = {
      rules, readOnly: ro, t, showHits: true,
      note: store.rulesFromProject() ? projectRulesNote : ro ? seeOnlyText("status") : "",
      liveCount: (rule) => store.countRuleMatches(rule),
      onShow: (rule) => showFocus({ kind: "rule", id: rule.id, label: (rule.nameKey ? t(rule.nameKey, rule.name) : rule.name) || sentenceText(ruleSentence(rule), t) }),
      classOptions: classesInSets(), // suggestions for "additional IFC classes"
      onChange: (list) => {
        if (rulesReadOnly()) { renderRules(); return; }
        const n = store.setRuleList(list); // emits cls-changed -> render
        logLine(t("clsLogRulesChanged", "Rules updated: {n} clash(es) changed.", { n }), "text-violet-700");
      },
    };
    if (!rulesEditor) rulesEditor = mountRulesEditor(body, opts);
    else rulesEditor.update(opts);
  }

  // "Show" on a rule / weight row: the clash list (and the dock) show the
  // clashes that row counts, until the chip is cleared or a view is picked
  function showFocus(f) {
    navFilter.focus = f;
    if (!listOpen) {
      listOpen = true;
      $("[data-listbody]")?.classList.remove("hidden");
      const caret = $("[data-caret]");
      if (caret) caret.textContent = "▾";
    }
    listLimit = 50;
    renderList();
    emitFilterSync();
    $("[data-listcount]")?.closest("[data-listtoggle]")?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function clearFocus() {
    navFilter.focus = null;
    listLimit = 50;
    renderList();
    emitFilterSync();
  }

  // ---- class-pair priority weights card (same sources as the rules) ----
  let weightsEditor = null;
  function renderWeights() {
    const body = $("[data-weightsbody]");
    const sum = $("[data-weightssum]");
    if (!body) return;
    const weights = store.getWeights();
    if (sum) sum.textContent = t("clsWeightsSum", "({on} of {n} on)", { on: weights.filter((w) => w.on).length, n: weights.length });
    const ro = store.weightsFromProject() || clsSeeOnly();
    const opts = {
      weights, readOnly: ro, t, showHits: true,
      note: store.weightsFromProject() ? projectRulesNote : ro ? seeOnlyText("status") : "",
      liveCount: (row) => store.countWeightMatches(row),
      onShow: (row) => showFocus({ kind: "weight", id: row.id, label: (row.nameKey ? t(row.nameKey, row.name) : row.name) || sentenceText(weightSentence(row), t, t("clsRuleAnything", "Anything")) }),
      classOptions: classesInSets(),
      onChange: (list) => {
        if (store.weightsFromProject() || clsSeeOnly()) { renderWeights(); return; }
        store.setWeightList(list); // emits cls-changed -> render (lists re-sort)
        logLine(t("clsLogWeightsChanged", "Priority weights updated."), "text-violet-700");
      },
    };
    if (!weightsEditor) weightsEditor = mountWeightsEditor(body, opts);
    else weightsEditor.update(opts);
  }

  // Project rule file (.liteaeco/clash-rules.json, core build 26). No file
  // or an unsigned one: the built-in defaults apply, and the card says so.
  async function loadProjectRules() {
    const ctx = window.__cdeCtx;
    const api = window.liteAECO?.cde?.clashRules;
    if (!ctx || !ctx.handle) { store.setProjectRules(null); store.setProjectWeights(null); projectRulesNote = ""; return; }
    let list = defaultRules();
    let weights = defaultWeights();
    projectRulesNote = t("clsRulesProjectNone", "Rules are set in project-core by project admins. None saved yet: the built-in rules apply.");
    if (api) {
      try {
        const rd = await api.read(ctx.handle);
        if (rd && rd.exists && Array.isArray(rd.rules)) {
          const ok = await api.verify(ctx.logState, rd).catch(() => false);
          if (ok) {
            list = rd.rules;
            if (Array.isArray(rd.weights)) weights = rd.weights; // older file: default weights
            projectRulesNote = t("clsRulesProjectNote", "Rules are set in project-core by project admins.");
          } else {
            projectRulesNote = t("clsRulesProjectUnsigned", "The project's rules are not signed by an admin: the built-in rules apply until an admin saves them in project-core.");
          }
        }
      } catch (e) {
        console.warn("[cls] project clash rules not read; built-in rules apply", e);
      }
    }
    store.setProjectRules(list);
    store.setProjectWeights(weights);
  }

  // the active view's grouping is not kept separately: restore it once
  // the view is known (user views arrive with the store record)
  let viewGroupRestored = false;
  function restoreViewGroup() {
    if (viewGroupRestored) return;
    const v = viewById(activeViewId, store.getViews());
    if (!v) return;
    viewGroupRestored = true;
    if (!v.filter.group) return;
    navFilter.group = v.filter.group;
    setListGroup(v.filter.group);
    window.dispatchEvent(new CustomEvent("cls-filter-sync", { detail: { source: "section", view: true } }));
  }
  function render() {
    restoreViewGroup();
    applySeeOnly();
    renderLastRun();
    renderRules();
    renderWeights();
    renderMatrix();
    renderModelFilter();
    renderDash();
    dd.status?.refresh?.();
    dd.rel?.refresh?.();
    renderList();
  }

  // ---- run ----
  // ---- element collection: memory LRU(3) in front of the persistent
  // fingerprint-keyed IndexedDB cache (a model version is collected once) ----
  const LRU_MAX = 3;
  // review bubble asks for boxes of models never collected this session
  setClashElementBoxProvider((entry) => elementsOf(entry, () => { }, false));
  function lruTouch(id, items) {
    elementCache.delete(id);
    elementCache.set(id, items); // Map keeps insertion order = LRU order
    registerClashElementBoxes(id, items); // context bubble source (C4b)
    while (elementCache.size > LRU_MAX)
      elementCache.delete(elementCache.keys().next().value);
  }

  // active project offset (meters, IFC axes, [x,y,z] or null) - the element
  // cache key is bound to it, mirroring the fragments cache
  function currentOffset() {
    try {
      return window.__cooProject?.getOffset?.() || null;
    } catch (e) {
      return null;
    }
  }

  async function elementsOf(modelEntry, onProgress, fresh = false) {
    if (!fresh) {
      const hit = elementCache.get(modelEntry.id);
      if (hit) { lruTouch(modelEntry.id, hit); return hit; }
    }

    const meta = metaOf(modelEntry);
    const offset = currentOffset();
    if (!fresh) {
      const cached = await cachedElementsGet(meta, offset, ELEMENT_BOX_FRAME);
      if (cached?.length) {
        lruTouch(modelEntry.id, cached);
        return cached;
      }
    }
    const raw = window.__cooModels?.raw?.(modelEntry.id);
    if (!raw?.model) return [];
    let storeyByLocalId = new Map();
    try { storeyByLocalId = await window.__cooModels?.storeyMap?.(modelEntry.id) || new Map(); }
    catch (e) { /* storey optional */ }
    // Force = fresh geometry. Names and types do not change with a re-export
    // of the same model, so a previous collection (memory or persisted)
    // supplies them and the attribute read is skipped for known ids.
    let knownAttrs = null;
    if (fresh) {
      const prev = elementCache.get(modelEntry.id) || (await cachedElementsGet(meta, offset, ELEMENT_BOX_FRAME).catch(() => null));
      if (prev?.length) {
        knownAttrs = new Map();
        for (const it of prev) knownAttrs.set(it.localId, { name: it.name || "", type: it.type || "" });
      }
    }
    const items = await collectClashElements(raw.model, { onProgress, storeyByLocalId, knownAttrs });
    lruTouch(modelEntry.id, items);
    cachedElementsPut(meta, offset, items, ELEMENT_BOX_FRAME); // fire and forget
    return items;
  }

  // ---- apart pairs: extent of the TESTED elements per model ----
  // Data-space box around the elements a run actually tests (clashable
  // classes, user exclusions applied), recorded whenever a run has a
  // model's items at hand. A later pair whose two extents do not overlap
  // by the tolerance cannot clash, so it is recorded empty without
  // collecting or testing anything. The key covers everything the items
  // depend on (file version, project offset, box frame, exclusions); the
  // pose is applied at check time, so a moved model is re-checked.
  // ---- parent links for a self pair (clash within one model, S4) ----
  // Map(localId -> parent localId) from the fragments spatial tree, the
  // parent being the nearest non-spatial ancestor (cls-self.js). One tree
  // read per model, kept while the file is the same; only the spatial
  // classes are looked up (not every IFC class of the model).
  const parentLinks = new Map(); // model entry id -> { key, map }
  async function parentLinksOf(m) {
    const meta = metaOf(m);
    const key = [meta.fileName, meta.size, meta.lastModified].join("|");
    const hit = parentLinks.get(m.id);
    if (hit && hit.key === key) return hit.map;
    const model = window.__cooModels?.raw?.(m.id)?.model;
    let map = new Map();
    try {
      if (model?.getSpatialStructure) {
        const re = new RegExp("^(" + [...CLS_SELF_SPATIAL].join("|") + ")$", "i");
        const spatial = new Map();
        const cats = (await model.getItemsOfCategories?.([re])) || {};
        for (const [cls, ids] of Object.entries(cats)) for (const id of ids) spatial.set(Number(id), String(cls).toUpperCase());
        map = parentMapFromTree(await model.getSpatialStructure(), (id) => spatial.get(Number(id)) || "");
      }
    } catch (e) {
      // no tree: the self run still works, without the parent rules
      console.warn("[cls-panel] parent links unavailable for", meta.fileName, e);
      map = new Map();
    }
    parentLinks.set(m.id, { key, map });
    return map;
  }

  const testedExtent = new Map(); // model entry id -> { key, box | null }
  function extentKey(m) {
    const meta = metaOf(m);
    return [meta.fileName, meta.size, meta.lastModified, String(currentOffset()), ELEMENT_BOX_FRAME,
      [...excludedCls].sort().join(","), nameTermsSig(excludedNames)].join("|");
  }
  // keptItems: the items after the run's class filter; box null = none
  function noteTestedExtent(m, keptItems) {
    let box = null;
    for (const it of keptItems) {
      const b = it.box;
      if (!box) { box = { min: { ...b.min }, max: { ...b.max } }; continue; }
      if (b.min.x < box.min.x) box.min.x = b.min.x; if (b.max.x > box.max.x) box.max.x = b.max.x;
      if (b.min.y < box.min.y) box.min.y = b.min.y; if (b.max.y > box.max.y) box.max.y = b.max.y;
      if (b.min.z < box.min.z) box.min.z = b.min.z; if (b.max.z > box.max.z) box.max.z = b.max.z;
    }
    testedExtent.set(m.id, { key: extentKey(m), box });
  }
  // true = no clash possible between the two models (both extents known,
  // and apart in scene space or overlapping by less than the tolerance on
  // some axis); false = unknown or overlapping, the pair runs as usual
  function pairIsApart(mA, mB, tolerance) {
    const eA = testedExtent.get(mA.id), eB = testedExtent.get(mB.id);
    if (!eA || !eB || eA.key !== extentKey(mA) || eB.key !== extentKey(mB)) return false;
    if (!eA.box || !eB.box) return true; // one side tests nothing
    const toScene = (m, box) => {
      const M = worldMatrixOf(window.__cooModels?.raw?.(m.id));
      return M ? transformBox(box, M) : box;
    };
    const a = toScene(mA, eA.box), b = toScene(mB, eB.box);
    for (const k of ["x", "y", "z"]) {
      if (Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) < tolerance) return true;
    }
    return false;
  }

  // ---- run details log (bottom of the panel) ----
  // Entries are either a free text line { text, tone } (rules, federation
  // messages) or one tested pair { pair: {...} } shown as a table row.
  // Pair entry fields: a, b, state ("done" | "skipped" | "apart" | "failed"),
  // n, added, revived, resolved, ms, notes[] (done); open, total
  // (skipped); resolved (apart); msg (failed). Cleared at the start of each run.
  const runLog = [];
  function logLine(text, tone = "text-slate-600") {
    runLog.push({ text, tone });
    appendSummaryEntry();
  }
  function logPair(pair) {
    runLog.push({ pair });
    appendSummaryEntry();
  }
  const RUN_GRID = "display:grid;grid-template-columns:minmax(0,1fr) 64px 56px 64px 72px 72px;column-gap:8px";
  // a click on a pair row filters the clash list to that pair
  // (data-runpair-a / -b, handled with the other list filters)
  function pairRowHtml(p) {
    const name = `<span class="truncate">${esc(p.a)} × ${esc(p.b)}</span>`;
    const pick = `data-runpair-a="${esc(p.a)}" data-runpair-b="${esc(p.b)}" title="${esc(t("clsRunRowTip", "Show this pair in the clash list"))}"`;
    if (p.state === "skipped") {
      return `<div ${pick} class="py-0.5 text-slate-400 cursor-pointer hover:bg-slate-50" style="${RUN_GRID}">${name}` +
        `<span style="grid-column:span 5">${esc(t("clsRunSkippedRow", "skipped: nothing changed ({open}/{total} open)", { open: p.open, total: p.total }))}</span></div>`;
    }
    if (p.state === "apart") {
      const txt = p.resolved
        ? t("clsRunApartResolvedRow", "apart: no clash possible ({n} resolved)", { n: p.resolved })
        : t("clsRunApartRow", "apart: no clash possible");
      return `<div ${pick} class="py-0.5 text-slate-400 cursor-pointer hover:bg-slate-50" style="${RUN_GRID}">${name}` +
        `<span style="grid-column:span 5">${esc(txt)}</span></div>`;
    }
    if (p.state === "zoneEmpty") {
      return `<div ${pick} class="py-0.5 text-slate-400 cursor-pointer hover:bg-slate-50" style="${RUN_GRID}">${name}` +
        `<span style="grid-column:span 5">${esc(t("clsRunZoneEmptyRow", "outside zones: nothing to check"))}</span></div>`;
    }
    if (p.state === "failed") {
      return `<div ${pick} class="py-0.5 text-red-600 cursor-pointer hover:bg-slate-50" style="${RUN_GRID}">${name}` +
        `<span class="truncate" style="grid-column:span 5" title="${esc(p.msg)}">${esc(t("clsRunFailedRow", "failed: {msg}", { msg: p.msg }))}</span></div>`;
    }
    const notes = p.notes?.length
      ? `<div class="pl-3 pb-0.5 text-[10px] text-slate-400">${esc(p.notes.join(" · "))}</div>`
      : "";
    return `<div ${pick} class="py-0.5 cursor-pointer hover:bg-slate-50 ${p.added ? "text-amber-700" : "text-slate-600"}" style="${RUN_GRID}">${name}` +
      `<span class="text-right">${p.n}</span><span class="text-right">+${p.added}</span>` +
      `<span class="text-right">${p.revived}</span><span class="text-right">${p.resolved}</span>` +
      `<span class="text-right">${esc(formatRunDuration(p.ms))}</span></div>${notes}`;
  }
  // one run-details entry: a pair row or a free text line
  function summaryEntryHtml(l) {
    return l.pair ? pairRowHtml(l.pair) : `<div class="py-0.5 ${l.tone}">${esc(l.text)}</div>`;
  }
  // card frame: shown when there is an entry, count label, open / closed
  // state. Returns the number of pair entries.
  function renderSummaryFrame() {
    $("[data-summary]").classList.toggle("hidden", !runLog.length);
    const pairs = runLog.filter((l) => l.pair).length;
    $("[data-sumcount]").textContent = pairs
      ? (pairs === 1 ? t("clsRunDetailsCount1", "(1 pair)") : t("clsRunDetailsCount", "({n} pairs)", { n: pairs }))
      : runLog.length ? `(${runLog.length})` : "";
    $("[data-sumbody]").classList.toggle("hidden", !sumOpen);
    $("[data-sumcaret]").textContent = sumOpen ? "▾" : "▸";
    return pairs;
  }
  // Add the newest runLog entry without rebuilding the list: a rebuild per
  // pair made a long run quadratic in DOM work (3160 pairs on 80 models).
  // The first pair row brings the column header, so it rebuilds once.
  function appendSummaryEntry() {
    const pairs = renderSummaryFrame();
    const last = runLog[runLog.length - 1];
    if (!last || (last.pair && pairs === 1)) { renderSummary(); return; }
    $("[data-sumbody]").insertAdjacentHTML("beforeend", summaryEntryHtml(last));
  }
  // full rebuild: run start, open / close, language change, presets
  function renderSummary() {
    const pairs = renderSummaryFrame();
    const head = pairs
      ? `<div class="py-1 border-b border-slate-100 text-[10px] font-semibold uppercase text-slate-400" style="${RUN_GRID}">` +
        `<span>${esc(t("clsRunColPair", "Pair"))}</span><span class="text-right">${esc(t("clsRunColClashes", "Clashes"))}</span>` +
        `<span class="text-right">${esc(t("clsRunColNew", "New"))}</span><span class="text-right">${esc(t("clsRunColRevived", "Revived"))}</span>` +
        `<span class="text-right">${esc(t("clsRunColResolved", "Resolved"))}</span><span class="text-right">${esc(t("clsRunColTime", "Time"))}</span></div>`
      : "";
    $("[data-sumbody]").innerHTML = head + runLog.map(summaryEntryHtml).join("");
  }

  // ---- "Last run" line (progress slot of the run card) ----
  // The stored whole-run record when there is one; older results show
  // only the date of their newest pair. Hidden when nothing has run,
  // and while the slot is busy (a run, or a progress / hint message).
  function lastRunSlotBusy() {
    return !!runToken || !!$("[data-progress]")?.textContent;
  }
  function renderLastRun() {
    const el = $("[data-lastrun]");
    if (!el) return;
    const run = store.getLastRun?.();
    const at = run ? run.at : Math.max(0, ...store.listSets().map((s) => +s.ranAt || 0));
    const date = formatRunDate(at);
    el.classList.toggle("hidden", !date || lastRunSlotBusy());
    if (!date) { el.innerHTML = ""; return; }
    // results produced from older versions of the loaded models
    const meta = metaByFileName();
    const stale = store.listSets().filter((s) => store.isStale(s.pairKey, meta));
    const staleTip = stale.map((s) => { const p = splitPairKey(s.pairKey); return p.a + " × " + p.b; }).join("\n");
    const zoneChanged = !!(run && run.zones && zoneShare && zoneScopeChanged(run.zones, zoneShare.list()));
    el.innerHTML = `<b>${esc(t("clsLastRun", "Last run:"))}</b> ${esc(date)}` +
      (run ? ` - ${esc(lastRunDetail(run, t))}` : "") +
      (zoneChanged ? ` · <span class="text-amber-700 font-semibold">${esc(t("clsLastRunZoneChanged", "zone changed since this run, run again"))}</span>` : "") +
      (stale.length
        ? ` · <span class="text-red-600 font-semibold" title="${esc(staleTip)}">${esc(t("clsLastRunStale", "models changed, run again"))}</span>`
        : "");
    el.classList.toggle("text-amber-700", !!(run && (run.cancelled || run.failed)));
  }

  // ---- pair ordering: matrix order (row by row), never Set insertion ----
  function orderedPairs(pairKeys) {
    const models = loadedModels();
    const order = [];
    // the diagonal (a model against itself) ends its row, only while on
    for (let i = 0; i < models.length; i++)
      for (let j = 0; j < i + (selfOn ? 1 : 0); j++)
        order.push(pairKeyOf(models[i].fileName, models[j].fileName));
    const wanted = new Set(pairKeys);
    return order.filter((pk) => wanted.has(pk));
  }

  function allMatrixPairs() {
    const models = loadedModels();
    const out = [];
    for (let i = 0; i < models.length; i++)
      for (let j = 0; j < i + (selfOn ? 1 : 0); j++)
        out.push(pairKeyOf(models[i].fileName, models[j].fileName));
    return out;
  }

  // ---- skip rule: neither model changed AND tolerance identical ----
  function skipPairsSig() {
    return $("[data-skipcls]")?.checked ? [...CLS_SUGGESTED_SKIP_PAIRS].sort().join(",") : "";
  }
  // scopeSig: zones of this run ("" = whole model). A whole run reruns a
  // pair last run inside zones; a zone run may reuse whole results or
  // results of the same zones (same revisions).
  function canSkip(pk, mA, mB, tolerance, scopeSig = "") {
    if ($("[data-force]").checked) return false;
    const set = store.getSet(pk);
    if (!set) return false;
    const setScope = set.scope || "";
    if (setScope && setScope !== scopeSig) return false;
    if ((set.engine || 1) !== CLS_ENGINE_VERSION) return false; // narrow-phase upgrade
    if ((set.skipPairs || "") !== skipPairsSig()) return false; // skip-matrix toggled
    // relative pose changed (a model was repositioned): results are stale
    const nowT = mat4Signature(pairTransformOf(window.__cooModels?.raw?.(mA.id), window.__cooModels?.raw?.(mB.id)));
    if ((set.transform || "") !== nowT) return false;
    if (Math.abs((set.tolerance ?? -1) - tolerance) > 1e-9) return false;
    const prevExcl = (set.excluded || []).join(",");
    const nowExcl = [...excludedCls].sort().join(",");
    if (prevExcl !== nowExcl) return false;
    // name / type terms changed (missing on older pairs = none)
    if (nameTermsSig(set.excludedNames || []) !== nameTermsSig(excludedNames)) return false;
    // self pair: reruns when the self rules changed (missing = older run)
    if (mA.id === mB.id && (set.selfRules || "") !== selfRulesSig()) return false;
    // a stored clash on a class no longer tested (IFCSITE since store v10)
    // reruns the pair, so the stale clash resolves
    for (const c of set.clashes.values()) {
      if (!isClashableClass(c.a?.cls) || !isClashableClass(c.b?.cls)) return false;
    }
    const meta = { [mA.fileName]: metaOf(mA), [mB.fileName]: metaOf(mB) };
    return (
      fingerprintsMatch(set.modelA, meta[set.modelA.fileName]) &&
      fingerprintsMatch(set.modelB, meta[set.modelB.fileName])
    );
  }

  // progress text; the "Last run" line takes the slot back when it empties
  const prog = (t) => {
    $("[data-progress]").textContent = t;
    $("[data-lastrun]")?.classList.toggle("hidden", lastRunSlotBusy() || !$("[data-lastrun]").innerHTML);
  };
  function setBar(pct) {
    // opacity toggle keeps the reserved height: no layout jump on start/stop
    $("[data-bar-wrap]").classList.toggle("opacity-0", pct == null);
    if (pct != null) $("[data-bar]").style.width = Math.max(0, Math.min(100, pct)) + "%";
  }

  // Force re-run asks WHAT to do with stored results first: keeping the
  // interferences of pairs whose models are not loaded now, or wiping the
  // whole project's stored collisions (the "I loaded a wrong model" reset).
  // Modal choice card in the viewer theme, used before a run starts.
  // cardHtml: card content whose buttons carry data-choice="<value>".
  // Resolves with that value, or null for data-choice="" and for a click
  // outside the card.
  function choiceDialog(cardHtml) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.setAttribute("data-viewer-theme", "");
      wrap.setAttribute("data-viewer-data-theme", "");
      wrap.setAttribute("data-viewer-coordination-theme", "");
      wrap.className =
        "fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/40";
      wrap.innerHTML = `
        <div class="bg-white rounded-xl shadow-2xl border border-slate-200 max-w-md w-full p-5 space-y-3 text-sm">${cardHtml}</div>`;
      const done = (v) => { wrap.remove(); resolve(v); };
      wrap.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-choice]");
        if (btn) done(btn.dataset.choice || null);
        else if (e.target === wrap) done(null);
      });
      document.body.appendChild(wrap);
    });
  }

  // Force re-run: "keep" | "wipe" | null (cancelled). data-keep / data-wipe /
  // data-abort stay as hooks for the browser tests.
  function confirmForceMode() {
    return choiceDialog(`
          <p class="font-bold text-slate-800">${esc(t("clsForce", "Force re-run"))}</p>
          <p class="text-slate-600 text-xs leading-relaxed">
            ${esc(window.__cdeCtx?.kind === "federation"
        ? t("clsForceAskFed", "The selected pairs will be re-tested. What should happen to the collisions stored for this federation?")
        : t("clsForceAskProject", "The selected pairs will be re-tested. What should happen to the collisions stored for this project?"))}
          </p>
          <div class="space-y-2 pt-1">
            <button data-keep data-choice="keep" class="w-full px-3 py-2 rounded border border-blue-300 text-blue-700 font-semibold hover:bg-blue-50 text-left">
              ${esc(t("clsForceKeep", "Keep previous results"))}
              <span class="block text-[10px] font-normal text-slate-400">${esc(t("clsForceKeepHint", "Pairs with models not loaded now stay untouched."))}</span>
            </button>
            <button data-wipe data-choice="wipe" class="w-full px-3 py-2 rounded border border-red-300 text-red-700 font-semibold hover:bg-red-50 text-left">
              ${esc(t("clsForceWipe", "Clear ALL stored collisions first"))}
              <span class="block text-[10px] font-normal text-slate-400">${esc(t("clsForceWipeHint", "Removes every stored pair (use after loading a wrong model), then runs fresh."))}</span>
            </button>
            <button data-abort data-choice="" class="w-full px-3 py-2 rounded border border-slate-200 text-slate-500 hover:bg-slate-50">${esc(t("btnCancel", "Cancel"))}</button>
          </div>`);
  }

  // Large run notice: above this many pairs to TEST (skipped pairs cost
  // nothing), the run can take long and hold a lot of memory, and a tab
  // in the background or other heavy work can stall or drop it.
  const LARGE_RUN_PAIRS = 300;
  // -> true to start, false when cancelled
  async function confirmLargeRun(n) {
    const v = await choiceDialog(`
          <p class="font-bold text-slate-800">${esc(t("clsLargeRunTitle", "Large run"))}</p>
          <p class="text-slate-600 text-xs leading-relaxed">${esc(t("clsLargeRunAsk", "{n} pairs to test. Keep this tab open and in front until the run ends.", { n }))}</p>
          <p class="text-slate-400 text-[10px] leading-relaxed">${esc(t("clsLargeRunHint", "Tip: tick fewer pairs and use Run selected."))}</p>
          <div class="flex justify-end gap-2 pt-1">
            <button data-choice="" class="px-3 py-1.5 rounded border border-slate-200 text-slate-500 hover:bg-slate-50">${esc(t("btnCancel", "Cancel"))}</button>
            <button data-choice="run" data-large-run class="px-3 py-1.5 rounded border border-blue-300 text-blue-700 font-semibold hover:bg-blue-50">${esc(t("clsLargeRunStart", "Run {n} pairs", { n }))}</button>
          </div>`);
    return v === "run";
  }

  // ---- the queue: pair after pair until the matrix is complete ----
  async function runQueue(pairKeys) {
    if (blockSeeOnly("run")) return;
    const force = $("[data-force]").checked;
    // asked first, applied after the large-run notice: cancelling that
    // notice must leave stored results and caches untouched
    const forceMode = force ? await confirmForceMode() : null;
    if (force && !forceMode) return;

    const models = loadedModels();
    const byName = new Map(models.map((m) => [m.fileName, m]));
    let pairs = orderedPairs(pairKeys).filter((pk) => {
      const { a, b } = splitPairKey(pk);
      return byName.has(a) && byName.has(b);
    });
    if (!pairs.length) {
      prog(t("clsTickPair", "Tick at least one pair (or two models) with both models loaded."));
      return;
    }
    const tolMm = parseFloat($("[data-tol]").value);
    const tolerance = isFinite(tolMm) && tolMm >= 0 ? tolMm / 1000 : CLS_DEFAULT_TOLERANCE;
    // zones (S4): a scoped run tests only elements whose box touches a
    // ticked zone; clashes outside keep their status (store mergeRun)
    const zScope = zonesPanel ? zonesPanel.scope() : { mode: "all", zones: [] };
    const scoped = zScope.mode === "zones";
    if (scoped && !zScope.zones.length) {
      prog(t("clsZoneNeedOne", "Tick at least one zone."));
      return;
    }
    const sceneZones = scoped ? zScope.zones.map((z) => zoneToScene(z, window.__clsZonesView?.projectOffset?.() || null)) : [];
    const scopeSig = scoped ? zoneScopeSig(zScope.zones) : "";

    // Chain order (v11): every pair shares a model with the one before,
    // biggest model first. Row-by-row order (3x2 -> 4x1) shared nothing at
    // each row change, so every clash cache AND the worker pool were dropped
    // (6 times on 8 models). Skipped pairs go first: they cost nothing.
    // (canSkip is false for every pair under Force, wiped or not.)
    let toTest = pairs.length;
    {
      const sizeOfName = (n) => Number(metaOf(byName.get(n))?.size) || 0;
      const chain = (list) => {
        const left = list.map((pk) => ({ pk, ...splitPairKey(pk) }));
        const out = [];
        let cur = null;
        while (left.length) {
          let best = 0, bestScore = -Infinity;
          left.forEach((p, i) => {
            const sa = sizeOfName(p.a), sb = sizeOfName(p.b);
            let score = Math.max(sa, sb) + Math.min(sa, sb) * 1e-3;
            if (cur) {
              const shared = [p.a, p.b].filter((n) => n === cur.a || n === cur.b);
              if (shared.length) score = 1e15 + Math.max(...shared.map(sizeOfName)) + Math.max(sa, sb) * 1e-3;
            }
            if (score > bestScore) { bestScore = score; best = i; }
          });
          cur = left.splice(best, 1)[0];
          out.push(cur.pk);
        }
        return out;
      };
      const skipNow = new Set(pairs.filter((pk) => {
        try { const { a, b } = splitPairKey(pk); return canSkip(pk, byName.get(a), byName.get(b), tolerance, scopeSig); }
        catch (e) { return false; }
      }));
      pairs = [...pairs.filter((pk) => skipNow.has(pk)), ...chain(pairs.filter((pk) => !skipNow.has(pk)))];
      toTest = pairs.length - skipNow.size;
    }
    if (toTest > LARGE_RUN_PAIRS && !(await confirmLargeRun(toTest))) return;
    const selfPairCount = pairs.filter(isSelfPk).length;

    if (forceMode === "wipe") {
      store.clearAll();
      logLine(t("clsLogCleared", "All stored collisions cleared."), "text-red-600");
    }
    if (force) {
      // force also invalidates COLLECTED ELEMENT BOXES: the stored clash
      // sets are only half of the state, and stale boxes reproduce the
      // exact same result on every re-run no matter what the engine does
      elementCache.clear();
      testedExtent.clear(); // extents came from those boxes
      logLine(t("clsLogBoxesFresh", "Element box caches bypassed: boxes recollected fresh."), "text-slate-500");
    }

    runLog.length = 0;
    renderSummary();
    if (scoped) logLine(t("clsLastRunZones", "zones: {names}", { names: zScope.zones.map((z) => z.name).join(", ") }), "text-blue-600");
    if (excludedNames.length) logLine(t("clsLastRunNames", "excluded names: {names}", { names: nameTermsText(excludedNames) }), "text-blue-600");
    runToken = { cancelled: false };
    renderLastRun(); // the progress line takes the slot
    $("[data-run]").disabled = true;
    $("[data-runall]").disabled = true;
    $("[data-cancel]").classList.remove("hidden");
    setBar(0);

    const t0 = performance.now();
    const startedAt = Date.now(); // "Last run" date (wall clock)
    let done = 0, totals = { clashes: 0, added: 0, resolved: 0, skipped: 0, failed: 0 };
    const refreshed = new Set(); // force: recollect each model once per run

    // Memory hygiene between pairs. A whole-matrix run used to keep every
    // pair's meshes on the page AND in every worker until the tab ran out
    // of memory (pair by pair worked: the pauses let the browser recover).
    // Now, before each pair:
    //   - nothing shared with the previous pair, or the JS heap above 60%:
    //     drop every clash cache and restart the worker pool
    //   - otherwise: keep only the two models of this pair on the page
    //   - a short pause, so the page can repaint and collect garbage
    // Rotated building: one grid angle for the whole run (same vote as the
    // section box). Below 0.3 deg the world-axis boxes are already right.
    let gridAngle = null;
    try {
      const a = await window.__cooModels?.planAngle?.();
      if (Number.isFinite(a) && Math.min(a, 90 - a) >= 0.3) gridAngle = a;
    } catch (e) { gridAngle = null; }
    if (gridAngle != null) console.info(`[cls] building grid ${gridAngle.toFixed(2)}°: building-grid boxes on`);
    const turnedByModel = new Map(); // model entry id -> Promise<Map|null> (this run)
    const turnedOf = (mEntry, items, label, quiet = false) => {
      if (!turnedByModel.has(mEntry.id)) {
        const raw = window.__cooModels?.raw?.(mEntry.id);
        turnedByModel.set(mEntry.id, turnedBoxesFor(raw?.model, items, gridAngle, {
          meta: metaOf(mEntry), offset: currentOffset() + "|" + ELEMENT_BOX_FRAME, token: runToken,
          onProgress: quiet ? undefined : (p) => prog(label + " · " + t("clsProgTurned", "building-grid boxes {m}… {p}%", { m: mEntry.fileName, p })),
        }).catch((err) => { console.warn("[cls] building-grid boxes failed", err); return null; }));
      }
      return turnedByModel.get(mEntry.id);
    };

    // the elements a run tests: clashable classes minus the user exclusions,
    // fixed at run start (recorded with each pair for the skip rule)
    const runExcluded = [...excludedCls].sort();
    const runExcludedSet = new Set(runExcluded);
    // name / type terms, fixed at run start like the classes (null = none)
    const runNames = parseNameTerms(excludedNames);
    const nameHit = makeNameMatcher(runNames);
    const keepItem = (it) => isClashableClass(it.cls) && !runExcludedSet.has(it.cls) && !(nameHit && nameHit(it));
    // E4: elements each model loses to the name terms, logged once per
    // model per run (the first pair that collects it); models with none
    // stay quiet
    const namesLeftOut = new Set();
    const noteNamesLeftOut = (m, items) => {
      if (!nameHit || namesLeftOut.has(m.id)) return;
      namesLeftOut.add(m.id);
      const n = items.filter((it) => isClashableClass(it.cls) && !runExcludedSet.has(it.cls) && nameHit(it)).length;
      if (n) logLine(t("clsLogNamesModel", "{m}: {n} element(s) left out by excluded names", { m: metaOf(m).fileName, n }), "text-slate-500");
    };

    // Next pair collected in the background (v11): while this pair's
    // triangle checks run in the workers the page is idle, so the next
    // pair's new model is collected (element boxes + building-grid boxes)
    // meanwhile. A failed prefetch falls back to the normal collect.
    const prefetched = new Map(); // model entry id -> Promise<items|null>
    const itemsFor = (m, onProgress) => {
      const p = prefetched.get(m.id);
      if (p) {
        prefetched.delete(m.id);
        return p.then((items) => items || elementsOf(m, onProgress, false)).then((items) => { onProgress(100); return items; });
      }
      const fresh = force && !refreshed.has(m.id);
      refreshed.add(m.id);
      return elementsOf(m, onProgress, fresh);
    };
    const prefetchNext = (pk, curIds) => {
      const nk = pairs[pairs.indexOf(pk) + 1];
      if (!nk || runToken.cancelled) return;
      const { a, b } = splitPairKey(nk);
      for (const m of [byName.get(a), byName.get(b)]) {
        if (!m || curIds.has(m.id) || prefetched.has(m.id)) continue;
        const fresh = force && !refreshed.has(m.id);
        refreshed.add(m.id);
        const p = elementsOf(m, () => { }, fresh).catch((err) => { console.warn("[cls] prefetch failed", m.fileName, err); return null; });
        prefetched.set(m.id, p);
        p.then((items) => { if (items) noteTestedExtent(m, items.filter(keepItem)); });
        if (gridAngle != null) p.then((items) => {
          const raw = window.__cooModels?.raw?.(m.id);
          if (items?.length && raw?.model && !runToken.cancelled && !matrixHasRotation(worldMatrixOf(raw))) turnedOf(m, items, "", true);
        });
      }
    };

    let prevPair = null;
    const betweenPairs = async (mA, mB) => {
      const cur = new Set([mA.id, mB.id]);
      const shared = prevPair && [...cur].some((id) => prevPair.has(id));
      let heapPct = null;
      try {
        const pm = performance.memory;
        if (pm && pm.jsHeapSizeLimit) heapPct = pm.usedJSHeapSize / pm.jsHeapSizeLimit;
      } catch (e) { /* not Chrome */ }
      // v12: the worker pool is never restarted here (worker memory is not
      // the page heap). v13: the heap % is log-only. Chrome counts typed
      // arrays outside its "limit" (field: 84-122% on every pair), so it
      // trimmed every pair. Decision by the mesh cache size instead: keep
      // the next pair's models; over the cache budget, drop those too.
      if (prevPair) {
        const keep = new Set([...cur].map((id) => window.__cooModels?.raw?.(id)?.model).filter(Boolean));
        const before = clashCacheTris();
        trimClashCaches(keep);
        const over = clashCacheTris() > memoryBudgets().mainTris;
        if (over) trimClashCaches(new Set());
        console.info(`[cls] memory: heap ${heapPct != null ? Math.round(heapPct * 100) + "%" : "n/a"} · mesh cache ${(before / 1e6).toFixed(1)}M -> ${(clashCacheTris() / 1e6).toFixed(1)}M tris${over ? " (over budget: cleared)" : ""}${shared ? "" : " (no shared model)"}`);
      }
      prevPair = cur;
      await yieldToHost(30); // repaint / GC pause when visible; unthrottled when hidden
    };

    // Pairs merge quietly (store redraws at most every 2 s, saves at most
    // every 30 s). Each pair catches its own errors and the loop only
    // ends by finishing or by a cancel break, so the flush after it
    // always closes the batch.
    for (const pk of pairs) {
      if (runToken.cancelled) break;
      const { a, b } = splitPairKey(pk);
      const mA = byName.get(a), mB = byName.get(b);
      const selfPair = mA === mB; // one model against itself (self-clash S5)
      const head = t("clsProgPair", "Pair {i}/{n} · {a} × {b}", { i: done + 1, n: pairs.length, a, b });
      const overall = (p) => setBar(((done + p / 100) / pairs.length) * 100);

      // ONE pair failing must not abort the queue
      try {
        if (canSkip(pk, mA, mB, tolerance, scopeSig)) {
          const c = store.counts(pk);
          logPair({ a, b, state: "skipped", open: c.open, total: c.total });
          totals.clashes += c.total; // unchanged pairs still count in the run total
          totals.skipped++;
          done++; overall(100);
          continue;
        }
        // tested elements of the two models cannot meet: record the pair
        // empty (earlier clashes resolve) without collecting or testing
        if (!selfPair && pairIsApart(mA, mB, tolerance)) {
          const notesBefore = statusMap(store.getSet(pairKeyOf(metaOf(mA).fileName, metaOf(mB).fileName)));
          const { delta, counts } = store.mergeRun(metaOf(mA), metaOf(mB), {
            tolerance,
            engine: CLS_ENGINE_VERSION,
            skipPairs: skipPairsSig(),
            transform: mat4Signature(pairTransformOf(window.__cooModels?.raw?.(mA.id), window.__cooModels?.raw?.(mB.id))),
            excluded: runExcluded,
            excludedNames: runNames,
            clashes: [],
            stats: { apart: true, found: 0 },
          }, { quiet: true });
          noteVanished(store, mA, mB, notesBefore, metaOf);
          logPair({ a, b, state: "apart", resolved: delta.resolved });
          totals.clashes += counts.total;
          totals.resolved += delta.resolved;
          done++; overall(100);
          continue;
        }
        await betweenPairs(mA, mB);
        if (runToken.cancelled) break;
        const tPair = performance.now();
        const tCollect0 = performance.now();
        prog(head + " · " + t("clsProgCollecting", "collecting {m}…", { m: a }));
        const itemsA = await itemsFor(mA, (p) => { prog(head + " · " + t("clsProgCollecting", "collecting {m}…", { m: a }) + ` ${p}%`); overall(p * 0.2); });
        if (runToken.cancelled) break;
        // a self pair collects its model once
        if (!selfPair) prog(head + " · " + t("clsProgCollecting", "collecting {m}…", { m: b }));
        const itemsB = selfPair ? itemsA : await itemsFor(mB, (p) => { prog(head + " · " + t("clsProgCollecting", "collecting {m}…", { m: b }) + ` ${p}%`); overall(20 + p * 0.2); });
        if (runToken.cancelled) break;

        const collectMs = performance.now() - tCollect0;
        let fA = itemsA.filter(keepItem);
        let fB = selfPair ? fA : itemsB.filter(keepItem);
        noteNamesLeftOut(mA, itemsA);
        noteNamesLeftOut(mB, itemsB);
        noteTestedExtent(mA, fA); // whole-model extents: the apart rule
        noteTestedExtent(mB, fB);
        const recRawA = window.__cooModels?.raw?.(mA.id);
        const recRawB = window.__cooModels?.raw?.(mB.id);
        // zones: element boxes are in each model's data frame; the zones
        // are in scene space, so each box goes through its world matrix
        let zoneScope = null;
        if (scoped) {
          const toWorld = (rec) => { const M = worldMatrixOf(rec); return (box) => (M ? transformBox(box, M) : box); };
          fA = itemsInZones(fA, toWorld(recRawA), sceneZones);
          fB = selfPair ? fA : itemsInZones(fB, toWorld(recRawB), sceneZones);
          if (!fA.length || !fB.length) {
            logPair({ a, b, state: "zoneEmpty" });
            totals.skipped++;
            done++; overall(100);
            continue;
          }
          zoneScope = { sig: scopeSig, a: new Set(fA.map(scopeKeyOf)), b: new Set(fB.map(scopeKeyOf)) };
        }
        const rawA = recRawA?.model;
        const rawB = recRawB?.model;
        const skipOn = $("[data-skipcls]")?.checked;
        // relative pose B -> A data space (null = unmoved pair, zero cost)
        const pairT = pairTransformOf(recRawA, recRawB);
        // field diagnostic: proves the pose reaches the engine (v12)
        console.info("[cls] pair transform:", pairT ? mat4Signature(pairT) : "identity");
        // frame self-check: the first B element carried into A's frame and
        // then into the world MUST land where the scene shows it. A mismatch
        // means the collected boxes are not data-level (offset/world baked).
        if (pairT && fB.length && fA.length) {
          try {
            const mB = worldMatrixOf(recRawB), mA = worldMatrixOf(recRawA);
            const world = transformBox(fB[0].box, mB);
            const viaA = transformBox(transformBox(fB[0].box, pairT), mA);
            const f = (v) => [v.x, v.y, v.z].map((n) => +n.toFixed(3));
            console.info("[cls] frame check B[0]", fB[0].localId, JSON.stringify({
              dataMin: f(fB[0].box.min), worldMin: f(world.min), viaAMin: f(viaA.min),
              aDataMin: f(fA[0].box.min),
            }));
          } catch (err) { console.warn("[cls] frame check failed", err); }
        }
        // building-grid boxes: only for unmoved, unrotated pairs (the angle
        // lives in the scene frame, the boxes in each model's data frame)
        let turned = null;
        if (gridAngle != null && !pairT &&
          !matrixHasRotation(worldMatrixOf(recRawA)) && !matrixHasRotation(worldMatrixOf(recRawB))) {
          const tA = await turnedOf(mA, itemsA, head);
          if (runToken.cancelled) break;
          const tB = selfPair ? tA : await turnedOf(mB, itemsB, head);
          if (runToken.cancelled) break;
          if (tA && tB) {
            turned = { A: tA, B: tB };
            const sd = (m) => m.stats ? `${m.stats.exact} exact + ${m.stats.cached} cached of ${m.stats.large} large` : "";
            console.info(`[cls] building-grid boxes: ${a}: ${sd(tA)} · ${b}: ${sd(tB)}`);
          }
        }
        // A's data space carries A's scale (unit fix in Model position):
        // the engine measures there, so the tolerance goes in, the depths
        // come out in real metres
        const sA = (() => { const m = worldMatrixOf(recRawA); return m ? Math.hypot(m[0], m[1], m[2]) || 1 : 1; })();
        const scaledA = Math.abs(sA - 1) > 1e-9;
        // self pair: parent links for the self rules (one tree read per model)
        const selfOpt = selfPair ? { parentOf: await parentLinksOf(mA) } : undefined;
        if (runToken.cancelled) break;
        const runOnce = () => runPairClash(fA, fB, {
          self: selfOpt,
          tolerance: scaledA ? tolerance / sA : tolerance,
          token: runToken,
          transform: pairT,
          turned,
          skipClassPairs: skipOn ? CLS_SUGGESTED_SKIP_PAIRS : undefined,
          // broad phase 40-70%, narrow (triangle) phase 70-100% of "testing"
          onProgress: (p) => { prog(head + " · " + t("clsProgBox", "box phase…") + ` ${p}%`); overall(40 + p * 0.3); },
          narrow: {
            modelA: rawA,
            modelB: rawB,
            onProgress: (p) => { prog(head + " · " + t("clsProgGeom", "geometry check…") + ` ${p}%`); overall(70 + p * 0.3); },
          },
        });
        prefetchNext(pk, new Set([mA.id, mB.id]));
        let result;
        try {
          result = await runOnce();
        } catch (err) {
          // out-of-memory (e.g. "Array buffer allocation failed") poisons every
          // later pair: drop all clash caches + the worker pool, retry ONCE
          if (/allocation|out of memory|memory/i.test(String(err?.message || err))) {
            console.warn("[cls] memory pressure on", pk, "- releasing caches and retrying once");
            logLine(t("clsLogLowMem", "{a} × {b}: low memory, retrying with caches released…", { a, b }), "text-amber-700");
            releaseClashMemory();
            result = await runOnce();
          } else throw err;
        }
        if (runToken.cancelled) break;
        if (scaledA) {
          for (const c of result.clashes || []) {
            if (Number.isFinite(c.depth)) c.depth *= sA;
            if (Number.isFinite(c.volume)) c.volume *= sA * sA * sA;
          }
          result.tolerance = tolerance;
        }

        // per-mesh attribution: which A meshes ate the kernel time (console only)
        if (result.stats?.topMeshes?.length) {
          try {
            console.info(`[cls] ${a} × ${b}: top A meshes by kernel time`);
            console.table(result.stats.topMeshes.map(([key, e]) => ({
              mesh: key, tris: e.tris, candidates: e.cands,
              "avg B tris": Math.round(e.bTris / Math.max(1, e.cands)),
              "core-ms": Math.round(e.ms), "ms/cand": +(e.ms / Math.max(1, e.cands)).toFixed(2),
            })));
          } catch (e) { /* console.table unavailable */ }
        }
        // clash self-audit: refetch BOTH element boxes fresh from the models
        // (data space), carry them to WORLD with the live matrices, and test
        // the overlap the engine claims. "worldOverlap:false" on a kept
        // clash = engine bug; all-true = engine right, suspect the display.
        if (pairT && result?.clashes?.length) {
          (async () => {
            try {
              const mAe = worldMatrixOf(recRawA), mBe = worldMatrixOf(recRawB);
              const ovl = (p, q) =>
                p.min.x <= q.max.x && p.max.x >= q.min.x &&
                p.min.y <= q.max.y && p.max.y >= q.min.y &&
                p.min.z <= q.max.z && p.max.z >= q.min.z;
              const f = (v) => [v.x, v.y, v.z].map((n) => +n.toFixed(2));
              for (const c of result.clashes.slice(0, 5)) {
                const [ba] = (await rawA.getBoxes([c.a.localId])) || [];
                const [bb] = (await rawB.getBoxes([c.b.localId])) || [];
                if (!ba || !bb) continue;
                const wa = transformBox(ba, mAe);
                const wb = transformBox(bb, mBe);
                const centerWorld = Array.isArray(c.center) ? applyMat4Point(mAe, c.center[0], c.center[1], c.center[2]).map((n) => +n.toFixed(2)) : null;
                console.info("[cls] audit", c.a.name || c.a.localId, "×", c.b.name || c.b.localId,
                  JSON.stringify({ worldOverlap: ovl(wa, wb), aMin: f(wa.min), aMax: f(wa.max), bMin: f(wb.min), bMax: f(wb.max), centerWorld }));
              }
            } catch (err) { console.warn("[cls] audit failed", err); }
          })();
        }
        const tMerge0 = performance.now();
        const notesBefore = statusMap(store.getSet(pairKeyOf(metaOf(mA).fileName, metaOf(mB).fileName)));
        const { delta, counts, rules: ruleRes } = store.mergeRun(metaOf(mA), metaOf(mB), { ...result, excluded: runExcluded, excludedNames: runNames, scope: zoneScope }, { quiet: true });
        noteVanished(store, mA, mB, notesBefore, metaOf);
        const zn = zoneScope
          ? " · " + t("clsRunZoneCount", "{a} + {b} elements in zones", { a: fA.length, b: fB.length }) +
            (delta.outside ? " · " + t("clsRunZoneKept", "{n} outside the zones kept", { n: delta.outside }) : "")
          : "";
        const ru = ruleRes?.marked
          ? " · " + t("clsLogRules", "{n} set to Expected by rules", { n: ruleRes.marked })
          : "";
        // E4: clashes open before this run that resolved because one of
        // their elements now matches a name term
        let byNames = 0;
        if (nameHit && delta.resolved) {
          const after = store.getSet(pairKeyOf(metaOf(mA).fileName, metaOf(mB).fileName));
          for (const [k, c] of after?.clashes || []) {
            const was = notesBefore.get(k);
            if (c.status === "Resolved" && was && was !== "Resolved" && (nameHit(c.a) || nameHit(c.b))) byNames++;
          }
        }
        totals.byNames = (totals.byNames || 0) + byNames;
        const nm = byNames
          ? " · " + t("clsLogNamesResolved", "{n} resolved by excluded names", { n: byNames })
          : "";
        const mergeMs = performance.now() - tMerge0;
        const pairMs = performance.now() - tPair;
        totals.clashes += counts.total;
        totals.added += delta.added;
        totals.resolved += delta.resolved;
        const ph = result.stats?.phantoms
          ? " · " + t("clsLogPhantoms", "{n} box-only phantom(s) removed", { n: result.stats.phantoms })
          : "";
        const uv = result.stats?.unverified
          ? " · " + t("clsLogUnverified", "{n} UNVERIFIED (geometry unavailable)", { n: result.stats.unverified })
          : "";
        const tr = result.stats?.turnedRejected
          ? " · " + t("clsLogTurned", "{n} removed by building-grid boxes", { n: result.stats.turnedRejected })
          : "";
        const sk = result.stats?.skippedByClass
          ? " · " + t("clsLogClassSkipped", "{n} pair(s) class-skipped", { n: result.stats.skippedByClass })
          : "";
        const cl = result.stats?.cell
          ? ` · cell ${result.stats.cell.toFixed(2)}m`
          : "";
        // phase breakdown: box (broadphase) / fetch (main-thread mesh
        // fetch, NOT parallelizable) / verify (worker pool when engaged)
        const st = result.stats || {};
        const tm = st.verifyMs || st.fetchMs
          ? ` · collect ${(collectMs / 1000).toFixed(1)}s` +
          ` · box ${((st.broadMs || 0) / 1000).toFixed(1)}s` +
          ` · fetch ${((st.fetchMs || 0) / 1000).toFixed(1)}s (${st.meshesFetched || 0} fetched, ${st.meshesCached || 0} reused)` +
          ` · verify ${((st.verifyMs || 0) / 1000).toFixed(1)}s` +
          (st.narrowWallMs
            ? ` · pipelined: fetch+verify wall ${(st.narrowWallMs / 1000).toFixed(1)}s (overlap ${Math.max(0, ((st.fetchMs || 0) + (st.verifyMs || 0) - st.narrowWallMs) / 1000).toFixed(1)}s)`
            : "") +
          (st.poolWorkers
            ? ` (${st.poolWorkers} workers, ${st.poolJobs || 0} jobs, utilization ${st.verifyMs ? Math.round(((st.poolComputeMs || 0) / (st.poolWorkers * st.verifyMs)) * 100) : 0}%, dispatch ${((st.poolDispatchMs || 0) / 1000).toFixed(1)}s, ${Math.round((st.poolShippedTris || 0) / 1e6 * 10) / 10}M tris shipped` +
            (st.kernelProfile ? `; kernel ${st.kernelProfile}` : "") + ")"
            : " (single-thread)") +
          ` · merge ${(mergeMs / 1000).toFixed(1)}s`
          : "";
        // people see counts and notes; phase timings are for profiling
        if (tm || cl) console.info(`[cls] ${a} × ${b}: ${(pairMs / 1000).toFixed(1)}s${tm}${cl}`);
        logPair({
          a, b, state: "done",
          n: counts.total, added: delta.added, revived: delta.revived, resolved: delta.resolved, ms: pairMs,
          notes: [zn, nm, ru, sk, tr, ph, uv].filter(Boolean).map((x) => x.replace(/^ · /, "")),
        });
      } catch (err) {
        console.error("[cls] pair failed", pk, err);
        logPair({ a, b, state: "failed", msg: String(err?.message || err) });
        totals.failed++;
      }
      done++;
      overall(100);
    }
    store.flushRun().catch((err) => console.warn("[cls] run flush failed", err));

    const wasCancelled = !!runToken?.cancelled;
    // the whole run, stored with the results: "Last run" line, shared
    // snapshot and Excel INFO (setLastRun saves and re-renders)
    store.setLastRun({
      at: startedAt, ms: performance.now() - t0,
      pairs: pairs.length, done,
      clashes: totals.clashes, added: totals.added, resolved: totals.resolved,
      skipped: totals.skipped, failed: totals.failed,
      cancelled: wasCancelled,
      ...(scoped ? { zones: zoneScopeRecord(zScope.zones) } : {}),
      ...(runNames.length ? { names: runNames } : {}),
      // pairs of a model against itself in this run (self-clash S6)
      ...(selfPairCount ? { selfPairs: selfPairCount } : {}),
    });
    runToken = null;
    // the "Last run" line returns to the slot (it says "cancelled after …")
    prog("");
    // Project mode: the run itself publishes the report. No button, no
    // "I forgot to export" - the reports folder always reflects the last
    // run of this federation.
    if (!wasCancelled && window.__cdeCtx?.kind === "federation" && window.__cdeCtx.readOnly) {
      // view-only: nothing goes back to the folder (no report, no shared results)
      logLine("[federation] " + t("clsFedNotSavedRO", "Results not saved: view-only access."), "text-amber-600");
    } else if (!wasCancelled && window.__cdeCtx?.kind === "federation") {
      writeClashReport({ download: false }).catch((err) => {
        console.error("[cls] auto report write failed", err);
        logLine("[federation] " + t("clsFedReportFailed", "report could not be written: {msg}", { msg: err?.message || err }), "text-red-600");
      });
      // shared results: the next coordinator opens straight into this run
      writeClashSnapshot().catch((err) => {
        console.error("[cls] shared results write failed", err);
        logLine("[federation] " + t("clsFedSnapFailed", "shared results could not be written: {msg}", { msg: err?.message || err }), "text-red-600");
      });
    }
    renderRunCount(); // re-enables "Run selected" only with ticked pairs
    $("[data-runall]").disabled = false;
    $("[data-cancel]").classList.add("hidden");
    setBar(null);
    applySeeOnly();   // access may have been resolved while the run was going
  }

  // ---- events ----
  // A model checkbox ticks its LINE up to the diagonal: only the cells in
  // its own row (pairs with models sorted BEFORE it). Cells beyond the
  // diagonal belong to later rows and stay untouched.
  function toggleModelSelection(fileName, on) {
    on ? selectedModels.add(fileName) : selectedModels.delete(fileName);
    const models = loadedModels();
    const i = models.findIndex((m) => m.fileName === fileName);
    for (let j = 0; j < i + (selfOn ? 1 : 0); j++) {
      const pk = pairKeyOf(fileName, models[j].fileName);
      on ? ticked.add(pk) : ticked.delete(pk);
    }
    renderMatrix();
  }
  // column j: every pair of model j with the models AFTER it (rows below the diagonal)
  function toggleColumnSelection(j, on) {
    const models = loadedModels();
    for (let i = j + (selfOn ? 0 : 1); i < models.length; i++) {
      const pk = pairKeyOf(models[i].fileName, models[j].fileName);
      on ? ticked.add(pk) : ticked.delete(pk);
    }
    renderMatrix();
  }

  host.addEventListener("mousedown", (e) => {
    if (e.target.closest("[data-sel]")) {
      selShift = e.shiftKey;
      if (e.shiftKey) e.preventDefault(); // no text selection sweep
    }
  });
  host.addEventListener("click", (e) => {
    const df = e.target.closest("[data-depth-filter]");
    if (df) { e.preventDefault(); e.stopPropagation(); openDepthFilter(df); }
  });
  host.addEventListener("click", (e) => {
    // preventDefault on mousedown suppresses focus, not the click: the
    // change event still fires; keep the flag from mousedown
    if (e.target.closest("[data-sel]") && e.shiftKey) selShift = true;
  }, true);
  host.addEventListener("change", (e) => {
    const mb = e.target.closest("[data-model-idx]");
    if (mb) {
      const m = loadedModels()[Number(mb.dataset.modelIdx)];
      if (m) toggleModelSelection(m.fileName, mb.checked);
      return;
    }
    const colb = e.target.closest("[data-col-idx]");
    if (colb) {
      toggleColumnSelection(Number(colb.dataset.colIdx), colb.checked);
      return;
    }
    const cb = e.target.closest("[data-pk]");
    if (cb) {
      cb.checked ? ticked.add(cb.dataset.pk) : ticked.delete(cb.dataset.pk);
      renderRunCount();
      return;
    }
    const st = e.target.closest("[data-status]");
    if (st) {
      if (blockSeeOnly("status")) { renderList(); return; }   // undo the select
      const rowEl = e.target.closest("[data-row]");
      const row = focusRows[Number(rowEl?.dataset.row)];
      if (!row) return;
      store.setStatus(row.set.pairKey, row.c.key, st.value);
      return;
    }
    const selCb = e.target.closest("[data-sel]");
    if (selCb) {
      const rowEl = e.target.closest("[data-row]");
      const idx = Number(rowEl?.dataset.row);
      const row = focusRows[idx];
      if (!row) return;
      const on = selCb.checked;
      if (selShift && selAnchor !== null && selAnchor !== idx) {
        // shift-click: apply the new state to the whole range (in the
        // order the rows are listed, groups included), like a file manager
        const lo = Math.min(selAnchor, idx), hi = Math.max(selAnchor, idx);
        for (let i = lo; i <= hi; i++) {
          const r = focusRows[i];
          if (r) on ? listSelected.add(selKey(r)) : listSelected.delete(selKey(r));
        }
        renderList(); // range boxes must reflect the new state
      } else {
        on ? listSelected.add(selKey(row)) : listSelected.delete(selKey(row));
        refreshSelectionUi();
      }
      selAnchor = idx;
      selShift = false;
      return;
    }
    if (e.target.closest("[data-sel-all]")) {
      const on = $("[data-sel-all]").checked;
      for (const r of rowsForList()) on ? listSelected.add(selKey(r)) : listSelected.delete(selKey(r));
      renderList();
      return;
    }
    const mfa = e.target.closest("[data-mfilter-a]");
    if (mfa) {
      const names = $("[data-mfilter-pop='a']").__names || [];
      navFilter.modelA = mfa.dataset.mfilterA === "" ? "" : (names[Number(mfa.dataset.mfilterA)] || "");
      listLimit = 50;
      renderModelFilter();
      renderList();
      emitFilterSync();
      return;
    }
    const mfb = e.target.closest("[data-mfilter-b]");
    if (mfb) {
      const names = $("[data-mfilter-pop='b']").__names || [];
      const name = names[Number(mfb.dataset.mfilterB)];
      if (name) {
        mfb.checked ? navFilter.modelsB.add(name) : navFilter.modelsB.delete(name);
        listLimit = 50;
        renderModelFilter();
        renderList();
        emitFilterSync();
      }
      return;
    }
    if (e.target.closest("[data-group]")) {
      listGroup = $("[data-group]").value; listLimit = 50; collapsedGroups.clear(); renderList();
      return;
    }
    const vSel = e.target.closest("[data-clsview]");
    if (vSel) {
      const id = vSel.value;
      vSel.blur();
      if (id.startsWith("__")) viewAction(id, store, listGroup);
      else {
        const g = applyView(id, store);
        if (g != null) setListGroup(g);
      }
      afterViewChange();
      return;
    }
  });
  host.addEventListener("click", (e) => {
    if (e.target.closest("[data-focus-clear]")) { clearFocus(); return; }
    const mfBtn = e.target.closest("[data-mfilter-btn]");
    if (mfBtn) {
      const which = mfBtn.dataset.mfilterBtn;
      const other = which === "a" ? "b" : "a";
      $(`[data-mfilter-pop='${other}']`)?.classList.add("hidden");
      $(`[data-mfilter-pop='${which}']`).classList.toggle("hidden");
      return;
    }
    // Run details row: list filtered to that pair (Model A = one side,
    // compared with the other), list opened and scrolled into view
    const runPair = e.target.closest("[data-runpair-a]");
    if (runPair) {
      navFilter.modelA = runPair.dataset.runpairA;
      navFilter.modelsB.clear(); // same Set: the dock shares it
      navFilter.modelsB.add(runPair.dataset.runpairB);
      listLimit = 50;
      listOpen = true;
      $("[data-listbody]")?.classList.remove("hidden");
      $("[data-caret]").textContent = "▾";
      renderModelFilter();
      renderList();
      emitFilterSync();
      $("[data-listbody]")?.closest(".bg-white")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (e.target.closest("[data-mfilter-clear]")) {
      navFilter.modelsB.clear();
      listLimit = 50;
      renderModelFilter();
      renderList();
      emitFilterSync();
      return;
    }
    if (!e.target.closest("[data-mfilter-pop]"))
      host.querySelectorAll("[data-mfilter-pop]").forEach((p) => p.classList.add("hidden"));
    if (e.target.closest("[data-run]")) { runQueue([...ticked]); return; }
    if (e.target.closest("[data-runall]")) { runQueue(allMatrixPairs()); return; }
    if (e.target.closest("[data-sumtoggle]")) { sumOpen = !sumOpen; renderSummary(); return; }
    if (e.target.closest("[data-cancel]")) { if (runToken) runToken.cancelled = true; return; }
    if (e.target.closest("[data-ltf-save]")) { saveClashToFederation(); return; }
    if (e.target.closest("[data-issues-batch]")) {
      // A10b: issues for the clashes listed now (grouping D109, rights D110)
      if (blockSeeOnly("issues")) return;
      const ix = liveIssueIndex();
      openIssueBatch({
        mode: "clash",
        rows: rowsForList,
        issueOf: (s, c) => ix.get(issueKeyOf(s.pairKey, c.key)) || null,
        single: clashIssueText,
        nameOf: (c) => c.a?.name || c.a?.cls || "",
        labels: [],
        people: () => [...(window.__cooBcf?.contacts?.() || []), ...(window.__cooProject?.listContacts?.() || [])],
        // each issue shows its clash: painted and framed as in the dock
        prepare: (g) => focusClash(g.set.pairKey, g.rows[0].key),
        markerOf: async (g) => clashMarkerOf(g.set, g.rows[0]),
      }).then(() => renderList()).catch((err) => console.warn("[cls] create issues failed", err));
      return;
    }
    if (e.target.closest("[data-xlsx-export]")) {
      (async () => {
        try {
          const X = window.XLSX;
          if (!X) { alert(t("clsNoXlsx", "SheetJS is not loaded.")); return; }
          const M = await import("./cls-excel.js");
          // the workbook is built in memory: give it room by dropping the
          // clash mesh caches first (they re-fill on the next run)
          releaseClashMemory();
          try {
            if (window.__cdeCtx?.kind === "federation") {
              await writeClashReport({ download: true });
            } else {
              M.exportClashWorkbook(store, X, { projectName: window.__cooProject?.currentName || "", zoneOf: zoneTags.label });
            }
          } catch (err) {
            if (!/allocation|memory/i.test(String(err?.message || err))) throw err;
            // still too big for one xlsx build: CSV streams row by row
            const res = M.exportClashCsv(store, { zoneOf: zoneTags.label });
            alert(t("clsCsvFallback", "Excel export ran out of memory on this machine. Exported {n} clashes as CSV instead: {file}", { n: res.rows, file: res.fname }));
          }
        } catch (err) {
          console.error("[cls] export failed", err);
          alert(t("clsExportFailed", "Export failed: {msg}", { msg: err?.message || err }));
        }
      })();
      return;
    }
    if (e.target.closest("[data-xlsx-import]")) {
      if (blockSeeOnly("import")) return;
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".xlsx";
      input.addEventListener("change", async () => {
        const f = input.files?.[0];
        if (!f) return;
        try {
          const X = window.XLSX;
          if (!X) { alert(t("clsNoXlsx", "SheetJS is not loaded.")); return; }
          const M = await import("./cls-excel.js");
          if (blockSeeOnly("import")) return;
          const res = await M.importClashWorkbook(store, X, f);
          $("[data-progress]").textContent =
            t("clsImportApplied", "Import: {n} status/comment update(s) applied", { n: res.applied }) +
            (res.unknown ? t("clsImportUnknown", ", {n} row(s) had no matching clash", { n: res.unknown }) : "") +
            (res.invalidStatus ? t("clsImportInvalid", ", {n} unknown status value(s) ignored (valid: {list})", { n: res.invalidStatus, list: CLS_STATUSES.join(", ") }) : "") + ".";
        } catch (err) {
          console.error("[cls] import failed", err);
          alert(t("clsImportFailed", "Import failed: {msg}", { msg: err?.message || err }));
        }
      });
      input.click();
      return;
    }
    if (e.target.closest("[data-accept-selected]")) {
      if (blockSeeOnly("status")) return;
      const picked = [];
      for (const k of listSelected) {
        const i = k.indexOf("\u0000");
        picked.push({ pairKey: k.slice(0, i), clashKey: k.slice(i + 1) });
      }
      if (!picked.length) return;
      if (!window.confirm(t("clsCfAcceptSel", "Mark {n} selected clash(es) as Accepted?", { n: picked.length }))) return;
      const n = store.setStatusMany(picked, "Accepted");
      listSelected.clear();
      $("[data-progress]").textContent = t("clsAcceptedN", "{n} clash(es) accepted.", { n });
      renderList();
      return;
    }
    // GlobalIds of every filtered clash (both sides, each once, one per
    // line), Resolved left out. Read-only: allowed in see-only mode.
    if (e.target.closest("[data-copy-guids]")) {
      const rows = rowsForList().filter(({ c }) => c.status !== "Resolved");
      if (!rows.length) {
        $("[data-progress]").textContent = t("clsNoOpenMatch", "No open clashes match the current filters.");
        return;
      }
      const guids = new Set();
      let missing = 0;
      for (const { c } of rows) {
        for (const side of [c.a, c.b]) side?.guid ? guids.add(side.guid) : missing++;
      }
      if (!guids.size) {
        $("[data-progress]").textContent = t("clsGuidsMissing", "{m} element(s) have no GlobalId.", { m: missing });
        return;
      }
      copyText([...guids].join("\n")).then((ok) => {
        $("[data-progress]").textContent = ok
          ? t("clsGuidsCopied", "{n} GlobalId(s) from {c} clash(es) copied.", { n: guids.size, c: rows.length }) +
            (missing ? " " + t("clsGuidsMissing", "{m} element(s) have no GlobalId.", { m: missing }) : "")
          : t("clsCopyFailed", "Could not copy to the clipboard.");
      });
      return;
    }
    if (e.target.closest("[data-accept-filtered]")) {
      if (blockSeeOnly("status")) return;
      const rows = rowsForList().filter(
        ({ c }) => c.status === "New" || c.status === "Active",
      );
      if (!rows.length) {
        $("[data-progress]").textContent = t("clsNoOpenMatch", "No open clashes match the current filters.");
        return;
      }
      if (!window.confirm(t("clsCfAcceptFilt", "Mark {n} filtered clash(es) as Accepted?", { n: rows.length }))) return;
      const n = store.setStatusMany(
        rows.map(({ set, c }) => ({ pairKey: set.pairKey, clashKey: c.key })),
        "Accepted",
      );
      $("[data-progress]").textContent = t("clsAcceptedN", "{n} clash(es) accepted.", { n });
      return;
    }
    if (e.target.closest("[data-more]")) { listLimit += 50; renderList(); return; }
    const ga = e.target.closest("[data-group-accept]");
    if (ga) {
      if (blockSeeOnly("status")) return;
      const status = ga.dataset.gstatus;
      const n = setGroupStatus(store, listGroups.get(ga.dataset.groupAccept), status);
      if (n) $("[data-progress]").textContent = status === "Expected"
        ? t("clsExpectedN", "{n} clash(es) marked Expected.", { n })
        : t("clsAcceptedN", "{n} clash(es) accepted.", { n });
      return;
    }
    const gh = e.target.closest("[data-group-h]");
    if (gh) {
      const k = gh.dataset.groupH;
      collapsedGroups.has(k) ? collapsedGroups.delete(k) : collapsedGroups.add(k);
      renderList();
      return;
    }
    if (e.target.closest("[data-listtoggle]")) {
      listOpen = !listOpen;
      $("[data-listbody]").classList.toggle("hidden", !listOpen);
      $("[data-caret]").textContent = listOpen ? "▾" : "▸";
      if (listOpen) renderList();
      return;
    }
    // one GlobalId of a row: copy only, the row must not open the clash
    const guidBtn = e.target.closest("[data-copy-guid]");
    if (guidBtn) {
      e.stopPropagation();
      const guid = guidBtn.dataset.copyGuid;
      copyText(guid).then((ok) => {
        if (!ok) {
          $("[data-progress]").textContent = t("clsCopyFailed", "Could not copy to the clipboard.");
          return;
        }
        guidBtn.textContent = t("clsCopied", "Copied");
        setTimeout(() => { if (guidBtn.isConnected) guidBtn.textContent = guid; }, 1000);
      });
      return;
    }
    const accept = e.target.closest("[data-accept]");
    if (accept) {
      e.stopPropagation();
      if (blockSeeOnly("status")) return;
      const rowEl = e.target.closest("[data-row]");
      const row = focusRows[Number(rowEl?.dataset.row)];
      if (row) store.setStatus(row.set.pairKey, row.c.key, "Accepted");
      return;
    }
    const rowEl = e.target.closest("[data-row]");
    if (rowEl && !e.target.closest("select") && !e.target.closest("[data-sel]") && !e.target.closest("label")) {
      const row = focusRows[Number(rowEl.dataset.row)];
      if (!row) return;
      // C4 listens: tint teal/amber + zoom to the clash
      window.dispatchEvent(
        new CustomEvent("cls-focus", {
          detail: { pairKey: row.set.pairKey, clashKey: row.c.key },
        }),
      );
    }
  });

  // ---- filter dropdown wiring ----
  dd.clsa = wireCheckDropdown(host, "clsa", classesInSets, listClsA, onFilterChange);
  dd.clsb = wireCheckDropdown(host, "clsb", classesInSets, listClsB, onFilterChange);
  dd.status = wireCheckDropdown(host, "status", () => CLS_STATUSES, navFilter.statuses, onFilterChange, undefined, STATUS_DD_EXTRA);
  dd.prio = wireCheckDropdown(host, "prio", () => PRIORITY_VALUES, listPrio, onFilterChange, undefined, PRIO_DD_EXTRA);
  dd.lvl = wireCheckDropdown(host, "lvl", () => levelsInSets(store), navFilter.levels, onFilterChange, levelLabel);
  dd.zone = wireCheckDropdown(host, "zone", () => zoneTags.options(), navFilter.zones, onFilterChange, zoneLabel);
  dd.rel = wireCheckDropdown(host, "rel", () => RELATIONS, navFilter.relations, onFilterChange, relationLabel, RELATION_DD_EXTRA);
  dd.type = wireCheckDropdown(host, "type", () => CLASH_TYPES, navFilter.types, onFilterChange, typeLabel, TYPE_DD_EXTRA);
  renderViewUi(host, "data-clsview", store, listGroup); // built-in views before any clash
  dd.excl = wireCheckDropdown(host, "excl", () => _loadedClassList, excludedCls, () => {
    store.setExcludedClasses([...excludedCls]);
  });
  // panel terms + field text, without saving (project load, federation
  // preset: the preset stays session-local until "Save to federation")
  function setExcludedNamesUi(list) {
    excludedNames = parseNameTerms(list);
    const inp = $("[data-exclnames]");
    if (inp) inp.value = nameTermsText(excludedNames);
  }
  // Excluded names: saved per project when the field is left or Enter is
  // pressed; the field then shows the cleaned terms ("a, b")
  {
    const inp = $("[data-exclnames]");
    inp?.addEventListener("change", () => {
      excludedNames = parseNameTerms(inp.value);
      inp.value = nameTermsText(excludedNames);
      store.setExcludedNames(excludedNames);
    });
    inp?.addEventListener("keydown", (e) => { if (e.key === "Enter") inp.blur(); });
  }
  // "Clashes within each model" (self-clash S5): saved per project. Off
  // drops the ticked diagonal pairs; their stored results stay. The tooltip
  // lists the class pairs a self run never tests (cls-self.js).
  function setSelfUi(on) {
    selfOn = on === true;
    const cb = $("[data-selfcls]");
    if (cb) cb.checked = selfOn;
    if (!selfOn) for (const pk of [...ticked]) if (isSelfPk(pk)) ticked.delete(pk);
    renderMatrix();
  }
  {
    const cb = $("[data-selfcls]");
    const lbl = $("[data-selfcls-label]");
    const selfTip = () => {
      if (lbl) lbl.title = t("clsSelfTip", "Also test each model against itself. Not tested: an element and its parts, parts of one element, and these class pairs:") + "\n\n" + selfSkipListText();
    };
    selfTip();
    document.addEventListener("languageLoaded", selfTip);
    cb?.addEventListener("change", () => {
      setSelfUi(cb.checked);
      store.setSelfClash(selfOn);
    });
  }
  // "Skip noise pairs": opt-in class-pair skip matrix (engine v8 feature).
  // Persisted per browser; the pair list itself lives in cls-engine
  // (CLS_SUGGESTED_SKIP_PAIRS) and is shown in the tooltip so the user
  // always sees exactly WHAT would be skipped before enabling it.
  {
    const cb = $("[data-skipcls]");
    const lbl = $("[data-skipcls-label]");
    const pairsTxt = [...CLS_SUGGESTED_SKIP_PAIRS].sort().map((k) => k.replace("|", " x ")).join("\n");
    const skipTip = () => { if (lbl) lbl.title = t("clsSkipTip", "Skip class pairs that are near-always coordination noise.\nAccuracy note: skipped pairs are NOT tested at all.") + "\n\n" + pairsTxt; };
    skipTip();
    document.addEventListener("languageLoaded", skipTip);
    if (cb) {
      cb.checked = localStorage.getItem("cls.skipNoisePairs") === "1";
      cb.addEventListener("change", () => {
        localStorage.setItem("cls.skipNoisePairs", cb.checked ? "1" : "0");
      });
    }
    const helpBtn = $("[data-cls-help]");
    const helpBox = $("[data-cls-help-box]");
    if (helpBtn && helpBox)
      helpBtn.addEventListener("click", () => helpBox.classList.toggle("hidden"));
    // Advanced options, rules and weights cards: collapsed by default,
    // open state kept in the browser; the chevron turns with cre-open
    const wireCard = (card, btn, body, key) => {
      const c = $(card), b = $(btn), bd = $(body);
      if (!c || !b || !bd) return;
      const set = (open) => { bd.classList.toggle("hidden", !open); c.classList.toggle("cre-open", open); };
      set(localStorage.getItem(key) === "1");
      b.addEventListener("click", () => {
        const open = bd.classList.contains("hidden");
        set(open);
        localStorage.setItem(key, open ? "1" : "0");
      });
    };
    wireCard("[data-optcard]", "[data-opttoggle]", "[data-optbody]", "cls.optionsOpen");
    wireCard("[data-rulescard]", "[data-rulestoggle]", "[data-rulesbody]", "cls.rulesOpen");
    wireCard("[data-weightscard]", "[data-weightstoggle]", "[data-weightsbody]", "cls.weightsOpen");
    wireCard("[data-zonescard]", "[data-zonestoggle]", "[data-zonesbody]", "cls.zonesOpen");
  }
  // project rules: on open and whenever the project (or federation) changes
  loadProjectRules().catch(() => { });
  window.addEventListener("coo-project-changed", () => { loadProjectRules().catch(() => { }); });
  refreshLoadedClassList();
  window.addEventListener("coo-models-changed", refreshLoadedClassList);
  // pre-warm bubble boxes from the PERSISTED cache only (no collection):
  // models run in an earlier session get their boxes back on load. Only
  // as many as the bounded box map keeps; the rest load on first focus.
  const prewarmBoxes = async () => {
    let warmed = 0;
    for (const m of loadedModels()) {
      if (warmed >= ELEM_BOX_MODELS_MAX) break;
      if (elementCache.has(m.id)) { warmed++; continue; }
      try {
        const cached = await cachedElementsGet(metaOf(m), currentOffset(), ELEMENT_BOX_FRAME);
        if (cached?.length) { lruTouch(m.id, cached); warmed++; }
      } catch (e) { /* cache miss or unavailable */ }
    }
  };
  window.addEventListener("coo-models-changed", () => setTimeout(prewarmBoxes, 500));
  setTimeout(prewarmBoxes, 500);
  // Restore persisted exclusions once the project record is in. The store
  // loads it asynchronously and replaces its settings when done, so read
  // them only after store.ready(); reading earlier saw the empty defaults
  // and seeded a list the load then dropped. A federation preset applied
  // meanwhile wins (session-local until "Save to federation").
  const adoptSettings = async () => {
    try { await store.ready(); } catch (e) { /* no record: defaults below */ }
    if (host.dataset.ltfPresetApplied) return;
    const s = store.getSettings();
    // excluded names follow the project, like the classes; a federation
    // preset wins over them too (E5)
    setExcludedNamesUi(s.excludedNames);
    setSelfUi(s.selfClash === true);
    excludedCls.clear();
    for (const n of s.excludedClasses || []) excludedCls.add(n);
    // fresh project (never saved an exclusion list): seed the defaults.
    // A user who deliberately cleared the list has exclDefaultsApplied set,
    // so the seed never overrides that choice.
    if (!s.exclDefaultsApplied) {
      for (const n of CLS_DEFAULT_EXCLUDED) excludedCls.add(n);
      store.setExcludedClasses([...excludedCls]);
    }
    dd.excl.refresh();
  };
  adoptSettings();
  window.addEventListener("coo-project-changed", () => setTimeout(adoptSettings, 100));

  // ---- federation clash preset (project mode, M2) ----
  // The .ltf carries the team's clash setup: apply it ONCE per panel life.
  // It wins over stored per-project exclusions: adoptSettings stands back
  // once it is applied. Panel edits stay session-local until "Save to federation".
  // .ltf models with the project-wide discipline (log first, .ltf copy second),
  // so the matrix, the preset and the save all group by the same discipline
  const resolvedLtfModels = (ctx) => (ctx?.ltf?.models || []).map((m) =>
    Object.assign({}, m, { tag: (typeof ctx.disciplineFor === "function" && ctx.disciplineFor(m.path)) || m.tag || "" }));
  // file names of the federation models present here (hidden / missing left out)
  const ltfLoadedNames = (ctx) => (ctx?.models || []).map((m) => String(m.path || "").split("/").pop()).filter(Boolean);
  const adoptLtfPreset = () => {
    const ctx = window.__cdeCtx;
    const clash = ctx?.ltf?.clash;
    if (!clash || host.dataset.ltfPresetApplied) return;
    host.dataset.ltfPresetApplied = "1";
    const preset = presetFromLtf(clash, resolvedLtfModels(ctx), ltfLoadedNames(ctx));
    const tolInput = $("[data-tol]");
    if (tolInput) tolInput.value = preset.toleranceMm;
    const skipCb = $("[data-skipcls]");
    if (skipCb) skipCb.checked = preset.skipClassPairs;
    excludedCls.clear();
    for (const n of preset.excludedClasses) excludedCls.add(n);
    dd.excl.refresh();
    setExcludedNamesUi(preset.excludedNames);
    setSelfUi(preset.selfClash); // before the ticks: off would drop diagonal pairs
    ticked.clear();
    for (const pk of preset.pairKeys) ticked.add(pk);
    for (const n of preset.notes) logLine("[federation] " + n, "text-amber-600");
    logLine("[federation] " + t("clsFedPreset", "clash preset applied from {name}: {d} discipline pair(s), {f} file pair(s), {mm} mm.",
      { name: ctx.ltf.name || t("clsTheFederation", "the federation"), d: preset.disciplinePairs, f: preset.pairKeys.length, mm: preset.toleranceMm }), "text-blue-600");
    renderMatrix();
    renderSummary();
    const saveBtn = $("[data-ltf-save]");
    if (saveBtn && ctx.kind === "federation" && !ctx.readOnly) saveBtn.classList.remove("hidden");
  };
  adoptLtfPreset();
  window.addEventListener("coo-models-changed", () => setTimeout(adoptLtfPreset, 300));

  /* Clash report write-back (project mode).
   * Called automatically at the end of every run and manually by the
   * Export button (download:true). The folder copy is the team artifact:
   * it must not depend on anyone remembering to click Export.
   * Failures are LOUD in the log - a silent reports folder was the bug
   * this replaces. */
  async function writeClashReport({ download = false } = {}) {
    const ctx = window.__cdeCtx;
    const X = window.XLSX;
    if (!ctx || ctx.kind !== "federation") return null;
    if (!X) {
      logLine("[federation] " + t("clsFedNoXlsx", "report not written: the Excel library (SheetJS) is not loaded."), "text-red-600");
      return null;
    }
    if (typeof ctx.writeFile !== "function" || typeof ctx.reportsFolder !== "function") {
      logLine("[federation] " + t("clsFedOldBundle", "report not written: the viewer bundle is older than the project bridge (rebuild needed)."), "text-red-600");
      return null;
    }
    const M = await import("./cls-excel.js");
    const cdeMeta = {
      federationId: ctx.ltf?.id || "",
      federationName: ctx.ltf?.name || "",
      fingerprints: (ctx.models || [])
        .filter((m) => m.fp && m.fp.fp)
        .map((m) => ({ path: m.path, tag: (typeof ctx.disciplineFor === "function" && ctx.disciplineFor(m.path)) || m.tag || "", fp: m.fp.fp })),
    };
    const wb = M.buildClashWorkbook(store, X, {
      projectName: window.__cooProject?.currentName || "", cde: cdeMeta, zoneOf: zoneTags.label,
    });
    M.appendContactsSheet(wb, X);
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
    // One file per federation per day: a run replaces the day's report
    // instead of littering the folder with one file per run.
    const fname = `${stamp}_${(ctx.ltf?.name || "federation").replace(/[\\/:*?"<>|]/g, "_")}_clash-report.xlsx`;
    const buf = X.write(wb, { bookType: "xlsx", type: "array", compression: true });
    const folder = ctx.reportsFolder();
    const rel = folder + "/" + fname;
    // view-only, or no upload right on the reports folder: download only
    let canWrite = !ctx.readOnly;
    if (canWrite && typeof ctx.canUpload === "function") {
      try { canWrite = await ctx.canUpload(folder); } catch { canWrite = true; }   // write decides
    }
    if (!canWrite) {
      if (download) {
        X.writeFile(wb, fname, { compression: true });
        logLine("[federation] " + t("clsFedDownloadOnly", "report downloaded only: no write access to {folder}.", { folder }), "text-amber-600");
      } else {
        logLine("[federation] " + t("clsFedNoWrite", "report not saved: no write access to {folder}.", { folder }), "text-amber-600");
      }
      return null;
    }
    try {
      await ctx.writeFile(rel, buf);
    } catch (err) {
      // the download must not depend on the folder (NAS locked, syncing)
      if (!download) throw err;
      X.writeFile(wb, fname, { compression: true });
      logLine("[federation] " + t("clsFedDownloadedNotSaved", "report downloaded, but not saved to {folder}: {msg}", { folder, msg: err?.message || err }), "text-red-600");
      return null;
    }
    ctx.appendEvents([{
      type: "report.save", target: rel,
      payload: {
        kind: "clash", federationId: cdeMeta.federationId,
        modelFingerprints: cdeMeta.fingerprints.map((f) => f.fp), file: fname,
      },
    }]).catch((err) => console.warn("[cls] report.save event failed", err));
    if (download) X.writeFile(wb, fname, { compression: true });
    logLine("[federation] " + t("clsFedWritten", "report written to {path}.", { path: rel }), "text-blue-600");
    return rel;
  }

  /* ---- shared results (M3.1) ----
   * Clash RESULTS are shared through the folder exactly like frags:
   * .liteaeco/cache/clash/<key>.json, keyed by federation + the model
   * fingerprints that produced them. A second coordinator opening the
   * same federation on the same model versions sees the last run at
   * once; a re-exported model changes the key and forces a fresh run. */
  const CLASH_CACHE_DIR = ".liteaeco/cache/clash";
  const SNAP_KEEP = 3;   // newest snapshots kept per federation
  const snapCtx = () => {
    const ctx = window.__cdeCtx;
    if (!ctx || ctx.kind !== "federation" || typeof ctx.readText !== "function") return null;
    const fps = (ctx.models || []).map((m) => m.fp?.fp).filter(Boolean);
    if (!fps.length) return null;
    const fedId = ctx.ltf?.id || "";
    return { ctx, fps, fedId, key: signatureKey(fedId, fps) };
  };
  let snapLoadedKey = null;
  // only pairs whose BOTH models belong to this federation travel through
  // its snapshot (older records may still hold another federation's pairs)
  const inFederation = (ctx, pairKey) => {
    const names = new Set(ltfLoadedNames(ctx));
    const { a, b } = splitPairKey(pairKey);
    return names.has(a) && names.has(b);
  };

  async function writeClashSnapshot() {
    const sc = snapCtx();
    if (!sc || sc.ctx.readOnly) return null;
    const src = store.snapshotSource();
    src.sets = src.sets.filter((x) => inFederation(sc.ctx, x.pairKey));
    if (!src.sets.length) return null;
    const snap = encodeSnapshot(src.sets, {
      federationId: sc.fedId, federationName: sc.ctx.ltf?.name || "",
      fingerprints: sc.fps, by: sc.ctx.author || "", clashSeq: src.clashSeq,
      lastRun: src.lastRun,
    });
    const rel = `${CLASH_CACHE_DIR}/${sc.key}.json`;
    await sc.ctx.writeFile(rel, JSON.stringify(snap));
    snapLoadedKey = sc.key;   // what is on disk now IS our state
    // retention: newest SNAP_KEEP per federation (older model versions)
    try {
      const prefix = sc.key.slice(0, sc.key.lastIndexOf("-") + 1);
      const mine = (await sc.ctx.listFiles(CLASH_CACHE_DIR))
        .filter((f) => f.name.startsWith(prefix) && f.name.endsWith(".json"))
        .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
      for (const f of mine.slice(SNAP_KEEP)) await sc.ctx.removeFile(f.path).catch(() => { });
    } catch { /* retention is best effort */ }
    return rel;
  }

  async function loadClashSnapshot() {
    const sc = snapCtx();
    if (!sc || snapLoadedKey === sc.key) return false;
    await store.ready();   // the project load clears sets: ingest after it
    const rel = `${CLASH_CACHE_DIR}/${sc.key}.json`;
    let text;
    try { text = await sc.ctx.readText(rel); }
    catch (err) {
      // locked or still syncing: say so and retry on the next trigger
      logLine("[federation] " + t("clsFedSnapUnreadable", "shared clash results could not be read (folder syncing?). Retrying later."), "text-amber-600");
      return false;
    }
    snapLoadedKey = sc.key;
    if (text == null) {
      logLine("[federation] " + t("clsFedNoSnap", "no shared clash results for these model versions yet. Run the detection to create them."), "text-slate-500");
      return false;
    }
    let decoded = null;
    try { decoded = decodeSnapshot(JSON.parse(text)); } catch { decoded = null; }
    if (!decoded) {
      logLine("[federation] " + t("clsFedSnapBad", "shared clash results are unreadable or from another format; run the detection again."), "text-amber-600");
      return false;
    }
    if (decoded.meta.federationId && sc.fedId && decoded.meta.federationId !== sc.fedId) return false;
    const mine = decoded.sets.filter((x) => inFederation(sc.ctx, x.pairKey));
    const adopted = store.ingestSets(mine, { clashSeq: decoded.meta.clashSeq, lastRun: decoded.meta.lastRun });
    if (!adopted) return false;   // local results are newer: keep them
    const when = decoded.meta.savedAt ? new Date(decoded.meta.savedAt).toLocaleString() : "";
    const msg = decoded.meta.by
      ? t("clsSnapShownBy", "Results displayed from last run ({when}) by {who}", { when, who: decoded.meta.by })
      : t("clsSnapShown", "Results displayed from last run ({when})", { when });
    cdeToast(msg, "info");
    logLine("[federation] " + msg + ": " + t("clsNPairs", "{n} pair(s).", { n: adopted }), "text-blue-600");
    renderMatrix();
    renderSummary();
    return true;
  }
  loadClashSnapshot().catch((err) => console.warn("[cls] snapshot load failed", err));
  // shared decisions (M3.2): publish status/comment edits, replay the team's
  initClsDecisions(store, { log: logLine });
  // clash zones (zones plan S2-S3): project-wide list (admins publish),
  // Zones card and viewer outlines (window.__clsZonesView)
  zoneShare = initClsZoneShare({ t, log: logLine });
  zonesPanel = initClsZonesPanel({ body: $("[data-zonesbody]"), sum: $("[data-zonessum]"), share: zoneShare, t, esc });
  // run card: which zones the next run is limited to
  function renderZoneScope() {
    const el = $("[data-zonescope]");
    if (!el) return;
    const sc = zonesPanel.scope();
    el.classList.toggle("hidden", sc.mode !== "zones");
    if (sc.mode !== "zones") return;
    const names = sc.zones.map((z) => z.name).join(", ");
    el.textContent = t("clsZoneScope", "Run scope") + ": " + (names || t("clsZoneNeedOne", "Tick at least one zone."));
    el.title = el.textContent;
  }
  renderZoneScope();
  window.addEventListener("cls-zone-scope-changed", () => { renderZoneScope(); renderLastRun(); });
  // results by zone (S5): tags follow the zones as they are now. A deleted
  // zone leaves the zone filter; list and dock redraw.
  zoneTags.setZones(zoneShare.list());
  // With a zone filter on, the filtered set may change: both lists (and an
  // active overview) follow through the filter sync. Without one only the
  // zone names change: the list redraws and the dock redraws its rows.
  const retagZones = () => {
    dd.zone?.refresh?.();
    renderList();
    if (navFilter.zones.size) emitFilterSync();
    else window.dispatchEvent(new CustomEvent("cls-zone-tags-changed"));
  };
  window.addEventListener("cls-zones-changed", (e) => {
    zoneTags.setZones(Array.isArray(e.detail?.zones) ? e.detail.zones : zoneShare.list());
    for (const v of [...navFilter.zones]) if (v !== NO_ZONE && !zoneTags.get(v)) navFilter.zones.delete(v);
    if (!zoneTags.zones().length) navFilter.zones.clear();
    retagZones();
  });
  const moved = () => { zoneTags.invalidate(); retagZones(); };
  window.addEventListener("coo-models-changed", moved);
  window.addEventListener("coo-pose-changed", moved);
  window.addEventListener("coo-models-changed", () => setTimeout(() => loadClashSnapshot().catch(() => { }), 400));
  // a project change CLEARS the store: forget what was loaded, reload after
  window.addEventListener("coo-project-changed", () => {
    snapLoadedKey = null;
    setTimeout(() => loadClashSnapshot().catch(() => { }), 400);
  });

  async function saveClashToFederation() {
    const ctx = window.__cdeCtx;
    const cdeApi = window.liteAECO?.cde;
    if (!ctx || ctx.kind !== "federation" || !cdeApi?.ltf) return;
    if (ctx.readOnly) {
      logLine("[federation] " + t("clsFedSetupRO", "clash setup not saved: view-only access."), "text-amber-600");
      return;
    }
    const tolMm = parseFloat($("[data-tol]")?.value);
    const res = clashBlockFromUi({
      toleranceMm: tolMm,
      pairKeys: [...ticked],
      excludedClasses: [...excludedCls],
      excludedNames: [...excludedNames],
      skipClassPairs: !!$("[data-skipcls]")?.checked,
      selfClash: selfOn,
    }, resolvedLtfModels(ctx), ltfLoadedNames(ctx), ctx.ltf.clash);
    const { clash } = res;
    try {
      // ctx.ltf changes only after the write succeeded
      // the .ltf tag is a copy of the project-wide discipline: refresh it
      const next = Object.assign({}, ctx.ltf, { clash, models: resolvedLtfModels(ctx) });
      await cdeApi.ltf.write(ctx.handle, ctx.openRel, next, ctx.author);
      ctx.ltf = next;
      ctx.appendEvents([{
        type: "federation.save", target: ctx.openRel,
        payload: { id: ctx.ltf.id, name: ctx.ltf.name, models: ctx.ltf.models, clash },
      }]).catch((e) => console.warn("[cls] federation.save event failed", e));
      logLine("[federation] " + t("clsFedSetupSaved", "clash setup saved to {name}: {n} discipline pair(s), {mm} mm", { name: ctx.ltf.name || ctx.openRel, n: clash.pairs.length, mm: clash.tolerance }) +
        (res.kept ? t("clsFedSetupKept", ", {n} kept for models not loaded here", { n: res.kept }) : "") + ".",
        "text-blue-600");
      for (const p of res.partial) {
        logLine("[federation] " + t("clsFedPartial", "{a} x {b} not stored: {k} of {n} file pairs ticked. Tick all of them to store the discipline pair.", { a: p.a, b: p.b, k: p.ticked, n: p.total }), "text-amber-600");
      }
      if (res.sameDiscipline.length) {
        logLine("[federation] " + t("clsFedSameDisc", "same-discipline pairs run but are not stored: {list}.", { list: res.sameDiscipline.join(", ") }), "text-amber-600");
      }
      if (res.noDiscipline.length) {
        logLine("[federation] " + t("clsFedNoDisc", "pairs with a model without discipline not stored: {list}.", { list: res.noDiscipline.join(", ") }), "text-amber-600");
      }
    } catch (err) {
      console.error("[cls] federation save failed", err);
      logLine("[federation] " + t("clsFedSaveFailed", "save failed: {msg}", { msg: err?.message || err }), "text-red-600");
    }
  }

  // the left-docked clash review panel owns its own navigation + filters
  initClsFocus();

  window.addEventListener("cls-changed", render);
  window.addEventListener("coo-models-changed", renderMatrix);
  // model moved / far-away models changed: the "apart" marks follow
  window.addEventListener("coo-far-models", renderMatrix);
  // the project handoff may finish after the panel opened: gate again
  const regate = () => { applySeeOnly(); renderList(); };
  window.addEventListener("coo-models-changed", regate);
  window.addEventListener("coo-project-changed", regate);
  // dock changed the shared filters: mirror them here
  window.addEventListener("cls-filter-sync", (e) => {
    if (e.detail?.source === "section") return;
    if (e.detail?.view) setListGroup(navFilter.group);
    dd.status?.refresh?.(); dd.clsa?.refresh?.(); dd.clsb?.refresh?.(); dd.prio?.refresh?.(); dd.lvl?.refresh?.(); dd.zone?.refresh?.(); dd.rel?.refresh?.(); dd.type?.refresh?.();
    renderModelFilter();
    listLimit = 50;
    renderList();
  });

  // language switch: static markup follows data-i18n (common.js); lists,
  // labels and dropdowns are re-rendered here. Run log lines keep the
  // language they were written in.
  document.addEventListener("languageLoaded", () => {
    try {
      host.querySelectorAll("[data-cls-title]").forEach((b) => {
        const k = b.getAttribute("data-i18n-title");
        if (k) b.dataset.clsTitle = t(k, b.dataset.clsTitle);
      });
      render();
      renderSummary();
      refreshSelectionUi();
      Object.values(dd).forEach((x) => x?.refresh?.());
    } catch (err) { console.warn("[cls] i18n redraw failed", err); }
  });

  render();
  host.__clsPanelRender = render;
  // P10 A6: mode switch; the Structure check loads on first use, and a
  // failure there never touches the clash area
  try { initClsMode(host); } catch (err) { console.warn("[cls] mode switch failed", err); }
  return { render };
}

// ============================================================
// C4 — 3D focus: ghost both models, tint A amber / B blue,
// zoom to the overlap, prev/next stepping, Accept from the viewer
// ------------------------------------------------------------
// Built through the viewer bridge: the highlight API needs a THREE.Color
// instance, so hex literals defined here would render OPAQUE.
// Highlight-based ghost: every element of every visible model is
// highlighted with a shared ghost material, the two clash elements get
// solid tints on top. Slower than material mutation on huge scenes, but
// robust against lazily streamed tiles (new tiles inherit the highlight
// state through the paint pipeline instead of missing a material pass).
// ---- view mode for clash review (C4b) ----
// "isolate": hide everything, show the two elements solid + a context
//            bubble (elements whose boxes touch the clash box grown by
//            clsContextRadius meters), all opaque. Cheap to render: no
//            transparency, no material pass over the federation.
// "ghost":   the historic look, every element of every model translucent.
//            Kept as an explicit toggle. Drawn without blending since
//            2026-12-10 (src/ghost-dither.js); painting every element of a
//            big federation still takes a moment.
const CLS_VIEW_KEY = "cls.viewMode", CLS_CTX_KEY = "cls.contextRadius";
let clsViewMode = (typeof localStorage !== "undefined" && localStorage.getItem(CLS_VIEW_KEY)) || "ghostctx";
let clsContextRadius = Number((typeof localStorage !== "undefined" && localStorage.getItem(CLS_CTX_KEY)) || 3);
export function getClsViewMode() { return clsViewMode; }
// "ghostctx": isolate's bubble, but the bubble is translucent (only the two
// clash elements solid). Transparency cost is bounded by the bubble.
export function setClsViewMode(mode) {
  clsViewMode = mode === "ghost" || mode === "ghostctx" ? mode : "isolate";
  try { localStorage.setItem(CLS_VIEW_KEY, clsViewMode); } catch (e) { /* private mode */ }
}
export function setClsContextRadius(m) {
  const v = Number(m);
  clsContextRadius = isFinite(v) && v >= 0 ? v : 3;
  try { localStorage.setItem(CLS_CTX_KEY, String(clsContextRadius)); } catch (e) { /* private mode */ }
}
// element boxes per model entry id, filled by the panel's collection step
// (the same items the engine boxes come from); lets the context bubble be
// a pure box filter, no geometry fetch.
// Bounded: a matrix run registers every model it collects, and an
// unbounded map kept the boxes of the whole federation for the session
// (the panel's collection cache keeps only 3). Least recently used goes
// first; an evicted model reloads from the persisted cache on next focus.
const ELEM_BOX_MODELS_MAX = 8;
const _elemBoxesByModel = new Map(); // modelEntryId -> items[{localId, box}], insertion order = LRU order
export function registerClashElementBoxes(modelEntryId, items) {
  if (!modelEntryId || !Array.isArray(items)) return;
  _elemBoxesByModel.delete(modelEntryId);
  _elemBoxesByModel.set(modelEntryId, items);
  while (_elemBoxesByModel.size > ELEM_BOX_MODELS_MAX)
    _elemBoxesByModel.delete(_elemBoxesByModel.keys().next().value);
}
// installed by the panel: async (modelEntry) -> items. Lets a focused clash
// warm the bubble for a model that was never collected in this session
// (persisted cache lookup first, lazy collect otherwise)
let _elemBoxProvider = null;
export function setClashElementBoxProvider(fn) { _elemBoxProvider = typeof fn === "function" ? fn : null; }
const _warming = new Map(); // modelEntryId -> Promise<items|null>
// -> the model's element boxes (marked most recently used), or null when
// unavailable. The caller keeps the returned array for its paint, so a
// later eviction cannot empty a bubble that is being drawn.
async function ensureElementBoxes(modelEntry) {
  const id = modelEntry?.id;
  if (!id) return null;
  const hit = _elemBoxesByModel.get(id);
  if (hit) { registerClashElementBoxes(id, hit); return hit; }
  if (!_elemBoxProvider) return null;
  if (!_warming.has(id)) {
    _warming.set(id, _elemBoxProvider(modelEntry).then((items) => {
      if (!Array.isArray(items)) return null;
      registerClashElementBoxes(id, items);
      return items;
    }).catch(() => null /* bubble simply stays empty for this model */).finally(() => _warming.delete(id)));
  }
  return _warming.get(id);
}
// ---- repositioned models (engine v12): every data-level box/center the
// engine emits lives in the RUN's A-side data space (set.sideA). These
// helpers move them into another model's data space or into the scene.
function worldMatrixOf(rec) {
  // model.object FIRST: its matrixWorld composes root (georef) AND the
  // repositioning pose. Preferring root here made pairTransform blind to
  // poses and moved pairs clashed at their ORIGINAL positions (0 results).
  const o = rec?.model?.object || rec?.root;
  if (!o?.matrixWorld) return null;
  try { o.updateMatrixWorld?.(true); } catch (e) { /* detached */ }
  return [...o.matrixWorld.elements];
}
function pairTransformOf(recA, recB) {
  return pairTransform(worldMatrixOf(recA), worldMatrixOf(recB));
}
// box given in fromRec's data space -> toRec's data space
function boxInto(box, fromRec, toRec) {
  if (!box?.min) return box;
  const T = pairTransform(worldMatrixOf(toRec), worldMatrixOf(fromRec));
  return T ? transformBox(box, T) : box;
}
// point given in rec's data space -> scene (world) coordinates
function pointToWorld(rec, x, y, z) {
  const M = worldMatrixOf(rec);
  return M ? applyMat4Point(M, x, y, z) : [x, y, z];
}
function sideARec(set) {
  const models = window.__cooModels?.list?.() || [];
  const ent = models.find((m) => m.fileName === set?.sideA);
  return ent ? window.__cooModels.raw(ent.id) : null;
}

// localIds of the elements (items from ensureElementBoxes) within radius
// of box, minus exclude; null when the boxes are unknown
function contextIdsFor(items, box, radius, exclude) {
  if (!items || !box?.min) return null; // unknown: caller decides
  const x0 = box.min.x - radius, y0 = box.min.y - radius, z0 = box.min.z - radius;
  const x1 = box.max.x + radius, y1 = box.max.y + radius, z1 = box.max.z + radius;
  const out = [];
  for (const it of items) {
    const b = it.box;
    if (!b) continue;
    if (b.min.x > x1 || b.max.x < x0 || b.min.y > y1 || b.max.y < y0 || b.min.z > z1 || b.max.z < z0) continue;
    if (exclude?.has(it.localId)) continue;
    out.push(it.localId);
  }
  return out;
}

// Clash box (data space of recSideA) -> scene box, grown by pad metres.
// Null without a box. Missing side-A record: the box is used as is.
function clashSceneBox(box, recSideA, pad) {
  if (!box?.min) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z]) {
        const p = recSideA ? pointToWorld(recSideA, x, y, z) : [x, y, z];
        for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
      }
  return {
    min: { x: min[0] - pad, y: min[1] - pad, z: min[2] - pad },
    max: { x: max[0] + pad, y: max[1] + pad, z: max[2] + pad },
  };
}
// Models whose scene box touches the grown clash box, plus the clashing
// pair (always kept). Only these need element boxes and per-element
// visibility; the rest are hidden whole. Without a clash box only the pair.
// Unknown model box (empty or not loaded): kept, the old exact path decides.
function modelsNearClash(models, sceneBox, keepIds) {
  const near = new Set(keepIds);
  if (!sceneBox) return near;
  for (const m of models) {
    if (m.visible === false || near.has(m.id)) continue;
    const b = window.__cooPose?.bbox?.(m.id);
    if (!b?.min) { near.add(m.id); continue; }
    if (b.min.x > sceneBox.max.x || b.max.x < sceneBox.min.x ||
        b.min.y > sceneBox.max.y || b.max.y < sceneBox.min.y ||
        b.min.z > sceneBox.max.z || b.max.z < sceneBox.min.z) continue;
    near.add(m.id);
  }
  return near;
}

// Fallback matches main.js ghostMaterial(): the viewer recognises these flags
// and draws the ghost without blending (src/ghost-dither.js).
const clsGhost = () =>
  window.__cooModels?.ghostMaterial?.() || {
    color: "#94a3b8", opacity: 0.05, transparent: true, renderedFaces: 1, depthTest: true, depthWrite: false,
  };
const clsSolid = (hex) =>
  window.__cooModels?.material?.({
    color: hex, opacity: 1, transparent: false,
    renderedFaces: 1, depthTest: true, depthWrite: true,
  }) || { color: hex, opacity: 1, transparent: false, renderedFaces: 1 };
const CLS_COLOR_A = "#14b8a6"; // model A: teal (blue is the selection colour)
const CLS_COLOR_B = "#f59e0b"; // model B: amber
const CLS_COLOR_CTX = "#d4d4d8"; // isolate context: neutral zinc, opaque
const clsNeutral = () => clsSolid(CLS_COLOR_CTX);

// every localId of a model (ghost target), cached per registry entry
const _allIdsCache = new Map(); // modelId -> localIds[]
async function allIdsOf(rec, modelEntryId) {
  if (_allIdsCache.has(modelEntryId)) return _allIdsCache.get(modelEntryId);
  const cats = await rec.model.getItemsOfCategories([/^IFC/i]);
  const ids = Object.values(cats || {}).flat();
  _allIdsCache.set(modelEntryId, ids);
  return ids;
}

// focused clash for issue linking (BCF): the dock keeps it current
let _clsFocused = null; // { pairKey, clashKey, engine }
window.__clsFocused = () => _clsFocused;
// NOTE: cls-store.js already publishes window.__clsStore as the store OBJECT;
// keep a separate getter name for consumers that want a function
window.__clsStoreGet = () => initClsStore();

// One paint at a time. The state below is only known when a paint ends, so a
// paint started meanwhile could not clear it. A job asks current() after its
// slow reads: only the latest request paints and moves the camera. An idle
// queue starts the job synchronously (the issue camera moves on the click).
let _paintSeq = 0;
let _paintTail = null;
function queuePaint(job) {
  const seq = ++_paintSeq;
  const run = () => job(() => seq === _paintSeq);
  const done = _paintTail ? _paintTail.then(run) : run();
  const tail = done.catch(() => { /* the caller gets the error */ }).then(() => {
    if (_paintTail === tail) _paintTail = null;
  });
  _paintTail = tail;
  return done;
}

// One painter at a time (classifier plan S7). Clash paint takes the shared
// paint owner BEFORE its job is queued: the previous painter (classifier,
// Filter, Ext, compare) is switched off first, and a queued clash job never
// waits on another tool's lock. Already the owner: the job starts at once.
// The release (another tool paints) closes the review dock and clears paint.
let _clsReleaseUi = null; // set by the dock wiring
function releaseClashPaint() {
  return _clsReleaseUi ? _clsReleaseUi() : clearClashPaint();
}
function queueOwnedPaint(job) {
  const owner = window.__paintOwner;
  if (!owner || owner.current() === "clash") return queuePaint(job);
  return owner.claim("clash", releaseClashPaint, { repaint: clsRepaintAll }).then(() => queuePaint(job));
}

// active clash inspection state: which ids carry which paint, per model
let _clsPaintState = null; // { mode, solid: Map(model -> {ids:Set, color}), all: Map(model -> Set), vis: Set(model), sceneHidden?: Set(model entry id) }
// selection gate on the shared pick guard (P9 C3): while a clash paint is
// shown, ONLY the clashed elements are selectable and main.js picks through
// all hits. Queued when this module loads before main.js created the bridge.
const clashPickGuard = {
  active: () => !!_clsPaintState,
  allow: (model, localId) => {
    const solid = _clsPaintState?.solid.get(model);
    return !!solid && solid.ids.has(Number(localId));
  },
};
if (window.__pickGuard) window.__pickGuard.set("clash", clashPickGuard);
else (window.__pendingPickGuards = window.__pendingPickGuards || []).push(["clash", clashPickGuard]);

// re-apply the ENTIRE clash paint (ghosts on every model, solids on top).
// Used after active-model switches: the switch re-streams fragments tiles
// with their original materials, which would dissolve the inspection view.
// main.js reaches it through the paint owner (claim repaint, P9 C4).
async function clsRepaintAll() {
  if (!_clsPaintState) return;
  try {
    if (_clsPaintState.mode === "overview") {
      const ctxMat = () => (clsOverviewStyle === "ghost" ? clsGhost() : clsNeutral());
      for (const [model, all] of _clsPaintState.all) {
        if (!all.size) continue;
        await model.highlight?.([...all], ctxMat());
      }
      for (const [model, solid] of _clsPaintState.solid) {
        if (solid.teal?.size) await model.highlight?.([...solid.teal], clsSolid(CLS_COLOR_A));
        if (solid.amber?.size) await model.highlight?.([...solid.amber], clsSolid(CLS_COLOR_B));
      }
      window.__cooModels?.refresh?.();
      return;
    }
    if (_clsPaintState.mode !== "ghost") {
      // visibility survives tile streaming per item, but a model switch may
      // re-stream with defaults: hide again, then show the kept ids
      for (const [model, keep] of _clsPaintState.all) {
        try {
          await model.setVisible?.(undefined, false);
          if (keep.size) await model.setVisible?.([...keep], true);
          if (keep.size) {
            const solid = _clsPaintState.solid.get(model);
            const ctx = [...keep].filter((id) => !solid?.ids.has(id));
            if (ctx.length) {
              const mat = _clsPaintState.mode === "ghostctx" ? clsGhost() : clsNeutral();
              await model.highlight?.(ctx, mat);
            }
          }
        } catch (e) { /* engine variant */ }
      }
    } else {
      for (const [model, all] of _clsPaintState.all) {
        if (!all.size) continue;
        await model.highlight?.([...all], clsGhost());
      }
    }
    for (const [model, solid] of _clsPaintState.solid) {
      if (!solid.ids.size) continue;
      await model.highlight?.([...solid.ids], clsSolid(solid.color));
    }
    window.__cooModels?.refresh?.();
  } catch (e) { /* engine variant */ }
}

// re-apply clash paint on ids the selection machinery just reset
window.__clsRepaintIds = async (model, ids) => {
  if (!_clsPaintState || !model || !ids?.length) return;
  const solid = _clsPaintState.solid.get(model);
  const all = _clsPaintState.all.get(model);
  if (!all) return; // model not part of the focused clash
  const solidIds = [], ghostIds = [];
  for (const id of ids) {
    const n = Number(id);
    if (solid?.ids.has(n)) solidIds.push(n);
    else if (all.has(n)) ghostIds.push(n);
  }
  try {
    if (ghostIds.length) {
      const useNeutral =
        _clsPaintState.mode === "isolate" ||
        (_clsPaintState.mode === "overview" && clsOverviewStyle !== "ghost");
      await model.highlight?.(ghostIds, useNeutral ? clsNeutral() : clsGhost());
    }
    if (solidIds.length) {
      if (_clsPaintState.mode === "overview") {
        const teal = solidIds.filter((id) => solid.teal?.has(id));
        const amber = solidIds.filter((id) => solid.amber?.has(id));
        if (teal.length) await model.highlight?.(teal, clsSolid(CLS_COLOR_A));
        if (amber.length) await model.highlight?.(amber, clsSolid(CLS_COLOR_B));
      } else {
        await model.highlight?.(solidIds, clsSolid(solid.color));
      }
    }
  } catch (e) { /* engine variant */ }
};

// full exit from clash inspection: reset the highlight on every id that
// was painted (ghosts and solids alike), each model restores itself
export function clearClashPaint() {
  return queuePaint(async () => {
    await clearPaintNow();
    window.__paintOwner?.release?.("clash");
  }); // a clear always runs
}
async function clearPaintNow() {
  const st = _clsPaintState;
  _clsPaintState = null; // gate off first, repaint hooks turn inert
  _clsFocused = null;
  emitZoneFocus([]);
  if (!st) return;
  if (st.mode === "overview") _ovClickIndex = null;
  if (st.mode !== "ghost" && st.mode !== "overview") {
    // isolate and ghostctx both highlight the whole kept set (bubble
    // neutral/ghost + solids). Everything else only had visibility toggled.
    const source = st.all;
    for (const [model, entry] of source) {
      try {
        const ids = [...(entry.ids || entry)];
        if (!ids.length) continue;
        if (typeof model.resetHighlight === "function") await model.resetHighlight(ids);
        await model.resetColor?.(ids);
      } catch (e) { /* disposed model */ }
    }
    for (const model of st.vis || []) {
      try { await model.resetVisible?.(); } catch (e) { /* disposed model */ }
    }
    // models hidden whole (far from the clash): show again
    for (const id of st.sceneHidden || []) {
      try { window.__cooModels?.setSceneHidden?.(id, false); } catch (e) { /* unloaded model */ }
    }
  } else {
    // ghost + overview: everything was highlight-only, visibility untouched
    for (const [model, all] of st.all) {
      try {
        const ids = [...all];
        if (!ids.length) continue;
        if (typeof model.resetHighlight === "function") await model.resetHighlight(ids);
        await model.resetColor?.(ids);
      } catch (e) { /* disposed model */ }
    }
  }
  window.__cooModels?.refresh?.();
}

// ------------------------------------------------------------
// Overview mode: paint EVERY clash of the current dock filter at once —
// side-A elements teal, side-B amber, everything else a cheap context
// (opaque neutral #d4d4d8 by default, classic ghost as the alternative).
// The federation stays visible and navigable; clicking a coloured element
// jumps the dock to its clash. Guarded above OV_CONFIRM_AT clashes.
// ------------------------------------------------------------
const OV_CONFIRM_AT = 2000;
const OV_STYLE_KEY = "cls.overviewStyle";
let clsOverviewStyle = (typeof localStorage !== "undefined" && localStorage.getItem(OV_STYLE_KEY)) === "ghost" ? "ghost" : "neutral";
export function setClsOverviewStyle(style) {
  clsOverviewStyle = style === "ghost" ? "ghost" : "neutral";
  try { localStorage.setItem(OV_STYLE_KEY, clsOverviewStyle); } catch (e) { /* private mode */ }
}
export function getClsOverviewStyle() { return clsOverviewStyle; }

// (model, localId) -> row, so a 3D click resolves back to its clash
let _ovClickIndex = null; // Map(model -> Map(localId -> {pairKey, clashKey}))
window.__clsOverviewClashAt = (model, localId) => {
  const m = _ovClickIndex?.get(model);
  return m ? m.get(Number(localId)) || null : null;
};
window.__clsOverviewActive = () => _clsPaintState?.mode === "overview";

// batch GUID resolution: ONE getLocalIdsByGuids call per model
async function resolveManyLocalIds(model, sides) {
  // Duplicate GUIDs are common in the wild (copied precast panels export
  // the same guid): a guid-FIRST lookup then paints the first twin, far
  // from the clash the engine found by localId. Order of trust:
  //   1. the stored localId, when it still carries the clash's guid
  //      (same export, exact element)
  //   2. guid lookup (re-exported model: localIds changed)
  //   3. bare localId (no guid recorded)
  const out = new Array(sides.length).fill(null);
  const withLocal = [];
  sides.forEach((side, i) => {
    if (side.localId != null && side.guid) withLocal.push(i);
  });
  if (withLocal.length && typeof model.getGuidsByLocalIds === "function") {
    try {
      const gs = await model.getGuidsByLocalIds(withLocal.map((i) => Number(sides[i].localId)));
      withLocal.forEach((sideI, k) => {
        if (gs?.[k] && String(gs[k]) === String(sides[sideI].guid))
          out[sideI] = Number(sides[sideI].localId); // exact element confirmed
      });
    } catch (e) { /* guid path below */ }
  }
  const guidIdx = [];
  const guids = [];
  sides.forEach((side, i) => {
    if (out[i] == null && side.guid) { guidIdx.push(i); guids.push(side.guid); }
  });
  if (guids.length && typeof model.getLocalIdsByGuids === "function") {
    try {
      const res = await model.getLocalIdsByGuids(guids);
      guidIdx.forEach((sideI, gi) => {
        const id = res?.[gi];
        if (id !== null && id !== undefined) out[sideI] = Number(id);
      });
    } catch (e) { /* localId fallback below */ }
  }
  sides.forEach((side, i) => {
    if (out[i] == null && side.localId != null) out[i] = Number(side.localId);
  });
  return out;
}

// rows: [{set, c}] straight from the dock filter
export function showClashOverview(rows) {
  return queueOwnedPaint((current) => paintOverviewNow(rows, current));
}
async function paintOverviewNow(rows, current) {
  if (!current()) return null;
  const models = window.__cooModels?.list?.() || [];
  const byFile = new Map(models.map((m) => [m.fileName, m]));
  // group sides per loaded model; A takes precedence over B on collisions
  const perModel = new Map(); // entry -> {rec, sides:[{side,row,which}]}
  let skipped = 0;
  for (const row of rows) {
    const { a: fileA, b: fileB } = splitPairKey(row.set.pairKey);
    const entA = byFile.get(fileA), entB = byFile.get(fileB);
    const recA = entA && window.__cooModels.raw(entA.id);
    const recB = entB && window.__cooModels.raw(entB.id);
    if (!recA?.model || !recB?.model) { skipped++; continue; }
    for (const [ent, rec, side, which] of [[entA, recA, row.c.a, "A"], [entB, recB, row.c.b, "B"]]) {
      if (!perModel.has(ent)) perModel.set(ent, { rec, sides: [] });
      perModel.get(ent).sides.push({ side, row, which });
    }
  }
  await clearPaintNow();
  if (!current()) return null;
  const H = async (model, ids, mat) => {
    if (!ids.length || typeof model.highlight !== "function") return;
    try { await model.highlight(ids, mat); } catch (e) { /* engine variant */ }
  };
  const solidMap = new Map();
  const allMap = new Map();
  _ovClickIndex = new Map();
  // context first: every visible model, opaque neutral or classic ghost
  const ctxMat = () => (clsOverviewStyle === "ghost" ? clsGhost() : clsNeutral());
  for (const m of models) {
    if (m.visible === false) continue;
    const rec = window.__cooModels.raw(m.id);
    if (!rec?.model) continue;
    const all = await allIdsOf(rec, m.id);
    if (all.length) await H(rec.model, all, ctxMat());
    allMap.set(rec.model, new Set(all.map(Number)));
  }
  // solids on top: one batch resolve + at most two highlight calls per model
  for (const [, { rec, sides }] of perModel) {
    const ids = await resolveManyLocalIds(rec.model, sides.map((s) => s.side));
    const teal = new Set(), amber = new Set();
    const click = _ovClickIndex.get(rec.model) || new Map();
    sides.forEach(({ row, which }, i) => {
      const id = ids[i];
      if (id == null) return;
      if (which === "A") { teal.add(id); amber.delete(id); }
      else if (!teal.has(id)) amber.add(id);
      if (!click.has(id)) click.set(id, { pairKey: row.set.pairKey, clashKey: row.c.key });
    });
    _ovClickIndex.set(rec.model, click);
    if (teal.size) await H(rec.model, [...teal], clsSolid(CLS_COLOR_A));
    if (amber.size) await H(rec.model, [...amber], clsSolid(CLS_COLOR_B));
    solidMap.set(rec.model, { ids: new Set([...teal, ...amber]), color: null, teal, amber });
  }
  _clsFocused = null;
  emitZoneFocus([]);
  _clsPaintState = { mode: "overview", solid: solidMap, all: allMap, vis: new Set() };
  // frame the union of the painted clash boxes, then leave the camera alone
  let u = null;
  for (const row of rows) {
    const b = row.c.box;
    if (!b?.min) continue;
    if (!u) u = { min: { ...b.min }, max: { ...b.max } };
    else {
      u.min.x = Math.min(u.min.x, b.min.x); u.min.y = Math.min(u.min.y, b.min.y); u.min.z = Math.min(u.min.z, b.min.z);
      u.max.x = Math.max(u.max.x, b.max.x); u.max.y = Math.max(u.max.y, b.max.y); u.max.z = Math.max(u.max.z, b.max.z);
    }
  }
  if (u && current()) window.__cooModels?.fitToBox?.(u, 4);
  window.__cooModels?.refresh?.();
  return { painted: rows.length - skipped, skipped };
}

async function resolveLocalIds(model, side) {
  // same trust order as resolveManyLocalIds (duplicate-guid safe):
  // confirmed localId > guid lookup > bare localId
  const [id] = await resolveManyLocalIds(model, [side]);
  return id != null ? [id] : [];
}

// fromIssue: the issue's saved camera stays, nothing is framed
function focusClash(pairKey, clashKey, opts) {
  return queueOwnedPaint((current) => paintClashNow(pairKey, clashKey, current, opts));
}
async function paintClashNow(pairKey, clashKey, current, { fromIssue = false } = {}) {
  if (!current()) return false;
  const store = initClsStore();
  const set = store.getSet(pairKey);
  const clash = set?.clashes.get(clashKey);
  if (!clash) return false;
  const { a: fileA, b: fileB } = splitPairKey(pairKey);
  const models = window.__cooModels?.list?.() || [];
  const entA = models.find((m) => m.fileName === fileA);
  const entB = models.find((m) => m.fileName === fileB);
  const recA = entA && window.__cooModels.raw(entA.id);
  const recB = entB && window.__cooModels.raw(entB.id);
  if (!recA?.model || !recB?.model) {
    alert(t("clsBothLoaded", "Both models of this pair must be loaded in the viewer."));
    return false;
  }

  // full reset first: every clash paints the whole scene fresh, which is
  // slower per step but immune to lazily streamed tiles and material churn
  await clearPaintNow();
  const H = async (model, ids, mat) => {
    if (!ids.length || typeof model.highlight !== "function") return;
    try { await model.highlight(ids, mat); } catch (e) { /* engine variant */ }
  };
  const [idsA, idsB] = await Promise.all([
    resolveLocalIds(recA.model, clash.a),
    resolveLocalIds(recB.model, clash.b),
  ]);
  if (!current()) return false;

  const allMap = new Map();
  const vis = new Set();
  const sceneHidden = new Set(); // model entry ids hidden whole (restored on clear)
  if (clsViewMode !== "ghost") {
    const cbox = clash.box?.min ? clash.box : null;
    const recSideA = sideARec(set); // clash.box lives in this model's data space
    // Only models whose box reaches the context bubble take part. The rest
    // are hidden whole: no element boxes to load (the first-click cost on
    // big federations) and no per-element visibility calls.
    const canHideWhole = typeof window.__cooModels?.setSceneHidden === "function";
    const near = canHideWhole
      ? modelsNearClash(models, clashSceneBox(cbox, recSideA, clsContextRadius), [entA.id, entB.id])
      : null; // old bridge: every visible model takes the exact path
    const takesPart = (m) => m.visible !== false && (!near || near.has(m.id));
    // bubble source: element boxes of the taking-part models only
    // (persisted cache or a one-off boxes-only collect on first use)
    // (held here for the whole paint: the shared box map is bounded)
    const bubbleBoxes = new Map(); // model entry id -> items | null
    await Promise.all(models.filter(takesPart).map(async (m) => bubbleBoxes.set(m.id, await ensureElementBoxes(m))));
    if (!current()) return false; // last exit: from here the paint completes
    // isolate / ghostctx: hide every taking-part model, show the two
    // elements plus the context bubble (box filter over the collected
    // element boxes). In ghostctx the bubble is additionally painted
    // translucent.
    for (const m of models) {
      if (m.visible === false) continue;
      if (!takesPart(m)) {
        if (window.__cooModels.setSceneHidden(m.id, true)) sceneHidden.add(m.id);
        continue;
      }
      const rec = window.__cooModels.raw(m.id);
      if (!rec?.model || typeof rec.model.setVisible !== "function") continue;
      const own = rec.model === recA.model ? new Set(idsA.map(Number))
        : rec.model === recB.model ? new Set(idsB.map(Number)) : new Set();
      const mbox = cbox && recSideA ? boxInto(cbox, recSideA, rec) : cbox;
      const ctx = mbox ? contextIdsFor(bubbleBoxes.get(m.id), mbox, clsContextRadius, own) : null;
      const keep = new Set(own);
      if (ctx) for (const id of ctx) keep.add(Number(id));
      try {
        await rec.model.setVisible(undefined, false);
        if (keep.size) await rec.model.setVisible([...keep], true);
        if (clsViewMode === "ghostctx" && ctx?.length) await H(rec.model, ctx.map(Number), clsGhost());
        // isolate: bubble painted opaque neutral so teal/amber are the only
        // colours in view — no transparency, early-z stays intact
        if (clsViewMode === "isolate" && ctx?.length) await H(rec.model, ctx.map(Number), clsNeutral());
      } catch (e) { /* engine variant */ }
      vis.add(rec.model);
      allMap.set(rec.model, keep);
    }
  } else {
    // ghost: EVERY visible model ghosts via highlight (bystanders too)
    for (const m of models) {
      if (m.visible === false) continue;
      const rec = window.__cooModels.raw(m.id);
      if (!rec?.model) continue;
      const all = await allIdsOf(rec, m.id);
      if (all.length) await H(rec.model, all, clsGhost());
      allMap.set(rec.model, new Set(all.map(Number)));
    }
  }

  // the two clashed elements: solid teal / amber on top. One FRESH material
  // object per model (the engine registers materials by identity).
  await H(recA.model, idsA, clsSolid(CLS_COLOR_A));
  await H(recB.model, idsB, clsSolid(CLS_COLOR_B));
  _clsFocused = { pairKey, clashKey, engine: set.engine || null };
  emitZoneFocus(zoneTags.of(clash, set));
  _clsPaintState = {
    mode: clsViewMode,
    fromIssue,
    solid: new Map([
      [recA.model, { ids: new Set(idsA.map(Number)), color: CLS_COLOR_A }],
      [recB.model, { ids: new Set(idsB.map(Number)), color: CLS_COLOR_B }],
    ]),
    all: allMap,
    vis,
    sceneHidden,
  };

  // Frame the SMALLER of the two elements: the overlap box alone is often a
  // sliver, and framing both loses the detail on large-vs-small pairs (a
  // pipe through a slab). bridge.focus handles the scene-space transform.
  if (!fromIssue && current())
    await fitSmallestElement(recA, entA.id, idsA, recB, entB.id, idsB, clash, current);
  window.__cooModels.refresh?.();
  return true;
}

async function boxVolumeOf(model, ids) {
  if (!ids?.length || typeof model?.getBoxes !== "function") return null;
  try {
    const raw = await model.getBoxes(ids);
    const b = Array.isArray(raw) ? raw[0] : raw;
    if (!b?.min || !b?.max) return null;
    const dx = b.max.x - b.min.x, dy = b.max.y - b.min.y, dz = b.max.z - b.min.z;
    if (![dx, dy, dz].every((n) => isFinite(n) && n >= 0)) return null;
    return dx * dy * dz;
  } catch (e) {
    return null;
  }
}

async function fitSmallestElement(recA, entIdA, idsA, recB, entIdB, idsB, clash, current) {
  const [vA, vB] = await Promise.all([
    boxVolumeOf(recA.model, idsA),
    boxVolumeOf(recB.model, idsB),
  ]);
  let target = null;
  if (vA != null && vB != null) target = vA <= vB ? [entIdA, idsA] : [entIdB, idsB];
  else if (vA != null) target = [entIdA, idsA];
  else if (vB != null) target = [entIdB, idsB];

  if (!current()) return;
  if (target && (await window.__cooModels.focus(target[0], target[1]))) return;
  if (!current()) return;
  // no usable element box: fall back to the overlap volume
  if (clash.box?.min) window.__cooModels.fitToBox(clash.box, 2);
}

// ---- floating navigator in the viewer ----
// Left-docked clash review panel (mirrors the right Properties panel so both
// can be open together — navigate clashes on the left, raise BCF on the right).
// Its own filter state, independent of the section's list.
// model filter (shared by the section list and the left dock):
//   modelA  = ONE model (or "" for any)
//   modelsB = set of partner models (empty = any partner)
// Rules: A only -> every pair involving A; B only -> pairs touching any B;
// A + B -> pairs of A against a member of B ("ARC against MEP and HVAC").
// status filter: ticked = shown. Default New + Active (clashes that still
// need a decision); the choice is kept in the browser. None ticked = all.
const STATUS_FILTER_KEY = "cls.statusFilter";
const STATUS_FILTER_DEFAULT = ["New", "Active"];
function saveCheckFilter(key, selected) {
  try { localStorage.setItem(key, JSON.stringify([...selected])); } catch (e) { /* private mode */ }
}
// saved selection of a check filter (known values only), else defaults
function loadCheckFilter(key, known, defaults) {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { v = null; }
  return new Set(Array.isArray(v) ? v.filter((s) => known.includes(s)) : defaults);
}
// relation filter: inside / crossing / duplicate / not checked. REL_NONE =
// no relation stored (box-only result or a run before engine v17); never
// collides with a relation value. Default: duplicates hidden (model
// errors to fix in the models, investigated with this filter).
const RELATIONS = ["embedded", "crossing", "duplicate", REL_NONE]; // REL_NONE: cls-views.js
const RELATION_FILTER_KEY = "cls.relationFilter";
// priority and clash type choices: kept too (saved views restore whole)
const PRIO_FILTER_KEY = "cls.prioFilter";
const TYPE_FILTER_KEY = "cls.typeFilter";
const PRIORITY_VALUES = ["High", "Medium", "Low"];
const RELATION_FILTER_DEFAULT = ["embedded", "crossing", REL_NONE];
const navFilter = {
  modelA: "", modelsB: new Set(), clsA: new Set(), clsB: new Set(), levels: new Set(),
  zones: new Set(), // zone ids or NO_ZONE (zones plan S5); not kept in the browser, like levels
  prio: loadCheckFilter(PRIO_FILTER_KEY, PRIORITY_VALUES, []),
  types: loadCheckFilter(TYPE_FILTER_KEY, CLASH_TYPES, []),
  // temporary focus from a rule / weight "Show" link: { kind: "rule" |
  // "weight", id, label } or null. While set, it replaces the per-clash
  // filters (the list then matches the row's count). Never saved.
  focus: null,
  relations: loadCheckFilter(RELATION_FILTER_KEY, RELATIONS, RELATION_FILTER_DEFAULT),
  statuses: loadCheckFilter(STATUS_FILTER_KEY, CLS_STATUSES, STATUS_FILTER_DEFAULT), group: "", minDepth: 0 /* mm, 0 = off */,
};
const STATUS_DD_EXTRA = { storeKey: STATUS_FILTER_KEY, defaults: STATUS_FILTER_DEFAULT, ofTotal: true };
const RELATION_DD_EXTRA = { storeKey: RELATION_FILTER_KEY, defaults: RELATION_FILTER_DEFAULT, ofTotal: true };
const PRIO_DD_EXTRA = { storeKey: PRIO_FILTER_KEY };
const TYPE_DD_EXTRA = { storeKey: TYPE_FILTER_KEY };
// ---- saved views (step 6, cls-views.js) ----
// The active view is shared by the list and the dock and remembered in
// the browser. "modified" = the live filters differ from the view's.
const ACTIVE_VIEW_KEY = "cls.activeView";
let activeViewId = (() => {
  try { return localStorage.getItem(ACTIVE_VIEW_KEY) || DEFAULT_VIEW_ID; } catch (e) { return DEFAULT_VIEW_ID; }
})();
const viewName = (v) => (v?.nameKey ? t(v.nameKey, v.name) : v?.name || "");
// live filter as a view filter; group = the caller's grouping
const liveViewFilter = (group) => ({ ...viewFilterOf(navFilter), group: group || "" });
function viewModified(store, group) {
  const v = viewById(activeViewId, store.getViews());
  return !v || !sameFilter(v.filter, liveViewFilter(group));
}
// <option>s of a view <select>: built-in, user views, then actions
function viewOptionsHtml(store) {
  const user = store.getViews();
  const views = allViews(user);
  const opt = (v) => `<option value="${esc(v.id)}" ${v.id === activeViewId ? "selected" : ""}>${esc(viewName(v))}</option>`;
  const isUser = user.some((v) => v.id === activeViewId);
  return `<optgroup label="${esc(t("clsViewBuiltin", "Built-in views"))}">${views.filter((v) => v.builtin).map(opt).join("")}</optgroup>` +
    (user.length ? `<optgroup label="${esc(t("clsViewMine", "My views"))}">${views.filter((v) => !v.builtin).map(opt).join("")}</optgroup>` : "") +
    `<optgroup label="${esc(t("clsViewActions", "Actions"))}">
      <option value="__save">${esc(t("clsViewSaveAs", "Save current view as…"))}</option>
      ${isUser ? `<option value="__update">${esc(t("clsViewUpdate", "Update this view with the current filters"))}</option>
      <option value="__rename">${esc(t("clsViewRename", "Rename this view…"))}</option>
      <option value="__delete">${esc(t("clsViewDelete", "Delete this view"))}</option>` : ""}
    </optgroup>`;
}
// fill one view <select> + its "modified" mark
function renderViewUi(root, attr, store, group) {
  const sel = root.querySelector(`[${attr}]`);
  if (!sel) return;
  if (document.activeElement !== sel) sel.innerHTML = viewOptionsHtml(store);
  const mod = root.querySelector(`[${attr}-mod]`);
  if (mod) mod.classList.toggle("hidden", !viewModified(store, group));
}
// apply a view to the shared filters (status / relation choices saved
// like a manual change). Returns the view's grouping, or null.
function applyView(id, store) {
  const v = viewById(id, store.getViews());
  if (!v) return null;
  applyViewFilter(navFilter, v.filter);
  navFilter.focus = null;
  saveCheckFilter(STATUS_FILTER_KEY, navFilter.statuses);
  saveCheckFilter(RELATION_FILTER_KEY, navFilter.relations);
  saveCheckFilter(PRIO_FILTER_KEY, navFilter.prio);
  saveCheckFilter(TYPE_FILTER_KEY, navFilter.types);
  activeViewId = v.id;
  try { localStorage.setItem(ACTIVE_VIEW_KEY, v.id); } catch (e) { /* private mode */ }
  return v.filter.group || "";
}
// the action entries of the view <select>: save as / update / rename /
// delete (user views only). Returns true when the filters changed.
function viewAction(action, store, group) {
  const user = store.getViews();
  const cur = user.find((v) => v.id === activeViewId);
  if (action === "__save") {
    const name = String(window.prompt(t("clsViewSavePrompt", "Name of the new view:"), "") || "").trim();
    if (!name) return false;
    const v = { id: newViewId(), name, filter: liveViewFilter(group) };
    store.setViewList([...user, v]);
    activeViewId = v.id;
  } else if (action === "__update" && cur) {
    store.setViewList(user.map((v) => (v.id === cur.id ? { ...v, filter: liveViewFilter(group) } : v)));
  } else if (action === "__rename" && cur) {
    const name = String(window.prompt(t("clsViewRenamePrompt", "New name of the view:"), cur.name) || "").trim();
    if (!name) return false;
    store.setViewList(user.map((v) => (v.id === cur.id ? { ...v, name } : v)));
  } else if (action === "__delete" && cur) {
    if (!window.confirm(t("clsViewDeleteConfirm", "Delete the view \"{name}\"? The filters stay as they are.", { name: cur.name }))) return false;
    store.setViewList(user.filter((v) => v.id !== cur.id));
    activeViewId = DEFAULT_VIEW_ID;
  } else return false;
  try { localStorage.setItem(ACTIVE_VIEW_KEY, activeViewId); } catch (e) { /* private mode */ }
  return false;
}
const VIEW_SELECT_CLS = "bg-white px-1.5 py-0.5 text-[11px] border border-slate-300 rounded font-semibold";
const viewSelectHtml = (attr, extraCls = "") =>
  `<span class="inline-flex items-center gap-1 ${extraCls}">
    <i data-lucide="bookmark" class="w-3.5 h-3.5 text-slate-400 shrink-0"></i>
    <select ${attr} class="${VIEW_SELECT_CLS} min-w-0" style="max-width:200px" title="${esc(t("clsViewTip", "Saved views: a set of filters in one pick"))}" data-i18n-title="clsViewTip"></select>
    <span ${attr}-mod class="hidden text-[10px] italic text-amber-600 whitespace-nowrap" data-i18n="clsViewModified">${esc(t("clsViewModified", "(modified)"))}</span>
  </span>`;

// open duplicate = duplicate relation, still New or Active (dashboard)
const isOpenDuplicate = (c) => c.relation === "duplicate" && (c.status === "New" || c.status === "Active");
// depth filter (mm): hides shallower clashes from the view, no new run
const depthPasses = (c) => !(navFilter.minDepth > 0) || (c.depth || 0) * 1000 >= navFilter.minDepth - 1e-9;

// ---- level filter (step 2) ----
// Level values are storey names as stored per clash side. NO_LEVEL stands
// for "neither side has a level"; it never collides with a storey name.
const NO_LEVEL = "\u0001none";
const levelLabel = (v) => (v === NO_LEVEL ? t("clsNoLevel", "(no level)") : v);
// either side matches: a pipe on L1 hitting a slab on L2 shows under both
function levelPasses(c) {
  const f = navFilter.levels;
  if (!f.size) return true;
  if (!c.a.storey && !c.b.storey) return f.has(NO_LEVEL);
  return (!!c.a.storey && f.has(c.a.storey)) || (!!c.b.storey && f.has(c.b.storey));
}
// level options over every stored clash, natural order, NO_LEVEL last
function levelsInSets(store) {
  const names = new Set();
  let none = false;
  for (const s of store.listSets())
    for (const c of s.clashes.values()) {
      if (c.a.storey) names.add(c.a.storey);
      if (c.b.storey) names.add(c.b.storey);
      if (!c.a.storey && !c.b.storey) none = true;
    }
  const out = [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  if (none) out.push(NO_LEVEL);
  return out;
}

// ---- zones (zones plan S5): tags from the clash centre and the zones as
// they are now (cls-zone-tags.js). The panel feeds the zone list and
// drops the cache when zones, models or poses change.
const zoneTags = createZoneTags({
  worldOf: (set) => worldMatrixOf(sideARec(set)),
  getOffset: () => window.__clsZonesView?.projectOffset?.() || null,
});
const zoneLabel = (v) => (v === NO_ZONE ? t("clsZoneFilterNone", "No zone") : zoneTags.get(v)?.name || v);
// list cell: a colour dot per zone, then the names
function zoneCellHtml(c, set) {
  const ids = zoneTags.of(c, set);
  const names = zoneTags.names(ids).join(", ");
  const dots = ids.map((id) => `<span class="inline-block w-2 h-2 rounded-full shrink-0" style="background:${esc(zoneTags.get(id)?.color || "#94a3b8")}"></span>`).join("");
  return `<td class="px-3 py-1.5 text-[10px] text-slate-600" title="${esc(names)}">${ids.length
    ? `<span class="flex items-center gap-1 min-w-0">${dots}<span class="truncate">${esc(names)}</span></span>` : ""}</td>`;
}
// zone filter dropdowns (list and dock) show only while zones exist
function showZoneFilters(on) {
  document.querySelectorAll("[data-zonedd]").forEach((el) => el.classList.toggle("hidden", !on));
}
// the viewer draws the zones of the focused clash (cls-zones-panel.js)
function emitZoneFocus(ids) {
  window.dispatchEvent(new CustomEvent("cls-zone-focus", { detail: { ids: ids || [] } }));
}

// ---- relation filter (step 7): constants and default sit with the
// status filter (navFilter needs them first) ----
const relationOf = (c) => (RELATIONS.includes(c.relation) ? c.relation : REL_NONE);
const relationLabel = (v) => v === "embedded" ? t("clsRelFilterInside", "Inside")
  : v === "crossing" ? t("clsRelFilterCrossing", "Crossing")
    : v === "duplicate" ? t("clsRelFilterDuplicate", "Duplicate")
      : t("clsRelFilterNone", "Not checked (box only)");

// Per-clash filters shared by the section list and the review dock
// (model filter is applied per set by the callers).
function focusPasses(c, set) {
  const f = navFilter.focus;
  if (f.kind === "rule") return c.rule === f.id && c.status === "Expected";
  return c.status !== "Resolved" && sevOf(c, set).row?.id === f.id;
}
function clashPassesFilters(c, set) {
  if (navFilter.focus) return focusPasses(c, set);
  // status: ticked statuses shown, none ticked = all (default New + Active)
  if (navFilter.statuses.size && !navFilter.statuses.has(c.status)) return false;
  if (navFilter.prio.size && !navFilter.prio.has(sevOf(c, set).priority)) return false;
  if (!depthPasses(c)) return false;
  if (navFilter.relations.size && !navFilter.relations.has(relationOf(c))) return false;
  if (navFilter.types.size && !navFilter.types.has(clashTypeOf(c))) return false;
  // A × B class-set pair, order-agnostic: "walls × pipes" matches either way
  if (navFilter.clsA.size || navFilter.clsB.size) {
    const m = (x, f) => !f.size || f.has(x);
    const fwd = m(c.a.cls, navFilter.clsA) && m(c.b.cls, navFilter.clsB);
    const rev = m(c.b.cls, navFilter.clsA) && m(c.a.cls, navFilter.clsB);
    if (!fwd && !rev) return false;
  }
  if (!zoneTags.passes(c, set, navFilter.zones)) return false;
  return levelPasses(c);
}

// ---- grouping (shared by both lists) ----
// rows: [{set, c}] already filtered and depth-sorted.
// Returns groups [{key, label, sub, rows}] ordered biggest first, then by
// the deepest clash (worst first). Rows keep their incoming order.
function clashGroups(rows, mode) {
  const groups = new Map();
  const add = (key, label, sub, row) => {
    let g = groups.get(key);
    if (!g) { g = { key, label, sub, rows: [] }; groups.set(key, g); }
    g.rows.push(row);
  };
  if (mode === "element") {
    // element identity = model + GlobalId (localId when no guid). A clash
    // joins the group of whichever of its two elements has more clashes in
    // this view, so "one duct x 20 beams" lands under the duct.
    const sideId = (row, side) => {
      const { a, b } = splitPairKey(row.set.pairKey);
      const el = row.c[side];
      return (side === "a" ? a : b) + "::" + (el.guid || "#" + el.localId);
    };
    const count = new Map();
    for (const row of rows)
      for (const side of ["a", "b"]) {
        const k = sideId(row, side);
        count.set(k, (count.get(k) || 0) + 1);
      }
    for (const row of rows) {
      const ka = sideId(row, "a"), kb = sideId(row, "b");
      const side = (count.get(kb) || 0) > (count.get(ka) || 0) ? "b" : "a";
      const el = row.c[side];
      const model = splitPairKey(row.set.pairKey)[side];
      add(side === "a" ? ka : kb, el.name || el.type || el.cls || "-", (el.cls ? el.cls + " · " : "") + shortModel(model), row);
    }
    // partner classes ("x IFCBEAM 15, IFCSLAB 5"): what the element hits
    for (const g of groups.values()) {
      const guid = g.key.slice(g.key.lastIndexOf("::") + 2);
      const partners = new Map();
      for (const { c } of g.rows) {
        const other = (c.a.guid || "#" + c.a.localId) === guid ? c.b : c.a;
        partners.set(other.cls || "-", (partners.get(other.cls || "-") || 0) + 1);
      }
      const top = [...partners.entries()].sort((x, y) => y[1] - x[1]);
      g.sub += " · × " + top.slice(0, 3).map(([k, n]) => `${k} ${n}`).join(", ") + (top.length > 3 ? ", …" : "");
    }
  } else {
    for (const row of rows) {
      const { c } = row;
      let key;
      if (mode === "elementA") key = c.a.name || c.a.type || c.a.cls + " " + (c.a.guid || "").slice(-6);
      else if (mode === "elementB") key = c.b.name || c.b.type || c.b.cls + " " + (c.b.guid || "").slice(-6);
      // either side may lack a level attribute: take whichever is present
      else key = c.a.storey || c.b.storey || t("clsNoLevel", "(no level)");
      add(key, key, "", row);
    }
  }
  const worst = (g) => g.rows.reduce((m, r) => Math.max(m, r.c.depth || 0), 0);
  return [...groups.values()].sort((x, y) => y.rows.length - x.rows.length || worst(y) - worst(x));
}
const isOpenClash = (c) => c.status === "New" || c.status === "Active";
function modelPairMatches(a, b) {
  const A = navFilter.modelA, B = navFilter.modelsB;
  if (!A && !B.size) return true;
  if (A && !B.size) return a === A || b === A;
  if (!A && B.size) return B.has(a) || B.has(b);
  return (a === A && B.has(b)) || (b === A && B.has(a));
}
// sorted union of loaded models and models present in stored sets
function allModelNamesSorted(store) {
  const names = new Set((window.__cooModels?.list?.() || []).map((m) => m.fileName));
  for (const s of store.listSets()) {
    const { a, b } = splitPairKey(s.pairKey);
    names.add(a); names.add(b);
  }
  return [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}
// popup body for the two model menus. `mode` = "single" (radio-like,
// with "Any model") or "multi" (checkboxes). Attribute prefix keeps the
// section (mfilter) and dock (ndmfilter) handlers apart.
function modelMenuHtml(prefix, mode, names, tag) {
  if (!names.length) return `<p class="text-[11px] text-slate-400 italic px-1">${esc(t("clsNoModels", "No models."))}</p>`;
  const disc = (n) => (window.__cooModels?.list?.() || []).find((m) => m.fileName === n)?.tag || "";
  const label = (n) => (disc(n) ? `<b>[${esc(disc(n))}]</b> ` : "") + esc(n);
  if (mode === "single") {
    return `<label class="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-slate-50 cursor-pointer">
        <input type="radio" name="${prefix}-a-${tag}" data-${prefix}-a="" ${!navFilter.modelA ? "checked" : ""} class="accent-black shrink-0">
        <span class="text-[11px] italic text-slate-500">${esc(t("clsAnyModelCap", "Any model"))}</span></label>` +
      names.map((n, i) => `<label class="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-slate-50 cursor-pointer">
        <input type="radio" name="${prefix}-a-${tag}" data-${prefix}-a="${i}" ${navFilter.modelA === n ? "checked" : ""} class="accent-black shrink-0">
        <span class="truncate text-[11px]" title="${esc(n)}">${label(n)}</span></label>`).join("");
  }
  return names.map((n, i) => `<label class="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-slate-50 cursor-pointer">
      <input type="checkbox" data-${prefix}-b="${i}" ${navFilter.modelsB.has(n) ? "checked" : ""} class="accent-black shrink-0">
      <span class="truncate text-[11px]" title="${esc(n)}">${label(n)}</span></label>`).join("") +
    `<button data-${prefix}-clear class="w-full mt-1 px-2 py-1 rounded border border-slate-200 text-[10px] text-slate-500 hover:bg-slate-50">${esc(t("clsClear", "Clear"))}</button>`;
}
// Issue text of one clash, for the dock's "Raise issue" and for "Create
// issues" (A10b): the same words both ways.
function clashIssueText(set, c) {
  const { a, b } = splitPairKey(set.pairKey);
  const models = window.__cooModels?.list?.() || [];
  const tagOf = (fn) => models.find((m) => m.fileName === fn)?.tag || "";
  const side = (fn, el) => `${tagOf(fn) ? "[" + tagOf(fn) + "] " : ""}${el.name || el.type || el.cls || "element"}`;
  const title = `Clash #${c.num || "?"}: ${side(a, c.a)} × ${side(b, c.b)}`;
  const description =
    `Depth ${Math.round((c.depth || 0) * 1000)} mm, priority ${sevOf(c, set).priority}.\n` +
    `A: ${c.a.cls || ""} ${c.a.name || ""} ${c.a.guid ? "(" + c.a.guid + ")" : ""}\n` +
    `B: ${c.b.cls || ""} ${c.b.name || ""} ${c.b.guid ? "(" + c.b.guid + ")" : ""}\n` +
    `Models: ${a} × ${b}` +
    (zoneTags.label(c, set) ? "\n" + t("clsBcfZone", "Zone: {name}", { name: zoneTags.label(c, set) }) : "");
  return { title, description };
}
// Issue marker of one clash in scene coordinates, or null. The centre is in
// the run's A-side data space: lifted into the scene.
function clashMarkerOf(set, c) {
  if (!Array.isArray(c.center)) return null;
  const w = pointToWorld(sideARec(set), c.center[0], c.center[1], c.center[2]);
  return { x: w[0], y: w[1], z: w[2] };
}
// D111 after one pair's merge: open issues whose clashes all vanished in
// this run get a "not found" comment (not awaited: the run goes on).
function noteVanished(store, mA, mB, before, metaOf) {
  const set = store.getSet(pairKeyOf(metaOf(mA).fileName, metaOf(mB).fileName));
  noteVanishedIssues(set, before)
    .then((n) => { if (n) console.info(`[cls] ${n} linked issue(s) noted "not found" (${set.pairKey.replace("\u001F", " × ")})`); })
    .catch((err) => console.warn("[cls] rerun notes failed", err));
}
function shortModel(n) { return n.length > 24 ? n.slice(0, 22) + "…" : n; }
// Pair column text: the two discipline tags, "[SAN]-[MEP]". A model
// without a tag shows its file name (no extension, shortened) instead;
// the full file names stay in the cell tooltip.
function disciplineLabel(fileName) {
  const tag = (window.__cooModels?.list?.() || []).find((m) => m.fileName === fileName)?.tag;
  if (tag) return "[" + tag + "]";
  const base = String(fileName).replace(/\.ifc$/i, "");
  return base.length > 12 ? base.slice(0, 11) + "…" : base;
}
function pairDisciplineLabel(a, b) {
  return disciplineLabel(a) + "-" + disciplineLabel(b);
}
let navRows = []; // filtered rows shown in the dock (drives prev/next)
let navPos = -1;
let navLimit = 100; // render window; "Load more" extends it
const navCollapsed = new Set(); // collapsed group keys in the dock

function ensureClashDock() {
  let el = document.getElementById("cls-nav-dock");
  if (el) return el;
  el = document.createElement("div");
  el.id = "cls-nav-dock";
  el.setAttribute("data-viewer-theme", "");
  el.setAttribute("data-viewer-data-theme", "");
  el.setAttribute("data-viewer-coordination-theme", "");
  el.className = "clash-nav-popup closed";
  el.innerHTML = `
    <div class="properties-popup-header shrink-0">
      <span class="text-sm font-bold text-slate-800" data-i18n="clsReview">${esc(t("clsReview", "Clash review"))}</span>
      <button data-close title="${esc(t("clsCloseTip", "Clear colours and close"))}" data-i18n-title="clsCloseTip"
        aria-label="${esc(t("clsCloseTip", "Clear colours and close"))}" data-i18n-aria="clsCloseTip"
        class="text-slate-400 hover:text-slate-700 leading-none"><i data-lucide="x" class="pointer-events-none" style="width:16px;height:16px"></i></button>
    </div>
    <div class="px-3 py-2 border-b border-slate-100 shrink-0 space-y-2">
      <!-- R1: step control (prev, position in the list, next) + actions -->
      <div class="flex items-center gap-1.5">
        <div class="flex-1 min-w-0 flex items-center rounded border border-slate-300 overflow-hidden">
          <button data-prev type="button" class="px-2 py-1.5 text-slate-600 hover:bg-slate-50"
            title="${esc(t("clsPrev", "Previous clash"))}" data-i18n-title="clsPrev" aria-label="${esc(t("clsPrev", "Previous clash"))}" data-i18n-aria="clsPrev"><i data-lucide="chevron-left" class="pointer-events-none" style="width:16px;height:16px"></i></button>
          <span data-navpos class="flex-1 min-w-0 text-center text-sm font-semibold text-slate-700 tabular-nums truncate"></span>
          <button data-next type="button" class="px-2 py-1.5 text-slate-600 hover:bg-slate-50"
            title="${esc(t("clsNext", "Next clash"))}" data-i18n-title="clsNext" aria-label="${esc(t("clsNext", "Next clash"))}" data-i18n-aria="clsNext"><i data-lucide="chevron-right" class="pointer-events-none" style="width:16px;height:16px"></i></button>
        </div>
        <button data-accept class="px-2 py-1.5 rounded border border-emerald-300 text-emerald-700 font-semibold hover:bg-emerald-50 disabled:opacity-40 disabled:cursor-not-allowed text-sm" data-i18n="clsAccept">${esc(t("clsAccept", "Accept"))}</button>
        <button data-raise class="px-2 py-1.5 rounded border border-blue-300 text-blue-700 font-semibold hover:bg-blue-50 text-sm" title="${esc(t("clsRaiseTip", "Create a BCF issue linked to this clash (models, section planes and the clash view are stored with it)"))}" data-i18n-title="clsRaiseTip" data-i18n="clsRaise">${esc(t("clsRaise", "Raise issue"))}</button>
      </div>
      <!-- R8: label + copy the open clash's two GlobalIds -->
      <div class="flex items-center justify-center gap-1 min-h-[16px]">
        <div data-label class="min-w-0 text-[11px] text-slate-600 font-medium text-center"></div>
        <button data-copy-pair type="button" class="hidden shrink-0 p-0.5 rounded text-slate-400 hover:text-blue-700 hover:bg-slate-100"
          title="${esc(t("clsCopyPairTip", "Copy the GlobalIds of this clash"))}" data-i18n-title="clsCopyPairTip"
          aria-label="${esc(t("clsCopyPairTip", "Copy the GlobalIds of this clash"))}" data-i18n-aria="clsCopyPairTip"><i data-lucide="copy" class="pointer-events-none" style="width:12px;height:12px"></i></button>
      </div>
      <input data-comment type="text" class="hidden w-full px-2 py-1 border border-slate-200 rounded text-[11px] bg-white disabled:opacity-50" placeholder="${esc(t("clsReviewComment", "Comment on this clash"))}" data-i18n-placeholder="clsReviewComment" title="${esc(t("clsReviewKeys", "Keys: Left / Right step, A accept, I issue, S skip"))}" data-i18n-title="clsReviewKeys">
      <!-- R2: display row: view mode + settings menu (context radius,
           Show all style). Hooks unchanged: data-viewmode, data-ctxwrap,
           data-ctxradius, data-ovstyle. -->
      <div class="flex items-center gap-1.5 text-[11px]">
        <div class="flex-1 min-w-0 flex rounded border border-slate-200 overflow-hidden" title="${esc(t("clsViewModeTip", "Isolate: clash and surroundings only. Ghost context: surroundings translucent. Ghost all: everything translucent."))}" data-i18n-title="clsViewModeTip">
          <button data-viewmode="isolate" class="flex-1 px-2 py-0.5 truncate" title="${esc(t("clsIsolateTip", "Only the clash and its surroundings, opaque. Fastest."))}" data-i18n-title="clsIsolateTip" data-i18n="clsIsolate">${esc(t("clsIsolate", "Isolate"))}</button>
          <button data-viewmode="ghostctx" class="flex-1 px-2 py-0.5 border-l border-slate-200 truncate" title="${esc(t("clsGhostCtxTip", "Only the clash and its surroundings, surroundings translucent. Fast."))}" data-i18n-title="clsGhostCtxTip" data-i18n="clsGhostCtx">${esc(t("clsGhostCtx", "Ghost context"))}</button>
          <button data-viewmode="ghost" class="flex-1 px-2 py-0.5 border-l border-slate-200 truncate" title="${esc(t("clsGhostAllTip", "Everything shown translucent."))}" data-i18n-title="clsGhostAllTip" data-i18n="clsGhostAll">${esc(t("clsGhostAll", "Ghost all"))}</button>
        </div>
        <div class="relative shrink-0">
          <button data-dispmenu-btn type="button" aria-haspopup="true" aria-expanded="false"
            title="${esc(t("clsDisplayMenuTip", "Display settings"))}" data-i18n-title="clsDisplayMenuTip"
            aria-label="${esc(t("clsDisplayMenuTip", "Display settings"))}" data-i18n-aria="clsDisplayMenuTip"
            class="p-1 rounded border border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-700"><i data-lucide="settings-2" class="pointer-events-none" style="width:14px;height:14px"></i></button>
          <div data-dispmenu class="hidden absolute right-0 z-40 mt-1 w-60 bg-white border border-slate-200 rounded shadow-lg p-2 space-y-2">
            <label data-ctxwrap class="flex items-center justify-between gap-2 text-slate-600" title="${esc(t("clsContextTip", "Context radius: elements whose box comes within this distance of the clash are shown around it"))}" data-i18n-title="clsContextTip">
              <span data-i18n="clsContext">${esc(t("clsContext", "Context"))}</span>
              <span class="flex items-center gap-1"><input data-ctxradius type="number" min="0" max="50" step="0.5" class="w-14 px-1 py-0.5 border border-slate-200 rounded text-right"> m</span>
            </label>
            <div class="flex items-center justify-between gap-2 text-slate-600" title="${esc(t("clsOvStyleTip", "Context style for Show all: Grey = opaque neutral, Ghost = translucent"))}" data-i18n-title="clsOvStyleTip">
              <span data-i18n="clsOvStyleLbl">${esc(t("clsOvStyleLbl", "Show all style"))}</span>
              <div class="flex rounded border border-slate-200 overflow-hidden">
                <button data-ovstyle="neutral" type="button" class="px-2 py-0.5" data-i18n="clsGrey">${esc(t("clsGrey", "Grey"))}</button>
                <button data-ovstyle="ghost" type="button" class="px-2 py-0.5 border-l border-slate-200" data-i18n="clsGhost">${esc(t("clsGhost", "Ghost"))}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="px-3 py-2 border-b border-slate-100 shrink-0 space-y-1.5 text-[11px]">
      <!-- View select + Show all (D2) -->
      <div class="flex items-center gap-1.5 w-full min-w-0">
        ${viewSelectHtml("data-ndview", "flex-1 min-w-0")}
        <button data-ndfilters-btn type="button" aria-expanded="false" aria-controls="cls-nd-filters"
          title="${esc(t("clsNdFiltersTip", "Show or hide the filters (shared with Model Coordination). The number counts filters changed from the defaults."))}" data-i18n-title="clsNdFiltersTip"
          class="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 whitespace-nowrap">
          <i data-lucide="list-filter" class="pointer-events-none" style="width:12px;height:12px"></i>
          <span data-i18n="clsNdFilters">${esc(t("clsNdFilters", "Filters"))}</span><span data-ndfilters-count class="font-semibold"></span>
          <i data-lucide="chevron-down" data-ndfilters-chev class="pointer-events-none transition-transform" style="width:12px;height:12px"></i>
        </button>
        <button data-overview type="button" class="shrink-0 px-2 py-0.5 rounded border border-teal-300 text-teal-700 font-semibold hover:bg-teal-50 whitespace-nowrap" title="${esc(t("clsShowAllTip", "Paint every clash of the current filter at once: A elements teal, B amber, everything else as context. Click a coloured element to open its clash."))}" data-i18n-title="clsShowAllTip">${esc(t("clsShowAll", "Show all"))}</button>
      </div>
      <div data-ndfocuschip class="flex min-w-0"></div>
      <!-- R3: filters fold, closed by default (kept in the browser) -->
      <div data-ndfilters id="cls-nd-filters" class="hidden space-y-1.5">
      <!-- filter order (user, 2026-12-14): model, against, levels,
           grouping, relation, type; zone (only with zones) last -->
      <div class="grid grid-cols-2 gap-1.5 w-full items-start">
          <div class="relative w-full min-w-0">
            <button data-ndmfilter-btn="a" type="button" title="${esc(t("clsNdModelATip", "One model (against everything, or against the partners chosen next to it)"))}" data-i18n-title="clsNdModelATip"
              class="w-full flex items-center justify-between gap-1 px-1.5 py-0.5 text-[11px] border border-slate-200 rounded bg-white hover:border-slate-400 text-left">
              <span class="truncate"><span data-i18n="clsModelLbl">${esc(t("clsModelLbl", "Model:"))}</span> <span data-ndmfilter-label-a class="font-semibold">${esc(t("clsAny", "any"))}</span></span>
              <i data-lucide="chevron-down" class="text-slate-400 shrink-0 pointer-events-none" style="width:12px;height:12px"></i>
            </button>
            <div data-ndmfilter-pop="a"
              class="hidden absolute z-40 mt-1 left-0 w-full max-h-56 overflow-y-auto bg-white border border-slate-200 rounded shadow-lg p-2 space-y-1">
            </div>
          </div>
          <div class="relative w-full min-w-0">
            <button data-ndmfilter-btn="b" type="button" title="${esc(t("clsModelBTip", "Partner models (several allowed). Empty = any partner"))}" data-i18n-title="clsModelBTip"
              class="w-full flex items-center justify-between gap-1 px-1.5 py-0.5 text-[11px] border border-slate-200 rounded bg-white hover:border-slate-400 text-left">
              <span class="truncate"><span data-i18n="clsAgainst">${esc(t("clsAgainst", "against"))}</span> <span data-ndmfilter-label-b>${esc(t("clsAnyModel", "any model"))}</span></span>
              <i data-lucide="chevron-down" class="text-slate-400 shrink-0 pointer-events-none" style="width:12px;height:12px"></i>
            </button>
            <div data-ndmfilter-pop="b"
              class="hidden absolute z-40 mt-1 left-0 w-full max-h-56 overflow-y-auto bg-white border border-slate-200 rounded shadow-lg p-2 space-y-1">
            </div>
          </div>
          <div class="min-w-0">${ddHtml("ndlvl", t("clsLevels", "Levels"), t("clsLevelTip", "Level filter: a clash matches when either element is on a ticked level"), true, true, ["clsLevels", "clsLevelTip"])}</div>
          <select data-ndgroup class="w-full bg-white px-1.5 py-0.5 border border-slate-200 rounded text-[11px]" title="${esc(t("clsGroupTip", "Group clashes"))}" data-i18n-title="clsGroupTip">
            ${groupOptionsHtml()}
          </select>
          <div class="min-w-0">${ddHtml("ndrel", t("clsRelFilter", "Relation"), t("clsRelFilterTip", "Relation filter: inside, crossing or duplicate (same shape in both models)"), true, true, ["clsRelFilter", "clsRelFilterTip"])}</div>
          <div class="min-w-0">${ddHtml("ndtype", t("clsColType", "Type"), t("clsTypeFilterTip", "Clash type filter: missing opening, MEP × MEP, soft host..."), true, true, ["clsColType", "clsTypeFilterTip"])}</div>
          <div data-zonedd class="hidden min-w-0">${ddHtml("ndzone", t("clsZoneCol", "Zone"), t("clsZoneFilterTip", "Zone filter: a clash matches when its centre is inside a ticked zone"), true, true, ["clsZoneCol", "clsZoneFilterTip"])}</div>
      </div>
      <div class="grid grid-cols-4 gap-1.5 w-full">
        ${ddHtml("ndstatus", t("clsColStatus", "Status"), t("clsNdStatusTip", "Status filter (shared with Model Coordination)"), true, true, ["clsColStatus", "clsNdStatusTip"])}
        ${ddHtml("ndclsa", t("clsClsA", "Cls A"), t("clsClassATip", "Classes A: class filter, side 1 (order-agnostic)"), true, true, ["clsClsA", "clsClassATip"])}
        ${ddHtml("ndclsb", t("clsClsB", "Cls B"), t("clsClassBTip", "Classes B: class filter, side 2 (order-agnostic)"), true, true, ["clsClsB", "clsClassBTip"])}
        ${ddHtml("ndprio", t("clsPrio", "Prio"), t("clsPrioTip", "Priority filter"), true, true, ["clsPrio", "clsPrioTip"])}
      </div>
      </div>
    </div>
    <div data-ndlist class="flex-1 min-h-0 overflow-y-auto"></div>`;
  // shield the 3D canvas from pointer/wheel events over the dock
  const canvasEventsToStop = [
    "pointerdown", "pointerup", "pointermove", "wheel", "click", "dblclick",
    "mousedown", "mouseup", "mousemove", "contextmenu", "touchstart", "touchmove",
  ];
  canvasEventsToStop.forEach((ev) =>
    el.addEventListener(ev, (e) => e.stopPropagation()),
  );
  document.body.appendChild(el);
  // the dock is built after the page's icon pass: draw its Lucide icons now
  try { window.lucide?.createIcons?.(); } catch (err) { console.warn("[cls] dock icons failed", err); }
  return el;
}

export function initClsFocus() {
  const store = initClsStore();
  const dock = ensureClashDock();
  const $$ = (s) => dock.querySelector(s);

  // dock filters reuse the section's option sources
  const classesInSets = () => {
    const set = new Set();
    for (const s of store.listSets())
      for (const c of s.clashes.values()) {
        if (c.a.cls) set.add(c.a.cls);
        if (c.b.cls) set.add(c.b.cls);
      }
    return [...set].sort();
  };

  function ndRows() {
    const rows = [];
    let setList = store.listSets();
    if (navFilter.modelA || navFilter.modelsB.size) {
      setList = setList.filter((s) => {
        const { a, b } = splitPairKey(s.pairKey);
        return modelPairMatches(a, b);
      });
    }
    for (const set of setList) {
      for (const c of set.clashes.values()) {
        if (clashPassesFilters(c, set)) rows.push({ set, c });
      }
    }
    // priority (depth + class weight), then depth, then overlap volume
    rows.sort((x, y) => sevOf(y.c, y.set).rank - sevOf(x.c, x.set).rank);
    return rows;
  }

  function renderNdFilters() {
    renderNdModelFilter();
    renderViewMode();
  }
  function renderViewMode() {
    const mode = getClsViewMode();
    dock.querySelectorAll("[data-viewmode]").forEach((b) => {
      const on = b.dataset.viewmode === mode;
      b.classList.toggle("bg-blue-600", on);
      b.classList.toggle("text-white", on);
      b.classList.toggle("text-slate-600", !on);
    });
    const ctx = $$("[data-ctxradius]");
    if (ctx && document.activeElement !== ctx) ctx.value = String(clsContextRadius);
    const wrap = $$("[data-ctxwrap]");
    if (wrap) wrap.classList.toggle("opacity-40", mode === "ghost");
  }
  // display settings menu (R2): open / close only; its controls keep
  // their own handlers. Closes on a click outside it or on Escape.
  function setDispMenu(open) {
    const menu = $$("[data-dispmenu]");
    const btn = $$("[data-dispmenu-btn]");
    if (!menu || !btn) return;
    menu.classList.toggle("hidden", !open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.classList.toggle("bg-slate-100", open);
  }
  const dispMenuOpen = () => !$$("[data-dispmenu]")?.classList.contains("hidden");

  // filters fold (R3): closed by default, open state kept in this browser.
  // The filters themselves are unchanged and shared with the main list.
  const ND_FILTERS_OPEN_KEY = "cls.dockFiltersOpen";
  function setNdFiltersOpen(open, save = true) {
    const body = $$("[data-ndfilters]");
    const btn = $$("[data-ndfilters-btn]");
    if (!body || !btn) return;
    body.classList.toggle("hidden", !open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.classList.toggle("bg-slate-100", open);
    $$("[data-ndfilters-chev]")?.classList.toggle("rotate-180", open);
    if (save) { try { localStorage.setItem(ND_FILTERS_OPEN_KEY, open ? "1" : "0"); } catch (e) { /* private mode */ } }
  }
  const ndFiltersOpen = () => !$$("[data-ndfilters]")?.classList.contains("hidden");
  // filters changed from the defaults (status New + Active, duplicates
  // hidden, everything else empty); grouping is a view choice, not counted
  function changedFilterCount() {
    const sameAs = (set, list) => set.size === list.length && list.every((v) => set.has(v));
    return [
      !!navFilter.modelA, navFilter.modelsB.size > 0,
      navFilter.clsA.size > 0, navFilter.clsB.size > 0,
      navFilter.levels.size > 0, navFilter.zones.size > 0,
      navFilter.prio.size > 0, navFilter.types.size > 0,
      !sameAs(navFilter.statuses, STATUS_FILTER_DEFAULT),
      !sameAs(navFilter.relations, RELATION_FILTER_DEFAULT),
      navFilter.minDepth > 0,
    ].filter(Boolean).length;
  }
  function renderNdFilterCount() {
    const el = $$("[data-ndfilters-count]");
    if (!el) return;
    const n = changedFilterCount();
    el.textContent = n ? ` (${n})` : "";
  }
  setNdFiltersOpen((() => { try { return localStorage.getItem(ND_FILTERS_OPEN_KEY) === "1"; } catch (e) { return false; } })(), false);
  document.addEventListener("pointerdown", (e) => {
    if (dispMenuOpen() && !e.target.closest?.("[data-dispmenu], [data-dispmenu-btn]")) setDispMenu(false);
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && dispMenuOpen()) { setDispMenu(false); $$("[data-dispmenu-btn]")?.focus(); }
  });

  function renderNdModelFilter() {
    const names = allModelNamesSorted(store);
    const la = $$("[data-ndmfilter-label-a]"), lb = $$("[data-ndmfilter-label-b]");
    if (la) la.textContent = navFilter.modelA ? shortModel(navFilter.modelA) : t("clsAny", "any");
    if (lb) lb.textContent = navFilter.modelsB.size ? t("clsNModels", "{n} model(s)", { n: navFilter.modelsB.size }) : t("clsAnyModel", "any model");
    const pa = $$("[data-ndmfilter-pop='a']"), pb = $$("[data-ndmfilter-pop='b']");
    if (pa) { pa.innerHTML = modelMenuHtml("ndmfilter", "single", names, "dock"); pa.__names = names; }
    if (pb) { pb.innerHTML = modelMenuHtml("ndmfilter", "multi", names, "dock"); pb.__names = names; }
  }

  let ndGroups = new Map(); // group key -> rows, as last rendered (group Accept)

  // The clash of the issue being viewed, by key: the filters may hide it
  // (navPos is then -1) and it must never become "the row at that index".
  let issueClash = null; // { pairKey, clashKey }
  function currentRow() {
    if (!issueClash) return navRows[navPos];
    const set = store.getSet(issueClash.pairKey);
    const c = set?.clashes.get(issueClash.clashKey);
    return c ? { set, c } : undefined;
  }
  async function repaintCurrent() {
    const cur = currentRow();
    if (cur) await focusClash(cur.set.pairKey, cur.c.key, { fromIssue: !!issueClash });
  }

  function ndRowHtml(row, i) {
    const { c } = row;
    const active = i === navPos;
    const resolved = c.status === "Resolved";
    // R4: line 1 badges, number, type, storey / zone, depth; lines 2-3 A and B
    const zone = zoneTags.label(c, row.set);
    const where = [c.a.storey || c.b.storey, zone].filter(Boolean).join(" · ");
    return `<button data-nd-idx="${i}"
      class="w-full text-left px-3 py-1 border-b border-slate-50 hover:bg-slate-50 space-y-px ${active ? "bg-blue-50" : ""} ${resolved ? "opacity-50" : ""}">
      <div class="flex items-center gap-1.5 min-w-0">
        ${prioBadge(c, row.set, "px-1 text-[9px]")}${c.method !== "tri"
        ? `<span class="px-1 rounded text-[9px] font-bold bg-slate-200 text-slate-500" title="${esc(t("clsBoxTip2", "Box-level result, not triangle-verified"))}">${esc(t("clsBox", "box"))}</span>`
        : ""
      }${relationTag(c, "")}${c.status === "Expected"
        ? ` <span class="px-1 rounded text-[9px] font-bold bg-violet-100 text-violet-700" data-expected title="${esc(c.rule ? t("clsRuleTip", "Rule: {name}", { name: ruleNameOf(c.rule) }) : t("clsExpectedHuman", "Marked Expected by a person"))}">${esc(t("clsExpected", "Expected"))}</span>`
        : ""}
        <span class="font-mono text-[9px] text-slate-400">#${c.num || "?"}</span>
        ${typeTag(c, "")}
        ${where ? `<span class="min-w-0 truncate text-[9px] text-slate-400" title="${esc(where)}">${esc(where)}</span>` : ""}
        <span class="ml-auto shrink-0 text-[10px] font-semibold text-slate-600">${mm(c.depth)}</span>
      </div>
      ${ndSideLine(c.a, "bg-teal-500")}
      ${ndSideLine(c.b, "bg-amber-500")}
    </button>`;
  }
  // one element of a dock row (R4): colour dot as in Show all (A teal,
  // B amber), name truncated on its own, IFC class on the right
  function ndSideLine(side, dotCls) {
    const name = side.name || side.type || side.cls || "-";
    return `<div class="flex items-center gap-1.5 min-w-0 text-[11px] leading-tight" title="${esc(name)} · ${esc(side.cls || "")}">
        <span class="shrink-0 w-1.5 h-1.5 rounded-full ${dotCls}"></span>
        <span class="min-w-0 truncate font-semibold text-slate-700">${esc(name)}</span>
        ${side.cls && side.cls !== name ? `<span class="ml-auto shrink-0 max-w-[45%] truncate text-[9px] text-slate-400">${esc(side.cls)}</span>` : ""}
      </div>`;
  }

  function renderNdList() {
    renderViewUi(dock, "data-ndview", store, navFilter.group);
    showZoneFilters(zoneTags.zones().length > 0); // the dock may be built after the list
    const fc = $$("[data-ndfocuschip]");
    if (fc) { fc.innerHTML = focusChipHtml(); if (navFilter.focus) window.lucide?.createIcons?.(); }
    navRows = ndRows();
    if (issueClash)
      navPos = navRows.findIndex(({ set, c }) => set.pairKey === issueClash.pairKey && c.key === issueClash.clashKey);
    else if (navPos >= navRows.length) navPos = navRows.length - 1;
    renderNavPos(); // the list length changed with the filters
    renderNdFilterCount();
    const body = $$("[data-ndlist]");
    if (!navRows.length) {
      body.innerHTML = `<p class="text-slate-400 italic text-center py-6 text-xs">${esc(t("clsNoMatch", "No clashes match."))}</p>`;
      return;
    }

    let html = "";
    let moreBtn = "";
    if (navFilter.group) {
      // group headers; only rows of expanded groups render, capped by navLimit
      const sorted = clashGroups(navRows, navFilter.group);
      ndGroups = new Map(sorted.map((g) => [g.key, g.rows]));
      const indexOf = new Map(navRows.map((row, i) => [row, i]));
      const locked = clsSeeOnly();
      let shownRows = 0;
      for (const { key: gk, label, sub, rows: grows } of sorted) {
        const idxs = grows.map((row) => indexOf.get(row));
        const collapsed = navCollapsed.has(gk);
        const openN = grows.filter((r) => isOpenClash(r.c)).length;
        html += `<div class="flex items-center bg-slate-50 border-b border-slate-100 hover:bg-slate-100">
          <button data-ndgh="${esc(gk)}"
          class="flex-1 min-w-0 flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-slate-600">
          <span class="text-slate-400">${collapsed ? "▸" : "▾"}</span>
          <span class="flex-1 min-w-0 text-left" title="${esc(sub ? label + " · " + sub : label)}"><span class="block truncate">${esc(label)}</span>${sub ? `<span class="block truncate font-normal text-[9px] text-slate-400">${esc(sub)}</span>` : ""}</span>
          <span class="px-1 rounded text-[9px] font-bold ${openN ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}">${openN}/${idxs.length}</span>
        </button>
        ${groupAcceptHtml(gk, openN, locked, "data-ndgaccept")}
        </div>`;
        if (!collapsed) {
          for (const i of idxs) {
            if (shownRows >= navLimit) break; // stop adding rows, keep headers
            html += ndRowHtml(navRows[i], i);
            shownRows++;
          }
        }
      }
      if (navRows.length > navLimit)
        moreBtn = `<button data-nd-more class="w-full py-2 text-[11px] font-semibold text-blue-600 hover:bg-slate-50 border-t border-slate-100">${esc(t("clsLoadMoreHidden", "Load more ({n} hidden)", { n: navRows.length - navLimit }))}</button>`;
    } else {
      html = navRows.slice(0, navLimit).map((row, i) => ndRowHtml(row, i)).join("");
      if (navRows.length > navLimit)
        moreBtn = `<button data-nd-more class="w-full py-2 text-[11px] font-semibold text-blue-600 hover:bg-slate-50 border-t border-slate-100">${esc(t("clsLoadMoreHidden", "Load more ({n} hidden)", { n: navRows.length - navLimit }))}</button>`;
    }
    body.innerHTML = html + moreBtn;
  }

  function renderOverviewUi() {
    const btn = $$("[data-overview]");
    if (btn) {
      const count = ndRows().length;
      const active = window.__clsOverviewActive?.();
      btn.textContent = t("clsShowAllN", "Show all ({n})", { n: count }) + (active ? " ✓" : "");
      active ? btn.setAttribute("active", "") : btn.removeAttribute("active");
    }
    for (const b of dock.querySelectorAll("[data-ovstyle]")) {
      const on = b.dataset.ovstyle === getClsOverviewStyle();
      b.classList.toggle("bg-slate-200", on);
      b.classList.toggle("font-semibold", on);
    }
  }

  async function enterOverview() {
    const rows = ndRows();
    if (!rows.length) { setLabelMsg(t("clsNoMatchFilter", "No clashes match the current filter.")); return; }
    if (rows.length > OV_CONFIRM_AT &&
      !window.confirm(t("clsCfPaint", "Paint {n} clashes at once? This may take a moment.", { n: rows.length }))) return;
    issueClash = null;
    const res = await showClashOverview(rows);
    if (!res) return; // a later request took over
    navPos = -1;
    renderNdList();
    renderOverviewUi();
    const lab = $$("[data-label]");
    if (lab) lab.textContent =
      t("clsOverview", "Overview: {n} clash(es) painted", { n: res.painted }) +
      (res.skipped ? " · " + t("clsOverviewSkipped", "{n} skipped (models not loaded)", { n: res.skipped }) : "");
    // the "click a coloured element" hint lives in the Show all tooltip
    syncCopyPair(null);
  }
  function setLabelMsg(t) { const lab = $$("[data-label]"); if (lab) lab.textContent = t; }

  // see-only: the dock Accept is off (same rule as the section)
  function applyDockSeeOnly() {
    const b = $$("[data-accept]");
    if (!b) return false;
    const on = clsSeeOnly();
    b.disabled = on;
    if (on) b.setAttribute("title", seeOnlyText("status"));
    else b.removeAttribute("title");
    return on;
  }
  function refreshComment(row) {
    const inp = $$("[data-comment]");
    if (!inp) return;
    inp.classList.toggle("hidden", !row);
    inp.disabled = !row || clsSeeOnly();
    if (document.activeElement !== inp) inp.value = row?.c.comment || "";
  }
  // position in the step control: "20 / 164"; "– / 164" when the open
  // clash is not in the list (issue restore) or none is open
  function renderNavPos() {
    const el = $$("[data-navpos]");
    if (!el) return;
    el.textContent = navRows.length
      ? `${navPos >= 0 ? navPos + 1 : "–"} / ${navRows.length}`
      : "0 / 0";
  }
  // copy icon next to the label (R8): shown while one clash with at least
  // one GlobalId is open; copies A then B, one per line
  function pairGuids(row) {
    return row ? [row.c.a?.guid, row.c.b?.guid].filter(Boolean) : [];
  }
  function syncCopyPair(row) {
    $$("[data-copy-pair]")?.classList.toggle("hidden", !pairGuids(row).length);
  }
  async function copyPair(btn) {
    const guids = pairGuids(currentRow());
    if (!guids.length) return;
    const ok = await copyText(guids.join("\n"));
    const tip = t("clsCopyPairTip", "Copy the GlobalIds of this clash");
    btn.title = ok ? t("clsCopied", "Copied") : t("clsCopyFailed", "Could not copy to the clipboard.");
    btn.innerHTML = `<i data-lucide="${ok ? "check" : "x"}" class="pointer-events-none" style="width:12px;height:12px"></i>`;
    btn.classList.add(ok ? "text-emerald-600" : "text-red-600");
    try { window.lucide?.createIcons?.(); } catch (e) { /* icon only */ }
    setTimeout(() => {
      btn.title = tip;
      btn.classList.remove("text-emerald-600", "text-red-600");
      btn.innerHTML = '<i data-lucide="copy" class="pointer-events-none" style="width:12px;height:12px"></i>';
      try { window.lucide?.createIcons?.(); } catch (e) { /* icon only */ }
    }, 1000);
  }
  function refreshLabel() {
    applyDockSeeOnly();
    renderNavPos();
    const lab = $$("[data-label]");
    const row = currentRow();
    refreshComment(row);
    syncCopyPair(window.__clsOverviewActive?.() ? null : row);
    if (!row) {
      if (!window.__clsOverviewActive?.()) lab.textContent = "";
      return;
    }
    const { c, set: labSet } = row;
    const listed = navPos >= 0; // an issue's clash may be filtered out: no position
    lab.textContent =
      `#${c.num || "?"} · ${mm(c.depth)} · ${sevOf(c, labSet).priority}` +
      (!listed || c.status === "Accepted" || c.status === "Expected" ? " · " + c.status : "") +
      " · " + reviewedText();
    if (!listed) return;
    // keep the active row visible
    dock.querySelector(`[data-nd-idx="${navPos}"]`)?.scrollIntoView({ block: "nearest" });
  }

  // review progress (P10 A8, cls-review.js) over every clash of the model
  // pairs in the list: an accepted clash may leave the list and still counts
  function reviewedText() {
    const ix = liveIssueIndex();
    const sets = [...new Set(navRows.map((r) => r.set))];
    const all = sets.flatMap((set) => [...set.clashes.values()].map((c) => ({ set, c })));
    const prog = reviewProgress(all, (r) => ix.get(issueKeyOf(r.set.pairKey, r.c.key)) || null);
    return t("clsReviewProgress", "reviewed {n} of {total}", { n: prog.reviewed, total: prog.total });
  }

  async function goTo(pos) {
    if (!navRows.length) return;
    issueClash = null;
    navPos = (pos + navRows.length) % navRows.length;
    const { set, c } = navRows[navPos];
    renderNdList();
    refreshLabel();
    await focusClash(set.pairKey, c.key); // clears any overview paint first
    renderOverviewUi();
  }

  const dd = {
    clsa: wireCheckDropdown(dock, "ndclsa", classesInSets, navFilter.clsA, onNdFilter),
    clsb: wireCheckDropdown(dock, "ndclsb", classesInSets, navFilter.clsB, onNdFilter),
    status: wireCheckDropdown(dock, "ndstatus", () => CLS_STATUSES, navFilter.statuses, onNdFilter, undefined, STATUS_DD_EXTRA),
    prio: wireCheckDropdown(dock, "ndprio", () => PRIORITY_VALUES, navFilter.prio, onNdFilter, undefined, PRIO_DD_EXTRA),
    lvl: wireCheckDropdown(dock, "ndlvl", () => levelsInSets(store), navFilter.levels, onNdFilter, levelLabel),
    zone: wireCheckDropdown(dock, "ndzone", () => zoneTags.options(), navFilter.zones, onNdFilter, zoneLabel),
    rel: wireCheckDropdown(dock, "ndrel", () => RELATIONS, navFilter.relations, onNdFilter, relationLabel, RELATION_DD_EXTRA),
    type: wireCheckDropdown(dock, "ndtype", () => CLASH_TYPES, navFilter.types, onNdFilter, typeLabel, TYPE_DD_EXTRA),
  };
  renderViewUi(dock, "data-ndview", store, navFilter.group);
  // language switch: dock markup follows data-i18n, dynamic parts redraw
  document.addEventListener("languageLoaded", () => {
    try {
      renderNdFilters(); renderNdList(); refreshLabel(); renderOverviewUi();
      Object.values(dd).forEach((x) => x?.refresh?.());
    } catch (err) { console.warn("[cls] dock i18n redraw failed", err); }
  });
  const emitNdFilterSync = () =>
    window.dispatchEvent(new CustomEvent("cls-filter-sync", { detail: { source: "dock" } }));
  function onNdFilter() {
    navLimit = 100; renderNdList(); refreshLabel(); emitNdFilterSync();
    renderOverviewUi();
    if (window.__clsOverviewActive?.()) enterOverview(); // repaint under new filter
  }

  dock.addEventListener("click", async (e) => {
    if (e.target.closest("[data-focus-clear]")) {
      // same as the list chip: back to the filters, both views follow
      navFilter.focus = null;
      onNdFilter();
      return;
    }
    if (e.target.closest("[data-close]")) {
      setDispMenu(false);
      dock.classList.add("closed");
      syncReviewBtn();
      issueClash = null;
      await clearClashPaint();
      return;
    }
    if (e.target.closest("[data-dispmenu-btn]")) { setDispMenu(!dispMenuOpen()); return; }
    if (e.target.closest("[data-ndfilters-btn]")) { setNdFiltersOpen(!ndFiltersOpen()); return; }
    const cp = e.target.closest("[data-copy-pair]");
    if (cp) { await copyPair(cp); return; }
    const vm = e.target.closest("[data-viewmode]");
    if (vm) {
      setClsViewMode(vm.dataset.viewmode);
      renderViewMode();
      await repaintCurrent(); // re-paint in the new mode
      return;
    }
    if (e.target.closest("[data-raise]")) {
      const cur = currentRow();
      if (!cur) return;
      const { set, c } = cur;
      const { title, description } = clashIssueText(set, c);
      const center = clashMarkerOf(set, c);
      window.dispatchEvent(new CustomEvent("coo-bcf-new-from-clash", {
        detail: { title, description, marker: center, clash: { pairKey: set.pairKey, clashKey: c.key, engine: set.engine || null } },
      }));
      return;
    }
    if (e.target.closest("[data-overview]")) {
      if (window.__clsOverviewActive?.()) {
        await clearClashPaint();
        renderOverviewUi();
        setLabelMsg("");
      } else {
        await enterOverview();
      }
      return;
    }
    const ovs = e.target.closest("[data-ovstyle]");
    if (ovs) {
      setClsOverviewStyle(ovs.dataset.ovstyle);
      renderOverviewUi();
      if (window.__clsOverviewActive?.()) await clsRepaintAll();
      return;
    }
    if (e.target.closest("[data-prev]")) { await goTo(navPos < 0 ? -1 : navPos - 1); return; } // none listed: last
    if (e.target.closest("[data-next]")) { await goTo(navPos + 1); return; }
    if (e.target.closest("[data-accept]")) {
      if (applyDockSeeOnly()) return;
      const cur = currentRow();
      if (cur) {
        store.setStatus(cur.set.pairKey, cur.c.key, "Accepted");
        renderNdList();
        refreshLabel();
        // if the dock filter dropped the accepted row, navRows[navPos] is
        // now a DIFFERENT clash: the list already shows it, so move the
        // camera and paint there too instead of lingering on the old one
        const now = issueClash ? null : navRows[navPos]; // an issue's view stays put
        if (now && (now.set.pairKey !== cur.set.pairKey || now.c.key !== cur.c.key)) {
          await goTo(navPos);
        }
      }
      return;
    }
    const ndBtn = e.target.closest("[data-ndmfilter-btn]");
    if (ndBtn) {
      const which = ndBtn.dataset.ndmfilterBtn;
      const other = which === "a" ? "b" : "a";
      $$(`[data-ndmfilter-pop='${other}']`)?.classList.add("hidden");
      $$(`[data-ndmfilter-pop='${which}']`).classList.toggle("hidden");
      return;
    }
    if (e.target.closest("[data-ndmfilter-clear]")) {
      navFilter.modelsB.clear();
      renderNdModelFilter();
      onNdFilter();
      return;
    }
    if (e.target.closest("[data-nd-more]")) { navLimit += 100; renderNdList(); refreshLabel(); return; }
    const ga = e.target.closest("[data-ndgaccept]");
    if (ga) {
      if (applyDockSeeOnly()) return;
      if (!setGroupStatus(store, ndGroups.get(ga.dataset.ndgaccept), ga.dataset.gstatus)) return;
      renderNdList();
      refreshLabel();
      return;
    }
    const gh = e.target.closest("[data-ndgh]");
    if (gh) {
      const k = gh.dataset.ndgh;
      navCollapsed.has(k) ? navCollapsed.delete(k) : navCollapsed.add(k);
      renderNdList();
      return;
    }
    const rowBtn = e.target.closest("[data-nd-idx]");
    if (rowBtn) { await goTo(Number(rowBtn.dataset.ndIdx)); return; }
  });

  // review keys (P10 A8): only while this dock is open; typing is left alone
  document.addEventListener("keydown", (e) => {
    if (dock.classList.contains("closed")) return;
    const a = reviewKeyAction(e);
    if (!a) return;
    const btn = a === "accept" ? $$("[data-accept]")
      : a === "issue" ? $$("[data-raise]")
        : a === "prev" ? $$("[data-prev]") : $$("[data-next]"); // next and skip
    if (!btn || btn.disabled) return;
    e.preventDefault();
    btn.click();
  });

  // group/status/model selects (change event, not click)
  dock.addEventListener("change", async (e) => {
    const cm = e.target.closest("[data-comment]");
    if (cm) {
      const cur = currentRow();
      if (cur && !clsSeeOnly()) store.setComment(cur.set.pairKey, cur.c.key, cm.value);
      return;
    }
    if (e.target.closest("[data-ctxradius]")) {
      setClsContextRadius($$("[data-ctxradius]").value);
      if (getClsViewMode() !== "ghost") await repaintCurrent();
      return;
    }
    const vSel = e.target.closest("[data-ndview]");
    if (vSel) {
      const id = vSel.value;
      vSel.blur();
      if (id.startsWith("__")) viewAction(id, store, navFilter.group);
      else applyView(id, store); // sets navFilter.group too
      const g = $$("[data-ndgroup]");
      if (g) g.value = navFilter.group || "";
      Object.values(dd).forEach((x) => x?.refresh?.());
      renderNdFilters();
      navLimit = 100;
      navCollapsed.clear();
      renderNdList();
      refreshLabel();
      renderOverviewUi();
      if (window.__clsOverviewActive?.()) enterOverview();
      window.dispatchEvent(new CustomEvent("cls-filter-sync", { detail: { source: "dock", view: true } }));
      return;
    }
    if (e.target.closest("[data-ndgroup]")) {
      navFilter.group = $$("[data-ndgroup]").value;
      navLimit = 100;
      navCollapsed.clear();
      renderNdList();
      refreshLabel();
      return;
    }
    const mfa = e.target.closest("[data-ndmfilter-a]");
    if (mfa) {
      const names = $$("[data-ndmfilter-pop='a']").__names || [];
      navFilter.modelA = mfa.dataset.ndmfilterA === "" ? "" : (names[Number(mfa.dataset.ndmfilterA)] || "");
      renderNdModelFilter();
      onNdFilter();
      return;
    }
    const mfb = e.target.closest("[data-ndmfilter-b]");
    if (mfb) {
      const names = $$("[data-ndmfilter-pop='b']").__names || [];
      const name = names[Number(mfb.dataset.ndmfilterB)];
      if (name) {
        mfb.checked ? navFilter.modelsB.add(name) : navFilter.modelsB.delete(name);
        renderNdModelFilter();
        onNdFilter();
      }
    }
  });
  // close the model pop on outside clicks (mirror of the section behavior)
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-theme-toggle], #theme-toggle")) return;
    if (!e.target.closest("[data-ndmfilter-pop]") && !e.target.closest("[data-ndmfilter-btn]"))
      dock.querySelectorAll("[data-ndmfilter-pop]").forEach((p) => p.classList.add("hidden"));
  });

  applyDockSeeOnly();
  window.addEventListener("coo-project-changed", applyDockSeeOnly);
  window.addEventListener("coo-models-changed", applyDockSeeOnly);

  // section changed the shared filters: mirror them here (only when open)
  // zone names or the zone list changed, no zone filter on (cls-panel retagZones)
  window.addEventListener("cls-zone-tags-changed", () => {
    dd.zone?.refresh?.();
    if (!dock.classList.contains("closed")) renderNdList();
  });
  window.addEventListener("cls-filter-sync", (e) => {
    if (e.detail?.source === "dock") return;
    if (e.detail?.view) { const g = $$("[data-ndgroup]"); if (g) g.value = navFilter.group || ""; }
    renderViewUi(dock, "data-ndview", store, navFilter.group);
    dd.status?.refresh?.(); dd.clsa?.refresh?.(); dd.clsb?.refresh?.(); dd.prio?.refresh?.(); dd.lvl?.refresh?.(); dd.zone?.refresh?.(); dd.rel?.refresh?.(); dd.type?.refresh?.();
    renderNdFilters();
    // "Show all (N)" follows the new filter, open or closed dock
    renderOverviewUi();
    if (dock.classList.contains("closed")) return;
    navLimit = 100;
    renderNdList();
    refreshLabel();
    // an active overview repaints under the new filter (as onNdFilter)
    if (window.__clsOverviewActive?.()) enterOverview();
  });

  const syncReviewBtn = () => {
    const b = document.getElementById("cls-btn-review");
    if (b) b.toggleAttribute("active", !dock.classList.contains("closed"));
  };
  const closeDockForSlot = () => {
    // close callback for the shared left-dock slot (Settings / Model
    // position / Clash review: one at a time)
    if (dock.classList.contains("closed")) return;
    dock.classList.add("closed");
    syncReviewBtn();
  };
  const openDock = () => {
    window.__leftDock?.claim?.("clash", closeDockForSlot);
    dock.classList.remove("closed");
    renderNdFilters();
    dd.clsa?.refresh?.(); dd.clsb?.refresh?.(); dd.prio?.refresh?.();
    navLimit = 100;
    renderNdList();
    refreshLabel();
    renderOverviewUi();
    syncReviewBtn();
  };

  // toolbar toggle (Additional tools > Clash Review): open/close the dock
  // without going through the section. Opening lands on the current clash
  // or the first available one; the 3D paint follows via goTo.
  window.__clsToggleReview = async () => {
    if (!dock.classList.contains("closed")) {
      window.__leftDock?.release?.("clash");
      dock.classList.add("closed");
      syncReviewBtn();
      issueClash = null;
      await clearClashPaint();
      return false;
    }
    document.getElementById("nav-viewer")?.click();
    openDock();
    if (issueClash && currentRow()) await repaintCurrent();
    else if (navRows.length && navPos < 0) await goTo(0);
    else if (navRows.length) await goTo(navPos);
    return true;
  };

  // Paint-owner release (S7): another tool paints now. The review dock
  // closes and the clash paint goes, like the dock's close button.
  _clsReleaseUi = async () => {
    if (!dock.classList.contains("closed")) {
      window.__leftDock?.release?.("clash");
      dock.classList.add("closed");
      syncReviewBtn();
    }
    issueClash = null;
    await clearClashPaint();
    renderOverviewUi();
  };

  // clicking a row in the SECTION list opens the dock at that clash
  window.addEventListener("cls-focus", async (e) => {
    const { pairKey, clashKey } = e.detail || {};
    if (!pairKey || !clashKey) return;
    document.getElementById("nav-viewer")?.click();
    openDock();
    const idx = navRows.findIndex(
      ({ set, c }) => set.pairKey === pairKey && c.key === clashKey,
    );
    await goTo(idx >= 0 ? idx : 0);
  });

  // Issue restore (coo-bcf.js): camera, visibility and paint are one request.
  // aim() moves the camera and sections, show() sets the saved visibility,
  // clash is the linked clash or null. Not through "cls-focus": that one
  // frames the clash and needs it listed.
  window.__clsRestoreIssue = ({ aim, show, clash }) => (clash ? queueOwnedPaint : queuePaint)(async (current) => {
    if (!current()) return;
    aim();
    const leavingIssue = !!issueClash || !!_clsPaintState?.fromIssue;
    issueClash = null;
    // before show(): clearing resets the visibility it is about to set
    if (clash || leavingIssue) await clearPaintNow();
    if (!clash && leavingIssue) window.__paintOwner?.release?.("clash");
    if (!current()) return;
    if (!clash && leavingIssue) {
      navPos = -1;
      renderNdList();
      refreshLabel();
      renderOverviewUi();
    }
    await show();
    if (!clash || !current()) return;
    document.getElementById("nav-viewer")?.click();
    issueClash = { pairKey: clash.pairKey, clashKey: clash.clashKey };
    openDock();
    await paintClashNow(clash.pairKey, clash.clashKey, current, { fromIssue: true });
    renderOverviewUi();
  });

  // overview: clicking a coloured element in 3D opens its clash
  window.addEventListener("qcp-selection", async (e) => {
    if (!window.__clsOverviewActive?.()) return;
    const ids = e.detail?.localIds || [];
    if (ids.length !== 1) return;
    const models = window.__cooModels?.list?.() || [];
    const active = models.find((m) => m.active);
    const rec = active && window.__cooModels.raw(active.id);
    if (!rec?.model) return;
    const hit = window.__clsOverviewClashAt?.(rec.model, ids[0]);
    if (!hit) return;
    const idx = navRows.findIndex(
      ({ set, c }) => set.pairKey === hit.pairKey && c.key === hit.clashKey,
    );
    if (idx >= 0) await goTo(idx);
  });

  // store changes refresh the dock if it is open
  window.addEventListener("cls-changed", () => {
    renderViewUi(dock, "data-ndview", store, navFilter.group); // user views may have changed
    // status changes move clashes in or out of the filter: count follows
    renderOverviewUi();
    if (!dock.classList.contains("closed")) { renderNdList(); refreshLabel(); }
  });

  // Loading, removing or hiding a model invalidates the paint. Switching the
  // ACTIVE model does not: picking the clashed element of the other model
  // switches it, and main.js repaints the clash after the switch itself.
  // the model OBJECT counts too: a reload under the same id has new local ids
  const objectSerial = new WeakMap();
  let nextSerial = 0;
  const serialOf = (obj) => {
    if (!obj) return 0;
    if (!objectSerial.has(obj)) objectSerial.set(obj, ++nextSerial);
    return objectSerial.get(obj);
  };
  const modelsSignature = () => (window.__cooModels?.list?.() || [])
    .map((m) => `${m.id}:${m.visible !== false}:${serialOf(window.__cooModels.raw?.(m.id)?.model)}`)
    .sort().join("|");
  let lastModels = modelsSignature();
  window.addEventListener("coo-models-changed", () => {
    const now = modelsSignature();
    if (now === lastModels) return;
    lastModels = now;
    _allIdsCache.clear();
    clearClashPaint();
  });

  // the dock belongs to the 3D viewer: hide it when the viewer is not active,
  // restore it (with paint) when the viewer returns
  const viewerSection = document.getElementById("viewer-3d-section");
  if (viewerSection && "MutationObserver" in window) {
    let wasOpen = false;
    const obs = new MutationObserver(() => {
      const visible =
        !viewerSection.classList.contains("hidden") &&
        viewerSection.style.display !== "none";
      if (!visible && !dock.classList.contains("closed")) {
        wasOpen = true;
        dock.classList.add("closed");
        syncReviewBtn();
      } else if (visible && wasOpen && _clsPaintState) {
        wasOpen = false;
        dock.classList.remove("closed");
        syncReviewBtn();
      }
    });
    obs.observe(viewerSection, { attributes: true, attributeFilter: ["class", "style"] });
  }
}

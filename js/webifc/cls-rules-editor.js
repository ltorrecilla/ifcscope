// ============================================================
// cls-rules-editor.js — clash rule list editors (sentence editor)
// ------------------------------------------------------------
// Two editors on one list-editor core:
//   mountRulesEditor    expected-clash rules (cls-rules.js)
//   mountWeightsEditor  class-pair priority weights (cls-severity.js)
// Used in two places:
//   - IFCScope, Model Coordination area (standalone: the clash store's
//     own lists; opened from project-core: read-only)
//   - project-core, Settings > Clash rules (admins; members read-only)
//
// Each row reads as a sentence (cls-rule-sentence.js); clicking a word
// opens an editor for that part only, below the row. The editor owns
// only view state (open row, open word, the draft, menus). The caller
// owns the list: every change goes to onChange(newList) and the caller
// calls update() with the stored result.
//
//   const ed = mountRulesEditor(el, opts);   ed.update(opts)
//   const ew = mountWeightsEditor(el, opts); ew.update(opts)
//   opts = {
//     rules | weights:  the list (normalized shape; hits optional)
//     readOnly:   no editing controls, switches disabled
//     note:       text shown above the list (why read-only, unsigned...)
//     t:          (key, fallback, vars) -> text (caller's dictionary)
//     liveCount:  (row) -> number | null   (null: no clash data here)
//     classOptions: IFC classes found in the clash results (suggested first)
//     showHits:   show the per-row clash count
//     onShow:     (row) -> void, optional: "Show" link next to the count
//     onChange:   (list) -> void
//   }
// Styles: one scoped stylesheet injected on first mount (ensureEditorStyle,
// also used by the Model Coordination cards). Icons are Lucide.
// ============================================================

import {
  BUILTIN_RULES, normalizeRule, ruleFromTemplate, defaultRules, ruleHasSides, newRuleId,
} from "./cls-rules.js";
import { DEFAULT_WEIGHTS, normalizeWeightRow, defaultWeights } from "./cls-severity.js";
import { isClashableClass } from "./cls-store.js";
import {
  ruleSentence, weightSentence, sentenceText, sideOf, sidePatch, sideEmpty,
  sideLabel, sideClassHint, sideClassList, groupName, weightWord, sideChoices,
} from "./cls-rule-sentence.js";

export const CLS_RULES_EDITOR_BUILD = 6; // v6: sentence editor (rows as sentences, word editors, menu, add menu, More options, Show link, injected styles); v5: "Any element" on the inner side; v4: shared list-editor core, weights editor; v3: lookup-table suggestions; v2: IFC class names, additional classes; v1: first editor

/* global lookupEntities */
// IFC class list from js/lookup-tables/lookup-bim.js (a classic script on
// both pages; lookupEntities is a global const, not a window property).
// Its curated part comes first; the alphabetical rest starts at
// IFCACTIONREQUEST. Only 3D element classes are suggested. No table
// loaded: no suggestions from it and no spelling hints.
const LOOKUP_REST_FIRST = "IFCACTIONREQUEST";
// curated entries that never clash: abstract element, site, openings (left
// out of runs), placements, geometry, ports and circuits
const NOT_CLASH_ELEMENT = /^IFC(ELEMENT|SITE|OPENINGELEMENT|LOCALPLACEMENT|AXIS\dPLACEMENT\w*|CARTESIANPOINT|POLYLINE|EXTRUDEDAREASOLID|PRODUCTDEFINITIONSHAPE|SHAPEREPRESENTATION|DISTRIBUTIONPORT|DISTRIBUTIONCIRCUIT)$/;
let _catalog;
function ifcCatalog() {
  if (_catalog !== undefined) return _catalog;
  let list = null;
  try { list = typeof lookupEntities !== "undefined" && Array.isArray(lookupEntities) ? lookupEntities : null; } catch (e) { list = null; }
  if (!list) return (_catalog = null);
  const cut = list.indexOf(LOOKUP_REST_FIRST);
  const main = (cut > 0 ? list.slice(0, cut) : list).filter((c) => isClashableClass(c) && !NOT_CLASH_ELEMENT.test(c));
  _catalog = { main, all: new Set(list) };
  return _catalog;
}
const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const icon = (name, size = 14) => `<i data-lucide="${name}" style="width:${size}px;height:${size}px" class="pointer-events-none shrink-0"></i>`;
const IFC_NAME = /^ifc[a-z0-9_]+$/i;

// ============================================================
// scoped stylesheet (viewer and project-core). The viewer's Tailwind build
// does not generate new utility classes, so the editor brings its own.
// Light values follow the slate palette; dark values the theme.css set
// (#171717 canvas, #262626 surface, #404040 border, #60a5fa accent).
// ============================================================
const STYLE_ID = "cre-style";
const CSS = `
.cre-card{border:1px solid #e2e8f0;border-radius:10px;background:#fff}
.cre-card-head{display:flex;align-items:center;gap:8px;width:100%;padding:8px 12px;font-size:12px;font-weight:600;color:#334155;text-align:left;background:none;border:0;cursor:pointer;border-radius:10px}
.cre-card-head:hover{background:#f8fafc}
.cre-card-head .cre-sum{font-weight:400;color:#94a3b8;font-size:11px}
.cre-chev{color:#94a3b8;transition:transform .15s}
.cre-card.cre-open > .cre-card-head .cre-chev{transform:rotate(90deg)}
.cre-card-body{border-top:1px solid #f1f5f9}
.cre-opt-row{display:flex;align-items:center;gap:10px;padding:8px 12px;font-size:12px;color:#334155;border-top:1px solid #f1f5f9}
.cre-opt-row:first-child{border-top:0}
.cre-opt-row > .cre-opt-label{flex:1;min-width:0}
.cre-tools{display:flex;gap:6px;justify-content:flex-end;align-items:center;padding:6px 12px;position:relative}
.cre-btn{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:11px;color:#475569;background:#fff;cursor:pointer;white-space:nowrap}
.cre-btn:hover{background:#f8fafc;border-color:#94a3b8}
.cre-btn-primary{background:#0f172a;color:#fff;border-color:#0f172a}
.cre-btn-primary:hover{background:#1e293b;border-color:#1e293b}
.cre-row{position:relative;display:flex;align-items:flex-start;gap:10px;padding:8px 12px;border-top:1px solid #f1f5f9;font-size:12px}
.cre-row.cre-editing{background:#f8fafc}
.cre-switch{appearance:none;-webkit-appearance:none;flex:none;width:28px;height:16px;border-radius:8px;margin:4px 0 0;cursor:pointer;background:radial-gradient(circle at 8px 50%,#fff 5px,transparent 5.5px),#cbd5e1;transition:background .15s;border:0}
.cre-switch:checked{background:radial-gradient(circle at 20px 50%,#fff 5px,transparent 5.5px),#0f172a}
.cre-switch:disabled{opacity:.5;cursor:default}
.cre-switch:focus-visible,.cre-tok:focus-visible,.cre-chip:focus-visible,.cre-btn:focus-visible{outline:2px solid #2563eb;outline-offset:1px}
.cre-sentence{flex:1;min-width:0;line-height:2.1;color:#475569}
.cre-name{display:block;font-weight:600;color:#334155;line-height:1.4}
.cre-tok{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#0f172a;font-size:12px;line-height:1.6;cursor:pointer;max-width:100%;vertical-align:baseline}
.cre-tok:hover{border-color:#64748b}
span.cre-tok{cursor:default}
span.cre-tok:hover{border-color:#cbd5e1}
.cre-tok.cre-active{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15)}
.cre-tok.cre-empty{border-style:dashed;color:#94a3b8}
.cre-cls{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;color:#64748b}
.cre-result{font-weight:600;color:#6d28d9}
.cre-w-high{color:#b91c1c}
.cre-w-low{color:#64748b}
.cre-mark{display:inline-block;font-size:10px;line-height:1.4;color:#64748b;border:1px dashed #cbd5e1;border-radius:4px;padding:0 4px;margin-left:4px;vertical-align:middle}
.cre-count{flex:none;font-size:11px;color:#64748b;white-space:nowrap;margin-top:4px}
.cre-link{color:#2563eb;cursor:pointer;background:none;border:0;padding:0;font-size:11px}
.cre-link:hover{text-decoration:underline}
.cre-icon-btn{flex:none;display:inline-flex;padding:3px;border-radius:5px;color:#94a3b8;background:none;border:0;cursor:pointer;margin-top:1px}
.cre-icon-btn:hover{color:#334155;background:#f1f5f9}
.cre-menu{position:absolute;right:8px;top:30px;z-index:45;min-width:170px;background:#fff;border:1px solid #e2e8f0;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12);padding:4px}
.cre-menu button{display:flex;width:100%;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;font-size:12px;color:#334155;text-align:left;background:none;border:0;cursor:pointer}
.cre-menu button:hover{background:#f1f5f9}
.cre-menu button:disabled{opacity:.4;cursor:default;background:none}
.cre-menu .cre-danger{color:#b91c1c}
.cre-menu .cre-sep{height:1px;background:#f1f5f9;margin:4px 0}
.cre-add-menu{left:auto;right:12px;top:32px;max-width:min(420px,90vw)}
.cre-add-menu button{align-items:flex-start;white-space:normal;line-height:1.4}
.cre-edit{margin:0 12px 10px 50px;padding:10px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;font-size:12px;color:#334155}
.cre-label{font-size:11px;color:#64748b;margin:0 0 6px}
.cre-input{width:100%;box-sizing:border-box;padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;background:#fff;color:#0f172a}
.cre-input:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15)}
.cre-num{width:80px;text-align:right}
.cre-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.cre-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border:1px solid #cbd5e1;border-radius:999px;font-size:12px;background:#fff;color:#334155;cursor:pointer;line-height:1.5}
.cre-chip:hover{border-color:#64748b}
.cre-chip.cre-on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.cre-chip.cre-unknown{background:#fffbeb;border-color:#fcd34d;color:#92400e}
.cre-chip .cre-cls{font-size:10px}
.cre-chip-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}
.cre-field{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;font-size:12px}
.cre-more-toggle{display:inline-flex;align-items:center;gap:4px;margin-top:10px;font-size:11px;color:#64748b;background:none;border:0;padding:0;cursor:pointer}
.cre-more-toggle:hover{color:#334155}
.cre-more-toggle.cre-open .cre-chev{transform:rotate(90deg)}
.cre-more{margin-top:6px;padding-top:8px;border-top:1px solid #f1f5f9}
.cre-check{display:flex;align-items:flex-start;gap:6px;margin-top:8px;cursor:pointer}
.cre-check input{accent-color:#0f172a;margin-top:2px}
.cre-foot{display:flex;align-items:center;gap:8px;margin-top:12px}
.cre-live{flex:1;color:#6d28d9;font-weight:600;font-size:11px}
.cre-warn{flex:1;color:#b45309;font-size:11px}
.cre-note{font-size:11px;color:#94a3b8;font-style:italic;padding:6px 12px 0}
.cre-hint{font-size:11px;color:#94a3b8;padding:4px 12px}
.cre-hints{padding:4px 0 8px;border-top:1px solid #f1f5f9}
.cre-none{font-size:11px;color:#94a3b8;font-style:italic;padding:8px 12px;border-top:1px solid #f1f5f9}
html.dark .cre-card{background:#262626;border-color:#404040}
html.dark .cre-card-head{color:#e5e5e5}
html.dark .cre-card-head:hover{background:#2e2e2e}
html.dark .cre-card-head .cre-sum,html.dark .cre-chev,html.dark .cre-note,html.dark .cre-hint,html.dark .cre-none{color:#a3a3a3}
html.dark :is(.cre-card-body,.cre-row,.cre-opt-row,.cre-more,.cre-hints,.cre-none){border-color:#404040}
html.dark .cre-opt-row{color:#e5e5e5}
html.dark .cre-row.cre-editing{background:#1f1f1f}
html.dark .cre-btn{background:#262626;border-color:#525252;color:#d4d4d4}
html.dark .cre-btn:hover{background:#404040}
html.dark .cre-btn-primary{background:#2563eb;border-color:#2563eb;color:#fff}
html.dark .cre-btn-primary:hover{background:#1d4ed8}
html.dark .cre-switch{background:radial-gradient(circle at 8px 50%,#e5e5e5 5px,transparent 5.5px),#525252}
html.dark .cre-switch:checked{background:radial-gradient(circle at 20px 50%,#fff 5px,transparent 5.5px),#60a5fa}
html.dark .cre-sentence{color:#a3a3a3}
html.dark .cre-name{color:#e5e5e5}
html.dark .cre-tok{background:#171717;border-color:#525252;color:#e5e5e5}
html.dark .cre-tok:hover{border-color:#a3a3a3}
html.dark span.cre-tok:hover{border-color:#525252}
html.dark .cre-tok.cre-active{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.2)}
html.dark .cre-cls,html.dark .cre-count,html.dark .cre-label,html.dark .cre-more-toggle,html.dark .cre-mark{color:#a3a3a3}
html.dark .cre-mark{border-color:#525252}
html.dark .cre-result{color:#c4b5fd}
html.dark .cre-w-high{color:#fca5a5}
html.dark .cre-link{color:#60a5fa}
html.dark .cre-icon-btn:hover{color:#e5e5e5;background:#404040}
html.dark .cre-menu{background:#262626;border-color:#404040}
html.dark .cre-menu button{color:#e5e5e5}
html.dark .cre-menu button:hover{background:#404040}
html.dark .cre-menu .cre-danger{color:#fca5a5}
html.dark .cre-menu .cre-sep{background:#404040}
html.dark .cre-edit{background:#262626;border-color:#404040;color:#e5e5e5}
html.dark .cre-input{background:#171717;border-color:#525252;color:#e5e5e5}
html.dark .cre-chip{background:#171717;border-color:#525252;color:#d4d4d4}
html.dark .cre-chip.cre-on{background:rgba(59,130,246,.16);border-color:#3b82f6;color:#93c5fd}
html.dark .cre-chip.cre-unknown{background:rgba(245,158,11,.14);border-color:#b45309;color:#fcd34d}
html.dark .cre-check input{accent-color:#60a5fa}
html.dark .cre-live{color:#c4b5fd}
html.dark .cre-warn{color:#fcd34d}
`;
/** Inject the editor / card stylesheet once per page. */
export function ensureEditorStyle() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}

// ============================================================
// list-editor core
// ------------------------------------------------------------
// spec = {
//   items(o), normalize(x), valid(d), sentence(item) -> parts,
//   emptyText: [key, fb]   empty side text ("?" / "Anything")
//   blank(), fromTemplate(id), defaults(), duplicate(item),
//   templates: [{ id, item }], firstWord: side to open on a blank row,
//   sides: { side: { label: [key, fb], any?: true, size?: true } },
//   moreHtml(d, t, esc) -> html, readMore(q) -> partial, markers(item, t) -> [text]
//   text: { add, reset, resetTip, resetConfirm, none, hints, delConfirm,
//           newItem, live, hitsTip, needSides, done, copy }  each [key, fb]
// }
// ============================================================
function mountListEditor(root, initial, spec) {
  ensureEditorStyle();
  let o = { ...initial };
  let openId = null;    // id of the row being edited
  let draft = null;     // normalized copy being edited
  let isNew = false;    // the draft joins the list only on Done
  let word = null;      // open word: a side, "relation", "weight" or "more"
  let moreOpen = false; // "More options" unfolded
  let menuId = null;    // row whose "⋯" menu is open
  let addOpen = false;  // "Add" menu open
  let query = "";       // side picker search text
  let countTimer = null;

  const t = (k, fb, v) => (o.t ? o.t(k, fb, v) : String(fb).replace(/\{(\w+)\}/g, (m, n) => (v && n in v ? v[n] : m)));
  const tx = (pair, v) => t(pair[0], pair[1], v);
  const items = () => spec.items(o) || [];
  const emptyText = () => tx(spec.emptyText);
  const textOf = (item) => sentenceText(spec.sentence(item), t, emptyText());
  const nameOf = (item) => (item.nameKey ? t(item.nameKey, item.name) : item.name) || textOf(item);
  const ro = () => !!o.readOnly;

  // ---- sentence words ----
  function sideWord(p, editing) {
    const s = { groups: p.groups, classes: p.classes, any: p.any };
    const empty = sideEmpty(s);
    const label = sideLabel(s, t, emptyText());
    const hint = sideClassHint(s);
    const tip = empty ? "" : sideClassList(s).join(", ");
    const cls = `cre-tok${empty ? " cre-empty" : ""}${editing && word === p.side ? " cre-active" : ""}`;
    const inner = `${esc(label)}${hint ? ` <span class="cre-cls">${esc(hint)}</span>` : ""}`;
    return ro()
      ? `<span class="${cls}" title="${esc(tip)}">${inner}</span>`
      : `<button type="button" class="${cls}" data-cre-word="${p.side}" title="${esc(tip)}">${inner}${icon("chevron-down", 12)}</button>`;
  }
  function plainWord(kind, label, extraCls, editing, openAs = kind) {
    const cls = `cre-tok ${extraCls || ""}${editing && word === openAs ? " cre-active" : ""}`;
    return ro()
      ? `<span class="${cls}">${esc(label)}</span>`
      : `<button type="button" class="${cls}" data-cre-word="${openAs}">${esc(label)}</button>`;
  }
  function sentenceHtml(item, editing) {
    return spec.sentence(item).map((p) => {
      if (p.kind === "side") return sideWord(p, editing);
      if (p.kind === "size") return plainWord("size", t("clsRuleWordUpTo", "up to {mm} mm", { mm: p.mm }), "", editing, "inner");
      if (p.kind === "relation")
        return plainWord("relation", p.value === "any" ? t("clsRuleWordInsideOrCrossing", "inside or crossing") : t("clsRuleWordFullyInside", "fully inside"), "", editing);
      if (p.kind === "weight") return plainWord("weight", weightWord(p.value, t), `cre-w-${p.value}`, editing);
      if (p.word === "against") return `<span>${esc(t("clsWeightWordAgainst", "against"))}</span>`;
      if (p.word === "priority") return `<span>→ ${esc(t("clsWeightWordPriority", "priority"))}</span>`;
      return `<span class="cre-result">→ ${esc(t("clsRuleWordExpected", "Expected"))}</span>`;
    }).join(" ");
  }

  // ---- one row ----
  function rowHtml(r, i, n) {
    const editing = openId === r.id && !isNew;
    const shown = editing ? draft : r;
    const custom = !shown.nameKey && shown.name;
    const markers = (spec.markers?.(shown, t) || []).map((m) => `<span class="cre-mark">${esc(m)}</span>`).join("");
    const hits = o.showHits
      ? `<span class="cre-count" title="${esc(tx(spec.text.hitsTip))}">${esc((r.hits || 0) === 1 ? t("clsRuleClashOne", "1 clash") : t("clsRuleClashes", "{n} clashes", { n: r.hits || 0 }))}${o.onShow && r.hits ? ` · <button type="button" class="cre-link" data-cre-show="${i}" title="${esc(t("clsRuleShowTip", "Show these clashes in the clash list"))}">${esc(t("clsRuleShow", "Show"))}</button>` : ""}</span>`
      : "";
    const menu = menuId === r.id && !ro() ? `<div class="cre-menu" role="menu">
        <button type="button" data-cre-act="rename" data-cre-i="${i}">${icon("pencil")} ${esc(t("clsRuleRename", "Rename"))}</button>
        <button type="button" data-cre-act="duplicate" data-cre-i="${i}">${icon("copy")} ${esc(t("clsRuleDuplicate", "Duplicate"))}</button>
        <button type="button" data-cre-act="up" data-cre-i="${i}" ${i === 0 ? "disabled" : ""}>${icon("arrow-up")} ${esc(t("clsRuleUp", "Move up"))}</button>
        <button type="button" data-cre-act="down" data-cre-i="${i}" ${i === n - 1 ? "disabled" : ""}>${icon("arrow-down")} ${esc(t("clsRuleDown", "Move down"))}</button>
        <div class="cre-sep"></div>
        <button type="button" class="cre-danger" data-cre-act="delete" data-cre-i="${i}">${icon("trash-2")} ${esc(t("clsRuleDelete", "Delete"))}</button>
      </div>` : "";
    return `<div class="cre-row${editing ? " cre-editing" : ""}" data-cre-row="${i}">
        <input type="checkbox" class="cre-switch" role="switch" data-cre-on="${i}" ${r.on ? "checked" : ""} ${ro() ? "disabled" : ""}
          aria-label="${esc(nameOf(r))}" title="${esc(r.on ? t("clsRuleOnTip", "On: click to turn off") : t("clsRuleOffTip", "Off: click to turn on"))}">
        <div class="cre-sentence" title="${esc(custom ? "" : nameOf(shown))}">${custom ? `<span class="cre-name">${esc(shown.name)}</span>` : ""}${sentenceHtml(shown, editing)}${markers}</div>
        ${hits}
        ${ro() ? "" : `<button type="button" class="cre-icon-btn" data-cre-menu="${i}" aria-haspopup="menu" title="${esc(t("clsRuleMenu", "More actions"))}">${icon("ellipsis", 16)}</button>`}
        ${menu}
      </div>${editing ? editHtml() : ""}`;
  }

  // ---- the word editor (below the row) ----
  function sidePicker(side) {
    const def = spec.sides[side];
    const s = sideOf(draft, side);
    const cat = ifcCatalog();
    const unknown = (c) => !!cat && !cat.all.has(c) && !(o.classOptions || []).includes(c);
    const sel = [
      ...(def.any ? [`<button type="button" class="cre-chip${s.any ? " cre-on" : ""}" data-cre-any>${s.any ? icon("check", 12) : ""}${esc(t("clsRuleAnyElement", "Any element"))}</button>`] : []),
    ];
    if (!s.any) {
      for (const f of s.groups) sel.push(`<button type="button" class="cre-chip cre-on" data-cre-drop-group="${esc(f)}" title="${esc(t("clsRuleRemoveTip", "Remove"))}">${esc(groupName(f, t))} <span class="cre-cls">${esc(sideClassHint({ groups: [f], classes: [], any: false }))}</span>${icon("x", 12)}</button>`);
      for (const c of s.classes) sel.push(`<button type="button" class="cre-chip cre-chip-mono ${unknown(c) ? "cre-unknown" : "cre-on"}" data-cre-drop-class="${esc(c)}" title="${esc(unknown(c) ? t("clsRuleUnknownClass", "Not in the IFC class list: check the spelling") : t("clsRuleRemoveTip", "Remove"))}">${esc(c)}${icon("x", 12)}</button>`);
    }
    const size = def.size
      ? `<div class="cre-field"><span>${esc(t("clsRuleMaxSize", "Inner size up to"))}</span>
          <input type="number" min="0" step="1" class="cre-input cre-num" data-cre-size value="${draft.maxSizeMm ?? ""}" placeholder="${esc(t("clsRuleNoLimit", "no limit"))}"> mm</div>`
      : "";
    return `<p class="cre-label">${esc(tx(def.label))}${def.emptyHint ? ` · ${esc(tx(def.emptyHint))}` : ""}</p>
      <div class="cre-chips" style="margin-top:0">${sel.join("") || `<span class="cre-label" style="margin:0">${esc(emptyText())}</span>`}</div>
      ${s.any ? "" : `<input class="cre-input" style="margin-top:8px" data-cre-search="${side}" value="${esc(query)}" placeholder="${esc(t("clsRuleSearchPh", "Search a group or an IFC class"))}" autocomplete="off">
      <div class="cre-chips" data-cre-suggest>${suggestHtml(side)}</div>`}
      ${size}`;
  }
  // suggestion chips for the open side (redrawn alone while typing)
  function suggestHtml(side) {
    const s = sideOf(draft, side);
    const cat = ifcCatalog();
    // empty search: groups plus a few classes (clash-result classes first);
    // typing widens the class list
    const ch = sideChoices(query, { t, classOptions: o.classOptions || [], catalog: cat ? cat.main : [], exclude: s.classes, max: String(query).trim() ? 24 : 8 });
    const groups = ch.groups.filter((f) => !s.groups.includes(f))
      .map((f) => `<button type="button" class="cre-chip" data-cre-pick-group="${esc(f)}">${icon("plus", 12)}${esc(groupName(f, t))} <span class="cre-cls">${esc(sideClassHint({ groups: [f], classes: [], any: false }))}</span></button>`);
    const classes = ch.classes.map((c) => `<button type="button" class="cre-chip cre-chip-mono" data-cre-pick-class="${esc(c)}">${icon("plus", 12)}${esc(c)}</button>`);
    const typed = String(query || "").trim().toUpperCase();
    const free = typed && IFC_NAME.test(typed) && !ch.classes.includes(typed) && !s.classes.includes(typed)
      ? [`<button type="button" class="cre-chip cre-chip-mono${cat && !cat.all.has(typed) ? " cre-unknown" : ""}" data-cre-pick-class="${esc(typed)}">${icon("plus", 12)}${esc(typed)}</button>`]
      : [];
    const all = [...groups, ...free, ...classes];
    return all.length ? all.join("") : `<span class="cre-label" style="margin:0">${esc(t("clsRuleNoMatch", "No match. Type a full IFC class name, e.g. IFCCOVERING."))}</span>`;
  }
  function choiceRow(attr, options, current) {
    return `<div class="cre-chips" style="margin-top:0">${options.map(([v, label, tip]) =>
      `<button type="button" class="cre-chip${v === current ? " cre-on" : ""}" ${attr}="${v}" title="${esc(tip || "")}">${v === current ? icon("check", 12) : ""}${esc(label)}</button>`).join("")}</div>`;
  }
  function wordHtml() {
    if (spec.sides[word]) return sidePicker(word);
    if (word === "relation")
      return `<p class="cre-label">${esc(t("clsRuleRelation", "Relation"))}</p>` + choiceRow("data-cre-rel", [
        ["embedded", t("clsRuleWordFullyInside", "fully inside"), t("clsRuleInsideTip", "Matches clashes tagged \"inside\" in the clash list")],
        ["any", t("clsRuleWordInsideOrCrossing", "inside or crossing"), t("clsRuleAnyTip", "Matches clashes inside or crossing")],
      ], draft.relation);
    if (word === "weight")
      return `<p class="cre-label">${esc(t("clsWeightLevel", "Priority"))} · ${esc(t("clsWeightTagTip", "Raise moves the priority one level up, Lower one level down"))}</p>` + choiceRow("data-cre-weight", [
        ["high", weightWord("high", t)], ["medium", weightWord("medium", t)], ["low", weightWord("low", t)],
      ], draft.weight);
    return "";
  }
  function editHtml() {
    const ok = spec.valid(draft);
    const live = o.liveCount ? `<span class="cre-live" data-cre-live></span>` : `<span class="cre-live"></span>`;
    return `<div class="cre-edit" data-cre-edit>
        ${isNew ? `<p class="cre-label" style="font-weight:600">${esc(tx(spec.text.newItem))}</p>` : ""}
        ${wordHtml()}
        <button type="button" class="cre-more-toggle${moreOpen ? " cre-open" : ""}" data-cre-more>${icon("chevron-right", 12).replace("shrink-0", "shrink-0 cre-chev")}${esc(t("clsRuleMoreOptions", "More options"))}</button>
        ${moreOpen ? `<div class="cre-more">${spec.moreHtml(draft, t, esc)}</div>` : ""}
        <div class="cre-foot">
          ${ok ? live : `<span class="cre-warn">${esc(tx(spec.text.needSides))}</span>`}
          <button type="button" class="cre-btn" data-cre-cancel>${esc(t("clsCancel", "Cancel"))}</button>
          <button type="button" class="cre-btn cre-btn-primary" data-cre-done>${icon("check", 12)}${esc(t("clsRuleDone", "Done"))}</button>
        </div>
      </div>`;
  }

  // ---- whole list ----
  function render() {
    const list = items();
    const addMenu = addOpen && !ro() ? `<div class="cre-menu cre-add-menu" role="menu">
        ${spec.templates.map((tp) => `<button type="button" data-cre-add-tpl="${esc(tp.id)}">${icon("file-plus", 14)}<span>${esc(textOf(tp.item))}</span></button>`).join("")}
        <div class="cre-sep"></div>
        <button type="button" data-cre-add-tpl="__blank">${icon("plus", 14)}<span>${esc(t("clsRuleBlankRow", "Blank"))}</span></button>
      </div>` : "";
    const tools = ro() ? "" : `<div class="cre-tools">
        <button type="button" class="cre-btn" data-cre-reset title="${esc(tx(spec.text.resetTip))}">${icon("rotate-ccw", 12)}${esc(t("clsRuleReset", "Reset to defaults"))}</button>
        <button type="button" class="cre-btn" data-cre-add aria-haspopup="menu">${icon("plus", 12)}${esc(tx(spec.text.add))}</button>
        ${addMenu}
      </div>`;
    const rows = list.length
      ? list.map((r, i) => rowHtml(r, i, list.length)).join("")
      : (isNew ? "" : `<p class="cre-none">${esc(tx(spec.text.none))}</p>`);
    const newRow = isNew && draft ? `<div class="cre-row cre-editing"><span style="width:28px;flex:none"></span>
        <div class="cre-sentence">${sentenceHtml(draft, true)}</div></div>${editHtml()}` : "";
    const hints = spec.text.hints.filter((h) => !h[2] || list.length > 1).map((h) => `<p class="cre-hint">${esc(tx(h))}</p>`).join("");
    const focus = captureFocus();
    root.innerHTML = (o.note ? `<p class="cre-note">${esc(o.note)}</p>` : "") + tools + rows + newRow +
      (hints ? `<div class="cre-hints">${hints}</div>` : "");
    window.lucide?.createIcons?.();
    restoreFocus(focus);
    scheduleCount();
  }
  // keep the caret in the field being typed into across a redraw
  function captureFocus() {
    const a = document.activeElement;
    if (!a || !root.contains(a)) return null;
    for (const k of ["data-cre-search", "data-cre-size", "data-cre-name", "data-cre-itags", "data-cre-htags"])
      if (a.hasAttribute(k)) return { sel: `[${k}]`, pos: a.selectionStart ?? null };
    return null;
  }
  function restoreFocus(f) {
    if (!f) return;
    const el = root.querySelector(f.sel);
    if (!el) return;
    el.focus();
    try { if (f.pos != null) el.setSelectionRange(f.pos, f.pos); } catch (e) { /* number inputs */ }
  }

  // live count of the draft (throttled: big projects have many clashes)
  function scheduleCount() {
    if (!draft || !o.liveCount) return;
    clearTimeout(countTimer);
    countTimer = setTimeout(() => {
      const el = root.querySelector("[data-cre-live]");
      if (!el || !draft) return;
      const n = o.liveCount(draft);
      el.textContent = n == null ? "" : tx(spec.text.live, { n });
    }, 150);
  }

  const emit = (list) => o.onChange?.(list.map((r) => {
    const { hits, ...plain } = r; // hits are display data, never stored
    void hits;
    return plain;
  }));
  const listCopy = () => items().map((r) => ({ ...r }));
  const closeEdit = () => { openId = null; draft = null; isNew = false; word = null; moreOpen = false; query = ""; };
  function openRow(r, w) {
    if (openId !== r.id || isNew) { draft = spec.normalize(r); isNew = false; moreOpen = false; }
    openId = r.id;
    word = w;
    query = "";
  }
  // fields typed into (name, size, tags, fittings) -> draft, no redraw
  function readFields() {
    const q = (s) => root.querySelector(s);
    const patch = spec.readMore ? spec.readMore(q) : {};
    const size = q("[data-cre-size]");
    if (size) patch.maxSizeMm = size.value;
    const name = q("[data-cre-name]");
    if (name) {
      const typed = String(name.value || "").trim();
      const keep = draft.nameKey && typed === t(draft.nameKey, draft.name);
      patch.name = keep ? draft.name : typed;
      patch.nameKey = keep ? draft.nameKey : undefined;
    }
    draft = spec.normalize({ ...draft, ...patch });
  }
  function setSide(side, s) {
    draft = spec.normalize({ ...draft, ...sidePatch(side, s) });
  }
  function addToSide(side, kind, v) {
    const s = sideOf(draft, side);
    if (kind === "group" && !s.groups.includes(v)) s.groups = [...s.groups, v];
    if (kind === "class") {
      const u = String(v || "").trim().toUpperCase();
      if (!IFC_NAME.test(u)) return false;
      if (!s.classes.includes(u)) s.classes = [...s.classes, u];
    }
    s.any = false;
    setSide(side, s);
    return true;
  }
  function done() {
    readFields();
    if (!spec.valid(draft)) { render(); return; }
    const list = isNew
      ? [...listCopy(), draft]
      : listCopy().map((r) => (r.id === draft.id ? { ...draft, on: r.on } : r));
    closeEdit();
    emit(list);
  }

  // ---- events ----
  root.addEventListener("change", (e) => {
    if (ro()) return;
    const on = e.target.closest("[data-cre-on]");
    if (on) {
      const list = listCopy();
      const r = list[Number(on.dataset.creOn)];
      if (r) { r.on = on.checked; emit(list); }
      return;
    }
    if (e.target.closest("[data-cre-edit]")) { readFields(); scheduleCount(); if (e.target.matches("input[type=checkbox]")) render(); }
  });
  root.addEventListener("input", (e) => {
    if (ro() || !draft) return;
    const s = e.target.closest("[data-cre-search]");
    if (s) {
      query = s.value;
      const box = root.querySelector("[data-cre-suggest]");
      if (box) { box.innerHTML = suggestHtml(s.dataset.creSearch); window.lucide?.createIcons?.(); }
      return;
    }
    if (e.target.closest("[data-cre-edit]")) { readFields(); scheduleCount(); }
  });
  root.addEventListener("keydown", (e) => {
    if (ro()) return;
    if (e.key === "Escape") {
      if (menuId || addOpen) { menuId = null; addOpen = false; render(); }
      else if (draft) { closeEdit(); render(); }
      return;
    }
    if (e.key !== "Enter" || !draft) return;
    const s = e.target.closest("[data-cre-search]");
    if (s) {
      e.preventDefault();
      const side = s.dataset.creSearch;
      const first = root.querySelector("[data-cre-suggest] [data-cre-pick-group], [data-cre-suggest] [data-cre-pick-class]");
      if (!String(query).trim()) { done(); return; }
      if (first?.dataset.crePickGroup) addToSide(side, "group", first.dataset.crePickGroup);
      else if (first?.dataset.crePickClass) addToSide(side, "class", first.dataset.crePickClass);
      else if (!addToSide(side, "class", query)) { s.classList.add("cre-unknown"); return; }
      query = "";
      render();
      return;
    }
    if (e.target.closest("[data-cre-edit] input")) { e.preventDefault(); done(); }
  });
  root.addEventListener("click", (e) => {
    const b = (a) => e.target.closest(`[${a}]`);
    let el;
    if ((el = b("data-cre-show"))) {
      const r = items()[Number(el.dataset.creShow)];
      if (r && o.onShow) o.onShow(r);
      return;
    }
    if (ro()) return;
    if ((el = b("data-cre-menu"))) {
      const r = items()[Number(el.dataset.creMenu)];
      menuId = r && menuId !== r.id ? r.id : null;
      addOpen = false;
      render();
      return;
    }
    if ((el = b("data-cre-act"))) {
      const list = listCopy();
      const i = Number(el.dataset.creI);
      const r = list[i];
      menuId = null;
      if (!r) { render(); return; }
      const act = el.dataset.creAct;
      if (act === "rename") { openRow(r, null); moreOpen = true; render(); root.querySelector("[data-cre-name]")?.focus(); return; }
      if (act === "duplicate") { list.splice(i + 1, 0, spec.duplicate(r, t)); emit(list); return; }
      if (act === "up" || act === "down") {
        const j = act === "up" ? i - 1 : i + 1;
        if (j < 0 || j >= list.length) { render(); return; }
        [list[i], list[j]] = [list[j], list[i]];
        emit(list);
        return;
      }
      if (act === "delete") {
        if (!window.confirm(tx(spec.text.delConfirm, { name: nameOf(r) }))) { render(); return; }
        if (openId === r.id) closeEdit();
        emit(list.filter((x) => x.id !== r.id));
      }
      return;
    }
    if (b("data-cre-add")) { addOpen = !addOpen; menuId = null; render(); return; }
    if ((el = b("data-cre-add-tpl"))) {
      const id = el.dataset.creAddTpl;
      addOpen = false;
      draft = id === "__blank" ? spec.blank() : spec.fromTemplate(id);
      openId = draft.id;
      isNew = true;
      word = id === "__blank" ? spec.firstWord : null;
      moreOpen = false;
      query = "";
      render();
      root.querySelector("[data-cre-search]")?.focus();
      return;
    }
    if (b("data-cre-reset")) {
      if (!window.confirm(tx(spec.text.resetConfirm))) return;
      closeEdit();
      emit(spec.defaults());
      return;
    }
    if ((el = b("data-cre-word"))) {
      const w = el.dataset.creWord;
      if (isNew) { word = w; query = ""; render(); root.querySelector("[data-cre-search]")?.focus(); return; }
      const row = el.closest("[data-cre-row]");
      const r = row ? items()[Number(row.dataset.creRow)] : null;
      if (!r) return;
      if (openId === r.id && word === w) { closeEdit(); render(); return; }
      openRow(r, w);
      menuId = null;
      render();
      root.querySelector("[data-cre-search]")?.focus();
      return;
    }
    if (!draft) {
      if ((menuId || addOpen) && !b("data-cre-menu") && !b("data-cre-add")) { menuId = null; addOpen = false; render(); }
      return;
    }
    // ---- inside the word editor ----
    const side = word && spec.sides[word] ? word : null;
    if (b("data-cre-any") && side) {
      readFields();
      const s = sideOf(draft, side);
      setSide(side, { ...s, any: !s.any });
      render();
      return;
    }
    if ((el = b("data-cre-pick-group")) && side) { readFields(); addToSide(side, "group", el.dataset.crePickGroup); query = ""; render(); root.querySelector("[data-cre-search]")?.focus(); return; }
    if ((el = b("data-cre-pick-class")) && side) { readFields(); addToSide(side, "class", el.dataset.crePickClass); query = ""; render(); root.querySelector("[data-cre-search]")?.focus(); return; }
    if ((el = b("data-cre-drop-group")) && side) {
      readFields();
      const s = sideOf(draft, side);
      setSide(side, { ...s, groups: s.groups.filter((f) => f !== el.dataset.creDropGroup) });
      render();
      return;
    }
    if ((el = b("data-cre-drop-class")) && side) {
      readFields();
      const s = sideOf(draft, side);
      setSide(side, { ...s, classes: s.classes.filter((c) => c !== el.dataset.creDropClass) });
      render();
      return;
    }
    if ((el = b("data-cre-rel"))) { readFields(); draft = spec.normalize({ ...draft, relation: el.dataset.creRel }); render(); return; }
    if ((el = b("data-cre-weight"))) { readFields(); draft = spec.normalize({ ...draft, weight: el.dataset.creWeight }); render(); return; }
    if (b("data-cre-more")) { readFields(); moreOpen = !moreOpen; render(); return; }
    if (b("data-cre-cancel")) { closeEdit(); render(); return; }
    if (b("data-cre-done")) { done(); }
  });
  // a click elsewhere on the page closes an open menu
  // (a target detached by this editor's own redraw is a click inside)
  const onDocClick = (e) => {
    if (!e.target.isConnected) return;
    if ((menuId || addOpen) && !root.contains(e.target)) { menuId = null; addOpen = false; render(); }
  };
  document.addEventListener("click", onDocClick);

  render();
  return {
    update(next) {
      o = { ...o, ...next };
      // the open row may have been deleted elsewhere
      if (openId && !isNew && !items().some((r) => r.id === openId)) closeEdit();
      if (ro()) { closeEdit(); menuId = null; addOpen = false; }
      render();
    },
  };
}

// ============================================================
// expected-clash rules
// ============================================================
const HOST_DEFAULT = ["walls", "slabs"];
const copyName = (item, t) => {
  const base = (item.nameKey ? t(item.nameKey, item.name) : item.name) || "";
  return base ? t("clsRuleCopyName", "{name} (copy)", { name: base }) : "";
};
const RULES_SPEC = {
  items: (o) => o.rules,
  normalize: normalizeRule,
  valid: ruleHasSides,
  sentence: ruleSentence,
  emptyText: ["clsRuleEmptySide", "choose…"],
  blank: () => normalizeRule({ ...ruleFromTemplate(""), host: HOST_DEFAULT }),
  fromTemplate: ruleFromTemplate,
  defaults: defaultRules,
  duplicate: (r, t) => normalizeRule({ ...r, id: newRuleId(), nameKey: undefined, name: copyName(r, t) }),
  templates: BUILTIN_RULES.map((r) => ({ id: r.id, item: normalizeRule(r) })),
  firstWord: "inner",
  sides: {
    inner: { label: ["clsRuleInner", "Element inside"], any: true, size: true },
    host: { label: ["clsRuleHost", "Host element"] },
  },
  markers(r, t) {
    const out = [];
    if (r.looseFittings && !r.innerAny) out.push(t("clsRuleLooseMarker", "+ IFC2x3 fittings"));
    if (r.innerTags?.length || r.hostTags?.length)
      out.push(t("clsRuleTagsShort", "models {inner} / {host}", { inner: r.innerTags?.join(", ") || "*", host: r.hostTags?.join(", ") || "*" }));
    return out;
  },
  moreHtml: (d, t, e) => `
      <div class="cre-field" style="margin-top:0"><span>${e(t("clsRuleName", "Name"))}</span>
        <input class="cre-input" style="flex:1;min-width:160px" data-cre-name maxlength="120" value="${e(d.nameKey ? t(d.nameKey, d.name) : d.name)}" placeholder="${e(t("clsRuleNamePh", "Optional: the sentence is used"))}"></div>
      <label class="cre-check"><input type="checkbox" data-cre-loose ${d.looseFittings ? "checked" : ""}>
        <span>${e(t("clsRuleLoose", "Also count unclassified fittings (IFC2x3 elbows, tees with no pipe or duct hint)"))}</span></label>
      <div class="cre-field"><span>${e(t("clsRuleInnerTags", "Inner models"))}</span>
        <input class="cre-input" style="width:130px" data-cre-itags value="${e(d.innerTags.join(", "))}" placeholder="${e(t("clsRuleAnyModel", "any, e.g. SAN, MEP"))}">
        <span>${e(t("clsRuleHostTags", "Host models"))}</span>
        <input class="cre-input" style="width:130px" data-cre-htags value="${e(d.hostTags.join(", "))}" placeholder="${e(t("clsRuleAnyModel", "any, e.g. SAN, MEP"))}"></div>`,
  readMore: (q) => {
    const p = {};
    if (q("[data-cre-loose]")) p.looseFittings = !!q("[data-cre-loose]").checked;
    if (q("[data-cre-itags]")) p.innerTags = q("[data-cre-itags]").value;
    if (q("[data-cre-htags]")) p.hostTags = q("[data-cre-htags]").value;
    return p;
  },
  text: {
    add: ["clsRuleAddBtn", "Add rule"],
    resetTip: ["clsRuleResetTip", "Replace the list with the built-in rules"],
    resetConfirm: ["clsRuleResetConfirm", "Replace all rules with the built-in defaults?"],
    none: ["clsRulesNone", "No rules. Every clash stays New until someone decides."],
    hints: [
      ["clsRulesHint", "Rules only mark New clashes, never a status set by a person. Turning a rule off returns its clashes to New."],
      ["clsRulesOrderHint", "The first matching rule in the list wins.", true],
    ],
    delConfirm: ["clsRuleDeleteConfirm", "Delete the rule \"{name}\"? Its clashes go back to New."],
    newItem: ["clsRuleNew", "New rule"],
    live: ["clsRuleLive", "Matches {n} clash(es) now"],
    hitsTip: ["clsRuleHitsTip", "Clashes this rule currently marks Expected"],
    needSides: ["clsRuleNeedFam", "Pick at least one inner and one host class."],
  },
};

export function mountRulesEditor(root, opts) {
  return mountListEditor(root, opts, RULES_SPEC);
}

// ============================================================
// class-pair weights (priority)
// ============================================================
const WEIGHTS_SPEC = {
  items: (o) => o.weights,
  normalize: normalizeWeightRow,
  valid: (d) => !!(d.aGroups.length || d.aClasses.length || d.bGroups.length || d.bClasses.length),
  sentence: weightSentence,
  emptyText: ["clsRuleAnything", "Anything"],
  blank: () => normalizeWeightRow({ weight: "high" }),
  fromTemplate: (id) => {
    const tpl = DEFAULT_WEIGHTS.find((w) => w.id === id);
    return normalizeWeightRow(tpl ? { ...tpl, id: undefined } : { weight: "high" });
  },
  defaults: defaultWeights,
  duplicate: (w, t) => normalizeWeightRow({ ...w, id: undefined, nameKey: undefined, name: copyName(w, t) }),
  templates: DEFAULT_WEIGHTS.map((w) => ({ id: w.id, item: normalizeWeightRow(w) })),
  firstWord: "a",
  sides: {
    a: { label: ["clsWeightSideA", "Element"], emptyHint: ["clsWeightEmptyHint", "empty = anything"] },
    b: { label: ["clsWeightSideB", "Against"], emptyHint: ["clsWeightEmptyHint", "empty = anything"] },
  },
  moreHtml: (d, t, e) => `
      <div class="cre-field" style="margin-top:0"><span>${e(t("clsRuleName", "Name"))}</span>
        <input class="cre-input" style="flex:1;min-width:160px" data-cre-name maxlength="120" value="${e(d.nameKey ? t(d.nameKey, d.name) : d.name)}" placeholder="${e(t("clsRuleNamePh", "Optional: the sentence is used"))}"></div>`,
  text: {
    add: ["clsWeightAddBtn", "Add row"],
    resetTip: ["clsWeightResetTip", "Replace the table with the built-in weights"],
    resetConfirm: ["clsWeightResetConfirm", "Replace all weights with the built-in defaults?"],
    none: ["clsWeightsNone", "No weights: priority comes from depth only."],
    hints: [
      ["clsWeightsHint", "Priority starts from depth (up to 10 mm Low, up to 30 mm Medium, deeper High). Raise moves it one level up, Lower one level down."],
      ["clsWeightsOrderHint", "The first matching row wins. Side order does not matter; an empty side means anything.", true],
    ],
    delConfirm: ["clsWeightDeleteConfirm", "Delete the weight \"{name}\"?"],
    newItem: ["clsWeightNew", "New weight"],
    live: ["clsWeightLive", "Applies to {n} clash(es) now"],
    hitsTip: ["clsWeightHitsTip", "Clashes whose priority this row sets"],
    needSides: ["clsWeightNeedSide", "Pick a class on at least one side."],
  },
};

export function mountWeightsEditor(root, opts) {
  return mountListEditor(root, opts, WEIGHTS_SPEC);
}

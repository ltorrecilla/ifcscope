// ============================================================
// ins-custom-panel.js: Model Insights Custom view (P20 C4)
// ============================================================
// The "Custom" view of ins-panel.js (D44): a setup bar (saved setups,
// models, classes, group by, then by, values), totals, a donut with bars
// for level 1, the group table (level 2 rows open under level 1) and the
// Data quality list. ins-panel.js owns the head, the mode switch and the
// 3D link; this module owns the Custom state, its reading and its HTML.
//
//   createCustomView(deps) -> view
//     view.html()             body under the panel head
//     view.activate()         read what the setup needs (on show)
//     view.status()           status line text or ""
//     view.busy() / view.hasRows()
//     view.isoSig() / view.isolateGroups()   3D link (dock)
//     view.paintGroups()                     3D colours by level 1 (C9)
//     view.click(el, act) / view.change(el, act) / view.input(el, act)
//     view.outside(target) / view.escape()   close an open list
//     view.modelsChanged() / view.refresh() / view.resetFilter()
//     view.exportData()       (C5) setup, rows and groups for Excel
//
// deps: { listModels, rawModel, scanFor(modelId) -> scan | null, t,
//   esc, locale(), arcPath, render(), canDrawPartial(), onPick() }
// Reading (D47): every instance of the picked classes in the picked
// models (collectCustom), cached per model and class list; a change of
// group or value fields needs no new read. Above 20,000 elements the user
// confirms first (D52).
// Text: lang/en/ifcscope.js keys `insCu*`.
// ============================================================

import { collectCustom } from "./ins-collect.js";
import { customRows, buildFieldList, groupCustom, chartData, cleanSetup, fieldOf, groupColors, paintGroups, CUSTOM_LIMITS, NO_VALUE, YES, NO, CHART_TOP, OTHER_COLOR } from "./ins-custom.js";
import { initInsCustomStore } from "./ins-custom-store.js";
import { formatNumber, isolateGroups } from "./ins-view.js";

export { INS_BUILD } from "./ins-units.js";

// classes without geometry the class index (scanModel) does not list
export const EXTRA_CLASSES = ["IFCSPACE", "IFCZONE", "IFCSPATIALZONE", "IFCSYSTEM", "IFCDISTRIBUTIONSYSTEM", "IFCBUILDINGSTOREY", "IFCBUILDING", "IFCSITE", "IFCGROUP"];
// one colour per level 1 group, in chart order (CHART_TOP = 12)
// Colours: CUSTOM_PALETTE in ins-custom.js (C9, classifier colour list).
const UNIT = { length: "m", area: "m²", volume: "m³", mass: "kg" };

const BUILTIN_TEXT = {
  model: ["insColModel", "Model"],
  class: ["insCuClass", "IFC class"],
  storey: ["insColStorey", "Storey"],
  type: ["insColType", "Type"],
};
const DQ_TEXT = {
  "no-value": ["insCuDqNoValue", "No value"],
  "mixed-kinds": ["insCuDqMixed", "Mixed kinds of values, no sum"],
  "unit-missing": ["insCuDqUnitMissing", "Model unit missing, value as written"],
  "plain-number": ["insCuDqPlain", "Number without unit"],
  "not-number": ["insCuDqNotNumber", "Not a number, left out of the sum"],
};

const STYLE_ID = "ins-custom-style";
const CSS = `
.ins-cu-setup{gap:8px}
.ins-cu-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ins-cu-label{font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.03em}
.ins-cu-name{padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;min-width:180px;background:#fff;color:#0f172a}
.ins-cu-field{max-width:260px}
/* C8: donut with its legend (share per group) beside the group table */
.ins-root .ins-grid.ins-cu-grid{grid-template-columns:minmax(280px,1fr) minmax(0,1.6fr)}
.ins-cu-donut-card .ins-card-head{flex-wrap:wrap}
.ins-cu-donut-card .ins-select{max-width:100%}
@media (max-width:900px){.ins-root .ins-grid.ins-cu-grid{grid-template-columns:1fr}}
.ins-cu-chart{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.ins-cu-chart .ins-donut{width:140px;height:140px;flex:none}
.ins-cu-legend{flex:1 1 240px;min-width:0;display:flex;flex-direction:column;gap:1px;font-size:12px}
.ins-cu-leg{display:flex;align-items:center;gap:6px;padding:2px 4px;border-radius:4px;width:100%}
.ins-cu-chk{margin:0;flex-shrink:0;accent-color:#111827;cursor:pointer}
.ins-cu-leg-btn{flex:1;min-width:0;display:flex;align-items:center;gap:6px;border:0;background:none;color:inherit;font:inherit;padding:0;cursor:pointer;text-align:left}
.ins-cu-leg-txt{flex:1;min-width:0;display:flex;align-items:center;gap:6px}
.ins-cu-leg.ins-cu-off .ins-cu-leg-btn,.ins-cu-leg.ins-cu-off .ins-cu-leg-txt{opacity:.45}
.ins-cu-leg:hover{background:#f1f5f9}
.ins-cu-leg.ins-on{background:#eff6ff}
.ins-cu-leg-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ins-cu-leg-val{color:#64748b;font-variant-numeric:tabular-nums;white-space:nowrap}
.ins-cu-groups td.ins-cu-sub{padding-left:26px;color:#475569}
.ins-cu-groups tr.ins-cu-total td{font-weight:700;border-top:1px solid #cbd5e1}
.ins-cu-groups .ins-cu-g{border:0;background:none;color:inherit;font:inherit;padding:0;cursor:pointer;text-align:left;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.ins-cu-groups .ins-cu-g:hover{text-decoration:underline}
.ins-cu-groups tr.ins-on td{background:#eff6ff}
.ins-cu-exp{border:0;background:none;color:#64748b;cursor:pointer;padding:0 4px 0 0;font:inherit}
.ins-pop-row input[disabled]+span{color:#94a3b8}
.ins-layout-dock .ins-cu-chart .ins-donut{width:110px;height:110px}
html.dark .ins-cu-leg:hover{background:#1f1f1f}
html.dark .ins-cu-leg.ins-on{background:#1e293b}
html.dark .ins-cu-leg-val{color:#a3a3a3}
html.dark .ins-cu-name{background:#262626;border-color:#404040;color:#e5e5e5}
html.dark .ins-cu-label{color:#a3a3a3}
html.dark .ins-cu-groups td.ins-cu-sub{color:#a3a3a3}
html.dark .ins-cu-groups tr.ins-on td{background:#1e293b}
html.dark .ins-cu-groups tr.ins-cu-total td{border-color:#404040}
`;

function ensureStyle() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}

const emptySetup = () => ({ id: null, name: "", models: [], classes: [], groupBy: "class", thenBy: null, values: [] });
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function createCustomView(deps) {
  const { listModels, rawModel, scanFor, t, esc, locale, arcPath, render, canDrawPartial, onPick } = deps;
  ensureStyle();

  let draft = emptySetup();
  let store = null;
  let setups = [];
  let readSig = null;          // models + classes of the rows shown
  let wantSig = null;          // a read of this signature is running
  let bigOk = null;            // signature the user confirmed above the limit
  const cache = new Map();     // `${modelId}|${classes}` -> { model, name, data }
  const extra = new Map();     // modelId -> { model, counts: Map(class -> n) }
  let rows = [];
  let rowsPartial = false;
  let fields = [];
  let progress = null;
  let gen = 0;
  let filter = { g1: [], g2: [], hide: [] };
  let dqPick = null;           // { code, field }
  let chartCol = -1;           // -1: count, else value index
  let expanded = new Set();
  let openPop = null;          // "models" | "classes" | "values"
  let popSearch = "";
  let note = "";
  let last = null;             // last grouping drawn
  let lastColors = new Map();  // level 1 key -> colour, as drawn (C9)
  let lastOtherKeys = [];      // level 1 keys inside "N more", as drawn (C11)

  const n0 = (v) => formatNumber(v, 0, locale());
  const txt = (pair) => t(pair[0], pair[1]);

  // ---------- setups (D51) ----------
  function ensureStore() {
    if (store) return;
    try {
      store = initInsCustomStore({ t });
      setups = store.list();
      window.addEventListener("ins-setups-changed", (e) => { setups = e.detail?.setups || []; if (deps.isCustom()) render(); });
    } catch (err) {
      console.warn("[ins-custom] setups unavailable", err);
    }
  }

  // ---------- models and classes ----------
  const loadedModels = () => (listModels() || []).filter((m) => rawModel(m.id)?.model);
  const nameOf = (m) => m.fileName || m.id;
  function pickedModels() {
    const all = loadedModels();
    if (!draft.models.length) return all;
    const want = new Set(draft.models);
    return all.filter((m) => want.has(nameOf(m)));
  }
  const classesSig = () => [...draft.classes].sort().join(",");
  const sigOf = () => JSON.stringify([pickedModels().map((m) => m.id), classesSig()]);

  // element count per class in one model: the class index plus the
  // classes without geometry (read once per engine model)
  async function countExtras() {
    for (const m of loadedModels()) {
      const model = rawModel(m.id).model;
      if (extra.get(m.id)?.model === model) continue;
      const counts = new Map();
      try {
        const byCat = (await model.getItemsOfCategories(EXTRA_CLASSES.map((c) => new RegExp(`^${c}$`, "i")))) || {};
        for (const [c, ids] of Object.entries(byCat)) if (ids?.length) counts.set(c.toUpperCase(), ids.length);
      } catch (err) { /* no category index: geometry classes only */ }
      extra.set(m.id, { model, counts });
    }
  }
  function classCounts(models = pickedModels()) {
    const out = new Map();
    for (const m of models) {
      const per = new Map();
      for (const [c, ids] of scanFor(m.id)?.classes || []) per.set(c, ids.length);
      for (const [c, n] of extra.get(m.id)?.counts || []) per.set(c, Math.max(per.get(c) || 0, n));
      for (const [c, n] of per) out.set(c, (out.get(c) || 0) + n);
    }
    return out;
  }
  const expected = () => { const c = classCounts(); return draft.classes.reduce((s, k) => s + (c.get(k) || 0), 0); };

  // ---------- reading (D47) ----------
  function buildRowsFrom(partial = null) {
    const sig = classesSig();
    return customRows(pickedModels().map((m) => {
      if (partial && partial.modelId === m.id) return { model: nameOf(m), modelId: m.id, data: partial.data };
      const c = cache.get(`${m.id}|${sig}`);
      return c?.data ? { model: c.name, modelId: m.id, data: c.data } : null;
    }).filter(Boolean));
  }

  async function read(force = false) {
    if (!draft.classes.length) {
      gen += 1;
      progress = null;
      rows = []; fields = []; readSig = null; wantSig = null;
      render();
      return;
    }
    const sig = sigOf();
    if (!force && (sig === readSig || sig === wantSig)) return;
    if (expected() > CUSTOM_LIMITS.warnAbove && bigOk !== sig) {
      gen += 1;
      progress = null;
      wantSig = null;
      render();
      return;
    }
    const g = ++gen;
    wantSig = sig;
    const cls = classesSig();
    const models = pickedModels();
    let lastDraw = 0;
    let every = 1000;
    const drawSoFar = (partial) => {
      if (now() - lastDraw < every || !canDrawPartial()) return;
      const t0 = now();
      rows = buildRowsFrom(partial);
      fields = buildFieldList(rows);
      rowsPartial = true;
      every = Math.max(1000, 3 * (now() - t0));
      render();
      lastDraw = now();
    };
    for (const m of models) {
      const raw = rawModel(m.id);
      const key = `${m.id}|${cls}`;
      const hit = cache.get(key);
      if (hit && hit.model === raw.model) { hit.name = nameOf(m); continue; }
      progress = { model: nameOf(m), done: 0, total: 0 };
      render();
      let data = null;
      try {
        data = await collectCustom(raw.model, {
          classes: draft.classes,
          file: raw.file,
          isCancelled: () => g !== gen,
          onProgress: (done, total) => { if (g !== gen) return; progress = { model: nameOf(m), done, total }; deps.renderStatus(); },
          onChunk: (d) => { if (g !== gen || d.done >= d.total) return; drawSoFar({ modelId: m.id, data: d }); },
        });
      } catch (err) {
        console.warn("[ins-custom] read failed for", m.id, err);
      }
      if (g !== gen) return;
      if (data) cache.set(key, { model: raw.model, name: nameOf(m), data });
    }
    progress = null;
    rows = buildRowsFrom();
    fields = buildFieldList(rows);
    rowsPartial = false;
    readSig = sig;
    wantSig = null;
    // fields the new rows do not have are dropped from the setup
    const known = new Set(fields.map((f) => f.key));
    if (draft.groupBy && !known.has(draft.groupBy) && !fieldOf(draft.groupBy)) draft.groupBy = "class";
    render();
  }

  // ---------- grouping ----------
  function groupingWith(f) {
    const setup = { ...draft, models: [] }; // rows hold the picked models only
    const base = groupCustom(rows, setup, f);
    if (!dqPick) return base;
    const q = base.quality.find((x) => x.code === dqPick.code && x.field === dqPick.field);
    if (!q) return base;
    const keys = new Set(q.keys);
    return { ...groupCustom(rows.filter((r) => keys.has(r.key)), setup, f), quality: base.quality };
  }
  // C11: unticked groups leave rows, table, totals and 3D; the legend and
  // its colours come from the groups before hiding (g.all).
  function grouping() {
    const g = groupingWith(filter);
    g.all = filter.hide.length ? groupingWith({ ...filter, hide: [] }).groups : g.groups;
    return g;
  }

  // ---------- labels ----------
  function fieldLabel(key) {
    const f = fieldOf(key);
    if (!f) return key || "";
    if (BUILTIN_TEXT[f.src]) return txt(BUILTIN_TEXT[f.src]);
    if (f.src === "attr") return f.name;
    return `${f.set} / ${f.name}`;
  }
  function groupName(key) {
    if (key === NO_VALUE) return t("insCuNoValue", "No value");
    if (key === YES) return t("insCuYes", "Yes");
    if (key === NO) return t("insCuNo", "No");
    return String(key);
  }
  function fmtVal(v, kind) {
    if (v == null) return "-";
    const unit = UNIT[kind] || "";
    const digits = kind === "count" ? 0 : 2;
    return formatNumber(v, digits, locale()) + (unit ? ` ${unit}` : "");
  }
  function colTitle(c) {
    const unit = UNIT[c.kind];
    return fieldLabel(c.key) + (unit ? ` (${unit})` : "");
  }
  // colour of a level 1 group: chart order, grey for Other and No value.
  // The 3D paint (C9) uses the colours drawn last.
  function colorMap(chart) {
    lastColors = groupColors(chart);
    return lastColors;
  }

  // ---------- HTML ----------
  function fieldOptions(selected, { none = false, numericOnly = false } = {}) {
    const opt = (key, label, extraText = "") => `<option value="${esc(key)}" ${key === selected ? "selected" : ""}>${esc(label + extraText)}</option>`;
    const built = fields.filter((f) => f.field.src !== "attr" && f.field.src !== "prop");
    const attrs = fields.filter((f) => f.field.src === "attr");
    const props = fields.filter((f) => f.field.src === "prop" && (!numericOnly || f.numeric));
    const bySet = new Map();
    for (const f of props) { if (!bySet.has(f.field.set)) bySet.set(f.field.set, []); bySet.get(f.field.set).push(f); }
    const count = (f) => ` (${n0(f.count)})`;
    return (none ? `<option value="" ${!selected ? "selected" : ""}>${esc(t("insCuNone", "None"))}</option>` : "")
      + `<optgroup label="${esc(t("insCuBuiltIn", "Element"))}">${built.map((f) => opt(f.key, fieldLabel(f.key))).join("")}</optgroup>`
      + (attrs.length ? `<optgroup label="${esc(t("insCuAttributes", "Attributes"))}">${attrs.map((f) => opt(f.key, f.field.name, count(f))).join("")}</optgroup>` : "")
      + [...bySet].map(([set, list]) => `<optgroup label="${esc(set)}">${list.map((f) => opt(f.key, f.field.name, count(f))).join("")}</optgroup>`).join("");
  }

  function popButton(name, label, n) {
    return `<div class="ins-pop-wrap"><button type="button" class="ins-btn ${n ? "ins-on" : ""}" data-act="cu-pop" data-name="${name}" aria-expanded="${openPop === name}">${esc(label)}<i data-lucide="chevron-down"></i></button>${openPop === name ? popHtml(name) : ""}</div>`;
  }

  function popHtml(name) {
    const q = popSearch.trim().toLowerCase();
    let items = [];
    let limitNote = "";
    if (name === "models") {
      const picked = new Set(pickedModels().map((m) => m.id));
      items = loadedModels().map((m) => ({ key: m.id, label: nameOf(m), on: picked.has(m.id), act: "cu-model" }));
    } else if (name === "classes") {
      const counts = classCounts();
      const on = new Set(draft.classes);
      const full = draft.classes.length >= CUSTOM_LIMITS.classes;
      items = [...counts].sort((a, b) => a[0].localeCompare(b[0]))
        .map(([c, n]) => ({ key: c, label: c, count: n, on: on.has(c), off: full && !on.has(c), act: "cu-class" }));
      if (full) limitNote = t("insCuClassLimit", "Up to {n} classes.", { n: CUSTOM_LIMITS.classes });
    } else {
      const on = new Set(draft.values);
      const full = draft.values.length >= CUSTOM_LIMITS.values;
      items = fields.filter((f) => f.numeric)
        .map((f) => ({ key: f.key, label: fieldLabel(f.key), count: f.numeric, on: on.has(f.key), off: full && !on.has(f.key), act: "cu-value" }));
      if (full) limitNote = t("insCuValueLimit", "Up to {n} values.", { n: CUSTOM_LIMITS.values });
    }
    const list = items.filter((x) => !q || x.label.toLowerCase().includes(q));
    const search = items.length > 10
      ? `<input type="search" data-act="cu-search" value="${esc(popSearch)}" placeholder="${esc(t("insSearch", "Search"))}" aria-label="${esc(t("insSearch", "Search"))}">` : "";
    const body = list.length
      ? list.map((x) => `<label class="ins-pop-row"><input type="checkbox" data-act="${x.act}" data-key="${esc(x.key)}" ${x.on ? "checked" : ""} ${x.off ? "disabled" : ""}><span title="${esc(x.label)}">${esc(x.label)}</span>${x.count != null ? `<span class="ins-count">${n0(x.count)}</span>` : ""}</label>`).join("")
      : `<div class="ins-muted" style="padding:6px">${esc(t("insNoValues", "No values"))}</div>`;
    const foot = limitNote ? `<div class="ins-note" style="padding:0 10px 6px">${esc(limitNote)}</div>` : "";
    return `<div class="ins-pop" role="dialog">${search}<div class="ins-pop-list">${body}</div>${foot}</div>`;
  }

  function setupHtml() {
    const edit = store ? store.canEdit() : { ok: false, text: "" };
    const valid = !!cleanSetup(draft);
    const saved = `<select class="ins-select ins-cu-field" data-act="cu-load" aria-label="${esc(t("insCuSetups", "Saved setups"))}"><option value="">${esc(t("insCuNewSetup", "New setup"))}</option>${setups
      .map((s) => `<option value="${esc(s.id)}" ${s.id === draft.id ? "selected" : ""} title="${esc(s.by ? t("insCuSavedBy", "Saved by {who}", { who: s.by }) : "")}">${esc(s.name || s.id)}</option>`).join("")}</select>`;
    const name = `<input type="text" class="ins-cu-name" data-act="cu-name" value="${esc(draft.name)}" placeholder="${esc(t("insCuNamePh", "Setup name"))}" aria-label="${esc(t("insCuNamePh", "Setup name"))}" ${edit.ok ? "" : "disabled"}>`;
    const save = edit.ok ? `<button type="button" class="ins-btn" data-act="cu-save" ${valid && draft.name.trim() ? "" : "disabled"} title="${esc(t("insCuSaveTip", "Save this setup for the project"))}"><i data-lucide="save"></i>${esc(t("insCuSave", "Save"))}</button>` : "";
    const del = edit.ok && draft.id ? `<button type="button" class="ins-btn" data-act="cu-delete"><i data-lucide="trash-2"></i>${esc(t("insCuDelete", "Delete"))}</button>` : "";
    const modeNote = edit.text ? `<span class="ins-muted">${esc(edit.text)}</span>` : "";

    const all = loadedModels().length;
    const picked = pickedModels().length;
    const models = popButton("models", t("insCuModels", "Models {n} of {all}", { n: picked, all }), draft.models.length ? 1 : 0);
    const classes = popButton("classes", t("insCuClasses", "Classes") + (draft.classes.length ? ` (${draft.classes.length})` : ""), draft.classes.length);
    const sig = sigOf();
    const big = draft.classes.length && expected() > CUSTOM_LIMITS.warnAbove && bigOk !== sig && readSig !== sig;
    const bigNote = big
      ? `<span class="ins-muted">${esc(t("insCuBig", "{n} elements: reading takes a while.", { n: n0(expected()) }))}</span><button type="button" class="ins-btn" data-act="cu-read"><i data-lucide="play"></i>${esc(t("insCuReadAnyway", "Read"))}</button>` : "";
    const picks = draft.classes.length ? `<span class="ins-muted">${esc(draft.classes.join(", "))}</span>` : `<span class="ins-muted">${esc(t("insCuPickClasses", "Pick one or more classes to read their properties."))}</span>`;

    let fieldRow = "";
    if (fields.length) {
      const g = `<span class="ins-cu-label">${esc(t("insCuGroupBy", "Group by"))}</span><select class="ins-select ins-cu-field" data-act="cu-group">${fieldOptions(draft.groupBy)}</select>`;
      const th = `<span class="ins-cu-label">${esc(t("insCuThenBy", "Then by"))}</span><select class="ins-select ins-cu-field" data-act="cu-then">${fieldOptions(draft.thenBy, { none: true })}</select>`;
      const v = popButton("values", t("insCuValues", "Values") + (draft.values.length ? ` (${draft.values.length})` : ""), draft.values.length);
      fieldRow = `<div class="ins-cu-row">${g}${th}${v}</div>`;
    }
    const noteLine = note ? `<div class="ins-note">${esc(note)}</div>` : "";
    return `<section class="ins-card ins-wide ins-cu-setup">
      <div class="ins-cu-row">${saved}${name}${save}${del}${modeNote}</div>
      <div class="ins-cu-row">${models}${classes}${picks}${bigNote}</div>${fieldRow}${noteLine}</section>`;
  }

  function filterHtml() {
    const chips = [];
    for (const k of filter.g1) chips.push(`<span class="ins-chip">${esc(fieldLabel(draft.groupBy))}: ${esc(groupName(k))}<button type="button" data-act="cu-g1" data-key="${esc(k)}" aria-label="${esc(t("insClearPick", "Clear"))}">×</button></span>`);
    for (const k of filter.g2) chips.push(`<span class="ins-chip">${esc(fieldLabel(draft.thenBy))}: ${esc(groupName(k))}<button type="button" data-act="cu-g2" data-key="${esc(k)}" aria-label="${esc(t("insClearPick", "Clear"))}">×</button></span>`);
    if (dqPick) chips.push(`<span class="ins-chip">${esc(txt(DQ_TEXT[dqPick.code] || [dqPick.code, dqPick.code]))}: ${esc(fieldLabel(dqPick.field))}<button type="button" data-act="cu-dq-clear" aria-label="${esc(t("insClearPick", "Clear"))}">×</button></span>`);
    if (filter.hide.length) chips.push(`<span class="ins-chip">${esc(t("insCuHiddenChip", "{n} hidden", { n: filter.hide.length }))}<button type="button" data-act="cu-unhide" aria-label="${esc(t("insCuShowAll", "Show all groups"))}" title="${esc(t("insCuShowAll", "Show all groups"))}">×</button></span>`);
    if (!chips.length) return "";
    return `<div class="ins-filters">${chips.join("")}<button type="button" class="ins-btn" data-act="cu-reset">${esc(t("insResetFilters", "Reset filters"))}</button></div>`;
  }

  function tilesHtml(g) {
    const tile = (label, value) => `<div class="ins-tile"><div class="ins-tile-label" title="${esc(label)}">${esc(label)}</div><div class="ins-tile-value">${esc(value)}</div></div>`;
    return `<div class="ins-tiles">${tile(t("insCount", "Elements"), n0(g.totals.count))}${g.columns
      .map((c, i) => tile(colTitle(c), c.mixed ? t("insCuMixedShort", "Mixed") : fmtVal(g.totals.sums[i], c.kind))).join("")}</div>`;
  }

  function chartHtml(g) {
    const usable = g.columns.map((c, i) => ({ c, i })).filter((x) => !x.c.mixed && x.c.kind);
    if (chartCol >= 0 && !usable.some((x) => x.i === chartCol)) chartCol = -1;
    const measure = `<select class="ins-select" data-act="cu-chart" aria-label="${esc(t("insBarMeasure", "Bar measure"))}"><option value="-1">${esc(t("insCount", "Elements"))}</option>${usable
      .map((x) => `<option value="${x.i}" ${chartCol === x.i ? "selected" : ""}>${esc(colTitle(x.c))}</option>`).join("")}</select>`;
    const chart = chartData(g.all, chartCol, CHART_TOP);
    const colors = colorMap(chart);
    const kind = chartCol < 0 ? "count" : g.columns[chartCol].kind;
    const fmt = (v) => (chartCol < 0 ? n0(v) : fmtVal(v, kind));
    const pct = (s) => `${formatNumber(s.share * 100, 1, locale())} %`;
    const chosen = new Set(filter.g1);
    // C11: hidden groups stay in the legend (unticked); the donut and the
    // shares count the shown groups only
    const hidden = new Set(filter.hide);
    lastOtherKeys = chart.other ? chart.other.keys : [];
    const otherOff = !!chart.other && chart.other.keys.every((k) => hidden.has(k));
    const shown = chart.slices.filter((s) => !hidden.has(s.key));
    const total = shown.reduce((x, s) => x + s.value, 0) + (chart.other && !otherOff ? chart.other.value : 0);
    let a = 0;
    const share = (v) => (total ? v / total : 0);
    const slices = shown.map((s) => {
      const a1 = a + share(s.value) * Math.PI * 2;
      const p = `<path class="ins-donut-slice${chosen.size && !chosen.has(s.key) ? " ins-dim" : ""}" d="${arcPath(34, 58, a, a1)}" fill="${colors.get(s.key)}" data-act="cu-g1" data-key="${esc(s.key)}"><title>${esc(`${groupName(s.key)}: ${fmt(s.value)}, ${pct({ share: share(s.value) })}`)}</title></path>`;
      a = a1;
      return p;
    }).join("");
    const otherSlice = chart.other && !otherOff && a < Math.PI * 2 - 1e-9 ? `<path class="ins-donut-slice" d="${arcPath(34, 58, a, Math.PI * 2)}" fill="${OTHER_COLOR}"><title>${esc(t("insOther", "{groups} more: {value}", { groups: chart.other.groups, value: fmt(chart.other.value) }))}</title></path>` : "";
    const svg = total
      ? `<svg class="ins-donut" viewBox="0 0 120 120" role="img" aria-label="${esc(fieldLabel(draft.groupBy))}">${slices}${otherSlice}<text class="ins-donut-total" x="60" y="62">${esc(chartCol < 0 ? n0(total) : formatNumber(total, 0, locale()))}</text><text class="ins-donut-sub" x="60" y="73">${esc(chartCol < 0 ? t("insCount", "Elements") : UNIT[kind] || "")}</text></svg>` : "";
    // C8: the legend carries value and share (no separate bars)
    const box = (act, key, on, label) => `<input type="checkbox" class="ins-cu-chk" data-act="${act}"${key == null ? "" : ` data-key="${esc(key)}"`} ${on ? "checked" : ""} aria-label="${esc(t("insCuShowGroup", "Show {name}", { name: label }))}" title="${esc(t("insCuShowGroupTip", "Untick to hide {name} in the chart, table and 3D", { name: label }))}">`;
    const val = (v, off) => esc(off ? fmt(v) : `${fmt(v)} | ${pct({ share: share(v) })}`);
    const legend = chart.slices.map((s) => {
      const label = groupName(s.key);
      const off = hidden.has(s.key);
      return `<div class="ins-cu-leg ${chosen.has(s.key) ? "ins-on" : ""}${off ? " ins-cu-off" : ""}">${box("cu-hide", s.key, !off, label)}<button type="button" class="ins-cu-leg-btn" data-act="cu-g1" data-key="${esc(s.key)}" aria-pressed="${chosen.has(s.key)}" title="${esc(t("insBarTip", "Filter by {name}", { name: label }))}"><span class="ins-swatch" style="background:${colors.get(s.key)}"></span><span class="ins-cu-leg-name">${esc(label)}</span><span class="ins-cu-leg-val">${val(s.value, off)}</span></button></div>`;
    }).join("");
    const otherLabel = chart.other ? t("insCuOther", "{groups} more", { groups: chart.other.groups }) : "";
    const other = chart.other
      ? `<div class="ins-cu-leg${otherOff ? " ins-cu-off" : ""}">${box("cu-hide-other", null, !otherOff, otherLabel)}<span class="ins-cu-leg-txt"><span class="ins-swatch" style="background:${OTHER_COLOR}"></span><span class="ins-cu-leg-name">${esc(otherLabel)}</span><span class="ins-cu-leg-val">${val(chart.other.value, otherOff)}</span></span></div>` : "";
    const body = chart.slices.length
      ? `<div class="ins-cu-chart">${svg}<div class="ins-cu-legend">${legend}${other}</div></div>`
      : `<div class="ins-muted">${esc(t("insNoData", "No values for this measure"))}</div>`;
    return `<section class="ins-card ins-cu-donut-card"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insCuBy", "By {field}", { field: fieldLabel(draft.groupBy) }))}</span><span class="ins-spacer"></span>${measure}</div>${body}</section>`;
  }

  function tableHtml(g) {
    const two = !!draft.thenBy;
    const head = `<th>${esc(fieldLabel(draft.groupBy))}</th>${two ? `<th>${esc(fieldLabel(draft.thenBy))}</th>` : ""}<th class="ins-num">${esc(t("insCount", "Elements"))}</th>${g.columns
      .map((c) => `<th class="ins-num" title="${esc(colTitle(c))}">${esc(colTitle(c))}</th>`).join("")}`;
    const nums = (x) => `<td class="ins-num">${n0(x.count)}</td>${g.columns.map((c, i) => `<td class="ins-num">${esc(c.mixed ? "-" : fmtVal(x.sums[i], c.kind))}</td>`).join("")}`;
    const chosen = new Set(filter.g1);
    const chosen2 = new Set(filter.g2);
    const body = g.groups.map((x) => {
      const open = two && expanded.has(x.key);
      const caret = two ? `<button type="button" class="ins-cu-exp" data-act="cu-exp" data-key="${esc(x.key)}" aria-expanded="${open}" aria-label="${esc(t("insCuOpen", "Show the groups below"))}">${open ? "▾" : "▸"}</button>` : "";
      const main = `<tr class="${chosen.has(x.key) ? "ins-on" : ""}"><td>${caret}<button type="button" class="ins-cu-g" data-act="cu-g1" data-key="${esc(x.key)}" title="${esc(groupName(x.key))}">${esc(groupName(x.key))}</button></td>${two ? `<td class="ins-muted">${n0(x.children?.length || 0)}</td>` : ""}${nums(x)}</tr>`;
      const subs = open ? (x.children || []).map((c) => `<tr class="${chosen2.has(c.key) ? "ins-on" : ""}"><td class="ins-cu-sub"></td><td><button type="button" class="ins-cu-g" data-act="cu-g2" data-key="${esc(c.key)}" title="${esc(groupName(c.key))}">${esc(groupName(c.key))}</button></td>${nums(c)}</tr>`).join("") : "";
      return main + subs;
    }).join("");
    const total = `<tr class="ins-cu-total"><td>${esc(t("insCuTotal", "Total"))}</td>${two ? "<td></td>" : ""}${nums(g.totals)}</tr>`;
    return `<section class="ins-card"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insCuGroups", "Groups"))}</span><span class="ins-muted">${esc(n0(g.groups.length))}</span></div>
      <div class="ins-table-wrap"><table class="ins-table ins-table-auto ins-cu-groups"><thead><tr>${head}</tr></thead><tbody>${body}${total}</tbody></table></div></section>`;
  }

  function dqHtml(g) {
    const list = g.quality.length
      ? g.quality.map((q) => {
        const on = dqPick && dqPick.code === q.code && dqPick.field === q.field;
        return `<button type="button" class="ins-dq-row ${on ? "ins-on" : ""}" data-act="cu-dq" data-code="${esc(q.code)}" data-field="${esc(q.field)}" aria-pressed="${!!on}"><span>${esc(txt(DQ_TEXT[q.code] || [q.code, q.code]))}: ${esc(fieldLabel(q.field))}</span><span class="ins-count">${n0(q.count)}</span></button>`;
      }).join("")
      : `<div class="ins-muted">${esc(t("insDqNone", "No findings"))}</div>`;
    return `<section class="ins-card ins-wide"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insDataQuality", "Data quality"))}</span><span class="ins-muted">${esc(t("insDqHint", "Click a finding to show its elements."))}</span></div><div class="ins-dq-list">${list}</div></section>`;
  }

  function html() {
    const top = setupHtml();
    if (!rows.length) {
      const msg = progress ? t("insCollecting", "Reading the models...")
        : !loadedModels().length ? t("insNoModels", "Open models in the 3D viewer to see their quantities and materials.")
          : draft.classes.length && readSig === sigOf() ? t("insCuNoElements", "The picked models have no elements of these classes.")
            : "";
      last = null;
      return top + (msg ? `<div class="ins-empty">${esc(msg)}</div>` : "");
    }
    const g = grouping();
    last = g;
    return top + filterHtml() + tilesHtml(g) + `<div class="ins-grid ins-cu-grid">${chartHtml(g)}${tableHtml(g)}${dqHtml(g)}</div>`;
  }

  // ---------- input ----------
  function closePop() {
    if (!openPop) return false;
    const was = openPop;
    openPop = null;
    popSearch = "";
    if (was === "classes" || was === "models") read();
    render();
    return true;
  }
  const toggle = (list, k) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  function pick() { onPick?.(); }

  function load(id) {
    const s = setups.find((x) => x.id === id);
    note = "";
    filter = { g1: [], g2: [], hide: [] };
    dqPick = null;
    expanded = new Set();
    chartCol = -1;
    if (!s) { draft = emptySetup(); read(); render(); return; }
    draft = { ...emptySetup(), ...JSON.parse(JSON.stringify(s)) };
    delete draft.by; delete draft.at;
    const loaded = new Set(loadedModels().map(nameOf));
    const missing = draft.models.filter((m) => !loaded.has(m));
    if (missing.length) note = t("insCuMissingModels", "Not loaded, left out: {list}", { list: missing.join(", ") });
    draft.models = draft.models.filter((m) => loaded.has(m));
    if (chartCol < 0 && draft.values.length) chartCol = 0;
    read();
    render();
  }

  async function save() {
    if (!store) return;
    const stored = setups.find((s) => s.id === draft.id);
    // a new name saves a copy; the same name updates the setup
    const out = { ...draft, id: stored && stored.name === draft.name.trim() ? draft.id : null };
    const r = await store.save(out);
    if (r.ok) { draft.id = r.setup.id; note = t("insCuSaved", "Setup saved."); }
    else note = r.text || t("insCuSaveFailed", "Setup not saved.");
    render();
  }

  async function remove() {
    if (!store || !draft.id) return;
    const s = setups.find((x) => x.id === draft.id);
    if (!window.confirm(t("insCuDeleteAsk", "Delete the setup \"{name}\"?", { name: s?.name || draft.name }))) return;
    const r = await store.remove(draft.id);
    if (r.ok) { draft.id = null; note = t("insCuDeleted", "Setup deleted."); }
    else note = r.text || "";
    render();
  }

  function click(el, act) {
    if (/^(INPUT|SELECT)$/.test(el.tagName)) return true; // change / input events handle them
    if (act === "cu-pop") {
      const name = el.dataset.name;
      if (openPop === name) { closePop(); return true; }
      if (openPop) closePop();
      openPop = name;
      popSearch = "";
      render();
      document.querySelector(".ins-pop input[type=search]")?.focus();
      return true;
    }
    if (openPop) closePop();
    if (act === "cu-save") { save().catch((err) => console.warn("[ins-custom] save failed", err)); return true; }
    if (act === "cu-delete") { remove().catch((err) => console.warn("[ins-custom] delete failed", err)); return true; }
    if (act === "cu-read") { bigOk = sigOf(); read(); return true; }
    if (act === "cu-g1") { const k = el.dataset.key; filter = { ...filter, g1: toggle(filter.g1, k), hide: filter.hide.filter((x) => x !== k) }; pick(); render(); return true; }
    if (act === "cu-unhide") { filter = { ...filter, hide: [] }; pick(); render(); return true; }
    if (act === "cu-g2") { filter = { ...filter, g2: toggle(filter.g2, el.dataset.key) }; pick(); render(); return true; }
    if (act === "cu-exp") { const k = el.dataset.key; expanded.has(k) ? expanded.delete(k) : expanded.add(k); render(); return true; }
    if (act === "cu-dq") {
      const p = { code: el.dataset.code, field: el.dataset.field };
      dqPick = dqPick && dqPick.code === p.code && dqPick.field === p.field ? null : p;
      pick();
      render();
      return true;
    }
    if (act === "cu-dq-clear") { dqPick = null; render(); return true; }
    if (act === "cu-reset") { resetFilter(); render(); return true; }
    return false;
  }

  // C11: untick hides groups (and drops them from the picks); tick shows them
  function setHidden(keys, show) {
    const ks = new Set(keys);
    filter = show
      ? { ...filter, hide: filter.hide.filter((k) => !ks.has(k)) }
      : { ...filter, hide: [...new Set([...filter.hide, ...ks])], g1: filter.g1.filter((k) => !ks.has(k)) };
    pick();
    render();
  }

  function change(el, act) {
    if (act === "cu-load") { load(el.value); return true; }
    if (act === "cu-hide") { setHidden([el.dataset.key], el.checked); return true; }
    if (act === "cu-hide-other") { setHidden(lastOtherKeys, el.checked); return true; }
    if (act === "cu-group") { draft = { ...draft, groupBy: el.value, thenBy: draft.thenBy === el.value ? null : draft.thenBy }; resetFilter(); render(); return true; }
    if (act === "cu-then") { draft = { ...draft, thenBy: el.value || null }; filter = { ...filter, g2: [] }; expanded = new Set(); render(); return true; }
    if (act === "cu-chart") { chartCol = Number(el.value); render(); return true; }
    if (act === "cu-model") {
      const all = loadedModels();
      const on = new Set(pickedModels().map((m) => m.id));
      if (el.checked) on.add(el.dataset.key); else on.delete(el.dataset.key);
      draft = { ...draft, models: on.size === all.length ? [] : all.filter((m) => on.has(m.id)).map(nameOf) };
      render();
      return true;
    }
    if (act === "cu-class") {
      const k = el.dataset.key;
      if (el.checked && draft.classes.length >= CUSTOM_LIMITS.classes) { el.checked = false; return true; }
      draft = { ...draft, classes: el.checked ? [...new Set([...draft.classes, k])] : draft.classes.filter((c) => c !== k) };
      render();
      return true;
    }
    if (act === "cu-value") {
      const k = el.dataset.key;
      if (el.checked && draft.values.length >= CUSTOM_LIMITS.values) { el.checked = false; return true; }
      const values = el.checked ? [...new Set([...draft.values, k])] : draft.values.filter((v) => v !== k);
      const at = draft.values.indexOf(k);
      if (!el.checked && chartCol >= 0) chartCol = chartCol === at ? -1 : chartCol > at ? chartCol - 1 : chartCol;
      if (el.checked && chartCol < 0 && !draft.values.length) chartCol = 0;
      draft = { ...draft, values };
      render();
      return true;
    }
    return false;
  }

  function input(el, act) {
    if (act === "cu-name") {
      draft.name = el.value;
      const b = el.closest(".ins-cu-row")?.querySelector('[data-act="cu-save"]');
      if (b) b.disabled = !(cleanSetup(draft) && draft.name.trim());
      return true;
    }
    if (act === "cu-search") {
      popSearch = el.value;
      const pos = el.selectionStart;
      render();
      const box = document.querySelector(".ins-pop input[type=search]");
      if (box) { box.focus(); box.setSelectionRange(pos, pos); }
      return true;
    }
    return false;
  }

  function resetFilter() {
    filter = { g1: [], g2: [], hide: [] };
    dqPick = null;
  }

  return {
    html,
    activate() {
      ensureStore();
      countExtras().then(() => { if (deps.isCustom()) render(); }).catch(() => { });
      read();
    },
    status() {
      if (!progress) return "";
      return t("insReading", "Reading {model}: {done} of {total} elements", { model: progress.model, done: progress.done, total: progress.total })
        + (rowsPartial ? ` ${t("insRising", "Totals still rising.")}` : "");
    },
    busy: () => !!progress,
    hasRows: () => rows.length > 0,
    rowCount: () => rows.length,
    modelCount: () => new Set(rows.map((r) => r.modelId)).size,
    isoSig: () => JSON.stringify([readSig, draft.groupBy, draft.thenBy, filter, dqPick, rows.length, chartCol, [...lastColors]]),
    isolateGroups: () => (last ? isolateGroups(last.rows) : []),
    // C9: the isolated rows coloured like the legend
    paintGroups: () => (last ? paintGroups(last.rows, draft.groupBy, lastColors) : []),
    filtered: () => !!(filter.g1.length || filter.g2.length || filter.hide.length || dqPick),
    click, change, input,
    outside(target) { if (openPop && !target.closest?.(".ins-pop-wrap")) closePop(); },
    escape() { return closePop(); },
    isOpen: () => !!openPop,
    modelsChanged() {
      for (const [k, c] of [...cache]) { const id = k.slice(0, k.lastIndexOf("|")); if (rawModel(id)?.model !== c.model) cache.delete(k); }
      readSig = null;
    },
    refresh() { cache.clear(); extra.clear(); readSig = null; countExtras().then(() => render()).catch(() => { }); read(true); },
    resetFilter,
    // C5: what the Excel export needs, as drawn (filter in words, models read)
    exportData() {
      const filterWords = [];
      if (filter.g1.length) filterWords.push([fieldLabel(draft.groupBy), filter.g1.map(groupName).join(", ")]);
      if (filter.g2.length) filterWords.push([fieldLabel(draft.thenBy), filter.g2.map(groupName).join(", ")]);
      if (filter.hide.length) filterWords.push([t("insCuHidden", "Hidden groups"), filter.hide.map(groupName).join(", ")]);
      if (dqPick) filterWords.push([t("insDataQuality", "Data quality"), `${txt(DQ_TEXT[dqPick.code] || [dqPick.code, dqPick.code])}: ${fieldLabel(dqPick.field)}`]);
      const sig = classesSig();
      const models = pickedModels().map((m) => ({ m, c: cache.get(`${m.id}|${sig}`) })).filter((x) => x.c?.data)
        .map(({ m, c }) => ({ name: c.name, schema: m.schema || "", unit: c.data.units?.length?.label || "" }));
      return {
        setup: { ...draft }, grouping: last, filter: filterWords, models,
        labels: { t, field: fieldLabel, group: groupName, dq: (code) => txt(DQ_TEXT[code] || [code, code]) },
      };
    },
  };
}

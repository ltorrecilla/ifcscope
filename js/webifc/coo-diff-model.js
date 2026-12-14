// ============================================================
// coo-diff-model.js — Compare models: panel data helpers (P9 C7)
// ------------------------------------------------------------
// Pure, no DOM. Reads a compare report (coo-diff.js diffModelFiles:
// added / removed / modified + a / b { fileName, signatures, tree }) and
// answers what the panel tabs show:
//   Overview  filterEntries, cardCounts, classOptions, changeRows
//   Element   elementView (A and B side by side, every set and property),
//             elementSections (U3: top rows + one section per property set)
//   Tree      treeRows (flattened, lazily opened), ancestorsOf
//   3D        targetFor (D13: the view that shows the element)
//   Guards    runBlock (D14), runWarnings (GlobalId churn, models apart),
//             runStale (a compared model unloaded) (C8)
// Filters (D85, D90): { kinds: Set | null, cls, text, hideEmpty, types }.
// ============================================================

import { elementRows, guidChurn, GUID_CHURN_WARN } from "./coo-diff.js";

export const DIFF_MODEL_BUILD = 4; // v4: pickedElement maps a 3D pick to a compare element (P9 U6); v3: v3: elementSections for the Element cards (P9 U3); v2: guards runBlock, runWarnings, runStale (P9 C8); v1: first version (P9 C7)
export const OFFSET_TOL = 0.01; // metres between the A and B boxes before the "apart" warning

export const KINDS = Object.freeze(["added", "removed", "modified"]);
export const DEFAULT_FILTERS = Object.freeze({ kinds: null, cls: "", text: "", hideEmpty: true, types: false });
export const UNPLACED = "\u0000unplaced"; // pseudo node of the Tree tab
export const PAGE_SIZE = 200; // Overview rows per group before "Show more"

/** Map guid -> kind for every added, removed and modified element. */
export function kindIndex(report) {
  const m = new Map();
  for (const k of KINDS) for (const e of report?.[k] || []) m.set(e.guid, k);
  return m;
}

// filters except the kind cards
function passes(e, f) {
  if (!f.types && e.isType) return false;
  if (f.hideEmpty && e.placeholderOnly) return false;
  if (f.cls && e.cls !== f.cls) return false;
  if (f.text) {
    const q = String(f.text).trim().toLowerCase();
    if (q && !`${e.name || ""}\u0001${e.cls || ""}\u0001${e.guid || ""}`.toLowerCase().includes(q)) return false;
  }
  return true;
}

/** Entries per kind under all filters. */
export function filterEntries(report, f = DEFAULT_FILTERS) {
  const out = {};
  for (const k of KINDS) {
    out[k] = f.kinds && !f.kinds.has(k) ? [] : (report?.[k] || []).filter((e) => passes(e, f));
  }
  return out;
}

/** Card numbers: shown (every filter but the cards), all (no filter). */
export function cardCounts(report, f = DEFAULT_FILTERS) {
  const out = {};
  for (const k of KINDS) {
    const arr = report?.[k] || [];
    out[k] = { shown: arr.filter((e) => passes(e, f)).length, all: arr.length };
  }
  return out;
}

/** Classes for the class filter (Types filter respected). */
export function classOptions(report, f = DEFAULT_FILTERS) {
  const s = new Set();
  for (const k of KINDS) for (const e of report?.[k] || []) if (f.types || !e.isType) s.add(e.cls);
  return [...s].sort();
}

const sigOf = (report, side, guid) => report?.[side]?.signatures?.get?.(guid) || null;

/** Changed property rows of one element, uncapped; [] unless on both sides. */
export function changeRows(report, guid, { hideEmpty = true } = {}) {
  const a = sigOf(report, "a", guid);
  const b = sigOf(report, "b", guid);
  if (!a || !b) return [];
  const rows = elementRows(a, b).filter((r) => r.changed && !(hideEmpty && r.placeholder));
  if (a.cls !== b.cls) rows.unshift({ set: "Attributes", prop: "Class", path: "Attributes:::Class", a: a.cls, b: b.cls, changed: true, placeholder: false });
  return rows;
}

/** Element tab: both sides of one GlobalId, or null when on neither. */
export function elementView(report, guid) {
  const a = sigOf(report, "a", guid);
  const b = sigOf(report, "b", guid);
  if (!a && !b) return null;
  const kind = kindIndex(report).get(guid) || "unchanged";
  return {
    guid, kind, inA: !!a, inB: !!b,
    nameA: a?.name ?? null, nameB: b?.name ?? null,
    clsA: a?.cls ?? null, clsB: b?.cls ?? null,
    rows: elementRows(a, b),
  };
}

/**
 * U3 Element cards: rows aligned for A and B.
 * -> { inA, inB, top: [{ key: "globalId" | "class" | "name", a, b, changed }],
 *      sections: [{ set, rows: [{ prop, a, b, changed }], changed }] }
 * a / b null where that side lacks the element or the property. Name sits
 * in the top rows, so the Attributes section keeps only the other
 * attributes. onlyChanges drops unchanged rows and sections left empty.
 */
export function elementSections(ev, { onlyChanges = false } = {}) {
  if (!ev) return null;
  const both = ev.inA && ev.inB;
  const pick = (inSide, v) => (inSide ? v ?? null : null);
  const top = [
    { key: "globalId", a: pick(ev.inA, ev.guid), b: pick(ev.inB, ev.guid), changed: false },
    { key: "class", a: pick(ev.inA, ev.clsA), b: pick(ev.inB, ev.clsB), changed: both && ev.clsA !== ev.clsB },
    { key: "name", a: pick(ev.inA, ev.nameA), b: pick(ev.inB, ev.nameB), changed: both && ev.nameA !== ev.nameB },
  ];
  const bySet = new Map();
  for (const r of ev.rows || []) {
    if (r.set === "Attributes" && r.prop === "Name") continue;
    if (onlyChanges && !r.changed) continue;
    if (!bySet.has(r.set)) bySet.set(r.set, []);
    bySet.get(r.set).push({ prop: r.prop, a: r.a ?? null, b: r.b ?? null, changed: !!r.changed });
  }
  const sections = [...bySet].map(([set, rows]) => ({ set, rows, changed: rows.filter((x) => x.changed).length }));
  return { inA: !!ev.inA, inB: !!ev.inB, top, sections };
}

/**
 * U6: the compare element a 3D pick points at.
 * run: { report, idA, idB, stale? }; detail: a qcp-selection detail. Only
 * the enriched event carries GlobalIds; the picked model must be A or B
 * of the run and hold that GlobalId. -> { guid, side: "A" | "B" } or null.
 */
export function pickedElement(run, detail) {
  if (!run?.report || run.stale || !detail?.enriched) return null;
  const side = detail.modelId === run.idA ? "A" : detail.modelId === run.idB ? "B" : null;
  if (!side) return null;
  const guid = detail.items?.find((x) => x?.guid)?.guid;
  if (!guid) return null;
  const sigs = side === "A" ? run.report.a?.signatures : run.report.b?.signatures;
  return sigs?.has(guid) ? { guid, side } : null;
}

/**
 * D13: which 3D view shows an element of this kind, and which side to frame.
 * The current view is kept when it shows the element.
 */
export function targetFor(kind, view) {
  if (kind === "removed") return { view: view === "overlap" || view == null ? "overlap" : "a", side: "A" };
  if (kind === "added") return { view: view === "a" ? "b" : view || "overlap", side: "B" };
  if (view === "a") return { view: "a", side: "A" };
  if (view === "b") return { view: "b", side: "B" };
  return { view: "overlap", side: "B" };
}

// kind shown in the tree on one side, after the D85 / D90 filters
function markOf(report, kinds, guid, side, { hideEmpty, types }) {
  const k = kinds.get(guid);
  if (!k) return null;
  if (side === "A" && k === "added") return null;
  if (side === "B" && k === "removed") return null;
  const e = entryIndex(report).get(guid);
  if (e && !types && e.isType) return null;
  if (e && hideEmpty && e.placeholderOnly) return null;
  return k;
}

const _entryIdx = new WeakMap();
function entryIndex(report) {
  if (!report || typeof report !== "object") return new Map();
  let m = _entryIdx.get(report);
  if (!m) {
    m = new Map();
    for (const k of KINDS) for (const e of report[k] || []) m.set(e.guid, e);
    _entryIdx.set(report, m);
  }
  return m;
}

/**
 * Tree tab rows of one side, flattened: roots, then the children of open
 * nodes. Elements outside the spatial tree hang under UNPLACED (types only
 * with the Types filter). Row: { guid, depth, cls, name, kind, hasChildren,
 * open, below } (below = marked elements under the node).
 * opts: { kinds, side: "A" | "B", open: Set, types, hideEmpty, report }.
 */
export function treeRows(tree, { kinds, side, open = new Set(), types = false, hideEmpty = true, report = null } = {}) {
  const rep = report || { added: [], removed: [], modified: [] };
  const f = { hideEmpty, types };
  const mark = (g) => (report ? markOf(rep, kinds, g, side, f) : markPlain(kinds, g, side));
  const nodes = tree?.nodes || new Map();
  const below = new Map();
  const countBelow = (g) => {
    if (below.has(g)) return below.get(g);
    let n = 0;
    for (const c of nodes.get(g)?.children || []) n += (mark(c) ? 1 : 0) + countBelow(c);
    below.set(g, n);
    return n;
  };
  const rows = [];
  const add = (g, depth) => {
    const nd = nodes.get(g);
    if (!nd) return;
    const kids = nd.children || [];
    const isOpen = open.has(g);
    rows.push({ guid: g, depth, cls: nd.cls, name: nd.name, kind: mark(g), hasChildren: kids.length > 0, open: isOpen && kids.length > 0, below: countBelow(g) });
    if (isOpen) for (const c of kids) add(c, depth + 1);
  };
  for (const r of tree?.roots || []) add(r, 0);
  const loose = (tree?.unplaced || []).filter((g) => {
    if (types) return true;
    const e = entryIndex(rep).get(g);
    const sig = report?.[side === "A" ? "a" : "b"]?.signatures?.get?.(g);
    const cls = e?.cls || sig?.cls || "";
    return !/TYPE$|STYLE$|^IFCTYPE/.test(cls);
  });
  if (loose.length) {
    const isOpen = open.has(UNPLACED);
    rows.push({ guid: UNPLACED, depth: 0, cls: "", name: "", kind: null, hasChildren: true, open: isOpen, below: loose.filter((g) => mark(g)).length });
    if (isOpen) {
      const sigs = report?.[side === "A" ? "a" : "b"]?.signatures;
      for (const g of loose) {
        const s = sigs?.get?.(g);
        rows.push({ guid: g, depth: 1, cls: s?.cls || "", name: s?.name || "", kind: mark(g), hasChildren: false, open: false, below: 0 });
      }
    }
  }
  return rows;
}

// marking without a report (kind map only)
function markPlain(kinds, g, side) {
  const k = kinds?.get?.(g);
  if (!k) return null;
  if (side === "A" && k === "added") return null;
  if (side === "B" && k === "removed") return null;
  return k;
}

/** Path from the root to the element's parent; [UNPLACED] outside the tree; null when absent. */
export function ancestorsOf(tree, guid) {
  const nodes = tree?.nodes || new Map();
  if ((tree?.unplaced || []).includes(guid)) return [UNPLACED];
  if (!nodes.has(guid)) return null;
  const parent = new Map();
  for (const [g, nd] of nodes) for (const c of nd.children || []) if (!parent.has(c)) parent.set(c, g);
  const path = [];
  let p = parent.get(guid);
  while (p != null && !path.includes(p)) { path.unshift(p); p = parent.get(p); }
  return path;
}

// ------------------------------------------------------------
// Guards (C8). Messages are { key, fb, vars } for the panel's tt().
// ------------------------------------------------------------

/** Why Run cannot start, or null. recA / recB: bridge.raw() of the picks. */
export function runBlock(pair, recA, recB) {
  if (!pair?.a || !pair?.b) return { key: "diffNeedTwo", fb: "Load at least two models (IFC Coordination mode) to compare." };
  if (pair.a === pair.b) return { key: "diffPickTwo", fb: "Pick two different models." };
  if (!recA?.file || !recB?.file) return { key: "diffNoFile", fb: "File contents unavailable for one of the models (loaded from .frag?)." };
  return null;
}

/** Warnings for a finished run. gap: metres between the model boxes, null unknown. */
export function runWarnings(report, gap) {
  const out = [];
  const churn = guidChurn(report);
  if (churn > GUID_CHURN_WARN) {
    out.push({
      key: "diffChurnWarn",
      fb: "{pct} % of the elements exist in one model only. The GlobalIds may have been regenerated on export, so most changes show as removed and added.",
      vars: { pct: Math.round(churn * 100) },
    });
  }
  if (typeof gap === "number" && gap > OFFSET_TOL) {
    out.push({
      key: "diffOffsetWarn",
      fb: "A and B are {gap} m apart in 3D, so Overlap will not line up. Check the model positions.",
      vars: { gap: gap.toFixed(1) },
    });
  }
  return out;
}

/** True when a model of the shown run is no longer loaded. */
export function runStale(models, last) {
  if (!last) return false;
  const ids = new Set((models || []).map((m) => m.id));
  return !ids.has(last.idA) || !ids.has(last.idB);
}

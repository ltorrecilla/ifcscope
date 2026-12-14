// ============================================================
// cls-views.js — Clash review: saved views (step 6)
// ------------------------------------------------------------
// Pure, node-testable. A view is a saved set of the EXISTING filters of
// the clash list and the review dock (no filter types of its own):
//
//   { id, name, nameKey?, filter: {
//       statuses[], relations[], types[], prio[], levels[], zones[],
//       clsA[], clsB[], modelA, modelsB[], minDepth, group } }
//
// Empty list = no restriction (like every check filter). Built-in views
// are fixed; user views live in the clash store (per federation).
// navFilter (cls-panel.js) holds Sets: viewFilterOf / applyViewFilter
// convert between the two.
// ============================================================

export const CLS_VIEWS_BUILD = 2; // v2: zone filter (zones[], zone ids or NO_ZONE, cls-zone-tags.js); v1: built-in views, user views (normalize, compare, apply)

// "no relation stored" value of the relation filter (box-only result or
// a run before engine v17); never collides with a relation value
export const REL_NONE = "\u0001none";
const OPEN = ["New", "Active"];
const NO_DUPLICATES = ["embedded", "crossing", REL_NONE];

const SET_KEYS = ["statuses", "relations", "types", "prio", "levels", "zones", "clsA", "clsB", "modelsB"];
const MAX_VIEWS = 30;

// Built-in views. Ids are stable (remembered as the active view).
export const BUILTIN_VIEWS = [
  {
    id: "builtin-open", nameKey: "clsViewOpen", name: "Open issues",
    filter: { statuses: OPEN, relations: NO_DUPLICATES },
  },
  {
    id: "builtin-real", nameKey: "clsViewReal", name: "Real issues (MEP × MEP, High)",
    filter: { statuses: OPEN, relations: NO_DUPLICATES, types: ["mep"], prio: ["High"] },
  },
  {
    id: "builtin-openings", nameKey: "clsViewOpenings", name: "Missing openings by element",
    filter: { statuses: OPEN, relations: NO_DUPLICATES, types: ["opening"], group: "element" },
  },
  {
    id: "builtin-duplicates", nameKey: "clsViewDuplicates", name: "Duplicates to fix",
    filter: { relations: ["duplicate"] },
  },
  {
    id: "builtin-all", nameKey: "clsViewAll", name: "Everything",
    filter: {},
  },
];
export const DEFAULT_VIEW_ID = "builtin-open";

const strList = (v, max = 200) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x ?? "")).filter((x) => x !== ""))]
  .slice(0, max);
const GROUPS = ["", "element", "storey", "elementA", "elementB"];

/** One clean filter (unknown keys dropped, lists de-duplicated). */
export function normalizeFilter(f) {
  const out = {};
  for (const k of SET_KEYS) out[k] = strList(f?.[k]);
  out.modelA = String(f?.modelA || "");
  const d = Number(f?.minDepth);
  out.minDepth = Number.isFinite(d) && d > 0 ? Math.min(Math.round(d * 10) / 10, 100000) : 0;
  out.group = GROUPS.includes(f?.group) ? f.group : "";
  return out;
}

/** One clean user view (fresh id when missing). */
export function normalizeView(v) {
  return {
    id: String(v?.id || newViewId()).slice(0, 60),
    name: String(v?.name || "").trim().slice(0, 80),
    filter: normalizeFilter(v?.filter),
  };
}
/** Clean, de-duplicated (by id) user view list; built-in ids rejected. */
export function cleanViewList(list) {
  const seen = new Set(BUILTIN_VIEWS.map((b) => b.id));
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const n = normalizeView(v);
    if (!n.name || seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
    if (out.length >= MAX_VIEWS) break;
  }
  return out;
}
export function newViewId() {
  return "view-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** Built-in views, then the user's. Built-ins carry builtin: true. */
export function allViews(userList) {
  return [
    ...BUILTIN_VIEWS.map((b) => ({ ...b, builtin: true, filter: normalizeFilter(b.filter) })),
    ...cleanViewList(userList),
  ];
}
export function viewById(id, userList) {
  return allViews(userList).find((v) => v.id === id) || null;
}

/** Snapshot of a live filter object (Sets or arrays) as a view filter. */
export function viewFilterOf(nav) {
  const f = {};
  for (const k of SET_KEYS) f[k] = [...(nav?.[k] || [])];
  f.modelA = nav?.modelA || "";
  f.minDepth = nav?.minDepth || 0;
  f.group = nav?.group || "";
  return normalizeFilter(f);
}

/** Apply a view filter to a live filter object in place (Sets kept). */
export function applyViewFilter(nav, filter) {
  const f = normalizeFilter(filter);
  for (const k of SET_KEYS) {
    if (!(nav[k] instanceof Set)) nav[k] = new Set();
    nav[k].clear();
    for (const x of f[k]) nav[k].add(x);
  }
  nav.modelA = f.modelA;
  nav.minDepth = f.minDepth;
  nav.group = f.group;
  return nav;
}

/** Same filters? Order inside a list does not matter. */
export function sameFilter(a, b) {
  const x = normalizeFilter(a), y = normalizeFilter(b);
  for (const k of SET_KEYS) {
    if (x[k].length !== y[k].length) return false;
    const s = new Set(x[k]);
    if (!y[k].every((v) => s.has(v))) return false;
  }
  return x.modelA === y.modelA && x.minDepth === y.minDepth && x.group === y.group;
}

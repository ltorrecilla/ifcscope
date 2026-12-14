// ============================================================
// ins-view.js: Model Insights view model (P4 S5)
// ============================================================
// Pure module between ins-aggregate.js (data) and ins-panel.js (DOM).
// Everything the panel shows comes from one call:
//
//   buildView(rows, state) -> { rows, totals, byClass, byMaterial,
//                               table, options, dq, dqActive, sorted }
//
// so totals, bars and the table always use the same filtered rows.
// State is plain data owned by the panel; helpers here return new
// objects and never mutate it.
// ============================================================

import { filterRows, summarize, groupTotals, filterOptions, dataQuality, mepTotals } from "./ins-aggregate.js";
import { SEVERAL } from "./ins-mep.js";

export { INS_BUILD } from "./ins-units.js";

// measures in display order: key, unit, digits
export const MEASURES = [
  { key: "volumeNet", unit: "m³", digits: 2 },
  { key: "volumeGross", unit: "m³", digits: 2 },
  { key: "areaNet", unit: "m²", digits: 2 },
  { key: "areaGross", unit: "m²", digits: 2 },
  { key: "length", unit: "m", digits: 2 },
  { key: "mass", unit: "kg", digits: 0 },
];
const MEASURE = Object.fromEntries(MEASURES.map((m) => [m.key, m]));

export const FILTER_KEYS = ["models", "storeys", "categories", "types", "materials", "systemTypes", "systems", "kinds", "sizes"];
// filter lists each discipline view shows (S6c); the shared part is
// models and storeys (S6b+3)
export const FILTER_KEYS_BY = {
  arcstr: ["models", "storeys", "categories", "types", "materials"],
  mep: ["models", "storeys", "systemTypes", "systems", "kinds", "sizes", "types"],
};
export const BAR_MEASURES = ["count", "volumeNet", "areaNet", "length"];
export const BAR_MEASURES_BY = { arcstr: BAR_MEASURES, mep: ["count", "length"] };
export const TABLE_PAGE = 200;
export const BAR_TOP = 12;

/** Default panel state; the scope is building elements. */
export function defaultState() {
  return {
    filter: { scope: "building", models: [], storeys: [], categories: [], types: [], materials: [], systemTypes: [], systems: [], kinds: [], sizes: [] },
    barMeasure: "count",
    sort: { col: "category", dir: 1 },
    limit: TABLE_PAGE,
    dq: null,
  };
}

/** Locale number text; null gives "". */
export function formatNumber(value, digits, locale) {
  if (value == null || !Number.isFinite(value)) return "";
  try {
    return new Intl.NumberFormat(locale || undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  } catch (err) {
    return value.toFixed(digits);
  }
}

/** Number with its unit ("3.14 m³"); "count" has no unit and no decimals. */
export function formatMeasure(key, value, locale) {
  if (value == null) return "";
  if (key === "count") return formatNumber(value, 0, locale);
  const m = MEASURE[key];
  return `${formatNumber(value, m.digits, locale)} ${m.unit}`;
}

/** { n, count, pct } for a total's coverage line. */
export function coverageOf(total, count) {
  return { n: total.n, count, pct: count ? Math.round(total.coverage * 100) : 0 };
}

const groupValue = (g, measure) => (measure === "count" ? g.count : g[measure]?.sum ?? null);

/**
 * Bars for one grouping: largest first, the top N shown, the rest folded
 * into `other`. Groups without the value are counted in `missing`.
 */
export function barData(groups, measure, top = BAR_TOP) {
  const withValue = groups.filter((g) => groupValue(g, measure) != null);
  const sorted = withValue
    .map((g) => ({ key: g.key, label: g.label, kind: g.kind || null, value: groupValue(g, measure) }))
    .sort((a, b) => b.value - a.value);
  const bars = sorted.slice(0, top);
  const rest = sorted.slice(top);
  return {
    bars,
    other: rest.length ? { groups: rest.length, value: rest.reduce((s, b) => s + b.value, 0) } : null,
    max: bars.length ? Math.max(...bars.map((b) => b.value)) : 0,
    missing: groups.length - withValue.length,
  };
}

/** New filter with `key` added to or removed from list `name`. */
export function toggleFilterValue(filter, name, key) {
  const list = filter[name] || [];
  const next = list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
  return { ...filter, [name]: next };
}

/** Empty filter lists, same scope. */
export function resetFilter(filter) {
  const out = { scope: filter.scope || "building" };
  for (const k of FILTER_KEYS) out[k] = [];
  return out;
}

/** Number of filter lists in use. */
export function activeFilterCount(filter) {
  return FILTER_KEYS.filter((k) => (filter[k] || []).length).length;
}

// table columns: text columns read the row, measure columns its values
const TEXT_COL = {
  model: (r) => r.modelName ?? r.modelId,
  storey: (r) => r.storeyName,
  category: (r) => r.category,
  type: (r) => r.typeName,
  name: (r) => r.name,
  material: (r) => materialText(r),
  system: (r) => (r.system === SEVERAL ? (r.systems || []).join(", ") : r.system),
  kind: (r) => r.kind,
  size: (r) => r.size,
};
export const TABLE_COLUMNS = ["model", "storey", "category", "type", "name", "material", "volumeNet", "volumeGross", "areaNet", "length"];
export const TABLE_COLUMNS_BY = {
  arcstr: TABLE_COLUMNS,
  mep: ["model", "storey", "system", "kind", "type", "size", "length"],
};

/** Material names of a row, joined ("" when none). */
export function materialText(row) {
  return (row.materials?.parts || []).map((p) => p.material).filter(Boolean).join(", ");
}

const collator = typeof Intl !== "undefined" ? new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }) : null;

/** Sorted copy; missing values always go last. */
export function sortRows(rows, sort) {
  const col = sort?.col || "category";
  const dir = sort?.dir === -1 ? -1 : 1;
  const text = TEXT_COL[col];
  const get = text || ((r) => r.values?.[col] ?? null);
  const empty = (v) => v == null || v === "";
  return [...rows].sort((a, b) => {
    const va = get(a), vb = get(b);
    if (empty(va) || empty(vb)) return empty(va) === empty(vb) ? 0 : empty(va) ? 1 : -1;
    const c = text ? (collator ? collator.compare(String(va), String(vb)) : String(va).localeCompare(String(vb))) : va - vb;
    return c * dir;
  });
}

/** First `limit` rows and how many are left. */
export function pageRows(rows, limit) {
  return { rows: rows.slice(0, limit), more: Math.max(0, rows.length - limit) };
}

const sameDq = (a, b) => a && b && a.source === b.source && a.code === b.code && (a.measure ?? null) === (b.measure ?? null);

/**
 * Everything the panel draws. A Data quality pick (state.dq) narrows the
 * filtered rows to that item's elements; a pick that no longer exists is
 * ignored (dqActive null).
 */
export function buildView(allRows, state) {
  return createViewBuilder()(allRows, state);
}

/**
 * buildView with memory: each part is rebuilt only when its inputs
 * changed (same rows array, same filter object, same sort...). A bar
 * measure change then redoes only the bars, a sort only the table.
 * State must be replaced, not mutated, for this to see changes.
 */
export function createViewBuilder() {
  const memo = {};
  const keep = (name, deps, make) => {
    const m = memo[name];
    if (m && m.deps.length === deps.length && m.deps.every((d, i) => d === deps[i])) return m.value;
    const value = make();
    memo[name] = { deps, value };
    return value;
  };
  return function build(allRows, state) {
    const pick = state.dq;
    const base = keep("base", [allRows, state.filter, pick?.source, pick?.code, pick?.measure ?? null], () => {
      const filtered = filterRows(allRows, state.filter);
      const dq = dataQuality(filtered);
      const dqActive = pick ? dq.find((d) => sameDq(d, pick)) || null : null;
      const keys = dqActive ? new Set(dqActive.keys) : null;
      const rows = keys ? filtered.filter((r) => keys.has(r.key)) : filtered;
      return { rows, dq, dqActive, totals: summarize(rows) };
    });
    const sorted = keep("sorted", [base.rows, state.sort?.col, state.sort?.dir], () => sortRows(base.rows, state.sort));
    const limit = state.limit || TABLE_PAGE;
    const table = keep("table", [sorted, limit], () => {
      const page = pageRows(sorted, limit);
      return { rows: page.rows, more: page.more, total: base.rows.length };
    });
    // the two bar cards: class and material (ARC + STR), system type and
    // kind (MEP, S6c); names kept for the panel's parts
    const mep = state.discipline === "mep";
    const classGroups = keep("classGroups", [base.rows, mep], () => groupTotals(base.rows, mep ? "systemType" : "category"));
    const materialGroups = keep("materialGroups", [base.rows, mep], () => groupTotals(base.rows, mep ? "kind" : "material"));
    return {
      rows: base.rows,
      sorted,
      totals: base.totals,
      mep: mep ? keep("mepTotals", [base.rows], () => mepTotals(base.rows)) : null,
      byClass: keep("byClass", [classGroups, state.barMeasure], () => barData(classGroups, state.barMeasure)),
      byMaterial: keep("byMaterial", [materialGroups, state.barMeasure], () => barData(materialGroups, state.barMeasure)),
      table,
      options: keep("options", [allRows, state.filter.scope], () => filterOptions(allRows, state.filter.scope)),
      dq: base.dq,
      dqActive: base.dqActive,
    };
  };
}

// ---------- link to 3D (S6) ----------

/** [{ modelId, localIds }] per model, in row order, ids once. */
export function isolateGroups(rows) {
  const byModel = new Map();
  for (const r of rows) {
    if (!byModel.has(r.modelId)) byModel.set(r.modelId, new Set());
    byModel.get(r.modelId).add(r.id);
  }
  return [...byModel].map(([modelId, ids]) => ({ modelId, localIds: [...ids] }));
}

/** Union of { min, max } boxes (scene space); empty or inverted boxes skipped. */
export function unionBox(boxes) {
  let out = null;
  for (const b of boxes || []) {
    if (!b?.min || !b?.max) continue;
    if (b.min.x > b.max.x || b.min.y > b.max.y || b.min.z > b.max.z) continue;
    if (!out) { out = { min: { ...b.min }, max: { ...b.max } }; continue; }
    for (const k of ["x", "y", "z"]) {
      out.min[k] = Math.min(out.min[k], b.min[k]);
      out.max[k] = Math.max(out.max[k], b.max[k]);
    }
  }
  return out ? { min: { x: out.min.x, y: out.min.y, z: out.min.z }, max: { x: out.max.x, y: out.max.y, z: out.max.z } } : null;
}

/** Row keys of a qcp-selection detail; none without a model id. */
export function selectionKeys(detail) {
  const mid = detail?.modelId;
  if (!mid) return [];
  const ids = detail.localIds ?? detail.ids ?? [];
  return (Array.isArray(ids) ? ids : [ids]).map(Number).filter(Number.isFinite).map((id) => `${mid}:${id}`);
}

/** Table limit that shows the first selected row (pages of `page`). */
export function limitToShow(sortedRows, keys, limit, page = TABLE_PAGE) {
  if (!keys?.length) return limit;
  const want = new Set(keys);
  const i = sortedRows.findIndex((r) => want.has(r.key));
  if (i < 0 || i < limit) return limit;
  return Math.ceil((i + 1) / page) * page;
}

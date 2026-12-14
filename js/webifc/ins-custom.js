// ============================================================
// ins-custom.js: Model Insights Custom view core (P20 C2)
// ============================================================
// Pure module, no DOM, no engine. Turns collectCustom results (one per
// model) into rows, lists the fields found, and groups the rows by one
// or two fields with sums of several value fields.
// Plan: .claude/p20-custom-dashboard-plan.md (D44-D52).
//
//   fieldKey(field)               field = { src, name?, set? } -> key
//   customRows([{ model, modelId?, data }]) -> rows (one per element);
//     model = file name (shown, saved in setups), modelId = viewer id
//   rowValue(row, key)            -> { value, type, qty } | null
//   buildFieldList(rows)          -> [{ key, field, count, numeric, kind }]
//   measureOf(entry, units)       -> { value, kind, note } | null
//   groupCustom(rows, setup, filter) -> { rows, columns, groups, totals, quality }
//   chartData(groups, col, top)   -> { slices, other, total }
//   cleanSetup(setup)             -> setup | null
//
// Field keys: "model", "class", "storey", "type" (built-ins),
// "a:<Attribute>" (CUSTOM_ATTRS), 'p:["<Set>","<Property>"]'.
// Instance values win over type values (D46). Missing values group as
// NO_VALUE (D49). Sums in SI units (D48): measures scaled by the model
// unit; numbers without unit are summed as "plain" and noted; a column
// with more than one kind has no sum.
// ============================================================

import { parseQuantityText } from "./ins-quantities.js";
import { CUSTOM_ATTRS } from "./ins-collect.js";

export { INS_BUILD } from "./ins-units.js";

export const CUSTOM_LIMITS = { classes: 5, values: 8, warnAbove: 20000 };
export const NO_VALUE = "#novalue";
export const YES = "#yes";
export const NO = "#no";
export const BUILTIN_FIELDS = ["model", "class", "storey", "type"];
export const CHART_TOP = 12;

// Colours (C9, C10): the classifier colour list first (CLASSIFIER_COLOR_PALETTE
// in src/main.js, its grey left for Other; tests/ins-custom.test.cjs checks
// they match), then one saturated shade of each (Tailwind 500 for the 200
// shades, 700 for the 300 shades). Both lists take each hue once, then
// again (classifier: 300 shades, then 200): neighbouring groups never share
// a hue.
export const CLASSIFIER_SHADES = [
  "#fca5a5", "#fcd34d", "#bef264", "#6ee7b7", "#67e8f9", "#93c5fd", "#c4b5fd",
  "#fecaca", "#fde68a", "#d9f99d", "#a7f3d0", "#a5f3fc", "#bfdbfe", "#ddd6fe",
];
export const CUSTOM_STRONG = [
  "#ef4444", "#f59e0b", "#84cc16", "#10b981", "#06b6d4", "#3b82f6", "#8b5cf6",
  "#b91c1c", "#b45309", "#4d7c0f", "#047857", "#0e7490", "#1d4ed8", "#6d28d9",
];
export const CUSTOM_PALETTE = [...CLASSIFIER_SHADES, ...CUSTOM_STRONG];
export const OTHER_COLOR = "#cbd5e1";
export const NONE_COLOR = "#94a3b8";

/** Key of one field (see the header). */
export function fieldKey(f) {
  if (!f) return null;
  if (f.src === "attr") return `a:${f.name}`;
  if (f.src === "prop") return `p:${JSON.stringify([String(f.set ?? ""), String(f.name ?? "")])}`;
  return f.src;
}

/** Field of one key, or null when the key is not valid. */
export function fieldOf(key) {
  const k = String(key || "");
  if (BUILTIN_FIELDS.includes(k)) return { src: k };
  if (k.startsWith("a:")) return CUSTOM_ATTRS.includes(k.slice(2)) ? { src: "attr", name: k.slice(2) } : null;
  if (k.startsWith("p:")) {
    try {
      const a = JSON.parse(k.slice(2));
      if (Array.isArray(a) && a.length === 2 && a.every((x) => typeof x === "string")) return { src: "prop", set: a[0], name: a[1] };
    } catch (err) { /* not a key */ }
  }
  return null;
}

/** One row per element; property values by key, type values filled in. */
export function customRows(models) {
  const rows = [];
  for (const m of models || []) {
    const d = m?.data;
    if (!d) continue;
    for (const e of d.elements || []) {
      const type = e.typeId != null ? d.types?.get(e.typeId) : null;
      const values = new Map();
      for (const p of e.props || []) {
        const k = fieldKey({ src: "prop", set: p.set, name: p.name });
        if (!values.has(k)) values.set(k, p);
      }
      for (const p of type?.props || []) {
        const k = fieldKey({ src: "prop", set: p.set, name: p.name });
        if (!values.has(k)) values.set(k, p);
      }
      const modelId = m.modelId ?? m.model;
      rows.push({
        key: `${modelId}#${e.id}`,
        modelId,
        model: m.model,
        id: e.id,
        guid: e.guid,
        category: e.category,
        storey: e.storeyId != null ? d.storeys?.get(e.storeyId)?.name ?? null : null,
        type: type?.name ?? null,
        attrs: e.attrs || {},
        values,
        units: d.units || null,
      });
    }
  }
  return rows;
}

const entry = (value, type = null) => (value == null || value === "" ? null : { value, type, qty: null });

/** Value of one field on one row, or null when missing. */
export function rowValue(row, key) {
  switch (key) {
    case "model": return entry(row.model);
    case "class": return entry(row.category);
    case "storey": return entry(row.storey);
    case "type": return entry(row.type);
    default:
      if (String(key).startsWith("a:")) return entry(row.attrs?.[key.slice(2)] ?? null);
      return row.values.get(key) || null;
  }
}

// IFC value types with a unit kind; the rest of the numbers are "plain"
// (no unit) or another measure summed as written
const MEASURE_KIND = {
  IFCLENGTHMEASURE: "length", IFCPOSITIVELENGTHMEASURE: "length", IFCNONNEGATIVELENGTHMEASURE: "length",
  IFCAREAMEASURE: "area", IFCVOLUMEMEASURE: "volume", IFCMASSMEASURE: "mass", IFCCOUNTMEASURE: "count",
};
const PLAIN = /^(IFCREAL|IFCINTEGER|IFCNUMERICMEASURE|IFCPOSITIVEINTEGER|IFCLABEL|IFCTEXT|IFCIDENTIFIER)$/;
const SCALED = new Set(["length", "area", "volume", "mass"]);
const TEXT_KINDS = ["area", "volume", "length", "mass"];
const scaled = (n, f) => Number((n * f).toPrecision(15));

/**
 * Number of one value in SI, with its kind and a note:
 * "plain-number" (no unit), "unit-missing" (model unit unknown, value as
 * written), "not-number" (text or boolean). null when there is no value.
 */
export function measureOf(e, units) {
  if (!e || e.value == null) return null;
  const notNumber = { value: null, kind: null, note: "not-number" };
  const type = String(e.type || "").toUpperCase();
  if (typeof e.value === "number") {
    if (!Number.isFinite(e.value)) return notNumber;
    const kind = e.qty || MEASURE_KIND[type] || (!type || PLAIN.test(type) ? "plain" : type);
    if (kind === "plain") return { value: e.value, kind, note: "plain-number" };
    if (!SCALED.has(kind)) return { value: e.value, kind, note: null };
    const scale = units?.[kind]?.scale;
    return scale == null ? { value: e.value, kind, note: "unit-missing" } : { value: scaled(e.value, scale), kind, note: null };
  }
  if (typeof e.value !== "string") return notNumber;
  for (const kind of TEXT_KINDS) {
    const r = parseQuantityText(e.value, kind);
    if (!r.error) return { value: r.value, kind, note: null };
    if (r.error === "no-unit") break;
  }
  const s = e.value.trim();
  if (/^[-+]?\d+(?:[.,]\d+)?$/.test(s)) return { value: Number(s.replace(",", ".")), kind: "plain", note: "plain-number" };
  return notNumber;
}

/** Fields found on the rows: built-ins, attributes, properties by set A-Z. */
export function buildFieldList(rows) {
  const out = BUILTIN_FIELDS.map((src) => ({ key: src, field: { src }, count: 0, numeric: 0, kind: null }));
  const attrs = CUSTOM_ATTRS.map((name) => ({ key: `a:${name}`, field: { src: "attr", name }, count: 0, numeric: 0, kind: null }));
  const props = new Map();
  const kinds = new Map();
  for (const r of rows || []) {
    for (const f of out) if (rowValue(r, f.key)) f.count += 1;
    for (const f of attrs) {
      const e = rowValue(r, f.key);
      if (!e) continue;
      f.count += 1;
      if (measureOf(e, r.units)?.kind) f.numeric += 1;
    }
    for (const [k, e] of r.values) {
      if (!props.has(k)) props.set(k, { key: k, field: { src: "prop", set: e.set, name: e.name }, count: 0, numeric: 0, kind: null });
      const f = props.get(k);
      f.count += 1;
      const m = measureOf(e, r.units);
      if (m?.kind) {
        f.numeric += 1;
        const seen = kinds.get(k) || new Map();
        seen.set(m.kind, (seen.get(m.kind) || 0) + 1);
        kinds.set(k, seen);
      }
    }
  }
  for (const [k, seen] of kinds) props.get(k).kind = [...seen.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const byName = (a, b) => a.field.set.localeCompare(b.field.set) || a.field.name.localeCompare(b.field.name);
  return [...out, ...attrs.filter((f) => f.count), ...[...props.values()].sort(byName)];
}

/** Group key of one value: trimmed text, Yes / No, NO_VALUE when missing. */
export function groupText(e) {
  if (!e || e.value == null) return NO_VALUE;
  if (typeof e.value === "boolean") return e.value ? YES : NO;
  const s = String(e.value).trim();
  return s ? s : NO_VALUE;
}

const upper = (list) => (list || []).map((c) => String(c).toUpperCase());

function newGroup(key, n) {
  return { key, count: 0, sums: new Array(n).fill(null), keys: [], children: null, sub: null };
}

function addTo(g, r, nums) {
  g.count += 1;
  g.keys.push(r.key);
  nums.forEach((m, i) => { if (m && m.value != null) g.sums[i] = (g.sums[i] ?? 0) + m.value; });
}

// largest first by the first value, then by count; NO_VALUE last; A-Z
function sortGroups(list) {
  const first = (g) => (g.sums.length && g.sums[0] != null ? g.sums[0] : -Infinity);
  return list.sort((a, b) => (a.key === NO_VALUE) - (b.key === NO_VALUE) || first(b) - first(a) || b.count - a.count || String(a.key).localeCompare(String(b.key)));
}

/**
 * Rows of the setup's models and classes, filtered by the chosen groups
 * (filter.g1 / filter.g2, empty = all), grouped in one or two levels.
 * setup: { models?, classes?, groupBy, thenBy?, values: [key] }.
 */
export function groupCustom(allRows, setup, filter = {}) {
  const models = setup?.models?.length ? new Set(setup.models) : null;
  const classes = setup?.classes?.length ? new Set(upper(setup.classes)) : null;
  const values = setup?.values || [];
  const g1 = filter?.g1?.length ? new Set(filter.g1) : null;
  const g2 = filter?.g2?.length && setup?.thenBy ? new Set(filter.g2) : null;
  const hide = filter?.hide?.length ? new Set(filter.hide) : null; // C11: unticked level 1 groups
  const quality = new Map();
  const note = (code, field, key) => {
    const id = `${code}|${field}`;
    if (!quality.has(id)) quality.set(id, { code, field, count: 0, keys: [] });
    const q = quality.get(id);
    q.count += 1;
    q.keys.push(key);
  };

  const rows = [];
  const measured = [];
  for (const r of allRows || []) {
    if (models && !models.has(r.model)) continue;
    if (classes && !classes.has(String(r.category).toUpperCase())) continue;
    const k1 = groupText(rowValue(r, setup.groupBy));
    const k2 = setup.thenBy ? groupText(rowValue(r, setup.thenBy)) : null;
    if (hide && hide.has(k1)) continue;
    if (g1 && !g1.has(k1)) continue;
    if (g2 && !g2.has(k2)) continue;
    rows.push(r);
    measured.push({ r, k1, k2, nums: values.map((k) => measureOf(rowValue(r, k), r.units)) });
  }

  // a column sums only when all its numbers share one kind
  const columns = values.map((key, i) => {
    const kinds = new Set();
    let count = 0;
    for (const m of measured) if (m.nums[i]?.kind) { kinds.add(m.nums[i].kind); count += 1; }
    const mixed = kinds.size > 1;
    return { key, kind: mixed ? null : [...kinds][0] || null, mixed, count };
  });
  for (const m of measured) {
    if (m.k1 === NO_VALUE) note("no-value", setup.groupBy, m.r.key);
    if (setup.thenBy && m.k2 === NO_VALUE) note("no-value", setup.thenBy, m.r.key);
    m.nums = m.nums.map((x, i) => {
      if (!x) return null;
      if (x.note) note(x.note, values[i], m.r.key);
      if (columns[i].mixed && x.kind) note("mixed-kinds", values[i], m.r.key);
      return columns[i].mixed ? null : x;
    });
  }

  const n = values.length;
  const top = new Map();
  const totals = newGroup(null, n);
  for (const m of measured) {
    if (!top.has(m.k1)) top.set(m.k1, newGroup(m.k1, n));
    const g = top.get(m.k1);
    addTo(g, m.r, m.nums);
    addTo(totals, m.r, m.nums);
    if (setup.thenBy) {
      g.sub ||= new Map();
      if (!g.sub.has(m.k2)) g.sub.set(m.k2, newGroup(m.k2, n));
      addTo(g.sub.get(m.k2), m.r, m.nums);
    }
  }
  const groups = sortGroups([...top.values()]);
  for (const g of groups) {
    if (g.sub) g.children = sortGroups([...g.sub.values()]);
    delete g.sub;
  }
  delete totals.sub;
  const order = { "no-value": 0, "mixed-kinds": 1, "unit-missing": 2, "plain-number": 3, "not-number": 4 };
  return {
    rows,
    columns,
    groups,
    totals,
    quality: [...quality.values()].sort((a, b) => order[a.code] - order[b.code] || b.count - a.count),
  };
}

/**
 * Donut and bar slices for level 1: column `col` (-1 = count), top N
 * largest, the rest as `other`. Groups without the value are left out.
 */
export function chartData(groups, col, top = CHART_TOP) {
  const val = (g) => (col < 0 ? g.count : g.sums[col]);
  const list = (groups || []).filter((g) => val(g) != null && val(g) > 0)
    .map((g) => ({ key: g.key, value: val(g) }))
    .sort((a, b) => b.value - a.value);
  const slices = list.slice(0, top);
  const rest = list.slice(top);
  const total = list.reduce((s, x) => s + x.value, 0);
  for (const s of slices) s.share = total ? s.value / total : 0;
  return { slices, other: rest.length ? { groups: rest.length, value: rest.reduce((s, x) => s + x.value, 0), keys: rest.map((x) => x.key) } : null, total };
}

/** Level 1 colours (C9): chart order, No value grey. Map key -> colour. */
export function groupColors(chart) {
  const map = new Map();
  (chart?.slices || []).forEach((s, i) => map.set(s.key, s.key === NO_VALUE ? NONE_COLOR : CUSTOM_PALETTE[i % CUSTOM_PALETTE.length]));
  return map;
}

/**
 * 3D paint of grouped rows (C9): [{ modelId, localIds, color }], one entry
 * per model and colour; a group without a chart colour is Other grey.
 */
export function paintGroups(rows, groupBy, colors) {
  const out = new Map();
  for (const r of rows || []) {
    const color = colors?.get(groupText(rowValue(r, groupBy))) || OTHER_COLOR;
    const k = `${r.modelId}|${color}`;
    if (!out.has(k)) out.set(k, { modelId: r.modelId, localIds: [], color });
    out.get(k).localIds.push(r.id);
  }
  return [...out.values()];
}

const cleanText = (s, max = 120) => (typeof s === "string" ? s.trim().slice(0, max) : "");

/**
 * Valid setup or null (D45, D52): at least one class and a group field;
 * at most 5 classes and 8 values; unknown fields dropped.
 */
export function cleanSetup(s) {
  if (!s || typeof s !== "object") return null;
  const uniq = (list) => [...new Set(list)];
  const classes = uniq((Array.isArray(s.classes) ? s.classes : []).filter((c) => typeof c === "string" && /^[A-Za-z0-9_]+$/.test(c)).map((c) => c.toUpperCase())).slice(0, CUSTOM_LIMITS.classes);
  const groupBy = fieldOf(s.groupBy) ? s.groupBy : null;
  if (!classes.length || !groupBy) return null;
  const thenBy = fieldOf(s.thenBy) && s.thenBy !== groupBy ? s.thenBy : null;
  const values = uniq((Array.isArray(s.values) ? s.values : []).filter((k) => fieldOf(k))).slice(0, CUSTOM_LIMITS.values);
  const models = uniq((Array.isArray(s.models) ? s.models : []).filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim()));
  return { id: cleanText(s.id, 40) || null, name: cleanText(s.name), models, classes, groupBy, thenBy, values };
}

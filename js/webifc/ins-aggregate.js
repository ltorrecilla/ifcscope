// ============================================================
// ins-aggregate.js: Model Insights rows, filters and totals (P4 S4)
// ============================================================
// Pure module. Turns collected models (ins-collect.js) into one row per
// element with resolved quantities (ins-quantities.js) and materials
// (ins-materials.js), then filters, groups and checks them. No DOM, no
// engine: ins-panel (S5) renders what this returns.
//
//   buildRows([{ modelId, modelName, data }])        -> rows
//   filterRows(rows, filter)                          -> rows
//   summarize(rows)                                   -> totals with coverage
//   groupTotals(rows, by)  by: model|storey|category|type|material
//   filterOptions(rows, scope)                        -> values with counts
//   dataQuality(rows)                                 -> [{ source, code, measure, count, keys }]
//
// Rules (plan "Aggregation rules", 2026-12-07):
//   - Row key "modelId:localId": local ids belong to one model only.
//   - Scope: building elements are counted; spaces and sites are reported
//     apart (scope "space" / "site"); openings never count; an element
//     that is the parent of other elements is an assembly: its parts
//     count, the parent does not (no double count).
//   - Every total says how many elements carried the value (n) and the
//     coverage n / count. No value is null, never zero.
//   - Filters combine with AND; the values inside one filter with OR. An
//     empty or missing list is no filter. A material filter keeps the
//     whole element (its other materials stay in the material groups).
//   - Material groups split volume by share (ins-materials.js); what
//     cannot be split is the "#unallocated" group, elements without any
//     material the "#none" group, so material volumes add up to the total.
//     Area and length go to every layer, so material areas can exceed the
//     building area (said in the panel).
// ============================================================

import { resolveElementQuantities, MEASURE_SLOTS } from "./ins-quantities.js";
import { resolveElementMaterials, allocateQuantities } from "./ins-materials.js";
import { mepFields, segmentLength, SEGMENT_KINDS, NONE as MEP_NONE } from "./ins-mep.js";

export { INS_BUILD } from "./ins-units.js";

export const UNALLOCATED = "#unallocated";
export const NO_MATERIAL = "#none";
export const UNNAMED = "#unnamed";

const OPENING = /^IFC(OPENINGELEMENT|OPENINGSTANDARDCASE|VOIDINGFEATURE)$/;
const SITE = /^IFC(SITE|BUILDING|BUILDINGSTOREY|FACILITY|FACILITYPART|BRIDGE|BRIDGEPART|ROAD|ROADPART|RAILWAY|RAILWAYPART|MARINEFACILITY|MARINEPART|EXTERNALSPATIALELEMENT|SPATIALZONE)$/;

const materialKey = (name) => (name == null ? UNNAMED : name);

/** Ids that are the parent of a part (assemblies); openings are no parts. */
export function assemblyParents(elements) {
  const parents = new Set();
  for (const e of elements || []) {
    if (e.parentId != null && !OPENING.test(e.category)) parents.add(e.parentId);
  }
  return parents;
}

/** Scope of one element { id, category }: building, space, site, assembly, opening. */
export function scopeOf(e, parents) {
  if (OPENING.test(e.category)) return "opening";
  if (e.category === "IFCSPACE") return "space";
  if (SITE.test(e.category)) return "site";
  if (parents.has(e.id)) return "assembly";
  return "building";
}

/** One row per element of every model. */
export function buildRows(models) {
  const rows = [];
  for (const { modelId, modelName = null, data } of models || []) {
    if (!data) continue;
    const parents = assemblyParents(data.elements);
    for (const e of data.elements || []) {
      const type = e.typeId != null ? data.types?.get(e.typeId) || null : null;
      const storey = e.storeyId != null ? data.storeys?.get(e.storeyId) || null : null;
      const quantities = resolveElementQuantities(e, type, data.units);
      const materials = resolveElementMaterials(e, type, data.materials, data.units);
      // S6c: MEP fields; older Revit segments keep their length in a set
      // the quantity rules do not read (D34)
      const mep = mepFields(e, type, data.units);
      if (mep && SEGMENT_KINDS.has(mep.kind) && !quantities.length) {
        const sl = segmentLength(e, type, data.units);
        if (sl) quantities.length = { value: sl.value, basis: "unspecified", source: "vendor", rank: 3, level: "occurrence", set: sl.set, prop: sl.prop, unit: sl.unit ?? null };
      }
      const alloc = allocateQuantities(materials, quantities);
      const values = {};
      for (const k of MEASURE_SLOTS) values[k] = quantities[k] ? quantities[k].value : null;
      rows.push({
        key: `${modelId}:${e.id}`,
        modelId,
        modelName,
        id: e.id,
        guid: e.guid,
        category: e.category,
        name: e.name,
        objectType: e.objectType,
        typeId: e.typeId,
        typeKey: `${modelId}:${e.typeId ?? "-"}`,
        typeName: type?.name ?? null,
        storeyId: e.storeyId,
        storeyKey: `${modelId}:${e.storeyId ?? "-"}`,
        storeyName: storey?.name ?? null,
        elevation: storey?.elevation ?? null,
        parentId: e.parentId,
        scope: scopeOf(e, parents),
        values,
        quantities,
        materials,
        alloc,
        materialKeys: materials.kind === "none" ? [NO_MATERIAL] : [...new Set(materials.parts.map((p) => materialKey(p.material)))],
        kind: mep?.kind ?? null,
        system: mep?.system ?? null,
        systemType: mep?.systemType ?? null,
        systems: mep?.systems ?? [],
        size: mep?.size ?? null,
        systemKey: mep ? mep.system ?? MEP_NONE : null,
        systemTypeKey: mep ? mep.systemType ?? MEP_NONE : null,
        sizeKey: mep ? mep.size ?? MEP_NONE : null,
        // S6g: length from a number without unit: "assumed" | "corrected"
        lengthUnit: quantities.length?.unit ?? null,
      });
    }
  }
  return rows;
}

const asSet = (list) => (list && (list.size ?? list.length) ? new Set(list) : null);

/**
 * filter: { scope = "building" | "space" | "site" | "assembly" | "opening" | "all",
 *           models, storeys, categories, types, materials,
 *           systemTypes, systems, kinds, sizes (S6c) }  (lists of keys)
 */
export function filterRows(rows, filter = {}) {
  const scope = filter.scope || "building";
  const models = asSet(filter.models);
  const storeys = asSet(filter.storeys);
  const categories = asSet(filter.categories);
  const types = asSet(filter.types);
  const materials = asSet(filter.materials);
  const systemTypes = asSet(filter.systemTypes);
  const systems = asSet(filter.systems);
  const kinds = asSet(filter.kinds);
  const sizes = asSet(filter.sizes);
  return rows.filter((r) =>
    (scope === "all" || r.scope === scope)
    && (!models || models.has(r.modelId))
    && (!storeys || storeys.has(r.storeyKey))
    && (!categories || categories.has(r.category))
    && (!types || types.has(r.typeKey))
    && (!materials || r.materialKeys.some((k) => materials.has(k)))
    && (!systemTypes || systemTypes.has(r.systemTypeKey))
    && (!systems || systems.has(r.systemKey))
    && (!kinds || kinds.has(r.kind))
    && (!sizes || sizes.has(r.sizeKey)));
}

function emptyTotals() {
  const t = { count: 0 };
  for (const k of MEASURE_SLOTS) t[k] = { sum: null, n: 0, coverage: 0 };
  return t;
}

function add(t, k, value) {
  if (value == null) return;
  t[k].sum = (t[k].sum ?? 0) + value;
  t[k].n += 1;
}

function finish(t) {
  for (const k of MEASURE_SLOTS) t[k].coverage = t.count ? t[k].n / t.count : 0;
  return t;
}

/** Totals over rows; scopes counts the rows per scope. */
export function summarize(rows) {
  const t = emptyTotals();
  t.scopes = {};
  for (const r of rows) {
    t.count += 1;
    t.scopes[r.scope] = (t.scopes[r.scope] || 0) + 1;
    for (const k of MEASURE_SLOTS) add(t, k, r.values[k]);
  }
  return finish(t);
}

const GROUP = {
  model: (r) => ({ key: r.modelId, label: r.modelName, modelId: r.modelId }),
  storey: (r) => ({ key: r.storeyKey, label: r.storeyName, modelId: r.modelId, elevation: r.elevation }),
  category: (r) => ({ key: r.category, label: r.category }),
  type: (r) => ({ key: r.typeKey, label: r.typeName, modelId: r.modelId }),
  // S6c: MEP groupings; the panel names the "#none" / "#several" keys
  systemType: (r) => ({ key: r.systemTypeKey, label: r.systemType }),
  system: (r) => ({ key: r.systemKey, label: r.system }),
  kind: (r) => ({ key: r.kind, label: r.kind }),
  size: (r) => ({ key: r.sizeKey, label: r.size }),
};

function byLabel(a, b) {
  const la = a.label ?? "￿";
  const lb = b.label ?? "￿";
  return la < lb ? -1 : la > lb ? 1 : 0;
}

function materialGroups(rows) {
  const groups = new Map();
  const group = (key, kind, label) => {
    if (!groups.has(key)) groups.set(key, { key, kind, label, ...emptyTotals() });
    return groups.get(key);
  };
  for (const r of rows) {
    if (r.materials.kind === "none") {
      const g = group(NO_MATERIAL, "none", null);
      g.count += 1;
      for (const k of MEASURE_SLOTS) add(g, k, r.values[k]);
      continue;
    }
    const seen = new Set();
    for (const row of r.alloc.rows) {
      const key = materialKey(row.material);
      const g = group(key, "material", row.material);
      if (!seen.has(key)) { g.count += 1; seen.add(key); }
      for (const k of MEASURE_SLOTS) add(g, k, row[k]);
    }
    const un = r.alloc.unallocated;
    if (MEASURE_SLOTS.some((k) => un[k] != null)) {
      const g = group(UNALLOCATED, "unallocated", null);
      g.count += 1;
      for (const k of MEASURE_SLOTS) add(g, k, un[k]);
    }
  }
  // the coverage of a material group is against its own element count
  const list = [...groups.values()].map(finish);
  const special = (g) => (g.kind === "material" ? 0 : g.kind === "unallocated" ? 1 : 2);
  return list.sort((a, b) => special(a) - special(b) || byLabel(a, b));
}

/** Group totals; storeys sort by model then elevation, others by label. */
export function groupTotals(rows, by) {
  if (by === "material") return materialGroups(rows);
  const pick = GROUP[by];
  if (!pick) throw new Error(`ins-aggregate: unknown grouping ${by}`);
  const groups = new Map();
  for (const r of rows) {
    const head = pick(r);
    if (!groups.has(head.key)) groups.set(head.key, { ...head, ...emptyTotals() });
    const g = groups.get(head.key);
    g.count += 1;
    for (const k of MEASURE_SLOTS) add(g, k, r.values[k]);
  }
  const list = [...groups.values()].map(finish);
  if (by === "storey") {
    const order = [];
    for (const r of rows) if (!order.includes(r.modelId)) order.push(r.modelId);
    return list.sort((a, b) => order.indexOf(a.modelId) - order.indexOf(b.modelId)
      || (a.elevation ?? Infinity) - (b.elevation ?? Infinity) || byLabel(a, b));
  }
  return list.sort(byLabel);
}

/** Values for the filter lists, with element counts, in one scope. */
export function filterOptions(rows, scope = "building") {
  const inScope = filterRows(rows, { scope });
  const pick = (fn) => {
    const m = new Map();
    for (const r of inScope) {
      for (const o of fn(r)) {
        if (!m.has(o.key)) m.set(o.key, { ...o, count: 0 });
        m.get(o.key).count += 1;
      }
    }
    return [...m.values()];
  };
  return {
    models: pick((r) => [{ key: r.modelId, label: r.modelName }]),
    storeys: pick((r) => [{ key: r.storeyKey, label: r.storeyName, modelId: r.modelId, elevation: r.elevation }]),
    categories: pick((r) => [{ key: r.category, label: r.category }]).sort(byLabel),
    types: pick((r) => [{ key: r.typeKey, label: r.typeName, modelId: r.modelId }]).sort(byLabel),
    materials: pick((r) => r.materialKeys.map((k) => ({ key: k, label: k.startsWith("#") ? null : k }))).sort(byLabel),
    systemTypes: pick((r) => (r.kind ? [{ key: r.systemTypeKey, label: r.systemType }] : [])).sort(byLabel),
    systems: pick((r) => (r.kind ? [{ key: r.systemKey, label: r.system }] : [])).sort(byLabel),
    kinds: pick((r) => (r.kind ? [{ key: r.kind, label: r.kind }] : [])),
    sizes: pick((r) => (r.kind ? [{ key: r.sizeKey, label: r.size }] : [])).sort(byLabel),
  };
}

/**
 * Data quality list for the rows given. Sources: "quantity" (rules of
 * ins-quantities.js, per measure), "material" (ins-materials.js) and
 * "element" (no-material, no-quantity, unallocated).
 */
export function dataQuality(rows) {
  const items = new Map();
  const note = (source, code, measure, key) => {
    const id = `${source}|${code}|${measure ?? ""}`;
    if (!items.has(id)) items.set(id, { source, code, measure: measure ?? null, count: 0, keys: [] });
    const it = items.get(id);
    if (it.keys[it.keys.length - 1] === key) return;
    it.keys.push(key);
    it.count += 1;
  };
  for (const r of rows) {
    for (const i of r.quantities.issues) note("quantity", i.kind, i.measure, r.key);
    for (const i of r.materials.issues) note("material", i.code, null, r.key);
    if (r.scope !== "building") continue;
    if (r.kind) {
      // S6c: MEP rows; material is a column there, not a check
      const segment = SEGMENT_KINDS.has(r.kind);
      if (r.systemKey === MEP_NONE) note("element", "no-system", null, r.key);
      if ((segment || r.kind === "fitting") && r.sizeKey === MEP_NONE) note("element", "no-size", null, r.key);
      if (segment && r.values.length == null) note("element", "no-length", null, r.key);
      if (segment && r.lengthUnit) note("element", `unit-${r.lengthUnit}`, null, r.key);
      continue;
    }
    if (r.materials.kind === "none") note("element", "no-material", null, r.key);
    else if (!r.materials.allocated && MEASURE_SLOTS.some((k) => r.alloc.unallocated[k] != null)) note("element", "unallocated", null, r.key);
    if (MEASURE_SLOTS.every((k) => r.values[k] == null) && !r.quantities.issues.length) note("element", "no-quantity", null, r.key);
  }
  const order = { element: 0, quantity: 1, material: 2 };
  return [...items.values()].sort((a, b) => order[a.source] - order[b.source] || b.count - a.count);
}

/**
 * MEP totals (S6c): length and its coverage over segments only; systems
 * counts the distinct system names (an element with several adds each).
 */
export function mepTotals(rows) {
  const t = { count: 0, segments: 0, length: { sum: null, n: 0, coverage: 0 }, systems: 0 };
  const names = new Set();
  for (const r of rows) {
    t.count += 1;
    for (const s of r.systems || []) names.add(s);
    if (!SEGMENT_KINDS.has(r.kind)) continue;
    t.segments += 1;
    if (r.values.length != null) { t.length.sum = (t.length.sum ?? 0) + r.values.length; t.length.n += 1; }
  }
  t.length.coverage = t.segments ? t.length.n / t.segments : 0;
  t.systems = names.size;
  return t;
}

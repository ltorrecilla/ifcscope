// ============================================================
// ins-disciplines.js: Model Insights discipline split (P4 S6b)
// ============================================================
// Pure module. Splits IFC classes into two disciplines:
//   "arcstr"  architecture + structure (walls and slabs belong to both,
//             so they are not split further); also spaces, sites,
//             openings, proxies and any unknown class
//   "mep"     building services: the IfcDistributionElement family,
//             IFC2x3 generic classes (IfcFlowSegment...) and the IFC4
//             specific ones (IfcPipeSegment...)
// and builds the class overview from the spatial scan of each model
// (ins-collect scanModel: class -> element ids, no property read).
//
//   disciplineOf(category)                 -> "arcstr" | "mep"
//   classOverview(scans)                   -> { classes, models, totals }
//   idsForDiscipline(scan, discipline)     -> ids the discipline reads
//   classGroups(scans, categories)         -> [{ modelId, localIds }]
//   disciplineDonut(overview, top)         -> { total, inner, outer } slices
//   filterScans(scans, filter)             -> scans cut by scope, models, storeys
//   scanOptions(scans, scope)              -> { models, storeys } filter lists
// ============================================================

export { INS_BUILD } from "./ins-units.js";

export const DISCIPLINES = ["arcstr", "mep"];

// IfcDistributionElement and its subtypes (IFC2x3, IFC4, IFC4x3)
const MEP = new RegExp("^IFC(" + [
  "DISTRIBUTION\\w*", "FLOW\\w*", "ENERGYCONVERSIONDEVICE",
  "PIPE\\w*", "DUCT\\w*", "CABLE\\w*", "ELECTRIC\\w*",
  "AIRTERMINAL\\w*", "AIRTOAIRHEATRECOVERY", "SANITARYTERMINAL", "WASTETERMINAL", "STACKTERMINAL",
  "FIRESUPPRESSIONTERMINAL", "LIQUIDTERMINAL", "SPACEHEATER", "LIGHTFIXTURE", "LAMP", "OUTLET", "JUNCTIONBOX",
  "SWITCHINGDEVICE", "PROTECTIVEDEVICE\\w*", "VALVE", "PUMP", "FAN", "COMPRESSOR", "BOILER", "BURNER", "CHILLER",
  "COIL", "COOLEDBEAM", "COOLINGTOWER", "CONDENSER", "EVAPORATOR", "EVAPORATIVECOOLER", "HEATEXCHANGER",
  "HUMIDIFIER", "DAMPER", "FILTER", "INTERCEPTOR", "TANK", "MEDICALDEVICE", "ENGINE", "TUBEBUNDLE",
  "TRANSFORMER", "MOTORCONNECTION", "SOLARDEVICE", "UNITARYEQUIPMENT", "UNITARYCONTROLELEMENT",
  "SENSOR", "ACTUATOR", "ALARM", "CONTROLLER", "COMMUNICATIONSAPPLIANCE", "MOBILETELECOMMUNICATIONSAPPLIANCE",
  "AUDIOVISUALAPPLIANCE",
].join("|") + ")$");

/** "mep" for building services classes, "arcstr" for every other class. */
export function disciplineOf(category) {
  return MEP.test(String(category || "").toUpperCase()) ? "mep" : "arcstr";
}

const countOf = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);

/**
 * Class overview of all scanned models.
 * scans: [{ modelId, modelName, classes: Map(category -> ids | count) }]
 * classes: largest first; models: in the given order.
 */
export function classOverview(scans) {
  const byClass = new Map();
  const models = [];
  const totals = { total: 0, arcstr: 0, mep: 0 };
  for (const s of scans || []) {
    const m = { modelId: s.modelId, modelName: s.modelName ?? s.modelId, total: 0, arcstr: 0, mep: 0 };
    for (const [category, ids] of s.classes || []) {
      const n = countOf(ids);
      if (!n) continue;
      const d = disciplineOf(category);
      let c = byClass.get(category);
      if (!c) byClass.set(category, (c = { category, discipline: d, total: 0, byModel: {} }));
      c.total += n;
      c.byModel[s.modelId] = (c.byModel[s.modelId] || 0) + n;
      m.total += n;
      m[d] += n;
    }
    totals.total += m.total;
    totals.arcstr += m.arcstr;
    totals.mep += m.mep;
    models.push(m);
  }
  const classes = [...byClass.values()].sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));
  return { classes, models, totals };
}

/** Sorted element ids of one discipline in one scanned model. */
export function idsForDiscipline(scan, discipline) {
  const out = [];
  for (const [category, ids] of scan?.classes || []) {
    if (disciplineOf(category) === discipline && Array.isArray(ids)) out.push(...ids);
  }
  return out.sort((a, b) => a - b);
}

/** Isolation groups (per model) for the chosen classes. */
export function classGroups(scans, categories) {
  const want = new Set(categories || []);
  if (!want.size) return [];
  const out = [];
  for (const s of scans || []) {
    const ids = [];
    for (const [category, list] of s.classes || []) if (want.has(category) && Array.isArray(list)) ids.push(...list);
    if (ids.length) out.push({ modelId: s.modelId, localIds: ids });
  }
  return out;
}

/**
 * Donut slices of the class overview (S6b+).
 * inner: one slice per discipline; outer: the `top` largest classes of each
 * discipline plus one "Other" slice (category null) for the rest, in the
 * same order, so both rings line up. A single class left over keeps its
 * name. Each slice: { discipline, category?, total, share, categories }.
 */
export function disciplineDonut(ov, top = 4) {
  const total = ov?.totals?.total || 0;
  const share = (v) => (total ? v / total : 0);
  const inner = [];
  const outer = [];
  for (const d of DISCIPLINES) {
    const list = (ov?.classes || []).filter((c) => c.discipline === d && c.total);
    const sum = list.reduce((s, c) => s + c.total, 0);
    if (!sum) continue;
    inner.push({ discipline: d, total: sum, share: share(sum), categories: list.map((c) => c.category) });
    const named = list.length === top + 1 ? list : list.slice(0, top);
    for (const c of named) outer.push({ discipline: d, category: c.category, total: c.total, share: share(c.total), categories: [c.category] });
    const rest = list.slice(named.length);
    if (rest.length) {
      const n = rest.reduce((s, c) => s + c.total, 0);
      outer.push({ discipline: d, category: null, total: n, share: share(n), categories: rest.map((c) => c.category) });
    }
  }
  return { total, inner, outer };
}

// ---------- S6b+3: Classes page filters ----------
// The scan knows storey and scope per element (ins-collect scanModel), so
// the Classes page filters like the ARC + STR view: same scope rules, same
// storey keys "modelId:storeyId" ("-" when none), so the filter carries over.

const asSet = (list) => (list && list.length ? new Set(list) : null);
const storeyKeyOf = (modelId, storeyId) => `${modelId}:${storeyId ?? "-"}`;

/** Scans cut to one scope, the chosen models and storeys; classes keep their order. */
export function filterScans(scans, filter = {}) {
  const scope = filter.scope || "building";
  const models = asSet(filter.models);
  const storeys = asSet(filter.storeys);
  const out = [];
  for (const s of scans || []) {
    if (models && !models.has(s.modelId)) continue;
    if (!s.elements) { out.push(s); continue; } // no element data: as it is
    const classes = new Map();
    for (const [category, ids] of s.classes || []) {
      if (!Array.isArray(ids)) continue;
      const keep = ids.filter((id) => {
        const e = s.elements.get(id);
        return (scope === "all" || (e?.scope ?? "building") === scope)
          && (!storeys || storeys.has(storeyKeyOf(s.modelId, e?.storeyId)));
      });
      if (keep.length) classes.set(category, keep);
    }
    out.push({ ...s, classes });
  }
  return out;
}

/** Model and storey lists with element counts in one scope (models in scan order, storeys by model then elevation). */
export function scanOptions(scans, scope = "building") {
  const models = [];
  const storeys = new Map();
  const list = scans || [];
  for (const s of filterScans(list, { scope })) {
    let count = 0;
    for (const [, ids] of s.classes) {
      count += ids.length;
      for (const id of ids) {
        const sid = s.elements?.get(id)?.storeyId ?? null;
        const key = storeyKeyOf(s.modelId, sid);
        let o = storeys.get(key);
        if (!o) {
          const st = sid == null ? null : s.storeys?.get(sid);
          storeys.set(key, (o = { key, label: st?.name ?? null, modelId: s.modelId, elevation: st?.elevation ?? null, count: 0 }));
        }
        o.count += 1;
      }
    }
    if (count) models.push({ key: s.modelId, label: s.modelName ?? s.modelId, count });
  }
  const order = list.map((s) => s.modelId);
  const sorted = [...storeys.values()].sort((a, b) => order.indexOf(a.modelId) - order.indexOf(b.modelId)
    || (a.elevation ?? Infinity) - (b.elevation ?? Infinity) || String(a.label ?? "").localeCompare(String(b.label ?? "")));
  return { models, storeys: sorted };
}

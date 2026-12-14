// ============================================================
// ins-materials.js: Model Insights material rules (P4 S3)
// ============================================================
// Pure module. Which materials an element is made of, and how its
// quantities split between them. Input: an element record and its type
// record from ins-collect.js, the model's material definitions
// (collectModel().materials) and its unit scales (ins-units.js).
//
//   resolveElementMaterials(element, type, materials, units)
//     -> { kind, level, source, allocated, parts, issues }
//        kind   none | material | layers | constituents | profiles | list
//        level  occurrence | type | null
//        parts  [{ material, share, thickness }]  (share null = unallocated)
//   allocateQuantities(resolved, quantities)   quantities from ins-quantities.js
//     -> { rows: [{ material, share, volumeNet, volumeGross, areaNet,
//                   areaGross, length, mass }], unallocated: {...} }
//
// Rules (plan "Material rules", 2026-12-07):
//   - Occurrence materials before type materials.
//   - On one element, a set beats a single material (Revit roofs carry
//     both); layers > constituents > profiles > list > material. Two sets
//     of the same kind: the first wins, with an issue.
//   - Layers split by thickness. Zero-thickness layers (membranes) get no
//     volume. A missing thickness leaves the element unallocated.
//   - Constituents split only with fractions that sum to 1 (±1 %). Missing
//     fractions are normal (Archicad, Revit): unallocated, no issue.
//   - Profiles and lists: one material name takes all; several stay
//     unallocated. The same name twice counts once (layers: shares add).
//   - Volume splits by share. Area and length go in full to every layer
//     (each layer covers the whole side), and to a single material. Mass
//     goes only to a single material. Anything not split is "unallocated",
//     never dropped and never guessed.
// ============================================================

export { INS_BUILD } from "./ins-units.js";

const MEASURES = ["volumeNet", "volumeGross", "areaNet", "areaGross", "length", "mass"];
const RANK = { layers: 1, constituents: 2, profiles: 3, list: 4, material: 5 };
const FRACTION_TOLERANCE = 0.01;

const cleanName = (name) => {
  const s = name == null ? "" : String(name).trim();
  return !s || /^<unnamed>$/i.test(s) ? null : s;
};

function definitionsOf(ids, materials) {
  const out = [];
  for (const id of ids || []) {
    let def = materials.get(id);
    if (def?.kind === "usage") def = materials.get(def.ref);
    if (def && RANK[def.kind]) out.push(def);
  }
  return out;
}

// merge parts with the same material name, keeping first order
function mergeParts(parts) {
  const byName = new Map();
  for (const p of parts) {
    const key = p.material ?? "\u0000unnamed";
    const prev = byName.get(key);
    if (!prev) { byName.set(key, { ...p }); continue; }
    if (prev.share != null && p.share != null) prev.share += p.share;
    if (prev.thickness != null && p.thickness != null) prev.thickness += p.thickness;
  }
  return [...byName.values()];
}

function layerParts(def, lengthScale, issues) {
  const raw = (def.parts || []).map((p) => ({ material: cleanName(p.material), thickness: Number.isFinite(p.thickness) && p.thickness >= 0 ? p.thickness : null }));
  const total = raw.reduce((s, p) => s + (p.thickness ?? 0), 0);
  const ok = raw.length > 0 && raw.every((p) => p.thickness != null) && total > 0;
  if (!ok) issues.push({ code: "layer-thickness", set: def.name ?? null });
  const parts = raw.map((p) => ({
    material: p.material,
    share: ok ? p.thickness / total : null,
    thickness: p.thickness != null && lengthScale != null ? p.thickness * lengthScale : null,
  }));
  return { parts: mergeParts(parts), allocated: ok };
}

function constituentParts(def, issues) {
  const raw = (def.parts || []).map((p) => ({ material: cleanName(p.material), fraction: Number.isFinite(p.fraction) ? p.fraction : null }));
  const all = raw.length > 0 && raw.every((p) => p.fraction != null);
  const sum = raw.reduce((s, p) => s + (p.fraction ?? 0), 0);
  let ok = false;
  if (raw.length === 1) ok = true;
  else if (all && Math.abs(sum - 1) <= FRACTION_TOLERANCE) ok = true;
  else if (all) issues.push({ code: "fraction-sum", set: def.name ?? null, sum });
  const parts = raw.map((p) => ({ material: p.material, share: ok ? (raw.length === 1 ? 1 : p.fraction / sum) : null, thickness: null }));
  return { parts: mergeParts(parts), allocated: ok };
}

function namedParts(def) {
  const names = def.kind === "material" ? [cleanName(def.name)] : (def.parts || []).map((p) => cleanName(p.material));
  const parts = mergeParts(names.map((material) => ({ material, share: null, thickness: null })));
  const allocated = parts.length === 1;
  if (allocated) parts[0].share = 1;
  return { parts, allocated };
}

/** Materials of one element, with shares when they can be known. */
export function resolveElementMaterials(element, type, materials, units = null) {
  const map = materials instanceof Map ? materials : new Map();
  let level = "occurrence";
  let defs = definitionsOf(element?.materialIds, map);
  if (!defs.length) { level = "type"; defs = definitionsOf(type?.materialIds, map); }
  if (!defs.length) return { kind: "none", level: null, source: null, allocated: false, parts: [], issues: [] };

  const issues = [];
  const best = Math.min(...defs.map((d) => RANK[d.kind]));
  const top = defs.filter((d) => RANK[d.kind] === best);
  if (top.length > 1 && best < RANK.material) issues.push({ code: "several-sets", sets: top.map((d) => d.name ?? null) });
  const def = top[0];

  const lengthScale = units?.length?.scale ?? null;
  let r;
  if (def.kind === "layers") r = layerParts(def, lengthScale, issues);
  else if (def.kind === "constituents") r = constituentParts(def, issues);
  else r = namedParts(def);
  if (r.parts.some((p) => p.material == null)) issues.push({ code: "unnamed-material", set: def.name ?? null });

  return { kind: def.kind, level, source: def.name ?? null, allocated: r.allocated, parts: r.parts, issues };
}

const valueOf = (q, key) => {
  const x = q?.[key];
  return x && Number.isFinite(x.value) ? x.value : null;
};

/**
 * Splits one element's resolved quantities over its materials. Totals
 * of rows plus unallocated never exceed the element's own values
 * (area and length of layers excepted: each layer covers the full side).
 */
export function allocateQuantities(resolved, quantities) {
  const values = Object.fromEntries(MEASURES.map((k) => [k, valueOf(quantities, k)]));
  const unallocated = Object.fromEntries(MEASURES.map((k) => [k, null]));
  const parts = resolved?.parts || [];
  const allocated = !!resolved?.allocated && parts.length > 0;
  const single = allocated && parts.length === 1;
  const layered = resolved?.kind === "layers";

  const rows = parts.map((p) => ({ material: p.material, share: p.share, ...Object.fromEntries(MEASURES.map((k) => [k, null])) }));
  for (const k of MEASURES) {
    const val = values[k];
    if (val == null) continue;
    const isVolume = k === "volumeNet" || k === "volumeGross";
    const isSide = k === "areaNet" || k === "areaGross" || k === "length";
    if (single) rows[0][k] = val;
    else if (isVolume && allocated) rows.forEach((row) => { row[k] = val * row.share; });
    else if (isSide && layered && parts.length) rows.forEach((row) => { row[k] = val; });
    else unallocated[k] = val;
  }
  return { rows, unallocated };
}

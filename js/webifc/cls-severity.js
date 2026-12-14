// ============================================================
// cls-severity.js — Clash review: priority from depth + class-pair weight (step 5)
// ------------------------------------------------------------
// Pure, node-testable.
//
// Priority of a clash:
//   1. base from penetration depth: <= 10 mm Low, <= 30 mm Medium, else High
//   2. shifted by the class-pair weight of the first matching weight row:
//        High   -> one level up    (Low -> Medium, Medium -> High)
//        Low    -> one level down  (High -> Medium, Medium -> Low)
//        Medium -> unchanged (also when no row matches)
// Sort key: priority, then depth, then overlap volume ("biggest first").
//
// Weight row (normalizeWeightRow() is the single source of truth):
//   { id, name, nameKey?, on, weight: "high" | "medium" | "low",
//     aGroups: [family], aClasses: [IFCCLASS],
//     bGroups: [family], bClasses: [IFCCLASS] }
//   A side with no group and no class matches any element. Sides are
//   order-agnostic: "ducts x beams" also matches "beams x ducts".
//   Groups are the expected-clash rule families (cls-rules.js familyOf,
//   with the IFC2x3 name / tag fallback).
// ============================================================

import { familyOf, FAMILIES, normalizeRule } from "./cls-rules.js";

export const CLS_SEVERITY_BUILD = 2; // v2: default row "Anything against coverings and furniture" = Low

export const PRIORITIES = ["Low", "Medium", "High"];
export const WEIGHTS = ["high", "medium", "low"];

/** Base priority from depth (m), the step 1-4 rule. */
export function priorityOfDepth(depth) {
  const d = (depth || 0) * 1000; // mm
  if (d <= 10) return "Low";
  if (d <= 30) return "Medium";
  return "High";
}

// Default weight rows (templates). Ids are stable.
export const DEFAULT_WEIGHTS = [
  {
    id: "builtin-w-ducts-structure", nameKey: "clsWeightDuctsStructure", name: "Ducts against beams and columns",
    weight: "high", aGroups: ["ducts"], bGroups: ["beams", "columns"],
  },
  {
    id: "builtin-w-pipes-cables", nameKey: "clsWeightPipesCables", name: "Pipes against cables",
    weight: "high", aGroups: ["pipes"], bGroups: ["cables"],
  },
  {
    id: "builtin-w-terminals-doors", nameKey: "clsWeightTerminalsDoors", name: "Terminals and light fixtures against doors",
    weight: "high", aClasses: ["IFCFLOWTERMINAL", "IFCAIRTERMINAL", "IFCSANITARYTERMINAL", "IFCLIGHTFIXTURE"], bClasses: ["IFCDOOR"],
  },
  {
    id: "builtin-w-fasteners", nameKey: "clsWeightFasteners", name: "Anything against fasteners and accessories",
    weight: "low", bClasses: ["IFCMECHANICALFASTENER", "IFCFASTENER", "IFCDISCRETEACCESSORY"],
  },
  {
    // soft hosts: finishes and furniture are usually minor
    id: "builtin-w-soft-hosts", nameKey: "clsWeightSoftHosts", name: "Anything against coverings and furniture",
    weight: "low", bClasses: ["IFCCOVERING", "IFCFURNISHINGELEMENT", "IFCFURNITURE", "IFCSYSTEMFURNITUREELEMENT"],
  },
];

/** One clean weight row (unknown groups dropped, classes upper case). */
export function normalizeWeightRow(w) {
  // reuse the rule normalizer for groups / classes / name handling
  const a = normalizeRule({ inner: w?.aGroups, innerClasses: w?.aClasses, host: w?.bGroups, hostClasses: w?.bClasses });
  const out = {
    id: String(w?.id || "w-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).slice(0, 60),
    name: String(w?.name || "").trim().slice(0, 120),
    on: w?.on !== false,
    weight: WEIGHTS.includes(w?.weight) ? w.weight : "medium",
    aGroups: a.inner, aClasses: a.innerClasses,
    bGroups: a.host, bClasses: a.hostClasses,
  };
  const tpl = DEFAULT_WEIGHTS.find((d) => d.nameKey && d.nameKey === w?.nameKey);
  if (tpl && (!out.name || out.name === tpl.name)) { out.nameKey = tpl.nameKey; out.name = tpl.name; }
  return out;
}
export function cleanWeightList(list) {
  const seen = new Set();
  const out = [];
  for (const w of Array.isArray(list) ? list : []) {
    const n = normalizeWeightRow(w);
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
    if (out.length >= 50) break;
  }
  return out;
}
export function defaultWeights() {
  return DEFAULT_WEIGHTS.map(normalizeWeightRow);
}
/** stored array -> that list; nothing stored -> defaults */
export function weightsFromStored(stored) {
  return Array.isArray(stored) ? cleanWeightList(stored) : defaultWeights();
}

// does one side of a clash fit one side of a row? empty row side = any
function sideFits(groups, classes, el, tag) {
  if (!groups.length && !classes.length) return true;
  if (groups.includes(familyOf(el, tag))) return true;
  const cls = String(el?.cls || "").toUpperCase();
  return classes.some((c) => c === cls);
}
/** Does a weight row match a clash (either side order)? tags = {a, b}. */
export function weightRowMatches(w, c, tags = {}) {
  if (!w?.on) return false;
  const A = (el, tag) => sideFits(w.aGroups, w.aClasses, el, tag);
  const B = (el, tag) => sideFits(w.bGroups, w.bClasses, el, tag);
  return (A(c.a, tags.a) && B(c.b, tags.b)) || (A(c.b, tags.b) && B(c.a, tags.a));
}

const shift = (p, by) => PRIORITIES[Math.max(0, Math.min(2, PRIORITIES.indexOf(p) + by))];

/**
 * Severity of one clash:
 *   { priority, base, weight, row: matching row | null, rank }
 * rank sorts: priority first, then depth (mm), then overlap volume.
 */
export function severityOf(c, rows, tags = {}) {
  const base = priorityOfDepth(c.depth);
  const row = (rows || []).find((w) => weightRowMatches(w, c, tags)) || null;
  const weight = row ? row.weight : "medium";
  const priority = weight === "high" ? shift(base, 1) : weight === "low" ? shift(base, -1) : base;
  const depthMm = Math.min(99999, Math.max(0, (c.depth || 0) * 1000));
  const vol = Math.min(0.999, Math.max(0, c.volume || 0) / 1000); // m3, scaled below 1
  const rank = PRIORITIES.indexOf(priority) * 1e6 + depthMm * 10 + vol;
  return { priority, base, weight, row, rank };
}

/** How many clashes a draft row applies to now (editor live count). */
export function countWeightMatches(sets, row, tagOf = () => "") {
  const w = { ...normalizeWeightRow(row), on: true };
  let n = 0;
  for (const set of sets || []) {
    const tags = { a: tagOf(set.sideA), b: tagOf(set.sideB) };
    for (const c of set.clashes.values()) if (c.status !== "Resolved" && weightRowMatches(w, c, tags)) n++;
  }
  return n;
}

export { FAMILIES };

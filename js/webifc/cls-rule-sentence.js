// ============================================================
// cls-rule-sentence.js — clash rules and weights as sentences
// ------------------------------------------------------------
// Pure, node-testable. Turns one expected-clash rule (cls-rules.js) or
// one priority weight row (cls-severity.js) into ordered sentence parts
// that the editor (cls-rules-editor.js) renders as clickable words:
//
//   rule:   [inner] [size?] [relation] [host] → Expected
//   weight: [a] against [b] → priority [weight]
//
// Part = { kind, ... }:
//   side      { kind: "side", side: "inner"|"host"|"a"|"b", groups, classes, any }
//   size      { kind: "size", mm }                   (rules, only when set)
//   relation  { kind: "relation", value: "embedded"|"any" }
//   weight    { kind: "weight", value: "high"|"medium"|"low" }
//   word      { kind: "word", word: "against"|"priority"|"expected" }
// Labels are resolved by the caller's translate function (t), so this
// module holds no UI text beyond English fallbacks.
// ============================================================

import { FAMILIES, familyClasses } from "./cls-rules.js";

export const CLS_RULE_SENTENCE_BUILD = 1; // v1: sentence parts, side labels, chip choices

// plain group names (dictionary keys + English fallbacks)
export const GROUP_NAMES = {
  pipes: ["clsGroupPipes", "Pipes"],
  ducts: ["clsGroupDucts", "Ducts"],
  cables: ["clsGroupCables", "Cables"],
  valves: ["clsGroupValves", "Valves"],
  walls: ["clsGroupWalls", "Walls"],
  slabs: ["clsGroupSlabs", "Slabs"],
  columns: ["clsGroupColumns", "Columns"],
  beams: ["clsGroupBeams", "Beams"],
};
// default translate: English fallback with {var} filled in
const plainT = (k, fb, v) => String(fb).replace(/\{(\w+)\}/g, (m, n) => (v && n in v ? v[n] : m));

/** Plain name of a class group ("Pipes"). */
export function groupName(f, t = plainT) {
  const g = GROUP_NAMES[f];
  return g ? t(g[0], g[1]) : f;
}

/** One side of a rule / weight row as { groups, classes, any }. */
export function sideOf(item, side) {
  if (side === "inner") return { groups: item.inner || [], classes: item.innerClasses || [], any: !!item.innerAny };
  if (side === "host") return { groups: item.host || [], classes: item.hostClasses || [], any: false };
  if (side === "a") return { groups: item.aGroups || [], classes: item.aClasses || [], any: false };
  return { groups: item.bGroups || [], classes: item.bClasses || [], any: false };
}

/** Patch that writes a side back into a rule / weight row. */
export function sidePatch(side, { groups, classes, any }) {
  if (side === "inner") return { inner: groups, innerClasses: classes, innerAny: !!any };
  if (side === "host") return { host: groups, hostClasses: classes };
  if (side === "a") return { aGroups: groups, aClasses: classes };
  return { bGroups: groups, bClasses: classes };
}

/** Is a side empty? (weights: empty = any element; rules: invalid) */
export const sideEmpty = (s) => !s.any && !s.groups.length && !s.classes.length;

/**
 * Text of one side: plain group names, then extra IFC classes.
 * emptyText: shown for an empty side ("Anything" for weights, "?" for rules).
 */
export function sideLabel(s, t = plainT, emptyText = "?") {
  if (s.any) return t("clsRuleAnyElement", "Any element");
  const parts = [...s.groups.map((f) => groupName(f, t)), ...s.classes];
  return parts.length ? parts.join(", ") : emptyText;
}

/** Small IFC hint next to a side: "IFCPIPESEGMENT +3" (all classes behind it). */
export function sideClassHint(s) {
  if (s.any) return "";
  const all = [...s.groups.flatMap((f) => familyClasses(f).classes)];
  if (!s.groups.length) return ""; // classes only: the label already shows them
  return all.length > 1 ? `${all[0]} +${all.length - 1}` : all[0] || "";
}

/** Every IFC class behind a side (tooltip): groups, IFC2x3 note, extras. */
export function sideClassList(s) {
  const out = [];
  for (const f of s.groups) {
    const fc = familyClasses(f);
    out.push(...fc.classes);
    if (fc.ifc2x3) out.push(`(IFC2x3: ${fc.ifc2x3})`);
  }
  out.push(...s.classes);
  return out;
}

/** Sentence parts of an expected-clash rule. */
export function ruleSentence(r) {
  const parts = [{ kind: "side", side: "inner", ...sideOf(r, "inner") }];
  if (r.maxSizeMm != null) parts.push({ kind: "size", mm: r.maxSizeMm });
  parts.push({ kind: "relation", value: r.relation === "any" ? "any" : "embedded" });
  parts.push({ kind: "side", side: "host", ...sideOf(r, "host") });
  parts.push({ kind: "word", word: "expected" });
  return parts;
}

/** Sentence parts of a priority weight row. */
export function weightSentence(w) {
  return [
    { kind: "side", side: "a", ...sideOf(w, "a") },
    { kind: "word", word: "against" },
    { kind: "side", side: "b", ...sideOf(w, "b") },
    { kind: "word", word: "priority" },
    { kind: "weight", value: ["high", "medium", "low"].includes(w.weight) ? w.weight : "medium" },
  ];
}

/** The whole sentence as plain text (focus chip, confirm dialogs, titles). */
export function sentenceText(parts, t = plainT, emptyText = "?") {
  const words = {
    against: t("clsWeightWordAgainst", "against"),
    priority: "→ " + t("clsWeightWordPriority", "priority"),
    expected: "→ " + t("clsRuleWordExpected", "Expected"),
  };
  return parts.map((p) => {
    if (p.kind === "side") return sideLabel(p, t, emptyText);
    if (p.kind === "size") return t("clsRuleWordUpTo", "up to {mm} mm", { mm: p.mm });
    if (p.kind === "relation") return p.value === "any" ? t("clsRuleWordInsideOrCrossing", "inside or crossing") : t("clsRuleWordFullyInside", "fully inside");
    if (p.kind === "weight") return weightWord(p.value, t);
    return words[p.word] || "";
  }).join(" ");
}

/** Raise / Keep / Lower (stored values stay high / medium / low). */
export function weightWord(w, t = plainT) {
  if (w === "high") return t("clsWeightRaise", "Raise");
  if (w === "low") return t("clsWeightLower", "Lower");
  return t("clsWeightKeep", "Keep");
}

/**
 * Chip choices for a side picker, filtered by the search text.
 * classOptions: IFC classes found in the clash results (first);
 * catalog: lookup-table classes (after). Returns
 *   { groups: [familyId], classes: [IFCCLASS] }  (at most max classes)
 * Groups match by plain name or any of their IFC classes.
 */
export function sideChoices(query, { t = plainT, classOptions = [], catalog = [], exclude = [], max = 24 } = {}) {
  const q = String(query || "").trim().toUpperCase();
  const groups = FAMILIES.filter((f) => !q ||
    groupName(f, t).toUpperCase().includes(q) ||
    familyClasses(f).classes.some((c) => c.includes(q)));
  const known = new Set(FAMILIES.flatMap((f) => familyClasses(f).classes));
  const skip = new Set(exclude.map((c) => String(c).toUpperCase()));
  const seen = new Set();
  const classes = [];
  for (const c of [...classOptions, ...catalog]) {
    const u = String(c || "").toUpperCase();
    if (!u || known.has(u) || skip.has(u) || seen.has(u)) continue;
    if (q && !u.includes(q)) continue;
    seen.add(u);
    classes.push(u);
    if (classes.length >= max) break;
  }
  return { groups, classes };
}

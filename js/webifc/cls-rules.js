// ============================================================
// cls-rules.js — Clash review: expected-clash rules (steps 3-4)
// ------------------------------------------------------------
// Pure, node-testable. A rule marks matching clashes with the status
// "Expected" and records its id on the clash (c.rule).
//
// Rule shape (normalizeRule() is the single source of truth):
//   { id, name, nameKey?, on,
//     inner: [family], host: [family],
//     relation: "embedded" | "any",
//     maxSizeMm: number|null,
//     looseFittings: bool, innerTags: [code], hostTags: [code],
//     innerClasses: [IFCCLASS], hostClasses: [IFCCLASS], innerAny: bool }
//   inner / host   class families (see FAMILIES), matched per side
//   relation       "embedded": the inner element sits fully inside the
//                  host (engine v17 relation + inner side); "any" also
//                  matches crossings, either side as inner
//   maxSizeMm      optional limit on the inner element's thickness
//                  (smallest side of the clash box, = the inner element
//                  for an embedded clash)
//   looseFittings  an IfcFlowFitting with no family counts as an inner
//                  family (IFC2x3 elbows / tees in mixed MEP models)
//   innerAny       the inner side is any element, whatever its class
//                  (families and classes of that side are then ignored)
//   innerClasses / hostClasses  additional IFC classes per side, typed by
//                  the user, stored upper case ("IFCCOVERING")
//   innerTags / hostTags  optional model discipline codes per side
//                  (common.js disciplines); empty = any model
//   nameKey        translation key of a built-in name; dropped as soon
//                  as the name is edited
//
// A rule list is ordered: the first matching rule wins.
//
// Behaviour (applyRules):
//   - only clashes in "New" with no human decision (c.human) are marked
//   - a clash marked by a rule that is now off, edited or no longer
//     matching goes back to "New" (unless a human changed it since)
//   - Resolved clashes are never touched
// Rule-set statuses are derived: the store never publishes them as
// shared decisions.
//
// IFC2x3 has no pipe / duct / cable classes: IfcFlowSegment and
// IfcFlowFitting carry them all. The family then comes from the
// element's name or type text, then from the model discipline tag.
// ============================================================

export const CLS_RULES_BUILD = 6; // v6: only "Any element inside structure" on by default (pipe and cable rules off, kept as templates); v5: inner side "any element" (innerAny), built-in rule "Any element inside structure" first; v4: built-in pipe rule counts unclassified fittings (looseFittings on); v3: additional IFC classes per side (innerClasses / hostClasses), families shown as IFC class names; v2: editable rule lists (normalizeRule, rulesFromStored), valves family, looseFittings, model tags; v1: built-in rules on/off

// family -> IFC classes (IFC4 and IFC2x3 names, upper case)
const FAMILY_CLASSES = {
  pipes: ["IFCPIPESEGMENT", "IFCPIPEFITTING"],
  ducts: ["IFCDUCTSEGMENT", "IFCDUCTFITTING"],
  cables: ["IFCCABLESEGMENT", "IFCCABLEFITTING", "IFCCABLECARRIERSEGMENT", "IFCCABLECARRIERFITTING"],
  valves: ["IFCVALVE"],
  walls: ["IFCWALL", "IFCWALLSTANDARDCASE", "IFCWALLELEMENTEDCASE"],
  slabs: ["IFCSLAB", "IFCSLABSTANDARDCASE", "IFCSLABELEMENTEDCASE"],
  columns: ["IFCCOLUMN", "IFCCOLUMNSTANDARDCASE"],
  beams: ["IFCBEAM", "IFCBEAMSTANDARDCASE"],
};
export const FAMILIES = Object.keys(FAMILY_CLASSES);

// What the editor shows for a family: IFC class names, upper case like the
// clash lists (data, never translated). IFC2X3 = the generic classes also
// recognised for it, by name / type words or the model discipline tag.
const FAMILY_LABEL = {
  pipes: "IFCPIPESEGMENT / IFCPIPEFITTING",
  ducts: "IFCDUCTSEGMENT / IFCDUCTFITTING",
  cables: "IFCCABLESEGMENT / IFCCABLECARRIERSEGMENT",
  valves: "IFCVALVE",
  walls: "IFCWALL",
  slabs: "IFCSLAB",
  columns: "IFCCOLUMN",
  beams: "IFCBEAM",
};
const FAMILY_IFC2X3 = {
  pipes: "IFCFLOWSEGMENT, IFCFLOWFITTING",
  ducts: "IFCFLOWSEGMENT, IFCFLOWFITTING",
  cables: "IFCFLOWSEGMENT, IFCFLOWFITTING",
  valves: "IFCFLOWCONTROLLER",
};
/** Short label of a family: its IFC class names. */
export function familyLabel(f) { return FAMILY_LABEL[f] || f; }
/** Every IFC class of a family, IFC2x3 generic classes apart. */
export function familyClasses(f) {
  return { classes: (FAMILY_CLASSES[f] || []).slice(), ifc2x3: FAMILY_IFC2X3[f] || "" };
}

// generic distribution classes: family from text, then model tag
const GENERIC_FLOW = new Set(["IFCFLOWSEGMENT", "IFCFLOWFITTING"]);
// IFC2x3 valves are IfcFlowController (also dampers, switches): text only
const GENERIC_CONTROLLER = "IFCFLOWCONTROLLER";
const VALVE_HINT = /valve|ventil|v[aá]lvula|vanne/i;
// text hints, checked in this order (cable first: "conduit" is a cable carrier)
const TEXT_HINTS = [
  ["cables", /conduit|cable|tray|wire|kabel|leerrohr|bandeja|canaleta/i],
  ["ducts", /duct|kanal|conducto|gaine/i],
  ["pipes", /pipe|rohr|tuber|tubo|tuyau/i],
];
// discipline tag fallback (common.js disciplines): only unambiguous ones
const TAG_FAMILY = { SAN: "pipes", ELE: "cables", ICT: "cables", SEC: "cables" };

const CLASS_FAMILY = new Map();
for (const [fam, list] of Object.entries(FAMILY_CLASSES)) for (const c of list) CLASS_FAMILY.set(c, fam);

/** Family of one clash side: "pipes", "walls"... or "" when unknown. */
export function familyOf(side, modelTag = "") {
  const cls = String(side?.cls || "").toUpperCase();
  const fam = CLASS_FAMILY.get(cls);
  if (fam) return fam;
  const text = (side?.type || "") + " " + (side?.name || "");
  if (cls === GENERIC_CONTROLLER) return VALVE_HINT.test(text) ? "valves" : "";
  if (!GENERIC_FLOW.has(cls)) return "";
  for (const [f, re] of TEXT_HINTS) if (re.test(text)) return f;
  return TAG_FAMILY[String(modelTag || "").toUpperCase()] || "";
}

// Built-in rules = the templates. Ids are stable: stored on clashes.
// Default: only the first rule is on; the others are switched-off
// templates (narrower, for lists that turn the first one off).
export const BUILTIN_RULES = [
  {
    // first: whatever sits fully inside a structural element is expected
    // (being fully inside, it is smaller than the host's thickness)
    id: "builtin-any-structure",
    nameKey: "clsRuleAnyStructure", name: "Any element inside structure",
    innerAny: true, inner: [], host: ["walls", "slabs", "columns", "beams"], relation: "embedded", maxSizeMm: null, on: true,
  },
  {
    id: "builtin-pipes-walls-slabs",
    nameKey: "clsRulePipes", name: "Small pipes inside walls and slabs (up to 110 mm)",
    inner: ["pipes"], host: ["walls", "slabs"], relation: "embedded", maxSizeMm: 110, on: false,
    // IFC2x3 elbows / bends in a mixed MEP model have no pipe hint: the
    // size limit keeps large (duct) fittings out
    looseFittings: true,
  },
  {
    id: "builtin-cables-walls-slabs",
    nameKey: "clsRuleCables", name: "Conduits and cables inside walls and slabs",
    inner: ["cables"], host: ["walls", "slabs"], relation: "embedded", maxSizeMm: null, on: false,
  },
  {
    id: "builtin-ducts-walls-slabs",
    nameKey: "clsRuleDucts", name: "Ducts inside walls and slabs",
    inner: ["ducts"], host: ["walls", "slabs"], relation: "embedded", maxSizeMm: null, on: false,
  },
];

const MAX_RULES = 50;
// additional IFC classes typed by the user: "IfcCovering, ifcrailing" ->
// ["IFCCOVERING", "IFCRAILING"] (upper case, like the clash lists)
const classList = (v) => {
  const seen = new Set();
  const out = [];
  for (const x of (Array.isArray(v) ? v : String(v || "").split(/[\s,;]+/))) {
    const s = String(x || "").trim();
    if (!/^ifc[a-z0-9_]+$/i.test(s) || s.length > 60) continue;
    const u = s.toUpperCase();
    if (seen.has(u)) continue;
    seen.add(u);
    out.push(u);
    if (out.length >= 30) break;
  }
  return out;
};
const codeList =(v) => [...new Set((Array.isArray(v) ? v : String(v || "").split(/[\s,;]+/))
  .map((x) => String(x || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12)).filter(Boolean))];

/** One clean rule (unknown families dropped, sizes clamped). */
export function normalizeRule(r) {
  const fam = (list) => [...new Set((Array.isArray(list) ? list : []).filter((f) => FAMILIES.includes(f)))];
  const size = Number(r?.maxSizeMm);
  const out = {
    id: String(r?.id || newRuleId()).slice(0, 60),
    name: String(r?.name || "").trim().slice(0, 120),
    on: r?.on !== false,
    inner: fam(r?.inner),
    host: fam(r?.host),
    relation: r?.relation === "any" ? "any" : "embedded",
    maxSizeMm: r?.maxSizeMm != null && r?.maxSizeMm !== "" && Number.isFinite(size) && size > 0 ? Math.min(Math.round(size * 10) / 10, 100000) : null,
    looseFittings: !!r?.looseFittings,
    innerAny: !!r?.innerAny,
    innerTags: codeList(r?.innerTags),
    hostTags: codeList(r?.hostTags),
    innerClasses: classList(r?.innerClasses),
    hostClasses: classList(r?.hostClasses),
  };
  // the built-in translation key stays only while the name is untouched
  const tpl = BUILTIN_RULES.find((b) => b.nameKey && b.nameKey === r?.nameKey);
  if (tpl && (!out.name || out.name === tpl.name)) { out.nameKey = tpl.nameKey; out.name = tpl.name; }
  return out;
}
/** Clean, de-duplicated (by id) rule list, at most MAX_RULES. */
export function cleanRuleList(list) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const n = normalizeRule(r);
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
    if (out.length >= MAX_RULES) break;
  }
  return out;
}
/** A fresh rule id (stored on clashes; never reused). */
export function newRuleId() {
  return "rule-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
/** The default list: copies of the built-in rules. */
export function defaultRules() {
  return BUILTIN_RULES.map((r) => normalizeRule(r));
}
/** A copy of a template (or a blank rule) with its own id. */
export function ruleFromTemplate(tplId) {
  const tpl = BUILTIN_RULES.find((r) => r.id === tplId);
  if (!tpl) return normalizeRule({ id: newRuleId(), name: "", inner: [], host: ["walls", "slabs"], on: true });
  return normalizeRule({ ...tpl, id: newRuleId(), on: true });
}

/**
 * The effective rule list from what a store or project file holds:
 *   array            -> that list (step 4 editor)
 *   {id: bool} map   -> built-in rules with those switches (step 3)
 *   nothing          -> built-in defaults
 */
export function rulesFromStored(stored) {
  if (Array.isArray(stored)) return cleanRuleList(stored);
  const on = stored && typeof stored === "object" ? stored : {};
  return BUILTIN_RULES.map((r) => normalizeRule({ ...r, on: typeof on[r.id] === "boolean" ? on[r.id] : r.on }));
}
/** Step 3 name, kept for callers: built-in rules with on/off switches. */
export function effectiveRules(stored) {
  return rulesFromStored(stored);
}

// smallest side of the clash box in mm (box as {x,y,z} or [x,y,z])
function boxThicknessMm(box) {
  if (!box?.min || !box?.max) return null;
  const v = (p, i, k) => (Array.isArray(p) ? p[i] : p[k]);
  const d = [0, 1, 2].map((i) => Math.abs(v(box.max, i, "xyz"[i]) - v(box.min, i, "xyz"[i])));
  if (!d.every(Number.isFinite)) return null;
  return Math.min(...d) * 1000;
}

/** A rule can match only with at least one inner and one host class. */
export function ruleHasSides(r) {
  return !!((r?.innerAny || r?.inner?.length || r?.innerClasses?.length) && (r?.host?.length || r?.hostClasses?.length));
}

/**
 * Does one rule match a clash? tags = { a: tagOfSideA, b: tagOfSideB }.
 * Pass { ...rule, on: true } to test a rule that is switched off.
 */
export function ruleMatches(rule, c, tags = {}) {
  if (!rule?.on || !ruleHasSides(rule)) return false;
  const side = { a: c.a, b: c.b };
  const fam = { a: familyOf(c.a, tags.a), b: familyOf(c.b, tags.b) };
  const cls = { a: String(c.a?.cls || "").toUpperCase(), b: String(c.b?.cls || "").toUpperCase() };
  const tagOk = (list, s) => !list?.length || list.includes(String(tags[s] || "").toUpperCase());
  const extra = (list, s) => (list || []).some((x) => String(x).toUpperCase() === cls[s]);
  const innerOk = (s) => {
    if (!tagOk(rule.innerTags, s)) return false;
    if (rule.innerAny) return !!side[s];
    if ((rule.inner || []).includes(fam[s]) || extra(rule.innerClasses, s)) return true;
    // unclassified generic fitting: counts as the rule's inner element
    return !!rule.looseFittings && !fam[s] && side[s] && cls[s] === "IFCFLOWFITTING";
  };
  const hostOk = (s) => tagOk(rule.hostTags, s) && ((rule.host || []).includes(fam[s]) || extra(rule.hostClasses, s));
  const fits = (inner) => innerOk(inner) && hostOk(inner === "a" ? "b" : "a");
  if (rule.relation === "embedded") {
    if (c.relation !== "embedded" || (c.inner !== "a" && c.inner !== "b")) return false;
    if (!fits(c.inner)) return false;
  } else if (!fits("a") && !fits("b")) {
    return false;
  }
  if (rule.maxSizeMm != null) {
    const t = boxThicknessMm(c.box);
    if (t == null || t > rule.maxSizeMm + 1e-6) return false;
  }
  return true;
}

/**
 * Apply rules to clash sets in place.
 * sets: iterable of { pairKey, sideA, sideB, clashes: Map }
 * rules: rule list; tagOf(fileName) -> discipline tag
 * Returns { changed, marked, cleared, byRule: {id: count} } where byRule
 * counts every clash currently marked by each rule.
 */
export function applyRules(sets, rules, tagOf = () => "") {
  const byId = new Map((rules || []).map((r) => [r.id, r]));
  const active = (rules || []).filter((r) => r.on);
  const out = { changed: 0, marked: 0, cleared: 0, byRule: {} };
  const now = Date.now();
  for (const set of sets || []) {
    const tags = { a: tagOf(set.sideA), b: tagOf(set.sideB) };
    for (const c of set.clashes.values()) {
      if (c.status === "Resolved" || c.human) continue;
      // a rule mark stays only while its rule is on, first and still matches
      let unmarked = false;
      if (c.rule) {
        const r = byId.get(c.rule);
        const first = r && active.find((x) => ruleMatches(x, c, tags));
        if (c.status === "Expected" && r && first === r) {
          out.byRule[r.id] = (out.byRule[r.id] || 0) + 1;
          continue;
        }
        if (c.status === "Expected") { c.status = "New"; unmarked = true; }
        delete c.rule;
      }
      const hit = c.status === "New" ? active.find((r) => ruleMatches(r, c, tags)) : null;
      if (!hit) {
        if (unmarked) { c.updatedAt = now; out.cleared++; out.changed++; }
        continue;
      }
      c.status = "Expected";
      c.rule = hit.id;
      c.updatedAt = now;
      out.byRule[hit.id] = (out.byRule[hit.id] || 0) + 1;
      out.marked++;
      out.changed++;
    }
  }
  return out;
}

/**
 * How many clashes a rule would mark now (live count while editing):
 * clashes in New, or already marked by this rule, with no human decision.
 */
export function countRuleMatches(sets, rule, tagOf = () => "") {
  const r = { ...normalizeRule(rule), on: true };
  let n = 0;
  for (const set of sets || []) {
    const tags = { a: tagOf(set.sideA), b: tagOf(set.sideB) };
    for (const c of set.clashes.values()) {
      if (c.human || c.status === "Resolved") continue;
      if (c.status !== "New" && !(c.status === "Expected" && c.rule === rule.id)) continue;
      if (ruleMatches(r, c, tags)) n++;
    }
  }
  return n;
}

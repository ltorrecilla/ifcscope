import { ruleDiagnostic, diagnostic, matchLegacyPattern } from "./qcp-check-policy.js";
// ============================================================
// qcp-relindex.js — cross-element index + advanced checks
// ============================================================
// The relationship layer of the audit. Walks the parsed entity map
// once to produce lookup tables (spatial container, hosting, system,
// placement Z, GlobalIds), then evaluates the QCheck rule types that
// cannot be judged from a single cell:
//
//   GuidUniqueness      duplicate GlobalId (model- or class-scoped)
//   Orphan              not contained / aggregated / hosted / in system
//   ElevationAlignment  legacy rules require explicit origin-alignment migration
//   ForbiddenValues     value on a blocklist (value-level, listed here
//                       because it is an "extended" QCheck type)
//   cross-property      full-value template using literal related values
//
// Pure: no rendering engine or DOM. Relationship, scalar-value and placement
// policies have separate owners; both dashboard and table call this evaluator.
//
// Lives alongside the others under js/webifc/.
// ============================================================

import { relationshipIndex, appliesToClass, isAClass } from "./qcp-relations.js";
import { placementIndex } from "./qcp-placement.js";
import { resolveProperty, crossPropertyMatch } from "./qcp-values.js";

// Check types that target a Pset+Property value (cell-style). Anything
// outside this set is an element/relationship-level rule.
export const PROPERTY_TARGETED = new Set([
  "required",
  "existence",
  "mandatory",
  "uniqueness",
  "regex",
  "cross-property",
  "forbiddenvalues",
  "conditional",
]);

// ------------------------------------------------------------
// buildRelIndex — relationship lookup plus lazy unit/placement resolution.
// Returns { spatialContainer, aggregationParent, hostingParent,
//           systemAssignments, storeys, originOf, globalIds, argsCache }
// All keys are numeric IFC entity ids.
// ------------------------------------------------------------
export function buildRelIndex(entities) {
  const index = relationshipIndex(entities);
  const placements = placementIndex(entities,index.argsOf);
  // The rules-free integrity card still consumes this map and storey metadata.
  // Preserve its interface using resolved metre coordinates, never fabricated
  // zero placements. QCheck does not inherit that card's height-band heuristic.
  const placementZ = new Map();
  for (const [id,entity] of entities) {
    if (!isAClass(entity.type,"IFCPRODUCT")) continue;
    const result=placements.originOf(id);
    if (result.origin) placementZ.set(id,result.origin[2]);
  }
  for (const context of index.spatialContainer.values()) {
    context.elevation=index.storeys.has(context.storeyId) ? placementZ.get(context.storeyId) ?? null : null;
    context.height=null;
  }
  return { ...index, ...placements, placementZ };
}

// ------------------------------------------------------------
// Precompute helpers (run once per audit, shared across rules).
// ------------------------------------------------------------

// GUID duplicate counters. Returns { byClass: Map<class, Map<guid,n>>,
//                                     model: Map<guid,n> }
export function buildGuidCounts(entities, relIndex) {
  const byClass = new Map();
  const model = new Map();
  relIndex.globalIds.forEach((guid, eId) => {
    const ent = entities.get(eId);
    if (!ent || !/^[0-3][0-9A-Za-z_$]{21}$/.test(guid)) return;
    model.set(guid, (model.get(guid) || 0) + 1);
    if (!byClass.has(ent.type)) byClass.set(ent.type, new Map());
    const m = byClass.get(ent.type);
    m.set(guid, (m.get(guid) || 0) + 1);
  });
  return { byClass, model };
}

// Per-property duplicate counters for value-level Uniqueness rules.
// elData = { [id]: { className, props:{ "PSET:::PROP": value } } }
// Returns { "PSET:::PROP": { value: count } }.
export function buildUniquenessMaps(elData, qcheckRules) {
  const maps = new Map();
  for (const rule of qcheckRules.filter(r => String(r.check_type).toLowerCase() === "uniqueness")) {
    const counts = new Map();
    for (const el of Object.values(elData)) {
      if (!appliesToClass(rule,el.className)) continue;
      const target = resolveProperty(el,rule.target_pset,rule.target_property);
      if (target.status || target.missing) continue;
      // Legacy v0 deliberately trims and excludes blank/dash values. Count each
      // selected object once; ambiguous targets never contribute guessed values.
      const text = String(target.value).trim();
      if (text && text !== "-") counts.set(text,(counts.get(text) || 0)+1);
    }
    maps.set(rule, counts);
  }
  return maps;
}

// ------------------------------------------------------------
// evaluateQcRule — judge ONE rule against ONE element.
//
// ctx = {
//   entities,        // parsed Map (for GuidUniqueness)
//   relIndex,        // buildRelIndex output
//   elData,          // { [id]: {className, props} }
//   guidCounts,      // buildGuidCounts output (only if a GuidUniqueness rule exists)
//   uniquenessMaps,  // buildUniquenessMaps output (only if a Uniqueness rule exists)
// }
//
// Returns a normalized verdict the dashboard aggregates:
//   {
//     counted:  bool,    // include in the score denominator
//     failed:   bool,
//     severity: 'Error'|'Warning'|'Info',
//     label:    string|null,
//     category: 'value'|'missing'|'guid'|'orphan'|'elevation'|'skip',
//     missingPset: string|null
//   }
// category 'skip' means not applicable — ignore entirely.
// ------------------------------------------------------------
export function evaluateQcRule(rule, elId, ctx) {
  const unsupported = ruleDiagnostic(rule);
  if (unsupported) return unsupported;
  const { relIndex, elData, guidCounts, uniquenessMaps } = ctx;
  const el = elData[elId] || elData[String(elId)];
  if (!el) return diagnostic("error", "Element data is unavailable.", rule);
  const elClass = el.className.toUpperCase();
  const severity = rule.severity || "Error";
  const cType = String(rule.check_type || "").trim().toLowerCase();
  if (!appliesToClass(rule,elClass)) return SKIP;
  // Conditional is same-object only. Preserve types and raw values; absent or
  // false triggers are not applicable, while a true trigger checks its target.
  if (cType === "conditional") {
    const trigger = resolveProperty(el,rule.trigger_pset,rule.trigger_property);
    if (trigger.status) return diagnostic(trigger.status,trigger.message,rule);
    if (trigger.missing || trigger.value !== rule.trigger_value) return SKIP;
    const target = resolveProperty(el,rule.target_pset,rule.target_property);
    if (target.status) return diagnostic(target.status,target.message,rule);
    return verdict(target.missing || target.value !== rule.formula_or_pattern,severity,"Conditional target does not equal its expected value.",target.missing ? "missing" : "value");
  }

  // ---------- value-targeted rules ----------
  if (PROPERTY_TARGETED.has(cType)) {
    const psetName = rule.target_pset ? rule.target_pset.toUpperCase() : "";
    const target = resolveProperty(el,rule.target_pset,rule.target_property);
    if (target.status) return diagnostic(target.status,target.message,rule);
    const actualPropKey = target.key;

    if (!actualPropKey) {
      // ForbiddenValues is permissive on absence — skip, don't count.
      if (cType === "forbiddenvalues") return SKIP;
      const lbl = psetName
        ? `(${rule.target_pset}) -> ${rule.target_property}`
        : rule.target_property;
      return {
        counted: true,
        failed: true,
        severity,
        label: `[${elClass}] ${lbl}`,
        category: "missing",
        missingPset: psetName ? `[${elClass}] (${rule.target_pset})` : null,
      };
    }

    const rawValue = target.value;
    const valStr = String(rawValue ?? "");
    const isEmpty = rawValue == null;
    if (isEmpty) return cType === "forbiddenvalues" ? SKIP : verdict(true, severity, "Missing target value.", "missing");
    let failed = false;

    if (cType === "required" || cType === "existence" || cType === "mandatory") {
      if (isEmpty || !valStr.trim() || valStr.trim() === "-") failed = true;
    } else if (cType === "uniqueness") {
      const counts = uniquenessMaps?.get(rule);
      if (!counts) return diagnostic("error", "Uniqueness population is unavailable.", rule);
      if (!isEmpty && counts.get(valStr.trim()) > 1) failed = true;
    } else if (cType === "regex") {
      const result = matchLegacyPattern(rule.formula_or_pattern, valStr, rule);
      if (result.status) return result;
      failed = !result.matched;
    } else if (cType === "cross-property") {
      const result = crossPropertyMatch(rule.formula_or_pattern,rawValue,elId,ctx);
      if (result.status) return diagnostic(result.status,result.message,rule);
      failed = !result.matched;
    } else if (cType === "forbiddenvalues") {
      if (!isEmpty) {
        const list = Array.isArray(rule.forbidden_values) ? rule.forbidden_values : [];
        const trim = rule.trim_whitespace !== false;
        const cs = !!rule.case_sensitive;
        const mode = rule.match_mode || "exact";
        const subject = trim ? valStr.trim() : valStr;
        const subjectN = cs ? subject : subject.toLowerCase();
        for (const f of list) {
          const cand = trim ? String(f).trim() : String(f);
          const candN = cs ? cand : cand.toLowerCase();
          const hit = mode === "contains" ? subjectN.includes(candN) : subjectN === candN;
          if (hit) {
            failed = true;
            break;
          }
        }
      }
    }

    return {
      counted: true,
      failed,
      severity,
      label: failed ? `[${elClass}] ${rule.target_property} = "${valStr}"` : null,
      category: "value",
      missingPset: null,
    };
  }

  // ---------- GuidUniqueness ----------
  if (cType === "guiduniqueness") {
    const guid = relIndex.globalIds.get(elId) || relIndex.globalIds.get(Number(elId));
    if (!/^[0-3][0-9A-Za-z_$]{21}$/.test(guid || "")) {
      return verdict(true, severity, `[${elClass}] Element #${elId} has a missing or invalid GlobalId`, "guid");
    }
    if (!guidCounts) return diagnostic("error", "GUID population is unavailable.", rule);
    const useClass = String(rule.scope || "").toLowerCase() === "class" && String(rule.entity).toUpperCase() !== "IFCROOT";
    const counter = useClass
      ? (guidCounts && guidCounts.byClass.get(el.className)) || new Map()
      : (guidCounts && guidCounts.model) || new Map();
    if ((counter.get(guid) || 0) > 1) {
      return verdict(true, severity, `[${elClass}] Duplicate GlobalId "${guid}"`, "guid");
    }
    return verdict(false, severity, null, "guid");
  }

  // ---------- Orphan ----------
  if (cType === "orphan") {
    const mode = String(rule.orphan_mode || "spatial").toLowerCase();
    const nId = Number(elId);
    const relation = relIndex.resolveRelation(mode,nId);
    if (relation.status) return diagnostic(relation.status,relation.message,rule);
    const isOrphan = !!relation.missing;
    if (isOrphan) {
      return verdict(
        true,
        severity,
        `[${elClass}] Element #${elId} orphan (${mode})`,
        "orphan",
      );
    }
    return verdict(false, severity, null, "orphan");
  }

  return diagnostic("unsupported", "Unsupported QCheck type.", rule);
}

const SKIP = Object.freeze({
  status: "not_applicable",
  counted: false,
  failed: false,
  severity: "Info",
  label: null,
  category: "skip",
  missingPset: null,
});

function verdict(failed, severity, label, category) {
  return { counted: true, failed, severity, label, category, missingPset: null };
}

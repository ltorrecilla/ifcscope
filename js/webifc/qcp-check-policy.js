// Shared fail-closed policy for dashboard and table. Never execute an
// unbounded regex grammar synchronously: unsupported patterns remain visible.
import { translateShorthand } from "./qcp-rules.js";
import { validateCrossProperty } from "./qcp-values.js";
export function diagnostic(status, message, rule = {}) {
  return { status, counted: false, failed: false, severity: rule.severity || "Error",
    category: status, label: message, missingPset: null };
}
export function compileLegacyPattern(value) {
  const raw = String(value ?? "");
  const slash = raw.match(/^\/([\s\S]*)\/([a-z]*)$/);
  const source = translateShorthand(slash ? slash[1] : raw);
  const flags = slash ? slash[2] : "";
  let regex;
  try { regex = new RegExp(source, flags); } catch (e) { return diagnostic("invalid", e.message); }
  if (!/^[imsu]*$/.test(flags) || new Set(flags).size !== flags.length)
    return diagnostic("unsupported", "Unsupported regex flags.");
  // Conservative bounded subset: no groups, alternatives, backreferences,
  // or multiple variable repetitions. Fixed expansions and inputs are bounded.
  let variable = 0, expansion = source.length, inClass = false;
  if (source.length > 512) return diagnostic("unsupported", "Regex exceeds the supported size.");
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const next = source[++i];
      if (!inClass && /[1-9kpP]/.test(next || "")) return diagnostic("unsupported", "Unsupported regex escape.");
      continue;
    }
    if (c === "[") { inClass = true; continue; }
    if (c === "]") { inClass = false; continue; }
    if (inClass) continue;
    if ("()|".includes(c)) return diagnostic("unsupported", "Regex groups and alternatives require an isolated evaluator.");
    if ("*+?".includes(c)) variable++;
    if (c === "{") {
      const repeat = source.slice(i).match(/^\{(\d+)(?:,(\d*))?\}/);
      if (repeat) {
        if (repeat[2] !== undefined) variable++;
        expansion += Number(repeat[2] || repeat[1]);
        i += repeat[0].length - 1;
      }
    }
  }
  if (variable > 1 || expansion > 1024) return diagnostic("unsupported", "Regex repetition exceeds the bounded subset.");
  return { regex };
}
export function matchLegacyPattern(pattern, value, rule) {
  const compiled = compileLegacyPattern(pattern);
  if (compiled.status) return { ...compiled, severity: rule.severity || "Error" };
  const text = String(value ?? "");
  if (text.length > 4096) return diagnostic("unsupported", "Value exceeds the regex evaluation limit.", rule);
  return { matched: compiled.regex.test(text) };
}
export function ruleDiagnostic(rule) {
  const type = String(rule.check_type || "").trim().toLowerCase();
  if (rule.enabled === false) return diagnostic("disabled", "Rule is disabled.", rule);
  if (rule.normalizationIssue) return diagnostic(rule.normalizationIssue.status,rule.normalizationIssue.message,rule);
  for (const key of ["entity","target_pset","target_property","trigger_entity","trigger_pset","trigger_property"]) {
    if (rule[key] !== undefined && typeof rule[key] !== "string") return diagnostic("invalid", "QCheck identifier must be text: " + key,rule);
  }
  if (rule.severity && !["Error","Warning","Info"].includes(rule.severity)) return diagnostic("invalid", "Unsupported QCheck severity.",rule);
  if (!rule.entity) return diagnostic("invalid", "Rule has no target entity.", rule);
  if (type === "conditional") {
    if (!rule.trigger_entity || String(rule.trigger_entity).toUpperCase() !== String(rule.entity).toUpperCase()) return diagnostic("unsupported", "Conditional requires an explicit same-object trigger class.", rule);
    if (!rule.trigger_property || !rule.target_property) return diagnostic("invalid", "Conditional requires trigger and target properties.", rule);
    if (![rule.trigger_value,rule.formula_or_pattern].every(v => ["string","boolean"].includes(typeof v) || typeof v === "number" && Number.isFinite(v))) return diagnostic("invalid", "Conditional values must be finite numbers, booleans or strings.", rule);
  }
  if (type === "elevationalignment") return diagnostic("unsupported", "Legacy height-envelope rules require explicit migration to origin alignment.", rule);
  if (!["required", "existence", "mandatory", "uniqueness", "regex", "cross-property", "forbiddenvalues", "guiduniqueness", "orphan", "conditional"].includes(type))
    return diagnostic("unsupported", "Unknown QCheck type: " + rule.check_type, rule);
  if (type === "orphan" && !["spatial", "hierarchical", "hosting", "system"].includes(rule.orphan_mode || "spatial"))
    return diagnostic("unsupported", "Unsupported orphan relationship mode.", rule);
  if (type === "guiduniqueness" && (!["model","class"].includes(rule.scope || "model") || ![undefined,"GlobalId"].includes(rule.target_attribute))) return diagnostic("unsupported", "Unsupported GUID target or comparison scope.",rule);
  if (["required","existence","mandatory","uniqueness","regex","cross-property","forbiddenvalues"].includes(type) && !rule.target_property) return diagnostic("invalid", "Rule has no target property.",rule);
  if (type === "forbiddenvalues" && (!["exact","contains"].includes(rule.match_mode || "exact") || !Array.isArray(rule.forbidden_values))) return diagnostic("invalid", "Invalid forbidden-value parameters.",rule);
  if (type === "cross-property") {
    const issue=validateCrossProperty(rule.formula_or_pattern);
    if (issue) return diagnostic(issue.status,issue.message,rule);
  }
  if (type === "regex") {
    if (typeof rule.formula_or_pattern !== "string") return diagnostic("invalid", "Regex pattern must be text.",rule);
    const parsed = compileLegacyPattern(rule.formula_or_pattern);
    if (parsed.status) return { ...parsed, severity: rule.severity || "Error" };
  }
  return null;
}

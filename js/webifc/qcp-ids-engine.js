// Pure IDS worker core. Vendor code stays unchanged; this adapter owns liteAECO
// result identities, strict structural errors, resource limits and table details.
import {checkIds, parseIds, Model, Schema, applies} from "../vendor/ids-engine/ids.mjs";
import ifc2x3 from "../vendor/ids-engine/schema/ifc2x3.json" with {type: "json"};
import ifc4 from "../vendor/ids-engine/schema/ifc4.json" with {type: "json"};
import ifc4x3 from "../vendor/ids-engine/schema/ifc4x3.json" with {type: "json"};
import typeMap from "../vendor/ids-engine/schema/ifc2x3-type-map.json" with {type: "json"};
import measureUnits from "../vendor/ids-engine/schema/measure-units.json" with {type: "json"};

const schemas = {IFC2X3: new Schema(ifc2x3), IFC4: new Schema(ifc4), IFC4X3: new Schema(ifc4x3)};
const ctx = {typeMap};
const simpleValue = value => value?.simple ?? "";

// Shared schema context for the companion worker. Standard IDS remains owned
// by checkStandardIds; custom checks never reinterpret its facets.
export function createIdsModel(ifc) {
  const model = new Model(ifc, schemas);
  model.measureUnits = measureUnits;
  return model;
}
export const idsTypeContext = ctx;

export function checkStandardIds(xml, ifc, identities = [], maxEntityResults = 100000) {
  const parsed = parseIds(xml);
  const model = new Model(ifc, schemas);
  model.measureUnits = measureUnits;
  const report = checkIds(parsed, model, {schemas, typeMap, measureUnits, maxFailed: 0});
  const documentErrors = report.audit.filter(a => a.level === "error" && a.structure);
  let total = 0;
  const specifications = report.specs.map((summary, index) => {
    const spec = parsed.specs[index], identity = identities[index] || {};
    const errors = documentErrors.filter(a => a.spec == null || a.spec === index);
    const result = {key: identity.key || `specification-${index + 1}`, id: identity.id || "", name: spec.name,
      presence: spec.optionality, selected: summary.applicable, status: summary.status,
      presence_status: "not_applicable", coverage_complete: true, issues: [], entities: [],
      warnings: [...(summary.auditWarnings || []), ...(summary.warning ? [summary.warning] : [])]};
    if (errors.length || summary.status === "invalid") {
      result.status = "invalid"; result.coverage_complete = false;
      result.issues.push(...errors.map(e => e.message), ...(summary.invalid || [])); return result;
    }
    if (model.parseErrors.length) {
      result.status = "error"; result.coverage_complete = false; result.issues.push(...model.parseErrors); return result;
    }
    const hits = applies(spec, model, ctx);
    total += hits.length;
    if (total > maxEntityResults) {
      result.status = "unsupported"; result.coverage_complete = false;
      result.issues.push(`IDS result limit exceeded (${maxEntityResults} object/specification matches).`); return result;
    }
    result.presence_status = spec.optionality === "prohibited" ? hits.length ? "fail" : "pass" : spec.optionality === "required" && !hits.length ? "fail" : "pass";
    if (summary.note) result.issues.push(summary.note);
    if (spec.optionality === "optional" && !hits.length) result.status = "not_applicable";
    result.entities = hits.map(entity => {
      const requirements = spec.optionality === "prohibited" ? [] : spec.requirements.map((facet, ri) => {
        const verdict = facet.test(entity, model, ctx);
        const pass = facet.kind === "entity" ? verdict.ok : facet.cardinality === "prohibited" ? !verdict.ok : facet.cardinality === "optional" ? verdict.ok || !!verdict.absent : verdict.ok;
        const target = facet.kind === "property" && simpleValue(facet.propertySet) && simpleValue(facet.baseName) ? `${simpleValue(facet.propertySet)}:::${simpleValue(facet.baseName)}` : facet.kind === "attribute" && simpleValue(facet.name) ? `Attributes:::${simpleValue(facet.name)}` : "_globalId";
        return {index: ri, target, facet: facet.kind, missing: !!verdict.absent, status: pass ? "pass" : "fail", message: pass ? "" : `${facet.describe()}: ${verdict.why || "Requirement not satisfied."}`};
      });
      return {express_id: entity.id, className: entity.type, globalId: model.attr(entity, "GlobalId"),
        status: spec.optionality === "prohibited" || requirements.some(r => r.status === "fail") ? "fail" : "pass", requirements};
    });
    // Keep the summary and detailed table path consistent, even if an upstream
    // optimization changes. Both paths use the same facet implementation.
    if (result.entities.some(e => e.status === "fail")) result.status = "fail";
    return result;
  });
  return {specifications, audit: report.audit, schema: report.schema, parseErrors: report.parseErrors,
    valid: !specifications.some(s => s.status === "invalid"),
    pass: specifications.length > 0 && specifications.every(s => s.coverage_complete && ["pass", "not_applicable"].includes(s.status))};
}

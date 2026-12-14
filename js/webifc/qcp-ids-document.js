// Convert supported legacy builder records to ordinary IDS before evaluation.
// Never drop unknown semantics or interpret QCheck syntax as an IDS restriction.
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]));
const literal = (tag, value) => `<${tag}><simpleValue>${esc(value)}</simpleValue></${tag}>`;
function valueXml(req) {
  if (req.values?.length) return `<value><xs:restriction base="xs:string">${req.values.map(v => `<xs:enumeration value="${esc(v)}"/>`).join("")}</xs:restriction></value>`;
  const restrictions = [];
  if (req.enum_values !== undefined && req.enum_values !== null && req.enum_values !== "") restrictions.push(...String(req.enum_values).split(",").map(v => `<xs:enumeration value="${esc(v.trim())}"/>`));
  if (req.pattern) restrictions.push(`<xs:pattern value="${esc(req.pattern)}"/>`);
  for (const [key, tag] of [["min_value","minInclusive"],["max_value","maxInclusive"]]) if (req[key] !== undefined && req[key] !== null && req[key] !== "") restrictions.push(`<xs:${tag} value="${esc(req[key])}"/>`);
  const base = req.min_value !== undefined && req.min_value !== "" && req.min_value !== null || req.max_value !== undefined && req.max_value !== "" && req.max_value !== null ? "xs:double" : "xs:string";
  return restrictions.length ? `<value><xs:restriction base="${base}">${restrictions.join("")}</xs:restriction></value>` : "";
}
function requirementXml(req) {
  const allowed = ["requirement_type","pset_or_system","property_or_attribute","data_type","enum_values","pattern","min_value","max_value","min_occurs","max_occurs","values","source_row"];
  if (Object.keys(req).some(k => !allowed.includes(k))) throw new Error("Unsupported legacy requirement fields; use the original IDS XML.");
  const card = req.max_occurs === "prohibited" || req.min_occurs === "prohibited" ? "prohibited" : req.min_occurs === "optional" ? "optional" : "required";
  const cardinality = ` cardinality="${card}"`;
  const value = valueXml(req);
  switch (req.requirement_type) {
    case "Property": return `<property${req.data_type ? ` dataType="${esc(String(req.data_type).toUpperCase())}"` : ""}${cardinality}>${literal("propertySet",req.pset_or_system)}${literal("baseName",req.property_or_attribute)}${value}</property>`;
    case "Attribute": return `<attribute${cardinality}>${literal("name",req.property_or_attribute)}${value}</attribute>`;
    case "Classification": return `<classification${cardinality}>${req.property_or_attribute ? literal("value",req.property_or_attribute) : value}${literal("system",req.pset_or_system)}</classification>`;
    case "Material": return `<material${cardinality}>${req.property_or_attribute ? literal("value",req.property_or_attribute) : value}</material>`;
    default: throw new Error(`Unsupported legacy requirement representation: ${req.requirement_type}. Use IDS XML.`);
  }
}

export function standardDocument(ruleSet, schema = "IFC4") {
  if (ruleSet.idsXml) return ruleSet.idsXml;
  const specifications = (ruleSet.specifications || []).map(spec => {
    const raw = spec.original;
    if (typeof raw === "string") return raw;
    const known = ["spec_id","identifier","name","description","requirement_level","applicabilities","requirements","hierarchy","spatial_hierarchy","ifc_version","ifcVersion","source_rows","hierarchy_rows","_consumerDiagnostics"];
    if (Object.keys(raw).some(k => !known.includes(k)) || raw.hierarchy?.length || raw.spatial_hierarchy?.length || raw.hierarchy_rows?.length) throw new Error("Unsupported legacy specification fields or hierarchy; use IDS XML to preserve these semantics.");
    const entities = spec.applicabilities.filter(a => a.facet === "Entity");
    if (!entities.length || spec.applicabilities.some(a => a.facet !== "Entity" || typeof a.value !== "string" || Object.keys(a).some(k => !["facet","value"].includes(k)))) throw new Error("Legacy applicability cannot be converted without guessing; use IDS XML.");
    if (!["required","optional","prohibited"].includes(spec.presence)) throw new Error("Invalid specification presence.");
    const name = entities.length === 1 ? literal("name",entities[0].value.toUpperCase()) : `<name><xs:restriction base="xs:string">${entities.map(a => `<xs:enumeration value="${esc(a.value.toUpperCase())}"/>`).join("")}</xs:restriction></name>`;
    const reqs = spec.requirements.map(requirementXml).join("");
    return `<specification name="${esc(spec.name || spec.id || spec.key)}" identifier="${esc(spec.id || spec.key)}" ifcVersion="${esc(raw.ifc_version || raw.ifcVersion || schema)}"><applicability minOccurs="${spec.presence === "required" ? 1 : 0}" maxOccurs="${spec.presence === "prohibited" ? 0 : "unbounded"}"><entity>${name}</entity></applicability>${reqs ? `<requirements>${reqs}</requirements>` : ""}</specification>`;
  }).join("");
  return `<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema"><info><title>${esc(ruleSet.projectTitle || "Legacy IDS rules")}</title></info><specifications>${specifications}</specifications></ids>`;
}

// Preserve specification boundaries before deriving any table-column index.
// These are display/identity records. Original XML is authoritative for checking.
const clone = value => JSON.parse(JSON.stringify(value));
const children = (node, name) => Array.from(node?.children || []).filter(n => n.localName === name);
const simple = (node, name) => children(children(node, name)[0], "simpleValue")[0]?.textContent;

export function specificationsFromJson(raw = []) {
  if (!Array.isArray(raw)) throw new Error("standard_ids_rules must be an array.");
  return raw.map((source, index) => {
    const original = clone(source);
    return {
      key: `specification-${index + 1}`, // Occurrence identity: duplicate external IDs never merge.
      id: source.spec_id ?? source.identifier ?? "", name: source.name || "",
      presence: source.requirement_level || "required",
      applicabilities: clone(source.applicabilities || []),
      requirements: clone(source.requirements || []), original,
      diagnostics: [...(source._consumerDiagnostics || []), ...(source.hierarchy?.length || source.spatial_hierarchy?.length ? ["Hierarchy requirements are not supported."] : [])],
    };
  });
}

export function specificationsFromXml(doc) {
  if (doc.getElementsByTagName("parsererror").length) throw new Error("Invalid IDS XML.");
  const ns = "http://standards.buildingsmart.org/IDS";
  const nodes = Array.from(doc.getElementsByTagNameNS(ns, "specification"));
  if (!nodes.length) throw new Error("No IDS specifications found in the IDS namespace.");
  return nodes.map((node, index) => {
    const app = children(node, "applicability")[0];
    const min = app?.getAttribute("minOccurs") || "1";
    const max = app?.getAttribute("maxOccurs") || "unbounded";
    const presence = min === "0" && max === "0" ? "prohibited" : min === "0" && max === "unbounded" ? "optional" : min === "1" && max === "unbounded" ? "required" : "invalid";
    const diagnostics = [];
    const applicabilities = Array.from(app?.children || []).map(f => {
      return { facet: f.localName === "entity" ? "Entity" : f.localName, value: simple(f, "name") || "" };
    });
    const requirements = Array.from(children(node, "requirements")[0]?.children || []).map(req => {
      const value = children(req, "value")[0];
      const restriction = children(value, "restriction")[0];
      const enums = children(restriction, "enumeration").map(n => n.getAttribute("value"));
      const literal = children(value, "simpleValue")[0];
      const cardinality = req.getAttribute("cardinality") || "required";
      return { requirement_type: req.localName === "property" ? "Property" : req.localName,
        pset_or_system: simple(req, "propertySet"), property_or_attribute: simple(req, "baseName"),
        data_type: req.getAttribute("dataType") || "",
        min_occurs: cardinality === "required" ? "required" : "optional", max_occurs: cardinality === "prohibited" ? "prohibited" : "optional",
        values: literal ? [literal.textContent] : enums.length ? enums : null,
        original_xml: new XMLSerializer().serializeToString(req) };
    });
    const spec = specificationsFromJson([{spec_id: node.getAttribute("identifier") || "", name: node.getAttribute("name") || "", requirement_level: presence, applicabilities, requirements}])[0];
    spec.key = `specification-${index + 1}`;
    spec.original = new XMLSerializer().serializeToString(node);
    spec.diagnostics = diagnostics;
    return spec;
  });
}

export function specificationsFromWorkbook(specRows, reqRows, hierarchyRows = []) {
  const map = new Map();
  for (const row of specRows.slice(1)) {
    if (row[0] === "" || row[0] == null) continue;
    const id = String(row[0]);
    if (!map.has(id)) map.set(id, {spec_id: id, name: row[1], description: row[2], requirement_level: row[3] || "required", applicabilities: [], requirements: [], source_rows: [], _consumerDiagnostics: []});
    const spec = map.get(id);
    if ((row[3] || "required") !== spec.requirement_level || row[1] !== spec.name) throw new Error(`Conflicting specification rows: ${id}`);
    spec.source_rows.push(clone(row));
    spec.applicabilities.push({facet: row[4], value: row[5]});
  }
  for (const row of reqRows.slice(1)) {
    if (row[0] === "" || row[0] == null) continue;
    const spec = map.get(String(row[0]));
    if (!spec) throw new Error(`Requirement references unknown specification: ${row[0]}`);
    spec.requirements.push({requirement_type: row[1], pset_or_system: row[2], property_or_attribute: row[3], data_type: row[4], enum_values: row[5], pattern: row[6], min_value: row[7], max_value: row[8], min_occurs: row[9], max_occurs: row[10], source_row: clone(row)});
  }
  for (const row of hierarchyRows.slice(1)) {
    if (!row[0]) continue;
    const spec = map.get(String(row[0]));
    if (!spec) throw new Error(`Hierarchy references unknown specification: ${row[0]}`);
    (spec.hierarchy_rows ||= []).push(clone(row));
    spec._consumerDiagnostics.push("Hierarchy requirements are not supported.");
  }
  return specificationsFromJson([...map.values()]);
}

// Compatibility projection for discovering columns only. Never evaluate this index
// when specifications exist: coincident targets can carry different requirements.
export function specificationColumns(specifications) {
  const result = Object.create(null);
  for (const spec of specifications) for (const app of spec.applicabilities) {
    if (app.facet !== "Entity" || typeof app.value !== "string") continue;
    const cls = app.value.toUpperCase();
    for (const req of spec.requirements) {
      if (req.requirement_type !== "Property" || !req.pset_or_system || !req.property_or_attribute) continue;
      const pset = String(req.pset_or_system).toUpperCase(), prop = String(req.property_or_attribute).toUpperCase();
      ((result[cls] ||= Object.create(null))[pset] ||= Object.create(null))[prop] ||= {
        enums: req.values ? req.values.map(v => String(v).toUpperCase()) : req.enum_values ? String(req.enum_values).split(",").map(v => v.trim().toUpperCase()) : null,
        minOccurs: req.min_occurs || "required", maxOccurs: req.max_occurs || "optional", pattern: null, min: null, max: null,
      };
    }
  }
  return result;
}

// Loading preserves semantics; only the worker is allowed to evaluate them.
// Pure callers without a completed worker result receive explicit incomplete
// diagnostics rather than a second, weaker IDS implementation.
export function pendingSpecifications(specifications) {
  return specifications.map(spec => ({key:spec.key,id:spec.id,name:spec.name,presence:spec.presence,
    selected:0,status:"error",presence_status:"not_applicable",coverage_complete:false,
    issues:["IDS evaluation is pending; run the standard evaluator."],entities:[]}));
}

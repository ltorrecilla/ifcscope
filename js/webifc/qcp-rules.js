import { specificationsFromJson, specificationsFromXml, specificationsFromWorkbook, specificationColumns } from "./qcp-specifications.js";
import "../ids/ids-qcheck-contract.js";
import "../ids/ids-companion-delivery.js";
// ============================================================
// qcp-rules.js — rules loader + validation engine (no DOM)
// ============================================================
// Loads validation rules from three sources into ONE normalized
// shape, and validates a single value against a rule. Zero engine
// coupling, zero DOM. UI wiring (status badges, toggles, redraw)
// belongs in the integration layer.
//
// SOURCES
//   .ids / .xml   IDS XML (namespace-agnostic)
//   .json         ArgosQC / QCheck payloads
//   .xlsx / .xls / .ods / .csv
//                 IDS Excel template (Specifications + Requirements
//                 [+ QCheck] sheets) OR a flat "Elementplan" sheet
//
// NORMALIZED OUTPUT (RuleSet)
//   {
//     format:        string,            // human label, e.g. "IDS XML"
//     projectTitle:  string,
//     projectInfo:   ProjectInfo,       // see below
//     specifications: [],              // authoritative independent IDS records
//     validationRules: {                // column index; legacy Elementplan rules
//       [CLASS]: { [PSET]: { [PROP]: Rule } }
//     },
//     qcheckRules:   QcRule[],          // advanced checks (see below)
//     ruleCount:        number,
//     uniqueSpecsCount: number,         // specification occurrences, not classes
//     uniqueReqsCount:  number
//   }
//
//   ProjectInfo = { guid, number, title, client, address, type,
//                   version, author, date, description, ifcVersion }
//     All strings, "" when absent. Keys match liteAECO project-registry
//     ({ guid, number, title, client, address, type }). IDS XML carries
//     only title/version/author/date/description.
//
//   Rule = { enums:string[]|null, pattern:RegExp|null, min:number|null,
//            max:number|null, minOccurs:'required'|'optional',
//            maxOccurs:'prohibited'|'optional' }
//
//   QcRule = { rule_id, entity, check_type, target_pset, target_property,
//              formula_or_pattern, severity, description, ...extras }
//     extras by check_type:
//       GuidUniqueness    -> target_attribute, scope ('model'|'class')
//       ForbiddenValues   -> forbidden_values[], case_sensitive,
//                            trim_whitespace, match_mode ('exact'|'contains')
//       Orphan            -> orphan_mode ('spatial'|'hierarchical'|
//                            'hosting'|'system')
//       ElevationAlignment-> tolerance_below, tolerance_above, storey_pattern
//
// Validation of the advanced QcRule types needs the relationship
// index from qcp-relindex.js; the cell-level checks (required,
// uniqueness, regex, range, forbiddenvalues) only need the value.
// ============================================================

const EXTENDED_QC_TYPES = [
  "GuidUniqueness",
  "ForbiddenValues",
  "Orphan",
  "ElevationAlignment",
];

// ------------------------------------------------------------
// Shorthand -> regex. Authors write [000] for "3 digits" and
// [aaa] for "3 letters". Also strips JS /pattern/flags literals.
// '?' and '*' are legacy "any" wildcards.
// ------------------------------------------------------------
// i18n: window.t (common.js) with the English text as fallback
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

export function translateShorthand(str) {
  if (typeof str !== "string") return str;
  const s = str.trim();
  if (s === "?" || s === "*") return ".*";
  const translated = s
    .replace(/\[(0+)\]/g, (m, p1) => `\\d{${p1.length}}`)
    .replace(/\[(a+)\]/g, (m, p1) => `[a-zA-Z]{${p1.length}}`);
  const lit = translated.match(/^\/(.+)\/([a-z]*)$/);
  return lit ? lit[1] : translated;
}

// ------------------------------------------------------------
// Decode the "key=value;key=value" bundle stored in the
// Formula_or_Pattern cell of extended QCheck rules. Bracketed
// list values (forbidden=[a|b|c]) are split on unescaped '|'.
// ------------------------------------------------------------
export function parseQcExtras(formulaStr) {
  const out = {};
  if (!formulaStr || typeof formulaStr !== "string") return out;
  const segs = [];
  let depth = 0,
    buf = "";
  for (const ch of formulaStr) {
    if (ch === "[") {
      depth++;
      buf += ch;
    } else if (ch === "]") {
      depth--;
      buf += ch;
    } else if (ch === ";" && depth === 0) {
      segs.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf) segs.push(buf);

  segs.forEach((seg) => {
    const eq = seg.indexOf("=");
    if (eq < 0) return;
    const k = seg.slice(0, eq).trim();
    const v = seg.slice(eq + 1).trim();
    if (v.startsWith("[") && v.endsWith("]")) {
      const inner = v.slice(1, -1);
      if (k === "forbidden") {
        out.forbidden_values =
          inner === ""
            ? []
            : inner.split(/(?<!\\)\|/).map((s) => s.replace(/\\\|/g, "|"));
        return;
      }
    }
    out[k] = v;
  });
  return out;
}

export function formatBoolean(val) {
  if (val === undefined || val === null || val === "") return "";
  if (typeof val !== "string") return val;
  const lower = val.toLowerCase().trim();
  if (lower === "true" || lower === "false") return lower;
  return val;
}

// ------------------------------------------------------------
// Cell-level validation: does `value` satisfy `ruleObj`?
// Returns true (valid) when ruleObj is null/undefined.
// ------------------------------------------------------------
export function validateValue(value, ruleObj) {
  if (!ruleObj) return true;

  const valStr = String(value ?? "").trim();
  const valUpper = valStr.toUpperCase();
  const isEmpty =
    !valStr ||
    valUpper === "UNDEFINED" ||
    valUpper === "NULL" ||
    valStr === "-";

  // 1. Existence
  if (isEmpty) {
    return ruleObj.minOccurs !== "required";
  } else if (ruleObj.maxOccurs === "prohibited") {
    return false;
  }

  // 2. Enumerations (with IFC boolean normalization)
  if (ruleObj.enums && ruleObj.enums.length > 0) {
    let checkVal = valUpper;
    if (["YES", "Y", "TRUE"].includes(checkVal)) checkVal = ".T.";
    if (["NO", "N", "FALSE"].includes(checkVal)) checkVal = ".F.";
    if (!ruleObj.enums.includes(checkVal)) return false;
  }

  // 3. Regex
  if (ruleObj.pattern && !ruleObj.pattern.test(valStr)) return false;

  // 4. Numeric range
  if (ruleObj.min !== null || ruleObj.max !== null) {
    const numVal = parseFloat(valStr);
    if (isNaN(numVal)) return false;
    if (ruleObj.min !== null && numVal < ruleObj.min) return false;
    if (ruleObj.max !== null && numVal > ruleObj.max) return false;
  }

  return true;
}

// ============================================================
//  XML helpers (namespace-agnostic)
// ============================================================
function getLocalNodes(parent, localName) {
  if (!parent) return [];
  return Array.from(parent.children).filter(
    (child) => child.localName === localName,
  );
}

// Build a normalized QcRule from a loosely-typed raw row/object.
// `raw` keys are read defensively because Excel, JSON-Generator and
// JSON-Audit payloads name them slightly differently.
function normalizeQcRule(raw) {
  const suppliedType = String(raw.check_type || raw.checkType || "").trim();
  const cType = [...EXTENDED_QC_TYPES,"Conditional","Uniqueness","Regex","Cross-Property"].find(type => type.toLowerCase() === suppliedType.toLowerCase()) || suppliedType;
  const rawFormula = raw.formula_or_pattern ?? raw.expected_value ?? "";
  const isExtended = EXTENDED_QC_TYPES.includes(cType);

  const obj = {
    rule_id: raw.rule_id || raw.ruleId || "",
    entity: raw.entity || raw.target_entity || "",
    check_type: cType,
    target_pset: raw.target_pset || raw.targetPset || "",
    target_property: raw.target_property || raw.targetProperty || "",
    formula_or_pattern: rawFormula,
    trigger_entity: raw.trigger_entity ?? "",
    trigger_pset: raw.trigger_pset ?? "",
    trigger_property: raw.trigger_property ?? "",
    trigger_value: raw.trigger_value ?? "",
    enabled: raw.enabled !== false,
    severity: raw.severity || "Error",
    description: raw.description || "",
  };

  // Keep malformed execution options visible even when no objects match.
  // Do not coerce strings such as "false" to enabled/true or discard v1 fields.
  const allowed = new Set(["rule_id","ruleId","entity","target_entity","check_type","checkType","target_pset","targetPset","target_property","targetProperty","formula_or_pattern","expected_value","trigger_entity","trigger_pset","trigger_property","trigger_value","enabled","severity","description","target_attribute","scope","forbidden_values","case_sensitive","trim_whitespace","match_mode","orphan_mode","tolerance_below","tolerance_above","storey_pattern"]);
  const unknown = Object.keys(raw).filter(key=>!allowed.has(key));
  if (unknown.length) obj.normalizationIssue = {status:"unsupported",message:"Unknown QCheck fields: " + unknown.join(", ")};
  for (const key of ["enabled","case_sensitive","trim_whitespace"]) {
    if (raw[key] !== undefined && typeof raw[key] !== "boolean") obj.normalizationIssue = {status:"invalid",message:"QCheck boolean option has an invalid type: " + key};
  }
  if (raw.forbidden_values !== undefined && (!Array.isArray(raw.forbidden_values) || raw.forbidden_values.some(value=>typeof value !== "string"))) obj.normalizationIssue = {status:"invalid",message:"Forbidden values must be an array of strings."};
  for (const [a,b] of [["entity","target_entity"],["formula_or_pattern","expected_value"],["target_pset","targetPset"],["target_property","targetProperty"]]) {
    if (raw[a] !== undefined && raw[b] !== undefined && raw[a] !== raw[b]) obj.normalizationIssue = {status:"invalid",message:"Conflicting QCheck aliases: " + a + ", " + b};
  }

  if (cType === "Conditional" && !obj.trigger_property && typeof rawFormula === "string") {
    // Workbook serialization is data, never JavaScript. Ambiguous quoting is
    // rejected by the ordinary missing-trigger diagnostic, never evaluated.
    const match = rawFormula.match(/^IF\(\{(IFC[A-Z0-9_]+)\.([^{}.]+)\.([^{}]+)\}=='([^']*)'\) THEN '([^']*)'$/);
    if (match) {
      [obj.trigger_entity,obj.trigger_pset,obj.trigger_property,obj.trigger_value,obj.formula_or_pattern] = match.slice(1);
    }
  }
  if (isExtended) {
    const ex = parseQcExtras(rawFormula);
    if (cType === "GuidUniqueness") {
      obj.target_attribute = raw.target_attribute || "GlobalId";
      obj.scope = raw.scope || ex.scope || "model";
    } else if (cType === "ForbiddenValues") {
      obj.forbidden_values = Array.isArray(raw.forbidden_values)
        ? raw.forbidden_values
        : ex.forbidden_values || [];
      obj.case_sensitive =
        raw.case_sensitive !== undefined
          ? !!raw.case_sensitive
          : ex.case_sensitive === "true";
      obj.trim_whitespace =
        raw.trim_whitespace !== undefined
          ? !!raw.trim_whitespace
          : ex.trim === undefined
            ? true
            : ex.trim === "true";
      obj.match_mode = raw.match_mode || ex.match || "exact";
    } else if (cType === "Orphan") {
      obj.orphan_mode = raw.orphan_mode || ex.mode || "spatial";
    } else if (cType === "ElevationAlignment") {
      obj.tolerance_below =
        raw.tolerance_below !== undefined
          ? parseFloat(raw.tolerance_below)
          : parseFloat(ex.tolerance_below ?? "0.5");
      obj.tolerance_above =
        raw.tolerance_above !== undefined
          ? parseFloat(raw.tolerance_above)
          : parseFloat(ex.tolerance_above ?? "0.5");
      obj.storey_pattern =
        raw.storey_pattern !== undefined
          ? raw.storey_pattern
          : ex.storey_pattern || "";
    }
  }
  return obj;
}

// Compute summary metrics from a validationRules dict.
function ruleMetrics(validationRules) {
  const uniqueSpecsCount = Object.keys(validationRules).length;
  let uniqueReqsCount = 0;
  Object.values(validationRules).forEach((psetObj) => {
    Object.values(psetObj).forEach((propObj) => {
      uniqueReqsCount += Object.keys(propObj).length;
    });
  });
  return { uniqueSpecsCount, uniqueReqsCount };
}

// Empty ProjectInfo + normalizer (all keys present, trimmed strings).
const PROJECT_INFO_KEYS = [
  "guid", "number", "title", "client", "address", "type",
  "version", "author", "date", "description", "ifcVersion",
];
function emptyProjectInfo() {
  const o = {};
  PROJECT_INFO_KEYS.forEach((k) => { o[k] = ""; });
  return o;
}
function normalizeProjectInfo(src) {
  const out = emptyProjectInfo();
  if (!src) return out;
  PROJECT_INFO_KEYS.forEach((k) => {
    const v = src[k];
    out[k] = v == null ? "" : String(v).trim();
  });
  return out;
}
// Generator key aliases (JSON project_info / Excel Project sheet Field
// column) -> ProjectInfo keys. Case-insensitive on the alias.
const PROJECT_KEY_ALIASES = {
  title: "title", projectname: "title", "project name": "title",
  project_number: "number", projectnumber: "number", number: "number",
  "project number": "number",
  client: "client",
  address: "address",
  project_type: "type", projecttype: "type", type: "type",
  "project type": "type",
  project_guid: "guid", projectguid: "guid", guid: "guid",
  "project guid": "guid",
  version: "version",
  author: "author",
  date: "date",
  description: "description",
  ifc_version: "ifcVersion", ifcversion: "ifcVersion",
};
function projectKeyFor(label) {
  return PROJECT_KEY_ALIASES[String(label || "").trim().toLowerCase()] || null;
}

// ============================================================
//  ROUTE 1 — IDS XML (.ids / .xml)
// ============================================================
export function parseRulesFromXml(text) {
  let projectTitle = "";

  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(text, "text/xml");

  const projectInfo = emptyProjectInfo();
  const infoNode = getLocalNodes(xmlDoc.documentElement, "info")[0];
  if (infoNode) {
    ["title", "version", "author", "date", "description"].forEach((tag) => {
      const node = getLocalNodes(infoNode, tag)[0];
      if (node) projectInfo[tag] = node.textContent.trim();
    });
    projectTitle = projectInfo.title;
  }

  const specifications = specificationsFromXml(xmlDoc);
  return { idsXml: text, specifications, validationRules: specificationColumns(specifications), qcheckRules: [], projectTitle, projectInfo, ruleCount: specifications.reduce((n, spec) => n + spec.requirements.length, 0) };

}

// ============================================================
//  ROUTE 2 — JSON (ArgosQC / QCheck)
// ============================================================
// Collections that identify a legacy QCheck / IDS-generator rules file.
const LEGACY_RULE_COLLECTIONS = ["standard_ids_rules", "qcheck_custom_rules", "rules"];

// Identify a rules JSON before it can replace the loaded rules. Only known
// formats pass: an unknown object must never load as an empty rule set
// (IDS Builder handoff, section 2). Versioned documents are validated by
// the delivery contract afterwards. Throws an English, translatable error.
function assertRulesJson(payload) {
  const unrecognized = () => new Error(tt("qcpRulesUnrecognized",
    "This JSON file is not a rules file. Load an IDS file, QCheck rules or an IDS/QCheck package."));
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw unrecognized();
  if (Object.hasOwn(payload, "format") || Object.hasOwn(payload, "format_version")) return;
  if (payload.app === "liteAECO-ids") {
    throw new Error(tt("qcpRulesBuilderProject",
      "This is an IDS Builder project file. Open it in IDS Builder, then export IDS or QCheck rules."));
  }
  const collections = LEGACY_RULE_COLLECTIONS.filter((key) => Object.hasOwn(payload, key));
  if (collections.some((key) => !Array.isArray(payload[key]))) throw unrecognized();
  // An explicit legacy ruleset may be empty: that means "no checks", not a wrong file.
  if (!collections.length && payload._meta?.file_type !== "QCheck_Ruleset") throw unrecognized();
}

// Human label of the loaded rules (Rules button, status line). A versioned
// companion names its format version and revision; a pair names both files.
export function rulesFormatLabel(ruleSet) {
  const companion = ruleSet?.companion;
  if (!companion) return ruleSet?.format || "";
  const label = `QCheck v${companion.format_version}, revision ${companion.revision}`;
  return ruleSet.idsBytes ? `IDS + ${label}` : label;
}

export function parseRulesFromJson(text) {
  const payload = typeof text === "string" ? JSON.parse(text) : text;
  assertRulesJson(payload);
  if (Object.hasOwn(payload, "format") || Object.hasOwn(payload, "format_version")) {
    globalThis.IDSCompanionDelivery.validate(payload);
    return {companion:payload, specifications:[], validationRules:{}, qcheckRules:[], projectInfo:emptyProjectInfo(), projectTitle:"", ruleCount:0};
  }
  let qcheckRules = [];
  let projectTitle = "";

  const projectInfo = emptyProjectInfo();
  if (payload.project_info && typeof payload.project_info === "object") {
    Object.entries(payload.project_info).forEach(([k, v]) => {
      const key = projectKeyFor(k);
      if (key && !projectInfo[key] && v != null && v !== "") projectInfo[key] = String(v).trim();
    });
    projectTitle = projectInfo.title;
  }

  const fileType = payload._meta ? payload._meta.file_type : "";

  // QCheck rules
  if (
    payload.qcheck_custom_rules ||
    payload.rules ||
    String(fileType).toLowerCase().includes("qcheck")
  ) {
    const rawQc = payload.qcheck_custom_rules || payload.rules || [];
    qcheckRules = rawQc.map(normalizeQcRule);
  }

  const specifications = specificationsFromJson(payload.standard_ids_rules || []);
  return { specifications, validationRules: specificationColumns(specifications), qcheckRules, projectTitle, projectInfo, ruleCount: specifications.reduce((n, spec) => n + spec.requirements.length, qcheckRules.length) };

}

// ============================================================
//  ROUTE 3 — Excel workbook (pre-read SheetJS workbook object)
//  Caller reads the file; this module stays XLSX-dependency-free.
// ============================================================
export function parseRulesFromWorkbook(wb, xlsx) {
  const XLSX = xlsx || globalThis.XLSX;
  if (!XLSX || !XLSX.utils) {
    throw new Error(
      "parseRulesFromWorkbook needs SheetJS (XLSX). Pass it as the 2nd arg or expose globalThis.XLSX.",
    );
  }

  const validationRules = {};
  let qcheckRules = [];
  let projectTitle = "";
  let ruleCount = 0;
  const projectInfo = emptyProjectInfo();

  const specsSheet = wb.Sheets["Specifications"];
  const reqsSheet = wb.Sheets["Requirements"];
  const qcheckSheet = wb.Sheets["QCheck"];
  const elementPlanSheet = wb.Sheets["Elementplan"] || wb.Sheets["Sheet1"];

  // ---- Route A: standard IDS template ----
  if (specsSheet && reqsSheet) {
    const specsData = XLSX.utils.sheet_to_json(specsSheet, { header: 1, defval: "" });
    const reqsData = XLSX.utils.sheet_to_json(reqsSheet, { header: 1, defval: "" });

    const projectSheet = wb.Sheets["Project"];
    if (projectSheet) {
      const projData = XLSX.utils.sheet_to_json(projectSheet, { header: 1, defval: "" });
      // Field / Value rows (generator "Project" sheet). Header row skipped
      // by alias lookup (no alias for "Field").
      for (const row of projData) {
        const key = projectKeyFor(row[0]);
        if (!key || projectInfo[key]) continue;
        const v = row[1] == null ? "" : String(row[1]).trim();
        if (v) projectInfo[key] = v;
      }
      projectTitle = projectInfo.title;
    }

    // QCheck rules sheet
    if (qcheckSheet) {
      const qcRaw = XLSX.utils.sheet_to_json(qcheckSheet, { header: 1, defval: "" });
      for (let i = 1; i < qcRaw.length; i++) {
        const row = qcRaw[i];
        if (!row[0]) continue;
        qcheckRules.push(
          normalizeQcRule({
            rule_id: row[0],
            entity: row[1] || "",
            check_type: String(row[2] || "").trim(),
            target_pset: row[3] || "",
            target_property: row[4] || "",
            formula_or_pattern: row[5] !== undefined ? String(row[5]) : "",
            severity: row[6] || "Error",
            description: row[7] || "",
          }),
        );
      }
    }

    const hierarchy = wb.Sheets["Spatial Hierarchy"];
    const specifications = specificationsFromWorkbook(specsData, reqsData, hierarchy ? XLSX.utils.sheet_to_json(hierarchy, {header: 1, defval: ""}) : []);
    return {specifications, validationRules: specificationColumns(specifications), qcheckRules, projectTitle, projectInfo, ruleCount: specifications.reduce((n, spec) => n + spec.requirements.length, qcheckRules.length)};

  }
  // ---- Route B: flat Elementplan sheet ----
  else if (elementPlanSheet) {
    const planData = XLSX.utils.sheet_to_json(elementPlanSheet, { header: 1, defval: "" });
    const headers = planData[0] || [];
    const up = (h) => String(h).toUpperCase();
    const classCol = headers.findIndex((h) => up(h).includes("IFCCLASS") || up(h).includes("ENTITY"));
    const psetCol = headers.findIndex((h) => up(h).includes("PSET") || up(h).includes("PROPERTY SET"));
    const propCol = headers.findIndex((h) => up(h).includes("PROPERTY") && !up(h).includes("SET"));
    const reqCol = headers.findIndex((h) => up(h).includes("REQUIRED") || up(h).includes("MANDATORY"));

    if (classCol === -1 || psetCol === -1 || propCol === -1) {
      throw new Error(tt("qcpRulesMissingCols", "Elementplan missing required columns (Class, Pset, Property)."));
    }

    for (let i = 1; i < planData.length; i++) {
      const row = planData[i];
      if (!row || row.length === 0) continue;
      const cls = String(row[classCol]).trim().toUpperCase();
      const pset = String(row[psetCol]).trim().toUpperCase();
      const prop = String(row[propCol]).trim().toUpperCase();
      const isRequired = reqCol !== -1 ? String(row[reqCol]).trim().toLowerCase() : "";
      if (!cls || !pset || !prop) continue;

      if (!validationRules[cls]) validationRules[cls] = {};
      if (!validationRules[cls][pset]) validationRules[cls][pset] = {};
      validationRules[cls][pset][prop] = {
        enums: null,
        pattern: null,
        min: null,
        max: null,
        minOccurs:
          isRequired === "yes" || isRequired === "true" || isRequired === "x"
            ? "required"
            : "optional",
        maxOccurs: "optional",
      };
      ruleCount++;
    }
    projectTitle = "Elementplan Rules";
  } else {
    throw new Error("Unrecognized Excel format. Missing 'Specifications' or 'Elementplan' sheet.");
  }

  // Elementplan rows name a class for all its subtypes (IFCWALL covers
  // IFCWALLSTANDARDCASE); see ruleClassesFor() in qcp-relations.js.
  return { validationRules, validationSubtypes: true, qcheckRules, projectTitle, projectInfo, ruleCount };
}

// ============================================================
//  ORCHESTRATOR — route by extension, return a full RuleSet.
//  `opts.xlsx`        : SheetJS instance (else globalThis.XLSX)
//  `opts.readWorkbook`: optional async (file) => workbook override
// ============================================================
export async function parseRulesFile(file, opts = {}) {
  if (/\.(json|zip)$/i.test(file.name || "") && file.size > 17 * 1024 * 1024) throw new Error("Companion input exceeds 17 MiB.");
  const name = (file.name || "").toLowerCase();
  let base;
  let format;

  if (name.endsWith(".zip")) {
    const packageData = globalThis.IDSCompanionDelivery.unzip(new Uint8Array(await file.arrayBuffer()));
    base = {...parseRulesFromXml(globalThis.IDSCompanionDelivery.decode(packageData.idsBytes)), ...packageData};
    format = "IDS/QCheck package";
  } else if (name.endsWith(".xml") || name.endsWith(".ids")) {
    const idsBytes = file.arrayBuffer ? new Uint8Array(await file.arrayBuffer()) : new TextEncoder().encode(await file.text());
    base = {...parseRulesFromXml(globalThis.IDSCompanionDelivery.decode(idsBytes)), idsBytes};
    format = name.endsWith(".ids") ? "IDS XML" : "XML";
  } else if (name.endsWith(".json")) {
    const payload = JSON.parse(await file.text());
    base = parseRulesFromJson(payload);
    const ft = payload._meta && payload._meta.file_type;
    format =
      ft === "QCheck_Ruleset"
        ? "QCheck Rules"
        : ft === "QCheck_Audit"
          ? "QCheck AUDIT"
          : "JSON";
  } else if (/\.(xlsx|xls|ods|csv)$/.test(name)) {
    const XLSX = opts.xlsx || globalThis.XLSX;
    let wb;
    if (opts.readWorkbook) {
      wb = await opts.readWorkbook(file);
    } else {
      if (!XLSX) throw new Error(tt("qcpRulesNeedXlsx", "Excel rules need SheetJS (XLSX) available."));
      const data = new Uint8Array(await file.arrayBuffer());
      wb = XLSX.read(data, { type: "array" });
    }
    base = parseRulesFromWorkbook(wb, XLSX);
    format = "Excel";
  } else {
    throw new Error(tt("qcpRulesUnsupported", "Unsupported rules file: {file}", { file: file.name }));
  }

  const { uniqueSpecsCount, uniqueReqsCount } = base.specifications ? {uniqueSpecsCount: base.specifications.length, uniqueReqsCount: base.specifications.reduce((n, spec) => n + spec.requirements.length, 0)} : ruleMetrics(base.validationRules);
  base.projectInfo = normalizeProjectInfo(base.projectInfo);
  if (!base.projectTitle) base.projectTitle = base.projectInfo.title;
  if (base.companion) format = rulesFormatLabel({ ...base, format });
  return { format, ...base, uniqueSpecsCount, uniqueReqsCount };
}

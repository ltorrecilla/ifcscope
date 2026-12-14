// qcp-evidence.js: one evidence index for every audit surface.
//
// Role:     turns the inspection report (qcp-dashboard runInspection) into
//           rules, findings and lookups. The Quality Report, the explorer
//           table, the properties panel, the 3D viewer and exports all read
//           this index, so their counts always agree.
// Contract: pure, no DOM, no engine. Identity is model id + express id:
//           GlobalIds can be missing or duplicated and are never a key.
// Input:    buildEvidence(report, { ruleSet, modelId, classOf })
//             classOf(expressId) -> IFC class, for results that lack one.
// Returns:  { modelId, rules, findings, byElement, byKey, targetsByClass, coveredModels }
//           coveredModels: model ids this index evaluated (rows of others are unchecked)
//           byKey: "modelId::expressId" -> findings (same keys as mergeEvidence)
//   rule    { key, source: "ids"|"qcheck", id, label, severity, status,
//             coverage_complete, selected, passed, failed, notApplicable,
//             message, classes: [{ className, count }] }
//   finding { modelId, expressId, guid, className, source, ruleKey,
//             ruleLabel, severity, status, target, message, observed }
//   Only failing or unevaluable objects produce findings, never passes.

export const QCP_EVIDENCE_BUILD = 2; // v2: model-qualified keys, merged federated evidence (P3b)
// v1: first version (IFCScope P3)

const OK_STATES = new Set(["pass", "not_applicable"]);
const lower = (s) => String(s || "").toLowerCase();
const severityOf = (s) => (["error", "warning", "info"].includes(lower(s)) ? lower(s) : "error");

export function buildEvidence(report, { ruleSet = null, modelId = "", classOf = () => "" } = {}) {
  const rules = [];
  const findings = [];
  const byElement = new Map();
  const byKey = new Map();
  const targetsByClass = new Map();

  // Record one finding and keep the lookups in step.
  const add = (rule, f) => {
    const finding = { modelId, ...f, source: rule.source, ruleKey: rule.key, ruleLabel: rule.label, severity: rule.severity };
    findings.push(finding);
    if (!byElement.has(finding.expressId)) byElement.set(finding.expressId, []);
    byElement.get(finding.expressId).push(finding);
    const key = evidenceKey(modelId, finding.expressId);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(finding);
    if (finding.className && finding.target && finding.target !== "_globalId") {
      if (!targetsByClass.has(finding.className)) targetsByClass.set(finding.className, new Set());
      targetsByClass.get(finding.className).add(finding.target);
    }
    rule._classCount.set(finding.className, (rule._classCount.get(finding.className) || 0) + 1);
    rule._elements.add(finding.expressId);
  };
  const newRule = (r) => {
    const rule = { ...r, _classCount: new Map(), _elements: new Set() };
    rules.push(rule);
    return rule;
  };

  // ---- IDS: one rule per specification occurrence ----
  if (report?.ids?.active !== false) {
    for (const spec of report?.ids?.specificationResults || []) {
      const entities = spec.entities || [];
      const rule = newRule({
        key: `ids:${spec.key}`, source: "ids", id: spec.id || spec.key,
        label: spec.name || spec.id || spec.key, severity: "error",
        status: spec.status, coverage_complete: !!spec.coverage_complete,
        selected: spec.selected ?? entities.length,
        passed: entities.filter((e) => e.status === "pass").length,
        failed: entities.filter((e) => e.status === "fail").length,
        notApplicable: 0, message: [...(spec.issues || []), ...(spec.warnings || [])].join("; "),
      });
      for (const entity of entities) {
        if (OK_STATES.has(entity.status)) continue;
        const base = { expressId: entity.express_id, guid: entity.globalId || null, className: entity.className || classOf(entity.express_id) || "" };
        const failing = (entity.requirements || []).filter((r) => !OK_STATES.has(r.status));
        // a prohibited specification fails the object itself, without a requirement
        if (!failing.length) add(rule, { ...base, status: entity.status, target: "_globalId", message: `${rule.label}: ${spec.presence || entity.status}` });
        for (const req of failing) add(rule, { ...base, status: req.status, target: req.target || "_globalId", message: req.message || "", missing: !!req.missing });
      }
    }
  }

  // ---- QCheck: versioned companion or legacy rule rows ----
  if (report?.qcheck?.active !== false) {
    const results = report?.qcheck?.ruleResults || [];
    const companion = !!ruleSet?.companion;
    results.forEach((result, index) => {
      const legacyRule = companion ? null : ruleSet?.qcheckRules?.[index] || null;
      const legacyTarget = legacyRule?.target_pset && legacyRule?.target_property ? `${legacyRule.target_pset}:::${legacyRule.target_property}` : "_globalId";
      const rule = newRule({
        key: companion ? `qcheck:${result.rule_id}` : result.key || `qcheck:${index}`,
        source: "qcheck", id: result.rule_id || "",
        label: result.name || legacyRule?.description || result.rule_id || `QCheck ${index + 1}`,
        severity: severityOf(result.severity || legacyRule?.severity),
        status: result.status, coverage_complete: !!result.coverage_complete,
        selected: result.selected || 0, passed: result.passed || 0, failed: result.failed || 0,
        notApplicable: result.not_applicable || 0, message: result.message || "",
      });
      for (const entity of result.entities || []) {
        if (OK_STATES.has(entity.status)) continue;
        const expressId = entity.express_id ?? entity.element_id;
        add(rule, {
          expressId, guid: entity.global_id || null, className: classOf(expressId) || "",
          status: entity.status, target: entity.target || legacyTarget,
          message: entity.message || "", observed: entity.observed,
        });
      }
    });
  }

  for (const rule of rules) {
    rule.classes = [...rule._classCount].map(([className, count]) => ({ className, count }))
      .sort((a, b) => b.count - a.count || a.className.localeCompare(b.className));
    rule.elementCount = rule._elements.size;
    delete rule._classCount;
    delete rule._elements;
  }
  return { modelId, rules, findings, byElement, byKey, targetsByClass, federated: false, coveredModels: [modelId] };
}

// Key of one object across models: express ids repeat between models.
export const evidenceKey = (modelId, expressId) => `${modelId}::${Number(expressId)}`;

// Findings of one object of one model (single or merged evidence).
export function findingsFor(evidence, modelId, expressId) {
  return evidence?.byKey?.get(evidenceKey(modelId ?? evidence.modelId, expressId)) || [];
}

// Model-qualified keys of objects with a finding that passes every filter.
export function matchingKeys(evidence, { sources = null, severities = null, ruleKeys = null } = {}) {
  const has = (list, value) => !list || !list.length || list.includes(value);
  const out = new Set();
  for (const f of evidence?.findings || []) {
    if (has(sources, f.source) && has(severities, f.severity) && has(ruleKeys, f.ruleKey)) out.add(evidenceKey(f.modelId, f.expressId));
  }
  return out;
}

// Rule status across models: a model that could not be evaluated outranks
// a failure, a failure outranks a pass. Nothing is averaged into a pass.
const STATUS_RANK = { disabled: 0, not_applicable: 1, pass: 2, fail: 3 };
const statusRank = (s) => STATUS_RANK[s] ?? 4;

// Federation: one index from per-model evidence [{ modelId, label, evidence }].
// Rules with the same key merge: counts add up, rule.models keeps each
// model's own result. Findings keep their model id and gain modelLabel.
export function mergeEvidence(parts) {
  const rules = new Map();
  const findings = [];
  const byKey = new Map();
  const targetsByClass = new Map();
  const coveredModels = [];
  for (const part of parts || []) {
    const ev = part.evidence;
    if (!ev) continue;
    coveredModels.push(part.modelId);
    for (const rule of ev.rules) {
      let m = rules.get(rule.key);
      if (!m) {
        m = { ...rule, selected: 0, passed: 0, failed: 0, notApplicable: 0, elementCount: 0, status: "disabled",
          coverage_complete: true, messages: [], classCount: new Map(), models: [] };
        rules.set(rule.key, m);
      }
      m.selected += rule.selected; m.passed += rule.passed; m.failed += rule.failed;
      m.notApplicable += rule.notApplicable; m.elementCount += rule.elementCount || 0;
      if (statusRank(rule.status) > statusRank(m.status)) m.status = rule.status;
      m.coverage_complete = m.coverage_complete && rule.coverage_complete;
      if (rule.message) m.messages.push(`${part.label}: ${rule.message}`);
      for (const c of rule.classes || []) m.classCount.set(c.className, (m.classCount.get(c.className) || 0) + c.count);
      m.models.push({ modelId: part.modelId, label: part.label, status: rule.status, failed: rule.failed, selected: rule.selected });
    }
    for (const f of ev.findings) {
      const finding = { ...f, modelId: part.modelId, modelLabel: part.label };
      findings.push(finding);
      const key = evidenceKey(part.modelId, f.expressId);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(finding);
    }
    for (const [cls, set] of ev.targetsByClass || []) {
      if (!targetsByClass.has(cls)) targetsByClass.set(cls, new Set());
      for (const t of set) targetsByClass.get(cls).add(t);
    }
  }
  const list = [...rules.values()].map(({ classCount, messages, ...rule }) => ({
    ...rule,
    message: messages.join("; "),
    classes: [...classCount].map(([className, count]) => ({ className, count }))
      .sort((a, b) => b.count - a.count || a.className.localeCompare(b.className)),
  }));
  return { modelId: null, federated: true, rules: list, findings, byElement: new Map(), byKey, targetsByClass, coveredModels };
}

// Express ids of objects with at least one finding that passes every given
// filter. An empty or missing filter list accepts everything.
export function matchingElements(evidence, { sources = null, severities = null, ruleKeys = null } = {}) {
  const has = (list, value) => !list || !list.length || list.includes(value);
  const out = new Set();
  for (const f of evidence?.findings || []) {
    if (has(sources, f.source) && has(severities, f.severity) && has(ruleKeys, f.ruleKey)) out.add(f.expressId);
  }
  return out;
}

// Binding of a versioned QCheck companion to its IDS file, for display.
// Returns null without a companion, else { state, message } where state is
// "model-only" | "missing-ids" | "pending" | "verified" | "failed".
export function companionBindingState(ruleSet, evaluation, pending = false) {
  const companion = ruleSet?.companion;
  if (!companion) return null;
  if (!companion.ids_binding) return { state: "model-only", message: "" };
  if (!ruleSet.idsBytes) return { state: "missing-ids", message: "" };
  if (pending || !evaluation) return { state: "pending", message: "" };
  const broken = (evaluation.rules || []).find((r) => r.reason_code === "ids_binding");
  return broken ? { state: "failed", message: broken.message || "" } : { state: "verified", message: "" };
}

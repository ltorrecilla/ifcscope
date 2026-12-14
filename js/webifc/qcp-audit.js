// ============================================================
// qcp-audit.js — orchestration glue (the entry point)
// ============================================================
// Imports the six audit modules and runs the whole flow behind one
// object: parse IFC text -> load rules -> drive the table -> run the
// dashboard -> (optionally) bridge to Fragments and highlight the
// non-compliant elements in 3D. Table row clicks focus the element
// in the viewer; dashboard class bars jump the table to that class.
//
// This is the integration layer, so unlike the six it may touch the
// DOM and the browser (Blob downloads, file reads). The feature
// modules stay pure/decoupled; the wiring lives here.
//
// Lives in js/webifc/ with the rest.
//
// QUICK START (from IFC_Audit.html / main.js)
//   import { QcpAudit } from "./js/webifc/qcp-audit.js";
//   const audit = new QcpAudit({
//     tableMount: document.getElementById("qcp-table"),
//     dashboardMount: document.getElementById("qcp-dashboard"),
//     // optional 3D — omit to run table + dashboard only:
//     viewer: { components, world, THREE, OBC, OBF },
//     onStatus: (msg, kind) => {...},
//     onClassesLoaded: (classes) => {...},   // build the class dropdown
//     onDirtyChange: (dirty) => {...},        // toggle the Save button
//     onHistoryChange: ({canUndo, canRedo}) => {...},
//     onReport: (report) => {...},
//   });
//   await audit.loadIfcText(rawIfcText);      // or loadIfcFile(file)
//   await audit.loadRulesFile(rulesFile);     // runs dashboard + 3D paint
//   audit.showClass("IFCWALL");               // fill the table
//   // when Fragments is ready:
//   audit.setFragmentsModel(model);
//   await audit.buildViewerBridge();          // then 3D highlight works
// ============================================================

import { parseIfc, parseArgs } from "./qcp-ifctext.js";
import { IdsSession, idsDiagnostic } from "./qcp-ids-session.js";
import { CompanionSession } from "./qcp-companion-session.js";
import { companionDiagnostic } from "./qcp-companion-result.js";
import { parseRulesFile, rulesFormatLabel } from "./qcp-rules.js";
import { QcpAuditTable } from "./qcp-audittable.js";
import { runInspection, renderDashboard, fillQualityReport, mergeReports } from "./qcp-dashboard.js";
import { runIntegrity, renderIntegrity } from "./qcp-integrity.js";
import { QcpAuditViewer } from "./qcp-auditviewer.js";
import { buildEvidence, matchingKeys, mergeEvidence, evidenceKey, companionBindingState } from "./qcp-evidence.js";

// Mirror of coo-project PROJECT_INFO_LABELS (no cross-module import; the
// window bridge is the only contract). Keep in sync.
const PROJECT_INFO_ORDER = [
  ["number", "Project Number:"],
  ["title", "Project Title:"],
  ["client", "Client:"],
  ["address", "Address:"],
  ["type", "Project Type:"],
  ["guid", "Project GUID:"],
];
const PROJECT_INFO_ROW_COUNT = PROJECT_INFO_ORDER.length;

// i18n: window.t (common.js) with the English text as fallback
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

export class QcpAudit {
  constructor(opts = {}) {
    this.opts = opts;
    this.tableMount = opts.tableMount || null;
    this.dashboardMount = opts.dashboardMount || null;

    this.onStatus = opts.onStatus || (() => { });
    this.onClassesLoaded = opts.onClassesLoaded || (() => { });
    this.onDirtyChange = opts.onDirtyChange || (() => { });
    this.onHistoryChange = opts.onHistoryChange || (() => { });
    this.onReport = opts.onReport || (() => { });
    // language switch: repaint the quality board of the last inspection
    if (typeof document !== "undefined") {
      document.addEventListener("languageLoaded", () => {
        try { this.redrawReport(); } catch (err) { console.warn("[qcp] i18n redraw failed", err); }
      });
    }

    this.idsSession = new IdsSession();
    this.companionSession = new CompanionSession();
    this.companionEvaluation = null;
    this.rulesLoadRevision = 0;
    this.idsRevision = 0;
    this.idsEvaluation = null;
    this.ifcSource = "";
    this.model = null; // parsed text model (qcp-ifctext)
    this.ruleSet = null; // normalized RuleSet (qcp-rules)
    this.lastReport = null; // dashboard report
    this.evidence = null; // qcp-evidence index of lastReport, shared by every surface
    this._companionPending = false; // a companion run is in progress
    // ---- federated checking (P3b) ----
    // _fed: { report, evidence, parts } merged from one run per scoped model;
    // null until the run finished. _fedPainters: model id -> QcpAuditViewer
    // colouring that model's failures. fedRevision drops stale runs.
    this._fed = null;
    this._fedPainters = new Map();
    this._fedSessions = [];
    this.fedRevision = 0;
    this.currentClass = null;
    this.fileName = ""; // IFC file name (for the dashboard board)
    this.fileSize = ""; // human-readable IFC file size (for the INFO sheet)
    this.rulesFileName = ""; // rules file name (for the dashboard board)

    this.rulesActive = opts.rulesActive !== false;
    this.qcheckActive = opts.qcheckActive !== false;

    // ---- multi-model federation (explorer) ----
    // fedScope: null = single-model mode (this.model, editable);
    // [{id,label,file}] with 2+ entries = federated READ-ONLY view.
    // Scoped models are parsed SEQUENTIALLY, one text model in memory at a
    // time; only plain snapshots are kept:
    //   _fedMeta:     modelId -> { classes:[{name,count}], classToPsets:{cls:Set} }
    //   _fedRowCache: "modelId::CLASS::psetSig" -> { rows, propKeys }
    this.fedScope = null;
    this._fedMeta = new Map();
    this._fedRowCache = new Map();

    // --- table ---
    if (!this.tableMount) throw new Error("QcpAudit needs opts.tableMount");
    this.table = new QcpAuditTable(this.tableMount, {
      Tabulator: opts.Tabulator,
      onDirty: () => this._emitDirty(),
      onHistoryChange: (h) => this.onHistoryChange(h),
      onSelectionChange: (sel) => this._onTableSelection(sel),
      onRowActivate: (guid, modelLabel) => this.selectInViewer(guid, modelLabel),
      onMultiSelect: (guids) => this.viewer && this.viewer.selectByGuids(guids),
    });

    // --- viewer (optional) ---
    this.viewer = null;
    this.viewerBridgeReady = false;
    if (opts.viewer && opts.viewer.components) {
      try {
        this.viewer = new QcpAuditViewer({
          components: opts.viewer.components,
          world: opts.viewer.world,
          model: opts.viewer.model || null,
          THREE: opts.viewer.THREE,
          OBC: opts.viewer.OBC,
          OBF: opts.viewer.OBF,
        });
      } catch (err) {
        this.onStatus(tt("qcpSt3dDisabled", "3D viewer disabled: {msg}", { msg: err.message }), "warn");
        this.viewer = null;
      }
    }
  }

  // ---------------- loaders ----------------
  async loadIfcText(text, fileName = "") {
    this.onStatus("Parsing IFC…", "info");
    if (fileName) this.fileName = fileName;
    try {
      const bytes = typeof Blob !== "undefined" ? new Blob([text]).size : (text ? text.length : 0);
      this.fileSize = this._formatBytes(bytes);
    } catch (e) { this.fileSize = ""; }
    this.ifcSource = text;
    this.model = parseIfc(text);
    this._guidClass = null;
    this.table.setModel(this.model);
    // A new text model invalidates the old 3D binding; the page binds the
    // matching fragments model next (qcp-boot bindAuditViewer).
    if (this.viewer) { this.viewer.setModel(this.opts.viewer?.model || null); this.viewerBridgeReady = false; }

    const classes = this.getClasses();
    this.onClassesLoaded(classes);
    this.onStatus(`Parsed ${this.model.entities.size} entities, ${classes.length} classes.`, "success");
    await this.refreshIds();
    return classes;
  }

  async loadIfcFile(file) {
    this.fileName = file.name || "";
    return this.loadIfcText(await file.text(), this.fileName);
  }

  async loadRulesFile(file) {
    const loadRevision = ++this.rulesLoadRevision;
    this.onStatus(tt("qcpStLoadingRules", "Loading rules…"), "info");
    this.rulesFileName = file.name || "";
    try {
      let candidate = await parseRulesFile(file, { xlsx: this.opts.xlsx });
      if (loadRevision !== this.rulesLoadRevision) return null;
      // each part of a pair remembers its file, so one part can be removed
      if (candidate.idsBytes) { candidate.idsFileName = file.name || ""; candidate.idsFormat = candidate.companion ? "IDS" : candidate.format; }
      if (candidate.companion) candidate.companionFileName = file.name || "";
      // Independent files may arrive in either order; legacy inputs replace
      // the pair. Binding verification remains a worker responsibility.
      if (candidate.companion && !candidate.idsBytes && this.ruleSet?.idsBytes)
        candidate = {...this.ruleSet, companion:candidate.companion, companionFileName:candidate.companionFileName};
      else if (candidate.idsBytes && !candidate.companion && this.ruleSet?.companion)
        candidate = {...candidate, companion:this.ruleSet.companion, companionFileName:this.ruleSet.companionFileName};
      // a pair is labelled as a pair (IDS + QCheck version and revision)
      if (candidate.companion) candidate = {...candidate, format: rulesFormatLabel(candidate)};
      this.ruleSet = candidate;
    } catch (err) {
      this.onStatus(tt("qcpStRulesFailed", "Rules load failed: {msg}", { msg: err.message }), "error");
      throw err;
    }
    this.table.setRules(this.ruleSet, {
      rulesActive: this.rulesActive,
      qcheckActive: this.qcheckActive,
    });
    this.syncProjectInfo(this.ruleSet.projectInfo);
    this.onStatus(
      tt("qcpStRulesLoaded", "Rules loaded ({format}): {classes} specifications, {rules} rules, {qc} QCheck.", { format: this.ruleSet.format, classes: this.ruleSet.uniqueSpecsCount, rules: this.ruleSet.ruleCount, qc: this.ruleSet.qcheckRules.length }),
      "success",
    );
    await this.refreshIds();
    if (this.model) this.runInspection();
    if (this.federated) void this.refreshFederated();
    return this.ruleSet;
  }

  // Remove one part of a loaded IDS + QCheck pair ("ids" or "companion"),
  // or everything ("all"). A legacy rules file is a single part.
  clearRules(part = "all") {
    const rs = this.ruleSet;
    if (!rs) return null;
    let next = null;
    if (part === "ids" && rs.companion) {
      next = { companion: rs.companion, companionFileName: rs.companionFileName, specifications: [], validationRules: {}, qcheckRules: [],
        projectInfo: rs.projectInfo, projectTitle: rs.projectTitle, ruleCount: 0, uniqueSpecsCount: 0, uniqueReqsCount: 0 };
    } else if (part === "companion" && rs.idsBytes) {
      next = { ...rs, format: rs.idsFormat || "IDS XML" };
      delete next.companion;
      delete next.companionFileName;
    }
    if (next?.companion) next.format = rulesFormatLabel(next);
    this.rulesLoadRevision++; // a slower file load must not resurrect the old set
    this.ruleSet = next;
    this.rulesFileName = next ? next.idsFileName || next.companionFileName || "" : "";
    this.table.setRules(next, { rulesActive: this.rulesActive, qcheckActive: this.qcheckActive });
    void this.refreshIds();
    if (this.model) this.runInspection();
    if (this.federated) void this.refreshFederated();
    return next;
  }

  // Display state of the companion's binding to its IDS file (or null).
  bindingState() {
    return companionBindingState(this.ruleSet, this.companionEvaluation, this._companionPending);
  }

  // Identity of the audited model in evidence: registry id when bound, file name otherwise.
  modelKey() {
    return (this.viewer && this.viewer.registryId && this.viewer.registryId()) || this.fileName || "selected-model";
  }

  // Select or isolate the failing objects of one rule in the 3D viewer.
  async showRuleIn3D(ruleKey, mode = "select") {
    if (!this.viewer) return false;
    const groups = this.groupTargets((f) => f.ruleKey === ruleKey);
    return mode === "isolate" ? this.viewer.isolateGroups(groups) : this.viewer.selectGroup(this._preferredGroup(groups));
  }

  // Failing objects grouped per model: [{ modelId, targets }], for 3D.
  groupTargets(match = () => true) {
    const groups = new Map();
    const seen = new Set();
    for (const f of this.evidence?.findings || []) {
      const key = evidenceKey(f.modelId, f.expressId);
      if (!match(f) || seen.has(key)) continue;
      seen.add(key);
      if (!groups.has(f.modelId)) groups.set(f.modelId, []);
      groups.get(f.modelId).push({ expressId: f.expressId, guid: f.guid, className: f.className });
    }
    return [...groups].map(([modelId, targets]) => ({ modelId, targets }));
  }

  // Groups of the objects passing a findings filter (see matchingKeys).
  filterGroups(filter = {}) {
    const keys = matchingKeys(this.evidence, filter);
    return this.groupTargets((f) => keys.has(evidenceKey(f.modelId, f.expressId)));
  }

  // Host selection covers one model: the active one if it has targets, else
  // the model with the most.
  _preferredGroup(groups) {
    const active = typeof window !== "undefined" ? window.__cooModels?.list?.().find((m) => m.active)?.id : null;
    return groups.find((g) => g.modelId === active) || groups.slice().sort((a, b) => b.targets.length - a.targets.length)[0] || null;
  }

  // Push rules-file project metadata into the coo project (window bridge).
  // Fill empty fields only; never overwrite user-entered values.
  // Returns the applied patch or null.
  syncProjectInfo(info) {
    const cp = typeof window !== "undefined" ? window.__cooProject : null;
    if (!info || !cp || typeof cp.setInfo !== "function") return null;
    let current = {};
    try { current = (typeof cp.getInfo === "function" && cp.getInfo()) || {}; } catch { current = {}; }
    const patch = {};
    ["guid", "number", "title", "client", "address", "type"].forEach((k) => {
      const v = String(info[k] || "").trim();
      if (v && !String(current[k] || "").trim()) patch[k] = v;
    });
    if (!Object.keys(patch).length) return null;
    try {
      if (!cp.setInfo(patch)) return null;
    } catch (err) {
      console.warn("[qcp] project info sync failed", err);
      return null;
    }
    return patch;
  }

  // Shared "--- PROJECT ---" INFO block rows. Same labels and order as
  // coo-project.exportProjectWorkbook. Source: coo project (bridge) with
  // rules-file projectInfo as fallback per field. "-" when empty.
  projectInfoRows() {
    let coo = {};
    try {
      const cp = typeof window !== "undefined" ? window.__cooProject : null;
      coo = (cp && typeof cp.getInfo === "function" && cp.getInfo()) || {};
    } catch { coo = {}; }
    const rules = (this.ruleSet && this.ruleSet.projectInfo) || {};
    const d = (k) => {
      const v = String(coo[k] || "").trim() || String(rules[k] || "").trim();
      return v || "-";
    };
    return PROJECT_INFO_ORDER.map(([k, label]) => [label, d(k)]);
  }

  setRuleSet(ruleSet) {
    this.ruleSet = ruleSet;
    this.table.setRules(ruleSet, { rulesActive: this.rulesActive, qcheckActive: this.qcheckActive });
    void this.refreshIds();
    if (this.model) this.runInspection();
  }

  // ---------------- class / table ----------------
  get federated() {
    return Array.isArray(this.fedScope) && this.fedScope.length > 1;
  }

  getClasses() {
    if (this.federated) {
      const acc = new Map(); // name -> count union across scoped models
      for (const e of this.fedScope) {
        const meta = this._fedMeta.get(e.id);
        if (!meta) continue;
        for (const c of meta.classes) acc.set(c.name, (acc.get(c.name) || 0) + c.count);
      }
      return [...acc.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    if (!this.model) return [];
    const ci = this.model.classInstances || {};
    return Object.keys(ci)
      .map((cls) => ({ name: cls, count: ci[cls].size }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getPsetsForClass(cls) {
    if (this.federated) {
      const acc = new Set();
      for (const e of this.fedScope) {
        const set = this._fedMeta.get(e.id)?.classToPsets?.[cls];
        if (set) for (const p of set) acc.add(p);
      }
      return Array.from(acc).sort((a, b) =>
        a === "Attributes" ? -1 : b === "Attributes" ? 1 : a.localeCompare(b),
      );
    }
    if (!this.model) return [];
    const set = (this.model.classToPsets || {})[cls];
    // "Attributes" (virtual direct-attribute pset) always first.
    return set
      ? Array.from(set).sort((a, b) =>
        a === "Attributes" ? -1 : b === "Attributes" ? 1 : a.localeCompare(b),
      )
      : [];
  }

  showClass(className, targetPsets = ["ALL"]) {
    if (!className) return;
    const psets = Array.isArray(targetPsets) ? targetPsets : [targetPsets];
    if (this.federated) {
      this.currentClass = className;
      // async: parses scoped models sequentially, then fills the table
      return this._showClassFederated(className, psets).catch((err) => {
        console.warn("[qcp] federated class load failed", err);
        this.onStatus(tt("qcpStFedFailed", "Federated load failed: {msg}", { msg: err?.message || err }), "error");
      });
    }
    if (!this.model) return;
    this.currentClass = className;
    this.table.load(className, psets);
    this.onStatus(`Showing ${className}.`, "info");
  }

  // ---------------- multi-model federation ----------------
  // entries: [{ id, label, file }] from the coordination registry; null or
  // a single entry returns the explorer to normal single-model mode.
  setFederationScope(entries) {
    const next = Array.isArray(entries) && entries.length > 1 ? entries : null;
    const was = this.federated;
    this.fedScope = next;
    this._fedRowCache.clear(); // labels/scope changed: snapshots re-keyed
    // any scope change invalidates the merged run (refreshFederated rebuilds it)
    this.fedRevision++;
    this._fedSessions.forEach((x) => x.dispose());
    this._fedSessions = [];
    this._fed = null;
    this._clearFedPainters();
    if (!next) this.table._federated = false;
    if (was && !next && this.model) this.runInspection(); // back to the single-model view and paint
    return this.federated;
  }

  // Federated checking: run IDS and QCheck on every scoped model, one after
  // another, each on its own IFC text (uniqueness stays within one model).
  // Merge the per-model evidence and reports; every finding keeps its model
  // id. A model without a readable file is reported, never silently skipped.
  async refreshFederated() {
    const revision = ++this.fedRevision;
    this._fedSessions.forEach((x) => x.dispose());
    this._fedSessions = [];
    this._fed = null;
    this._clearFedPainters();
    const ruleSet = this.ruleSet;
    if (!this.federated || !ruleSet) return null;
    const stale = () => revision !== this.fedRevision || ruleSet !== this.ruleSet || !this.federated;
    const parts = [];
    const scope = this.fedScope.slice();
    for (let i = 0; i < scope.length; i++) {
      const e = scope[i];
      this.onStatus(tt("qcpStFedChecking", "Checking {label} ({i}/{n})…", { label: e.label, i: i + 1, n: scope.length }), "info");
      if (!e.file) { parts.push({ modelId: e.id, label: e.label, missing: true }); continue; }
      const text = await e.file.text();
      if (stale()) return null;
      const model = parseIfc(text);
      const ids = ruleSet.specifications?.length ? new IdsSession() : null;
      const companion = ruleSet.companion ? new CompanionSession() : null;
      this._fedSessions = [ids, companion].filter(Boolean);
      const [idsEvaluation, companionEvaluation] = await Promise.all([
        ids ? ids.evaluate(ruleSet, text, model.meta?.schema || "IFC4") : null,
        companion ? companion.evaluate(ruleSet.companion, text, ruleSet.idsBytes, e.id) : null,
      ]);
      if (stale()) return null;
      const report = runInspection(model, ruleSet, { rulesActive: true, qcheckActive: true, idsEvaluation, companionEvaluation });
      const evidence = buildEvidence(report, { ruleSet, modelId: e.id, classOf: (id) => model.entities.get(Number(id))?.type || "" });
      parts.push({ modelId: e.id, label: e.label, report, evidence });
    }
    this._fedSessions = [];
    this._fed = { report: mergeReports(parts), evidence: mergeEvidence(parts), parts };
    if (this.model) this.runInspection();
    else this._publish(this._fed.report, this._fed.evidence, null);
    await this._paintFederated();
    const missing = parts.filter((x) => x.missing).map((x) => x.label);
    if (missing.length) this.onStatus(tt("qcpFedMissingFile", "Not checked, original file unavailable: {list}", { list: missing.join(", ") }), "warn");
    return this._fed;
  }

  // Colour each scoped model with its own failures (one bridge per model).
  async _paintFederated() {
    this._clearFedPainters();
    if (!this._fed || !this.viewer || typeof window === "undefined") return;
    this.viewer.clear(); // the single-model paint gives way to the per-model paint
    for (const part of this._fed.parts) {
      const model = part.report && window.__cooModels?.raw?.(part.modelId)?.model;
      if (!model) continue;
      const painter = new QcpAuditViewer({ components: this.viewer.components, world: this.viewer.world, THREE: this.viewer.THREE, OBC: this.viewer.OBC, OBF: this.viewer.OBF, overlay: this.viewer.overlay });
      painter.setModel(model);
      painter.catColors = { ...this.viewer.catColors };
      painter._highlightOn = this.viewer._highlightOn;
      this._fedPainters.set(part.modelId, painter);
      await painter.buildBridge();
      const byToggle = (cat) => ({
        ids: this.rulesActive ? cat.ids || [] : [],
        qcError: this.qcheckActive ? cat.qcError || [] : [],
        qcWarning: this.qcheckActive ? cat.qcWarning || [] : [],
        qcInfo: this.qcheckActive ? cat.qcInfo || [] : [],
      });
      await painter.showFailing(part.report.failingGuids || {}, byToggle(part.report.failingByCategory || {}), byToggle(part.report.failingTargets || {}));
    }
  }

  _clearFedPainters() {
    for (const painter of this._fedPainters.values()) { try { painter.dispose(); } catch (e) { /* model gone */ } }
    this._fedPainters.clear();
  }

  // Sequential scan pass: parse each scoped model ONCE to collect its
  // class list + class->pset map (kept per model until unload). The parsed
  // text model is dropped right away; the ACTIVE model (this.model) is
  // reused without a re-parse when its file name matches.
  async ensureFederationScan(onProgress) {
    if (!this.federated) return false;
    const { parseIfc } = await import("./qcp-ifctext.js");
    for (let i = 0; i < this.fedScope.length; i++) {
      const e = this.fedScope[i];
      if (this._fedMeta.has(e.id)) continue;
      if (onProgress) onProgress(`Scanning ${e.label} (${i + 1}/${this.fedScope.length})…`);
      let model = null;
      let borrowed = false;
      if (this.model && this.fileName === (e.file?.name || e.label)) {
        model = this.model; // active model already parsed: reuse
        borrowed = true;
      } else {
        if (!e.file) continue; // no bytes for this model right now
        model = parseIfc(await e.file.text());
      }
      const ci = model.classInstances || {};
      const classes = Object.keys(ci)
        .map((cls) => ({ name: cls, count: ci[cls].size }))
        .sort((a, b) => a.name.localeCompare(b.name));
      // classToPsets values may be Sets; clone into plain Sets
      const ctp = {};
      for (const [cls, set] of Object.entries(model.classToPsets || {}))
        ctp[cls] = new Set(set);
      this._fedMeta.set(e.id, { classes, classToPsets: ctp });
      if (!borrowed) model = null; // release before the next parse
    }
    if (onProgress) onProgress(tt("qcpStScanComplete", "Scan complete."));
    return true;
  }

  async _showClassFederated(className, psets) {
    const { parseIfc } = await import("./qcp-ifctext.js");
    const psetSig = psets.slice().sort().join("|");
    const parts = [];
    for (let i = 0; i < this.fedScope.length; i++) {
      const e = this.fedScope[i];
      const key = e.id + "::" + className + "::" + psetSig;
      let snap = this._fedRowCache.get(key);
      if (!snap) {
        this.onStatus(
          `Reading ${className} from ${e.label} (${i + 1}/${this.fedScope.length})…`,
          "info",
        );
        let model = null;
        let borrowed = false;
        if (this.model && this.fileName === (e.file?.name || e.label)) {
          model = this.model;
          borrowed = true;
        } else {
          if (!e.file) continue; // model has no readable file right now
          model = parseIfc(await e.file.text());
        }
        snap = this.table.gatherClassRows(model, className, psets);
        this._fedRowCache.set(key, snap);
        if (!borrowed) model = null; // one parsed model in memory at a time
      }
      parts.push({ id: e.id, label: e.label, rows: snap.rows, propKeys: snap.propKeys });
    }
    this.table.loadFederated(className, parts);
    const total = parts.reduce((n, p) => n + p.rows.length, 0);
    this.onStatus(
      tt("qcpStShowingFed", "Showing {cls}: {n} elements from {m} models (read-only).", { cls: className, n: total, m: parts.length }),
      "info",
    );
  }

  // ---------------- rule toggles ----------------
  setRulesActive(bool) {
    this.rulesActive = !!bool;
    this.table.setRules(this.ruleSet, { rulesActive: this.rulesActive, qcheckActive: this.qcheckActive });
    if (this.model) this.runInspection();
    if (this._fed) void this._paintFederated();
  }

  setQcheckActive(bool) {
    this.qcheckActive = !!bool;
    this.table.setRules(this.ruleSet, { rulesActive: this.rulesActive, qcheckActive: this.qcheckActive });
    if (this.model) this.runInspection();
    if (this._fed) void this._paintFederated();
  }

  setEditable(bool) {
    // The single edit-mode notice is shown by the toolbar handler in the page
    // (qcpAcknowledge "Edit mode enabled…"). This class used to also pop its own
    // "Heads up" modal here, which produced two dialogs — removed.
    this.table.setEditable(bool);
  }

  // repaint the last inspection (quality board + integrity) in the current
  // language; the report data itself is language-free
  redrawReport() {
    if (typeof document === "undefined") return;
    const shown = this.federated && this._fed ? this._fed.report : this.lastReport;
    if (shown && document.getElementById("qr-ids-bar")) {
      fillQualityReport(shown, {
        meta: this.model?.meta, ruleSet: this.ruleSet, fileName: this.fileName, rulesFileName: this.rulesFileName,
        evidence: this.evidence, binding: this.bindingState(),
      });
    } else if (this.lastReport && this.dashboardMount) {
      renderDashboard(this.lastReport, this.dashboardMount, { onJumpToClass: (cls) => this.showClass(cls) });
    }
    const intEl = document.getElementById("qc-integrity");
    if (intEl && this._lastIntegrity) renderIntegrity(this._lastIntegrity, intEl);
  }

  // Runs ONLY the rules-free model-integrity pass and paints it into the
  // Spatial Integrity card. The toolbar "Run analysis" button calls this; it
  // used to be missing (the button threw and the catch swallowed it), so the
  // card never populated. Mirrors the integrity block inside runInspection().
  runIntegrityOnly() {
    if (!this.model || typeof document === "undefined") return;
    const intEl = document.getElementById("qc-integrity");
    if (intEl) renderIntegrity((this._lastIntegrity = runIntegrity(this.model)), intEl);
  }


  // Evaluate the exact current IFC snapshot in a disposable worker. Sequence
  // ownership prevents a replaced file or an old edit from publishing results.
  async refreshIds() {
    const revision = ++this.idsRevision, model = this.model, ruleSet = this.ruleSet;
    this.idsSession.dispose();
    this.idsEvaluation = null;
    this.companionSession.dispose();
    this.companionEvaluation = null;
    this.table.setCompanionEvaluation(null);
    if (!model || (!ruleSet?.specifications?.length && !ruleSet?.companion)) { this.table.setIdsEvaluation(null); return; }
    this.idsEvaluation = ruleSet.specifications?.length ? idsDiagnostic(ruleSet, "error", tt("qcpIdsPending", "IDS evaluation in progress.")) : null;
    if (ruleSet.companion) this.companionEvaluation = companionDiagnostic(ruleSet.companion,"error",tt("qcpCompanionPending","Companion evaluation in progress."));
    this._companionPending = !!ruleSet.companion;
    this.table.setIdsEvaluation(this.idsEvaluation);
    this.table.setCompanionEvaluation(this.companionEvaluation);
    if (this.model) this.runInspection();
    const text = this.table.isDirty() ? this.table.getModifiedIfc() : this.ifcSource;
    const [result, companion] = await Promise.all([
      ruleSet.specifications?.length ? this.idsSession.evaluate(ruleSet, text, model.meta?.schema || "IFC4") : null,
      ruleSet.companion ? this.companionSession.evaluate(ruleSet.companion,text,ruleSet.idsBytes,this.modelKey()) : null
    ]);
    if (revision !== this.idsRevision || model !== this.model || ruleSet !== this.ruleSet) return;
    this._companionPending = false;
    this.idsEvaluation = result;
    this.table.setIdsEvaluation(result);
    this.companionEvaluation = companion;
    this.table.setCompanionEvaluation(companion);
    this.runInspection();
  }

  // ---------------- inspection + 3D paint ----------------
  runInspection() {
    if (!this.model) return null;
    this.onStatus(tt("qcpStRunning", "Running inspection…"), "info");
    // The dashboard ALWAYS shows the complete analysis (both IDS and QCheck),
    // regardless of the table toggles — those only filter the coloring.
    // Use the same edited IFC as the IDS worker; the original model remains
    // the undo baseline and must not leak stale QCheck values into reports.
    const inspectionModel = this.table?.isDirty() ? parseIfc(this.table.getModifiedIfc()) : this.model;
    const report = runInspection(inspectionModel, this.ruleSet, {
      rulesActive: true,
      qcheckActive: true,
      idsEvaluation: this.idsEvaluation,
      companionEvaluation: this.companionEvaluation,
    });
    this.lastReport = report;
    // one evidence index for report, table, properties, 3D and exports
    const evidence = buildEvidence(report, {
      ruleSet: this.ruleSet, modelId: this.modelKey(),
      classOf: (id) => inspectionModel.entities.get(Number(id))?.type || "",
    });
    // federated scope: every surface shows the merged per-model run once it
    // exists; until then the active model's own results (keyed by model)
    if (this.federated && this._fed) this._publish(this._fed.report, this._fed.evidence, null);
    else this._publish(report, evidence, this.federated ? null : report);
    return report;
  }

  // Show one report and its evidence index on every surface. paintReport is
  // the single-model report to colour in 3D (null: federated painters own 3D).
  _publish(report, evidence, paintReport) {
    this.evidence = evidence;
    this.table.setEvidence(evidence);
    // Prefer the PoC static board (#quality-report-section) when present.
    if (typeof document !== "undefined" && document.getElementById("qr-ids-bar")) {
      fillQualityReport(report, {
        meta: this.model?.meta || {},
        ruleSet: this.ruleSet,
        fileName: report.federated ? tt("qcpFedModels", "{n} models", { n: report.models.length }) : this.fileName,
        rulesFileName: this.rulesFileName,
        evidence: this.evidence,
        binding: this.bindingState(),
      });
    } else if (this.dashboardMount) {
      renderDashboard(report, this.dashboardMount, {
        onJumpToClass: (cls) => this.showClass(cls),
      });
    }
    this.onReport(report);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("qcp-evidence-changed", { detail: { evidence: this.evidence } }));

    // Rules-free model-integrity checks (project/building/storey names,
    // storey relation, names, type/material names, predefined types, proxies).
    try {
      if (typeof document !== "undefined" && this.model) {
        const intEl = document.getElementById("qc-integrity");
        if (intEl) renderIntegrity((this._lastIntegrity = runIntegrity(this.model)), intEl);
      }
    } catch (err) {
      console.warn("[qcp] integrity pass failed", err);
    }

    // 3D coloring respects the table toggles (dashboard stays full).
    if (paintReport) this._paint3DFromReport(paintReport);

    const total =
      report.ids.mismatches + report.ids.missingValues + report.qcheck.errors + report.qcheck.warnings + report.qcheck.infos;
    this.onStatus(
      tt("qcpStDoneCoverage", "Inspection done. IDS {ids}, QCheck {qc}, {n} issues. {coverage}", {
        ids: report.ids.score === null ? "N/A" : `${report.ids.score}%`,
        qc: report.qcheck.score === null ? "N/A" : `${report.qcheck.score}%`, n: total,
        coverage: (report.ids.active && !report.ids.coverage_complete) || (report.qcheck.active && !report.qcheck.coverage_complete)
          ? tt("qcpCoveragePartial", "Incomplete coverage; this is not a compliance result.") : ""
      }),
      total || (report.ids.active && !report.ids.coverage_complete) || (report.qcheck.active && !report.qcheck.coverage_complete) ? "warn" : "success",
    );
  }

  // Paint the 3D model from the report, dropping categories whose toggle is off.
  // Per-object targets are preferred; GlobalId buckets remain the fallback.
  _paint3DFromReport(report) {
    if (!this.viewer || !this.viewerBridgeReady) return;
    const byToggle = (cat) => ({
      ids: this.rulesActive ? cat.ids || [] : [],
      qcError: this.qcheckActive ? cat.qcError || [] : [],
      qcWarning: this.qcheckActive ? cat.qcWarning || [] : [],
      qcInfo: this.qcheckActive ? cat.qcInfo || [] : [],
    });
    const filtered = byToggle((report && report.failingByCategory) || {});
    const targets = report && report.failingTargets ? byToggle(report.failingTargets) : null;
    this.viewer.showFailing(report.failingGuids || {}, filtered, targets).catch((e) =>
      this.onStatus(tt("qcpStHighlightFailed", "3D highlight failed: {msg}", { msg: e.message }), "warn"),
    );
  }

  // Re-apply the currently loaded rules to the table and re-run the full
  // inspection (used by the "Run Inspection" button).
  rerunInspection() {
    if (!this.model) return null;
    if (this.ruleSet) {
      this.table.setRules(this.ruleSet, { rulesActive: this.rulesActive, qcheckActive: this.qcheckActive });
    }
    void this.refreshIds();
    if (this.federated) void this.refreshFederated();
    return this.runInspection();
  }

  // ---------------- viewer control ----------------
  // Attach (or replace) the 3D viewer after the engine is ready. Lets the
  // shell construct QcpAudit early (table + dashboard) and turn on 3D once
  // Fragments has loaded. Pass { components, world, THREE, OBC, OBF, model }
  // and, when the host has one, auditOverlay (see-through result fill, P12).
  // The engine reports ready after EVERY model load: the same engine keeps
  // the existing bridge, so its model binding and paint survive.
  attachViewer({ components, world, THREE, OBC, OBF, model = null, selectById = null, auditOverlay = null } = {}) {
    if (!components) {
      this.onStatus("attachViewer: no components provided", "warn");
      return false;
    }
    if (this.viewer && this.viewer.components === components && this.viewer.world === world) {
      if (selectById) this.viewer.setSelectById(selectById);
      if (auditOverlay) this.viewer.setOverlay(auditOverlay);
      if (model) { this.viewer.setModel(model); this.viewerBridgeReady = false; }
      return true;
    }
    try {
      this.viewer = new QcpAuditViewer({ components, world, model, THREE, OBC, OBF, selectById, overlay: auditOverlay });
      this.viewerBridgeReady = false;
      if (model) this.viewer.setModel(model);
      return true;
    } catch (err) {
      this.onStatus(tt("qcpSt3dDisabled", "3D viewer disabled: {msg}", { msg: err.message }), "warn");
      this.viewer = null;
      return false;
    }
  }

  setFragmentsModel(model) {
    if (this.viewer) {
      this.viewer.setModel(model);
      this.viewerBridgeReady = false;
    }
  }

  async buildViewerBridge() {
    if (!this.viewer) return false;
    this.onStatus("Preparing 3D bridge…", "info");
    const ok = await this.viewer.buildBridge();
    this.viewerBridgeReady = ok;
    if (ok && this.lastReport) {
      this._paint3DFromReport(this.lastReport);
    }
    this.onStatus(ok ? "3D bridge ready." : "3D bridge unavailable.", ok ? "success" : "warn");
    return ok;
  }

  setSeverityColors(colors) {
    if (this.viewer) this.viewer.setSeverityColors(colors);
    for (const painter of this._fedPainters.values()) painter.setSeverityColors(colors);
  }

  setHighlight3D(on) {
    if (this.viewer && !this._fed) this.viewer.setHighlightEnabled(on);
    else if (this.viewer) this.viewer._highlightOn = !!on;
    for (const painter of this._fedPainters.values()) painter.setHighlightEnabled(on);
  }

  setOutliner(on) {
    if (this.viewer) this.viewer.setOutlinerEnabled(on);
  }

  // Paint style changed on the host (see-through vs solid, P12b): redraw the
  // current results with whichever path the overlay bridge now allows.
  // Federated: only the per-model painters show results.
  repaint3D() {
    if (this.viewer && !this._fed) void this.viewer.repaint();
    for (const painter of this._fedPainters.values()) void painter.repaint();
  }

  isViewerReady() {
    return !!(this.viewer && this.viewerBridgeReady);
  }

  // Select an element in the 3D viewer by GlobalId (explorer -> 3D sync).
  // In federated mode a row may belong to a non-active model: switch the
  // active radio first, rebind the fragments bridge, then select.
  async selectInViewer(guid, modelLabel = null) {
    if (!this.viewer) return;
    if (modelLabel && window.__cooModels?.list) {
      try {
        const list = window.__cooModels.list();
        const active = list.find((m) => m.active);
        const target = list.find((m) => m.fileName === modelLabel || m.id === modelLabel);
        if (target && (!active || active.id !== target.id)) {
          window.__cooModels.setActive(target.id);
          const raw = window.__cooModels.raw?.(target.id);
          if (raw?.model) {
            this.setFragmentsModel(raw.model);
            await this.buildViewerBridge();
          }
        }
      } catch (err) {
        console.warn("[qcp] federated model switch failed", err);
      }
    }
    return this.viewer.selectByGuid(guid);
  }

  // 3D viewer -> explorer sync: highlight the selected element's row(s) and
  // scroll to them (switching to their class if needed). Does NOT hide rows.
  // modelId: registry id of the selection's model. A selection in another
  // model than the one bound to the explorer is not mapped: its local ids
  // would point at unrelated rows.
  async onExternalSelect(localIds, modelId = null) {
    if (!this.viewer || !this.table) return;
    const boundId = modelId && this.viewer.registryId ? this.viewer.registryId() : null;
    if (boundId && modelId !== boundId) localIds = [];
    if (!Array.isArray(localIds) || localIds.length === 0) {
      // clearing the 3D selection clears highlight AND checkboxes
      if (typeof this.table.clearExternalSelection === "function") this.table.clearExternalSelection();
      return;
    }
    const guids = [];
    for (const lid of localIds) {
      const g = await this.viewer.guidForLocalId(lid);
      if (g) guids.push(g);
    }
    if (!guids.length) return;

    // switch the table to the class of the selection so the rows exist
    const gc = this._buildGuidClassMap();
    const cls = gc.get(guids[0]);
    if (cls && cls !== this.currentClass) {
      await this.showClass(cls);
    }
    if (typeof this.table.selectByGlobalIds === "function") this.table.selectByGlobalIds(guids);
  }

  // Map GlobalId -> IFC class from the parsed text model (built once).
  _buildGuidClassMap() {
    if (this._guidClass) return this._guidClass;
    const m = new Map();
    const ci = this.model && this.model.classInstances;
    const entities = this.model && this.model.entities;
    if (ci && entities) {
      for (const cls of Object.keys(ci)) {
        for (const id of ci[cls]) {
          const ent = entities.get(Number(id));
          if (!ent) continue;
          const a = parseArgs(ent.argsString);
          if (!a[0] || a[0] === "$") continue;
          const g = a[0].replace(/^'|'$/g, "");
          if (/^[0-9A-Za-z_$]{22}$/.test(g)) m.set(g, cls);
        }
      }
    }
    this._guidClass = m;
    return m;
  }

  // Console diagnostics: run window.qcpAudit.diagnose() to see why 3D
  // coloring may not be appearing (model capabilities, bridge, GUID overlap,
  // plus a forced magenta test-paint).
  async diagnose() {
    console.group("%c[qcp] diagnose", "color:#2563eb;font-weight:bold");
    console.log("  viewer attached:", !!this.viewer);
    console.log("  bridge ready:", this.viewerBridgeReady);
    console.log("  has report:", !!this.lastReport);
    if (this.viewer) await this.viewer.diagnose(this.lastReport?.failingGuids || null);
    else console.warn("  No viewer attached — was qcp-engine-ready dispatched from main.js?");
    console.groupEnd();
  }

  showSeverity(sev) {
    if (this.viewer) this.viewer.showOnlySeverity(sev, this.lastReport ? this.lastReport.failingGuids : null);
  }

  focusGuid(guid) {
    if (this.viewer && guid) this.viewer.focus(guid, { fit: true });
  }

  clearViewer() {
    if (this.viewer) this.viewer.clear();
  }

  _onTableSelection(sel) {
    if (!this.viewer || !this.viewerBridgeReady || !sel || !sel.active) return;
    // while editing, don't fit the 3D camera — it would steal focus and close the cell editor
    if (this.table && this.table.editable) return;
    const row = this.table.state.filteredData[sel.active.r];
    if (row && row._globalId && row._globalId !== "[No GUID]") this.focusGuid(row._globalId);
  }

  // ---------------- editing / history ----------------
  undo() {
    this.table.undo();
    this._emitDirty();
  }
  redo() {
    this.table.redo();
    this._emitDirty();
  }
  isDirty() {
    return this.table.isDirty();
  }
  _emitDirty() {
    this.onDirtyChange(this.table.isDirty());
    if (this.idsSession && this.model && (this.ruleSet?.specifications?.length || this.ruleSet?.companion)) {
      this.idsRevision++;
      this.idsEvaluation = idsDiagnostic(this.ruleSet, "error", tt("qcpIdsPending", "IDS evaluation in progress."));
      if (!this.idsDirtyScheduled) {
        this.idsDirtyScheduled = true;
        queueMicrotask(() => { this.idsDirtyScheduled = false; void this.refreshIds(); });
      }
    }
  }

  // ---------------- export ----------------
  getModifiedIfc() {
    return this.table.getModifiedIfc();
  }

  downloadModifiedIfc(filename = "audited.ifc") {
    const text = this.getModifiedIfc();
    if (text == null) {
      this.onStatus(tt("qcpStNothingExport", "Nothing to export."), "warn");
      return;
    }
    this._download(text, filename, "text/plain");
    this.onStatus(`Exported ${filename}.`, "success");
  }

  getExportRows() {
    return this.table.getExportRows();
  }

  downloadCsv(filename = "audit.csv") {
    const rows = this.getExportRows();
    if (!rows.length) {
      this.onStatus(tt("qcpStNoRows", "No rows to export."), "warn");
      return;
    }
    const headers = Object.keys(rows[0]);
    const esc = (v) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n");
    this._download(csv, filename, "text/csv");
    this.onStatus(`Exported ${filename}.`, "success");
  }

  // Human-readable byte size (e.g. "12.4 MB").
  _formatBytes(bytes) {
    if (!bytes || bytes < 0) return "0 B";
    const u = ["B", "KB", "MB", "GB"];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), u.length - 1);
    return `${(bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`;
  }

  // Paint a header range (matches the PoC look).
  _applyHeaderStyle(XLSX, ws, rangeObj, isMainHeader = false) {
    const style = {
      fill: { fgColor: { rgb: isMainHeader ? "FF1E3A8A" : "FF3B82F6" } },
      font: { color: { rgb: "FFFFFFFF" }, bold: true },
    };
    for (let R = rangeObj.s.r; R <= rangeObj.e.r; ++R) {
      for (let C = rangeObj.s.c; C <= rangeObj.e.c; ++C) {
        const addr = XLSX.utils.encode_cell({ r: R, c: C });
        if (!ws[addr]) ws[addr] = { t: "s", v: "" };
        ws[addr].s = style;
      }
    }
  }

  // Styled workbook export (INFO sheet + colored pset/property headers +
  // validation cell fills), ported from the IFC_Audit PoC. Falls back to CSV
  // when SheetJS is not present. bookType is taken from the file extension.
  downloadXlsx(filename = "audit.xlsx") {
    const XLSX = this.opts.xlsx || globalThis.XLSX;
    if (!XLSX) {
      this.onStatus("XLSX export needs SheetJS; falling back to CSV.", "warn");
      return this.downloadCsv(filename.replace(/\.[^.]+$/, ".csv"));
    }
    const tbl = this.table;
    const data = (tbl && tbl.state && tbl.state.filteredData) || [];
    if (!data.length) {
      this.onStatus(tt("qcpStNoRows", "No rows to export."), "warn");
      return;
    }

    const ext = (filename.match(/\.([^.]+)$/) || [, "xlsx"])[1].toLowerCase();
    const format = ext === "ods" ? "ods" : "xlsx";
    const meta = (this.model && this.model.meta) || {};
    const className = this.currentClass || "Audit";
    const columns = tbl.state.columns; // [_hash, _globalId, _elementName, pset:::prop, ...]

    const today = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const yyyymmdd = `${today.getFullYear()}${p2(today.getMonth() + 1)}${p2(today.getDate())}`;
    const formattedDate = `${today.getFullYear()}.${p2(today.getMonth() + 1)}.${p2(today.getDate())} - ${p2(today.getHours())}:${p2(today.getMinutes())}`;

    const wb = XLSX.utils.book_new();

    // --- INFO sheet (skip for CSV, which has no tabs) ---
    if (format !== "csv") {
      const infoData = [
        ["liteAECO Audit - Table Export", ""], ["www.liteAECO.com", ""], ["info@liteAECO.com (Switzerland)", ""], ["", ""],
        ["--- PROJECT ---", ""], ...this.projectInfoRows(), ["", ""],
        ["Property", "Value"], ["Model Name", this.fileName], ["Current Date", formattedDate], ["File Size", this.fileSize],
        ["IFC Schema", meta.schema], ["IFC Timestamp", meta.timestamp], ["IFC Application", meta.application],
        ["IFC Person", meta.person], ["Coordination Point", meta.coordinationPoint],
      ];
      const wsInfo = XLSX.utils.aoa_to_sheet(infoData);
      wsInfo["!cols"] = [{ wch: 35 }, { wch: 60 }];
      const hdrRow = 4 + 1 + PROJECT_INFO_ROW_COUNT + 1;
      this._applyHeaderStyle(XLSX, wsInfo, { s: { r: hdrRow, c: 0 }, e: { r: hdrRow, c: 1 } }, true);
      XLSX.utils.book_append_sheet(wb, wsInfo, "INFO");
    }

    // --- two-row header (pset / property), # column dropped ---
    const headerRow1 = ["IFC Class", "Global ID", "Element Name"];
    const headerRow2 = ["IFC Class", "Global ID", "Element Name"];
    for (let i = 3; i < columns.length; i++) {
      const parts = columns[i].split(":::");
      headerRow1.push(parts[0]);
      headerRow2.push(parts[1]);
    }

    const rows = [headerRow1, headerRow2];

    // Validation fills keyed "sheetRow:col" -> { fg, font }
    const cellFills = {};
    const FILL = {
      "qcp-cell-invalid": { fg: "FFFEE2E2", font: "FF991B1B" },  // IDS  red-50 / red-800
      "qcp-cell-qc-error": { fg: "FFE0E7FF", font: "FF312E81" }, // QCheck blue-100 / blue-900
      "qcp-cell-qc-warn": { fg: "FFFFFBEB", font: "FF78350F" },  // QCheck amber-50 / amber-900
      "qcp-cell-qc-info": { fg: "FFF0F9FF", font: "FF0C4A6E" },  // QCheck sky-50 / sky-900
    };

    data.forEach((item, rowIdx) => {
      const row = [className];
      for (let i = 1; i < columns.length; i++) {
        const raw = item[columns[i]];
        if (raw !== undefined && raw !== "") {
          const num = Number(raw);
          row.push((!isNaN(num) && String(raw).trim() !== "") ? num : raw);
        } else {
          row.push("");
        }
        if (i >= 3 && columns[i] && columns[i].includes(":::")) {
          let cls = "";
          try { cls = (tbl._computeCellValidation(item, columns[i]) || {}).cls || ""; } catch (e) { cls = ""; }
          if (cls && FILL[cls]) cellFills[`${rowIdx + 2}:${i}`] = FILL[cls];
        }
      }
      rows.push(row);
    });

    const ws = XLSX.utils.aoa_to_sheet(rows);

    // validation cell fills
    for (const key in cellFills) {
      const [r, c] = key.split(":").map(Number);
      const addr = XLSX.utils.encode_cell({ r, c });
      if (!ws[addr]) ws[addr] = { t: "s", v: "" };
      const fill = cellFills[key];
      ws[addr].s = Object.assign(ws[addr].s || {}, {
        fill: { fgColor: { rgb: fill.fg } },
        font: Object.assign((ws[addr].s || {}).font || {}, { color: { rgb: fill.font }, bold: true }),
      });
    }

    // header paint: first three frozen cols, then alternating pset colors
    const darkColors = ["FF1E3A8A", "FF0369A1"], lightColors = ["FF3B82F6", "FF0EA5E9"];
    this._applyHeaderStyle(XLSX, ws, { s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }, true);
    this._applyHeaderStyle(XLSX, ws, { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }, false);

    const uniquePsets = [...new Set(headerRow1.slice(3))];
    for (let i = 3; i < headerRow1.length; i++) {
      const colorIndex = uniquePsets.indexOf(headerRow1[i]) % darkColors.length;
      const cell1 = XLSX.utils.encode_cell({ r: 0, c: i });
      if (!ws[cell1]) ws[cell1] = { t: "s", v: headerRow1[i] };
      ws[cell1].s = { fill: { fgColor: { rgb: darkColors[colorIndex] } }, font: { color: { rgb: "FFFFFFFF" }, bold: true } };
      const cell2 = XLSX.utils.encode_cell({ r: 1, c: i });
      if (!ws[cell2]) ws[cell2] = { t: "s", v: headerRow2[i] };
      ws[cell2].s = { fill: { fgColor: { rgb: lightColors[colorIndex] } }, font: { color: { rgb: "FFFFFFFF" }, bold: true } };
    }

    const cols = [{ wch: 20 }, { wch: 25 }, { wch: 30 }];
    for (let i = 3; i < headerRow1.length; i++) cols.push({ wch: 20 });
    ws["!cols"] = cols;

    XLSX.utils.book_append_sheet(wb, ws, className.substring(0, 31));

    // --- Findings sheet: every finding of the exported rows, one per line ---
    const exported = new Set(data.map((r) => evidenceKey(r._modelId ?? this.evidence?.modelId, r._elementId)));
    const findings = (this.evidence?.findings || []).filter((f) => exported.has(evidenceKey(f.modelId, f.expressId)));
    if (findings.length) {
      const head = ["Model", "Source", "Rule", "Severity", "Status", "IFC Class", "Global ID", "Express ID", "Target", "Message", "Observed"];
      const body = findings.map((f) => [f.modelLabel || f.modelId || this.fileName, f.source === "ids" ? "IDS" : "QCheck", f.ruleLabel, f.severity, f.status, f.className,
        f.guid || "", f.expressId, f.target === "_globalId" ? "" : String(f.target).replace(":::", " / "), f.message, f.observed ?? ""]);
      const wsF = XLSX.utils.aoa_to_sheet([head, ...body]);
      wsF["!cols"] = [{ wch: 26 }, { wch: 8 }, { wch: 30 }, { wch: 9 }, { wch: 14 }, { wch: 22 }, { wch: 24 }, { wch: 10 }, { wch: 34 }, { wch: 60 }, { wch: 20 }];
      this._applyHeaderStyle(XLSX, wsF, { s: { r: 0, c: 0 }, e: { r: 0, c: head.length - 1 } }, true);
      XLSX.utils.book_append_sheet(wb, wsF, "Findings");
    }

    const outName = `${yyyymmdd}_${(this.fileName || "audit").replace(/\.[^/.]+$/, "")}_${className}_Table.${format}`;
    XLSX.writeFile(wb, outName, { bookType: format, compression: true });
    this.onStatus(`Exported ${outName}.`, "success");
  }

  _download(text, filename, mime) {
    if (typeof document === "undefined") return;
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------------- lifecycle ----------------
  destroy() {
    this.rulesLoadRevision++;
    this.companionSession.dispose();
    this.idsRevision++;
    this.idsSession.dispose();
    this.ifcSource = "";
    try {
      this.table.destroy();
    } catch (e) {
      /* ignore */
    }
    if (this.viewer) this.viewer.dispose();
    this.model = null;
    this.ruleSet = null;
    this.lastReport = null;
  }
}

export default QcpAudit;

import { pendingSpecifications } from "./qcp-specifications.js";
import { collectElementData } from "./qcp-dashboard.js";
import { buildRelIndex, buildGuidCounts, buildUniquenessMaps, evaluateQcRule } from "./qcp-relindex.js";
import { ruleDiagnostic, diagnostic } from "./qcp-check-policy.js";
import { appliesToClass, rulesForClass } from "./qcp-relations.js";
import { overlayProperty } from "./qcp-values.js";
// ============================================================
// qcp-audittable.js — Tabulator audit grid controller
// ============================================================
// The primary UI: a fast, editable, virtual-scrolled attribute
// table with live validation coloring. Encapsulated as a class so
// it carries its own state instead of leaning on a fixed HTML
// layout. The integration shell wires toolbar buttons to the
// public methods; this module owns everything else.
//
// Lives in js/webifc/ next to its siblings.
//
// DEPENDENCIES
//   ./qcp-ifctext.js  parseArgs, decode/encodeIfcString, getPropertiesFromPset
//   ./qcp-rules.js    validateValue
//   Tabulator         globalThis.Tabulator (CDN) or opts.Tabulator
//
// PUBLIC API
//   new QcpAuditTable(mountEl, opts)
//   .setModel(model)                  // parsed Model from qcp-ifctext
//   .setRules(ruleSet, {rulesActive, qcheckActive})
//   .setEditable(bool)
//   .load(className, targetPsets=['ALL'])   // gather + render
//   .setFilter(colKey, valueSet) / .clearFilters()
//   .setSort(colKey)                  // cycles asc/desc
//   .setSearch(str)
//   .setFilterIssuesOnly(bool)
//   .undo() / .redo()
//   .isDirty()                        // any pending edits/deletions
//   .getModifiedIfc()                 // -> string (replayed original + additions, P21 N4)
//   .lastAdditionReport               // -> { written, refused: [{ elementId, pset, name, reason }] } of the last call
//   .addColumn(pset, name)            // -> { key } | { problem } (P21 N1, qcp-addcols)
//   .removeAddedColumn(key) / .addedColumns()
//   .planImport(workbook, XLSX)       // -> { changes, newColumns, report } (P21 N3, qcp-import)
//   .applyImport(plan)                // -> values set, one undo step
//   .getAdditions()                   // -> [{ elementId, globalId, pset, name, value }]
//                                     //    values typed where the property is missing (P21 N2)
//   .getExportRows()                  // -> array of plain row objects
//   .destroy()
//
// OPTIONS (all optional)
//   Tabulator           Tabulator constructor
//   onDirty()           fired when edits make the model dirty
//   onHistoryChange({canUndo,canRedo})
//   onSelectionChange({rows, cols, active})
//   selectionColor      cell-select tint (CSS color), default '#dbeafe'
//   maxHistory          default 100
//
// REQUIRED CSS (define in the shell's stylesheet):
//   .qcp-cell-invalid .qcp-cell-qc-error .qcp-cell-qc-warn
//   .qcp-cell-qc-info .qcp-cell-locked
//   .pset-alt-a .pset-alt-b (+ matching .pset-hdr-alt-*)
// (Inline fallbacks are also applied, so the table is legible
//  even before the stylesheet is added.)
// ============================================================

import {
  parseArgs,
  decodeIfcString,
  encodeIfcString,
  getPropertiesFromPset,
  getDirectAttributes,
  DIRECT_ATTR_PSET,
} from "./qcp-ifctext.js";
import { validateValue } from "./qcp-rules.js";
import { findingsFor, evidenceKey } from "./qcp-evidence.js";
import { newColumnProblem, createAddedColumns, columnKey } from "./qcp-addcols.js";
import { readPropertySheet } from "./prp-sheet.js";
import { PRP_RULES } from "./prp-rules.js";
import { PRP_TYPES, indexModel, planChanges, writeChanges } from "./prp-write-core.js";
import { OPEN_RULES, explorerRules, planImport as planImportCore } from "./qcp-import.js";

// Funnel icon for the Excel-style per-column header filter.
const FUNNEL_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3.5h12L9.2 9v4.2L6.8 14.5V9z"/></svg>';

// ------------------------------------------------------------
// Edit-protection heuristics. Locked columns are read-only:
// system columns, base quantities, dimensional and standard
// psets, and properties with structural meaning.
// ------------------------------------------------------------
const SECURITY_BLACKLIST = {
  systemCols: ["_hash", "_globalId", "_model", "_elementName"],
  exactPsets: ["IfcRelDefinesByType", "BaseQuantities", "Attributes"],
  psetPatterns: [/^Qto_/i, /Common$/i, /Dimensions$/i, /Constraints$/i],
  exactProperties: [
    "Length",
    "Width",
    "Height",
    "Thickness",
    "GrossVolume",
    "NetVolume",
    "GrossArea",
    "NetArea",
    "CrossSectionArea",
    "IsExternal",
  ],
  propertyPatterns: [/storey/i, /level/i, /opening\s*id/i, /layer/i, /omniclass/i],
};

// P21 D74: values in standard Pset_*Common sets may be edited (FireRating,
// LoadBearing...); the protected property names inside them stay locked.
const OPEN_COMMON = /^Pset_.*Common$/i;

export function isColumnLocked(colKey) {
  if (!colKey) return false;
  if (SECURITY_BLACKLIST.systemCols.includes(colKey)) return true;
  if (colKey.includes(":::")) {
    const [pset, prop] = colKey.split(":::");
    if (SECURITY_BLACKLIST.exactPsets.some((p) => p.toLowerCase() === pset.toLowerCase()))
      return true;
    if (!OPEN_COMMON.test(pset) && SECURITY_BLACKLIST.psetPatterns.some((rx) => rx.test(pset))) return true;
    if (SECURITY_BLACKLIST.exactProperties.some((p) => p.toLowerCase() === prop.toLowerCase()))
      return true;
    if (SECURITY_BLACKLIST.propertyPatterns.some((rx) => rx.test(prop))) return true;
  }
  return false;
}

export function isPsetLocked(psetName) {
  if (!psetName) return false;
  if (SECURITY_BLACKLIST.exactPsets.some((p) => p.toLowerCase() === psetName.toLowerCase()))
    return true;
  if (!OPEN_COMMON.test(psetName) && SECURITY_BLACKLIST.psetPatterns.some((rx) => rx.test(psetName))) return true;
  return false;
}

// Inline validation styles — applied directly to cell elements so they
// survive Tabulator's virtual-scroll DOM recycling.
const VALIDATION_STYLES = {
  "qcp-cell-invalid": "background-color:var(--viewer-data-invalid, #fee2e2);",
  "qcp-cell-qc-error": "background-color:var(--viewer-data-qc-error, #dbeafe);",
  "qcp-cell-qc-warn": "background-color:var(--viewer-data-qc-warn, #fffbeb);",
  "qcp-cell-qc-info": "background-color:var(--viewer-data-qc-info, #f0f9ff);",
  "qcp-cell-locked": "cursor:not-allowed;font-style:italic;",
};

function escapeHtml(unsafe) {
  if (unsafe === undefined || unsafe === null) return "";
  return String(unsafe)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// i18n: window.t (common.js) with the English text as fallback
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

export class QcpAuditTable {
  constructor(mountEl, opts = {}) {
    this.mountEl = mountEl;
    this.Tabulator = opts.Tabulator || globalThis.Tabulator;
    if (!this.Tabulator) {
      throw new Error("QcpAuditTable needs Tabulator (globalThis.Tabulator or opts.Tabulator).");
    }
    this.onDirty = opts.onDirty || (() => { });
    this.onHistoryChange = opts.onHistoryChange || (() => { });
    this.onSelectionChange = opts.onSelectionChange || (() => { });
    this.onRowActivate = opts.onRowActivate || (() => { });
    this.onMultiSelect = opts.onMultiSelect || null; // (guids[]) checkbox set -> 3D
    this.selectionColor = opts.selectionColor || "#dbeafe";
    this.maxHistory = opts.maxHistory || 100;

    this.model = null;
    this.ruleSet = null;
    this.validationRules = null;
    this.qcheckRules = [];
    this.rulesActive = true;
    this.qcheckActive = true;
    this.editable = false;

    this.grid = null;
    this._checked = new Set();    // _hash values checked in the selection column
    this._federated = false;      // multi-model merged view: read-only
    this._suppressSel = false;    // loop guard for own 3D pushes
    this._masterCheck = null;
    this.state = {
      className: null,
      columns: [],
      data: [],
      filteredData: [],
      filters: {},
      sort: { col: null, dir: "asc" },
      globalSearch: "",
      filterIssuesOnly: false,
      focusGuids: null,
      evidenceIds: null,   // Set of express ids from the findings filter, or null
      evidenceLabel: "",
      _uniquenessMaps: {},
    };
    this.evidence = null;          // qcp-evidence index of the audited model
    this._evidenceCols = new Set(); // columns added for checked-but-missing properties
    this._addedCols = createAddedColumns(); // P21: new property columns per class (Add property)

    this.history = [];
    this.historyIndex = -1;
    this.modifications = new Map(); // propId -> rewritten statement
    this.toDelete = new Set();
    // P21 N2: values typed where the element has no such property yet.
    // "elementId|pset:::prop" -> { elementId, globalId, colKey, value }
    this.additions = new Map();

    this.sel = { start: null, end: null, active: null };
  }

  // ---------------- configuration ----------------
  setModel(model) {
    this.model = model;
    this._propIndex = null;     // element -> property ids (built on first edit)
    this._guidClassIndex = null; // GlobalId -> classes (built on first import)
    this._addedCols.clear(); // added columns belong to one model
    this._resetEdits();
  }

  setRules(ruleSet, { rulesActive = true, qcheckActive = true } = {}) {
    if (ruleSet !== this.ruleSet) this.idsEvaluation = null;
    this.ruleSet = ruleSet || null;
    this.validationRules = ruleSet ? ruleSet.validationRules : null;
    this.qcheckRules = ruleSet ? ruleSet.qcheckRules || [] : [];
    this.rulesActive = rulesActive;
    this.qcheckActive = qcheckActive;
    if (this.state.className) this._draw();
  }

  setEditable(bool) {
    if (this._federated) bool = false; // merged multi-model view: no single IFC to replay edits into
    this.editable = !!bool;
    if (!this.editable) { this._activeCell = null; this._hideFillHandle(); }
    if (this.state.className) this._draw();
    this._emitHistory();
  }

  setIdsEvaluation(result) {
    this.idsEvaluation = result;
    if (this.state.className) this._draw();
  }

  setCompanionEvaluation(result) {
    this.companionEvaluation = result;
    if (this.state.className) this._draw();
  }

  // Shared evidence index (qcp-evidence). Its targets add the property
  // columns a rule checks but this class does not carry, so the failure has
  // a cell to show on. Those columns are read-only: there is no property yet.
  setEvidence(evidence) {
    this.evidence = evidence || null;
    if (this.state.className && !this._federated && this._addEvidenceColumns()) this._draw();
  }

  _addEvidenceColumns() {
    const targets = this.evidence?.targetsByClass?.get(String(this.state.className || "").toUpperCase());
    let added = false;
    for (const target of targets || []) {
      if (!target.includes(":::") || this.state.columns.some((c) => c.toUpperCase() === target.toUpperCase())) continue;
      this.state.columns.push(target);
      this._evidenceCols.add(target);
      added = true;
    }
    return added;
  }

  // ---------------- new property columns (P21) ----------------
  // Columns the user added for this class; a "not in model" rule column
  // with the same key becomes an added one.
  // -> the keys appended to state.columns (empty when none)
  _addAddedColumns() {
    const added = [];
    for (const key of this._addedCols.list(this.state.className)) {
      this._evidenceCols.delete(key);
      if (!this.state.columns.includes(key)) { this.state.columns.push(key); added.push(key); }
    }
    return added;
  }

  // Appends columns to the drawn grid one by one. A full setColumns while
  // scrolled right throws inside Tabulator (B14). -> Promise, or null when
  // the grid cannot take them (then the caller redraws).
  _appendColumns(keys) {
    if (!keys.length || !this.grid?.addColumn || this._gridReady === false) return null;
    const defs = this._buildColumns().filter((d) => keys.includes(d.field));
    if (defs.length !== keys.length) return null;
    return defs.reduce((p, d) => p.then(() => this.grid.addColumn(d)), Promise.resolve());
  }

  // -> { key } on success, { problem } otherwise (qcp-addcols reasons + "no-class").
  addColumn(pset, name) {
    if (!this.state.className || !this.model) return { problem: "no-class" };
    const problem = newColumnProblem({ pset, name, columns: this.state.columns,
      evidenceCols: this._evidenceCols, federated: this._federated });
    if (problem) return { problem };
    const key = columnKey(pset, name);
    // a "not in model" column of the rules with the same key, any case
    const same = this.state.columns.find((c) => c.toUpperCase() === key.toUpperCase());
    const useKey = same || key;
    this._addedCols.add(this.state.className, useKey);
    const appended = this._appendColumns(this._addAddedColumns());
    const scroll = () => { try { this.grid?.scrollToColumn?.(useKey, "middle", false); } catch { /* not drawn yet */ } };
    if (appended) appended.then(scroll).catch(() => this._draw());
    else { this._draw(); scroll(); }
    return { key: useKey };
  }

  // A new column holds only additions (addColumn refuses existing columns):
  // removing it drops them and their undo steps, after a question.
  removeAddedColumn(key, { confirm = (n) => globalThis.confirm?.(tt("qcpColumnRemoveValues", "Remove this column and its {n} new values?", { n })) ?? true } = {}) {
    if (!this._addedCols.has(this.state.className, key)) return false;
    const n = [...this.additions.values()].filter((a) => a.colKey === key).length;
    if (n && !confirm(n)) return false;
    if (n) this._purgeColumnEdits(key);
    this._addedCols.remove(this.state.className, key);
    this.state.columns = this.state.columns.filter((c) => c !== key);
    const hadFilter = key in this.state.filters;
    delete this.state.filters[key];
    // Tabulator's horizontal virtual renderer throws when a full setColumns
    // shrinks the columns while scrolled right; delete the one column instead.
    if (this.grid?.deleteColumn) {
      this.grid.deleteColumn(key).then(() => { if (hadFilter) this._draw(); }).catch(() => this._draw());
    } else this._draw();
    return true;
  }

  _purgeColumnEdits(key) {
    for (const [k, add] of this.additions) if (add.colKey === key) this.additions.delete(k);
    for (const row of this.state.data) delete row[key];
    const kept = [];
    let index = this.historyIndex;
    this.history.forEach((batch, i) => {
      const rest = batch.filter((ch) => ch.colKey !== key);
      if (rest.length) kept.push(rest);
      else if (i <= this.historyIndex) index--;
    });
    this.history = kept;
    this.historyIndex = index;
    this._emitHistory();
    this.onDirty();
  }

  addedColumns() {
    return this._federated ? [] : this._addedCols.list(this.state.className);
  }

  // Show only rows of these objects: model-qualified keys from
  // qcp-evidence matchingKeys (null shows every row again).
  setEvidenceFilter(keys, label = "") {
    this.state.evidenceIds = keys ? new Set(keys) : null;
    this.state.evidenceLabel = keys ? label : "";
    this._draw();
  }

  // Federated rows read the merged evidence index by model + express id.
  // IDS findings mark the cell red; QCheck findings keep their severity.
  // Rows of a model the index does not cover (run pending, file missing)
  // are marked as not evaluated: an unchecked row must never look clean.
  _federatedCellValidation(row, colKey) {
    const hasRules = !!(this.ruleSet?.specifications?.length || this.ruleSet?.companion || this.qcheckRules?.length || Object.keys(this.validationRules || {}).length);
    if (colKey === "_globalId" && hasRules && !(this.evidence?.coveredModels || []).includes(row._modelId))
      return { cls: "qcp-cell-invalid", title: tt("qcpFedNotEvaluated", "Not evaluated for this model: the federated check is pending or not supported for it.") };
    const hits = findingsFor(this.evidence, row._modelId, row._elementId).filter((f) =>
      (f.source === "ids" ? this.rulesActive : this.qcheckActive) &&
      (colKey === "_globalId" || (typeof f.target === "string" && f.target.toUpperCase() === colKey.toUpperCase())));
    if (!hits.length) return { cls: isColumnLocked(colKey) && colKey.includes(":::") ? "qcp-cell-locked" : "", title: "" };
    const title = hits.map((f) => `${f.ruleLabel}: ${f.message || f.status}`).join("; ");
    if (hits.some((f) => f.source === "ids")) return { cls: "qcp-cell-invalid", title };
    const level = Math.max(...hits.map((f) => (f.status === "fail" ? { error: 3, warning: 2, info: 1 }[f.severity] || 3 : 3)));
    return { cls: level === 3 ? "qcp-cell-qc-error" : level === 2 ? "qcp-cell-qc-warn" : "qcp-cell-qc-info", title };
  }

  // ---------------- data gathering ----------------
  load(className, targetPsets = ["ALL"]) {
    if (!this.model || !className) return;
    this._federated = false;
    this._buildTableData(className, targetPsets);
    this._draw();
  }

  // Federated view (multi-model scope): plain merged row snapshots, one
  // part per model, each row tagged with its model label in "_model".
  // READ-ONLY by design: edits replay into ONE model's IFC text, a mixed
  // table has no single text to replay into.
  loadFederated(className, parts) {
    if (!className || !Array.isArray(parts)) return;
    this._federated = true;
    this.editable = false;
    this._activeCell = null;
    this._hideFillHandle();
    this._resetEdits();

    this.state.className = className;
    this._checked.clear();
    this.state.columns = ["_hash", "_globalId", "_model", "_elementName"];
    this.state.data = [];
    this.state.filters = {};
    this.state.sort = { col: null, dir: "asc" };

    const propKeys = new Set();
    for (const part of parts) for (const k of part.propKeys) propKeys.add(k);
    const attrPrefix = DIRECT_ATTR_PSET + ":::";
    const sortedProps = Array.from(propKeys).sort((a, b) => {
      const aA = a.startsWith(attrPrefix);
      const bA = b.startsWith(attrPrefix);
      if (aA !== bA) return aA ? -1 : 1;
      return a.localeCompare(b);
    });
    this.state.columns.push(...sortedProps);

    let index = 1;
    for (const part of parts) {
      for (const row of part.rows) {
        this.state.data.push({ ...row, _model: part.label, _modelId: part.id ?? part.label, _hash: index++ });
      }
    }
    this._draw();
  }

  // Pure per-model row extraction: reads ONE parsed text model, returns
  // { rows, propKeys } with NO table-state side effects. Used by the
  // single-model path (via _buildTableData) and by the federation layer,
  // which parses scoped models SEQUENTIALLY (one in memory at a time) and
  // keeps only these plain snapshots.
  gatherClassRows(model, className, targetPsetsArray) {
    const { entities, allRels } = model;
    const elementMap = {};
    const propKeys = new Set();
    entities.forEach((entity, id) => {
      if (entity.type !== className) return;
      const args = parseArgs(entity.argsString);
      elementMap[id] = { _elementId: id, _globalId: decodeIfcString((args[0] || "$" ).replace(/^'|'$/g, "")), _elementName: decodeIfcString((args[2] || "$" ).replace(/^'|'$/g, "")) };
    });
    // Required-but-absent properties still need visible validation cells.
    // Elementplan rows also name a class for its subtypes (validationSubtypes);
    // IDS-derived columns stay exact. Legacy QCheck rows reach subtypes too.
    const required = rulesForClass(this.validationRules, className, !!this.ruleSet?.validationSubtypes) || {};
    Object.entries(required).forEach(([pset, props]) => Object.keys(props).forEach(prop => propKeys.add(pset + ":::" + prop)));
    (this.qcheckRules || []).filter(r => appliesToClass(r, className)).forEach(r => {
      if (r.target_pset && r.target_property) propKeys.add(r.target_pset + ":::" + r.target_property);
    });

    allRels.forEach((relId) => {
      const rel = entities.get(relId);
      const args = parseArgs(rel.argsString);
      if (args.length < 6) return;
      const relatedStr = args[4];
      const rootRefId = parseInt(args[5].replace(/[^0-9]/g, ""));
      const rootRef = entities.get(rootRefId);

      const psetsToCheck = [];
      if (rootRef) {
        if (rootRef.type === "IFCPROPERTYSET" || rootRef.type === "IFCELEMENTQUANTITY") {
          psetsToCheck.push(rootRef);
        } else if (rootRef.type === "IFCPROPERTYSETDEFINITIONSET") {
          const setArgs = parseArgs(rootRef.argsString);
          if (setArgs.length >= 1) {
            setArgs[0]
              .replace(/[()]/g, "")
              .split(",")
              .map((s) => parseInt(s.replace(/[^0-9]/g, "")))
              .filter((n) => !isNaN(n))
              .forEach((id) => {
                const inner = entities.get(id);
                if (inner && (inner.type === "IFCPROPERTYSET" || inner.type === "IFCELEMENTQUANTITY"))
                  psetsToCheck.push(inner);
              });
          }
        }
      }

      psetsToCheck.forEach((psetEnt) => {
        const psetArgs = parseArgs(psetEnt.argsString);
        let psetName =
          psetArgs.length >= 3 ? decodeIfcString(psetArgs[2].replace(/^'|'$/g, "")) : "";
        if (psetName === "$") psetName = `[Unnamed ${psetEnt.type} #${psetEnt.id}]`;

        if (!targetPsetsArray.includes("ALL") && !targetPsetsArray.includes(psetName)) return;

        const extractedProps = getPropertiesFromPset(psetEnt, psetName, entities);

        relatedStr
          .replace(/[()]/g, "")
          .split(",")
          .map((s) => parseInt(s.replace(/[^0-9]/g, "")))
          .filter((n) => !isNaN(n))
          .forEach((rId) => {
            const relObj = entities.get(rId);
            if (!relObj || relObj.type !== className) return;
            const objArgs = parseArgs(relObj.argsString);
            const globalId =
              objArgs.length >= 1 && objArgs[0] !== "$"
                ? decodeIfcString(objArgs[0].replace(/^'|'$/g, ""))
                : "[No GUID]";
            const elName =
              objArgs.length >= 3 && objArgs[2] !== "$"
                ? decodeIfcString(objArgs[2].replace(/^'|'$/g, ""))
                : "[Unnamed]";
            if (!elementMap[rId]) {
              elementMap[rId] = { _globalId: globalId, _elementName: elName, _elementId: rId };
            }
            Object.keys(extractedProps).forEach((k) => {
              propKeys.add(k);
              elementMap[rId][k] = extractedProps[k];
            });
          });
      });
    });

    // Virtual "Attributes" pset — direct IFC attributes read
    // positionally from each element entity (read-only columns).
    // Iterates classInstances, not the rels loop, so it also works
    // when "Attributes" is the only selected pset.
    if (
      targetPsetsArray.includes("ALL") ||
      targetPsetsArray.includes(DIRECT_ATTR_PSET)
    ) {
      const ids = (model.classInstances || {})[className] || new Set();
      ids.forEach((rId) => {
        const relObj = entities.get(rId);
        if (!relObj || relObj.type !== className) return;
        const direct = getDirectAttributes(relObj);
        if (!elementMap[rId]) {
          const objArgs = parseArgs(relObj.argsString);
          const globalId =
            objArgs.length >= 1 && objArgs[0] !== "$"
              ? decodeIfcString(objArgs[0].replace(/^'|'$/g, ""))
              : "[No GUID]";
          const elName =
            objArgs.length >= 3 && objArgs[2] !== "$"
              ? decodeIfcString(objArgs[2].replace(/^'|'$/g, ""))
              : "[Unnamed]";
          elementMap[rId] = { _globalId: globalId, _elementName: elName, _elementId: rId };
        }
        Object.keys(direct).forEach((k) => {
          propKeys.add(k);
          elementMap[rId][k] = direct[k];
        });
      });
    }

    const actualKeys = Object.values(elementMap).flatMap(row => Object.keys(row).filter(key => key.includes(":::")));
    for (const key of propKeys) {
      if (!actualKeys.includes(key) && actualKeys.some(actual => actual.toUpperCase() === key.toUpperCase())) propKeys.delete(key);
    }
    return { rows: Object.values(elementMap), propKeys };
  }

  _buildTableData(className, targetPsetsArray) {
    this.state.className = className;
    this._checked.clear(); // new row universe: checkbox selection resets
    this.state.columns = ["_hash", "_globalId", "_elementName"];
    this.state.data = [];
    this.state.filters = {};
    this.state.sort = { col: null, dir: "asc" };

    const { rows, propKeys } = this.gatherClassRows(this.model, className, targetPsetsArray);

    // Attributes group first, then real psets A-Z.
    const attrPrefix = DIRECT_ATTR_PSET + ":::";
    const sortedProps = Array.from(propKeys).sort((a, b) => {
      const aA = a.startsWith(attrPrefix);
      const bA = b.startsWith(attrPrefix);
      if (aA !== bA) return aA ? -1 : 1;
      return a.localeCompare(b);
    });
    this.state.columns.push(...sortedProps);
    this._evidenceCols = new Set();
    this._addEvidenceColumns();
    this._addAddedColumns();

    let index = 1;
    rows.forEach((el) => {
      el._hash = index++;
      this.state.data.push(el);
    });
  }

  // ---------------- validation ----------------
  _buildUniquenessMaps() {
    if (!this.model || this.state.data.some(r => r._model)) { this._qcContext = null; this._idsResults = []; return; }
    const elData = collectElementData(this.model);
    this.state.data.forEach(row => {
      const entry = elData[row._elementId];
      if (entry) Object.entries(row).filter(([key]) => key.includes(":::")).forEach(([key, value]) => { overlayProperty(entry,key,value); });
    });
    this._idsResults = this.rulesActive ? this.idsEvaluation?.specifications || (this.ruleSet?.specifications ? pendingSpecifications(this.ruleSet.specifications, elData) : []) : [];
    const relIndex = buildRelIndex(this.model.entities);
    this._qcContext = { entities: this.model.entities, elData, relIndex, guidCounts: buildGuidCounts(this.model.entities, relIndex), uniquenessMaps: buildUniquenessMaps(elData, this.qcheckRules) };
  }

  // Returns { cls:'' (css class), title:'' }. cls is one of the
  // VALIDATION_STYLES keys, or '' for a valid cell.
  _computeCellValidation(row, colKey) {
    if (this._federated) return this._federatedCellValidation(row, colKey);
    // Specification results retain every coincident requirement and original ID.
    const idsMessages = [];
    for (const spec of this.rulesActive ? this._idsResults || [] : []) {
      const entity = spec.entities.find(e => e.express_id === row._elementId);
      const label = spec.id || spec.key;
      if (colKey === "_globalId" && (["unsupported", "invalid", "error"].includes(spec.status) || entity && spec.presence === "prohibited")) idsMessages.push(`${label}: ${spec.status}. ${spec.issues.join("; ")}`);
      if (entity) for (const check of entity.requirements) {
        if (check.target.toUpperCase() === colKey.toUpperCase() && check.status !== "pass") idsMessages.push(`${label}: ${check.message}`);
      }
    }
    // Preserve coincident standard and companion evidence. Metadata exposes
    // failures even when the check has no property column. A companion
    // failure keeps its rule severity (error / warning / info). Rules that
    // could not be evaluated, and objects that could not be checked, count
    // as errors: they are never shown as a milder finding.
    const companionMessages = [];
    let companionLevel = 0;
    if (this.qcheckActive && this.ruleSet?.companion) {
      for (const rule of this.companionEvaluation?.rules || []) {
        if (!rule.coverage_complete && colKey === "_globalId") idsMessages.push(`${rule.name}: ${rule.status}. ${rule.message}`);
        for (const entity of rule.entities || []) if (entity.express_id === row._elementId && !["pass","not_applicable"].includes(entity.status)) {
          const target = entity.target;
          if (colKey !== "_globalId" && !(typeof target === "string" && colKey.toUpperCase() === target.toUpperCase())) continue;
          companionMessages.push(`${rule.name}: ${entity.status}. ${entity.message}`);
          const level = entity.status === "fail" ? ({ error: 3, warning: 2, info: 1 }[rule.severity] || 3) : 3;
          companionLevel = Math.max(companionLevel, level);
        }
      }
    }
    if (idsMessages.length) return {cls: "qcp-cell-invalid", title: [...idsMessages, ...companionMessages].join("; ")};
    if (companionMessages.length) {
      const cls = companionLevel === 3 ? "qcp-cell-qc-error" : companionLevel === 2 ? "qcp-cell-qc-warn" : "qcp-cell-qc-info";
      return {cls, title: companionMessages.join("; ")};
    }
    if (!colKey.includes(":::")) {
      // Object-level checks and target errors also belong on metadata. Without
      // this path, relationship failures could appear only in the dashboard.
      const issues = this.qcheckActive ? this.qcheckRules.filter(r=>appliesToClass(r,this.state.className)).map(r=>ruleDiagnostic(r) || (this._qcContext ? evaluateQcRule(r,row._elementId,this._qcContext) : null)).filter(v => v && (v.failed || ["invalid","unsupported","error"].includes(v.status))) : [];
      return issues.length && colKey === "_globalId" ? { cls: "qcp-cell-qc-error", title: issues.map(v => `${v.status}: ${v.label}`).join("; ") } : { cls: "", title: "" };
    }
    if (isColumnLocked(colKey))
      return { cls: "qcp-cell-locked", title: tt("qcpProtected", "Protected value (read-only)") };

    const val = row[colKey];
    const [pset, prop] = colKey.split(":::");
    let cls = "";
    let title = "";
    let qcSeverity = 0;
    let qcTitle = "";

    // ----- IDS -----
    const classRules =
      this.rulesActive && !this.ruleSet?.specifications?.length && this.validationRules && this.state.className
        ? rulesForClass(this.validationRules, this.state.className, !!this.ruleSet?.validationSubtypes)
        : null;
    if (classRules) {
      const rule = (classRules[pset.toUpperCase()] || {})[prop.toUpperCase()] || null;
      if (rule && !validateValue(val, rule)) {
        cls = "qcp-cell-invalid";
        let err = tt("qcpInvalid", "Invalid value.") + " ";
        if (rule.enums && rule.enums.length > 0) err += tt("qcpOneOf", "One of: {list}.", { list: rule.enums.join(", ") }) + " ";
        if (rule.pattern) err += tt("qcpMustMatch", "Must match pattern.") + " ";
        if (rule.min !== null) err += tt("qcpMin", "Min: {n}.", { n: rule.min }) + " ";
        if (rule.max !== null) err += tt("qcpMax", "Max: {n}.", { n: rule.max }) + " ";
        if (rule.minOccurs === "required" && (!val || val === "-")) err += tt("qcpRequired", "Required.") + " ";
        if (rule.maxOccurs === "prohibited" && val && val !== "-") err += tt("qcpProhibited", "Prohibited.") + " ";
        title = err;
      }
    }

    // ----- QCheck cell-level subset -----
    if (this.qcheckActive && this.qcheckRules.length > 0 && this.state.className) {
      const clsUp = this.state.className.toUpperCase();
      const psetUp = pset.toUpperCase();
      const propUp = prop.toUpperCase();
      const applicable = this.qcheckRules.filter((r) => {
        if (!appliesToClass(r,clsUp)) return false;
        const mp = r.target_property && r.target_property.toUpperCase() === propUp;
        const ms = r.target_pset ? r.target_pset.toUpperCase() === psetUp : true;
        return mp && ms;
      });

      for (const r of applicable) {
        const verdict = this._qcContext ? evaluateQcRule(r, row._elementId, this._qcContext) : diagnostic("unsupported", "Federated cell validation is not supported.", r);
        const failed = verdict.failed || ["invalid", "unsupported", "error"].includes(verdict.status);
        const msg = verdict.label || r.description || tt("qcpInvalid", "Invalid value.");

        if (failed) {
          const sev = r.severity || "Error";
          const lv = sev === "Error" ? 3 : sev === "Warning" ? 2 : 1;
          if (lv > qcSeverity) qcSeverity = lv;
          qcTitle += `[QCheck ${sev}] ${msg} `;
        }
      }
    }

    if (cls && qcSeverity > 0) {
      title = (title ? title + " | " : "") + qcTitle;
    } else if (qcSeverity > 0) {
      cls = qcSeverity === 3 ? "qcp-cell-qc-error" : qcSeverity === 2 ? "qcp-cell-qc-warn" : "qcp-cell-qc-info";
      title = qcTitle;
    }
    return { cls, title };
  }

  // ---------------- rendering ----------------
  _buildColumns() {
    const psetKeys = Array.from(new Set(this.state.columns.slice(3).map((c) => c.split(":::")[0])));
    const psetAlt = {};
    psetKeys.forEach((p, i) => (psetAlt[p] = i % 2 === 0 ? "a" : "b"));

    // Excel-style header: label + funnel icon that opens a value filter popup.
    const hf = (cell, params) => {
      const field = cell.getColumn().getField();
      const wrap = document.createElement("div");
      wrap.className = "qcp-hf-head";
      const lbl = document.createElement("span");
      lbl.className = "qcp-hf-label";
      lbl.innerHTML = (params && params.label) || "";
      wrap.appendChild(lbl);
      if (params && params.removable) {
        const x = document.createElement("span");
        x.className = "qcp-hf-icon qcp-hf-remove";
        x.innerHTML = "&times;";
        x.title = tt("qcpColumnRemove", "Remove this new column");
        x.addEventListener("mousedown", (ev) => ev.stopPropagation());
        x.addEventListener("click", (ev) => { ev.stopPropagation(); this.removeAddedColumn(field); });
        wrap.appendChild(x);
      }
      const icon = document.createElement("span");
      icon.className = "qcp-hf-icon" + (this.state.filters[field] ? " qcp-hf-active" : "");
      icon.innerHTML = FUNNEL_SVG;
      icon.title = "Filter";
      icon.addEventListener("mousedown", (ev) => ev.stopPropagation());
      icon.addEventListener("click", (ev) => { ev.stopPropagation(); this._openHeaderFilter(field, icon); });
      wrap.appendChild(icon);
      return wrap;
    };

    const cols = [
      {
        title: "",
        field: "_sel",
        width: 34,
        frozen: true,
        headerSort: false,
        hozAlign: "center",
        headerHozAlign: "center",
        cssClass: "qcp-col-sel",
        titleFormatter: () => {
          const box = document.createElement("input");
          box.type = "checkbox";
          box.title = "Check / uncheck all visible rows";
          this._masterCheck = box;
          this._syncMasterCheck();
          box.addEventListener("click", (e) => {
            e.stopPropagation();
            this._toggleAllChecks(box.checked);
          });
          return box;
        },
        formatter: (cell) => {
          const hash = cell.getData()._hash;
          const box = document.createElement("input");
          box.type = "checkbox";
          box.checked = this._checked.has(hash);
          box.addEventListener("click", (e) => {
            e.stopPropagation();
            if (box.checked) this._checked.add(hash);
            else this._checked.delete(hash);
            this._syncMasterCheck();
            this._pushCheckedTo3D();
          });
          return box;
        },
      },
      {
        title: "#",
        field: "_hash",
        width: 50,
        frozen: true,
        headerHozAlign: "center",
        hozAlign: "center",
        cssClass: "qcp-col-hash",
        formatter: (cell) => String(cell.getValue()),
      },
      {
        title: "Global ID",
        field: "_globalId",
        width: 180,
        frozen: true,
        cssClass: "qcp-col-globalid",
        titleFormatter: hf,
        titleFormatterParams: { label: "Global ID" },
        formatter: (cell) =>
          `<span style="font-family:monospace;font-size:11px;color:var(--viewer-data-secondary, #475569);">${escapeHtml(cell.getValue() || "")}</span>`,
      },
    ];

    // federated view: which model each row belongs to (system column)
    const hasModelCol = this.state.columns.includes("_model");
    if (hasModelCol) {
      cols.push({
        title: "Model",
        field: "_model",
        width: 150,
        frozen: true,
        cssClass: "qcp-col-globalid",
        titleFormatter: hf,
        titleFormatterParams: { label: "Model" },
        formatter: (cell) =>
          `<span style="font-family:monospace;font-size:11px;color:var(--viewer-data-secondary, #475569);">${escapeHtml(String(cell.getValue() || "").replace(/\.(ifc|frag|frags)$/i, ""))}</span>`,
      });
    }

    this.state.columns.slice(hasModelCol ? 4 : 3).forEach((colKey) => {
      const [pset, prop] = colKey.split(":::");
      const alt = psetAlt[pset] || "a";
      const missing = this._evidenceCols.has(colKey);
      const added = !this._federated && this._addedCols.has(this.state.className, colKey);
      const locked = isColumnLocked(colKey) || missing;
      const note = missing ? ` · ${escapeHtml(tt("qcpColumnMissing", "not in model"))}`
        : added ? ` · <span class="qcp-col-new">${escapeHtml(tt("qcpColumnNew", "new"))}</span>` : "";
      cols.push({
        title: `${escapeHtml(prop)} (${escapeHtml(pset)})`,
        field: colKey,
        width: 170,
        cssClass: `pset-alt-${alt}`,
        titleFormatter: hf,
        titleFormatterParams: {
          label: `${escapeHtml(prop)}<br><span style="font-size:10px;color:var(--viewer-data-muted, #94a3b8);">${escapeHtml(pset)}${note}</span>`,
          removable: added,
        },
        formatter: (cell) => {
          // a value that creates the property on save (P21 N2)
          const el = cell.getElement?.();
          if (el) el.classList.toggle("qcp-cell-added", this.additions.has(`${cell.getData()._elementId}|${colKey}`));
          const v = cell.getValue();
          if (v === undefined || v === null || v === "")
            return '<span style="color:var(--viewer-data-muted, #cbd5e1);">-</span>';
          return escapeHtml(String(v));
        },
        editor: locked ? false : this.editable ? (cell, onRendered, success, cancel) => this._cellEditor(cell, onRendered, success, cancel) : false,
        cellEdited: (cell) => this._onCellEdited(cell, colKey),
      });
    });
    return cols;
  }

  // ---------------- Excel-style header value filter ----------------
  _openHeaderFilter(field, anchorEl) {
    this._closeHeaderFilter();
    const doc = document;
    const values = this.getColumnValues(field);
    const active = this.state.filters[field]; // Set of allowed values, or undefined (= all)

    const pop = doc.createElement("div");
    pop.className = "qcp-hf-pop";
    pop.dataset.viewerTheme = "";
    pop.dataset.viewerDataTheme = "";

    const search = doc.createElement("input");
    search.type = "text"; search.placeholder = tt("extSearchValues", "Search values..."); search.className = "qcp-hf-search";
    pop.appendChild(search);

    const allRow = doc.createElement("label");
    allRow.className = "qcp-hf-item qcp-hf-all";
    const allCb = doc.createElement("input"); allCb.type = "checkbox"; allCb.checked = true;
    allRow.appendChild(allCb);
    const allTxt = doc.createElement("span"); allTxt.className = "qcp-hf-val"; allTxt.textContent = tt("extSelectAll", "(Select all)");
    allRow.appendChild(allTxt);
    pop.appendChild(allRow);

    const list = doc.createElement("div"); list.className = "qcp-hf-list";
    const items = [];
    values.forEach((v) => {
      const item = doc.createElement("label"); item.className = "qcp-hf-item";
      const cb = doc.createElement("input"); cb.type = "checkbox";
      cb.checked = active ? active.has(v) : true;
      item.appendChild(cb);
      const span = doc.createElement("span"); span.className = "qcp-hf-val"; span.textContent = v; span.title = v;
      item.appendChild(span);
      list.appendChild(item);
      items.push({ cb, v, item });
    });
    pop.appendChild(list);

    const syncAll = () => {
      const vis = items.filter((x) => x.item.style.display !== "none");
      const checked = vis.filter((x) => x.cb.checked).length;
      allCb.checked = vis.length > 0 && checked === vis.length;
      allCb.indeterminate = checked > 0 && checked < vis.length;
    };
    syncAll();
    allCb.addEventListener("change", () => {
      items.forEach((x) => { if (x.item.style.display !== "none") x.cb.checked = allCb.checked; });
    });
    items.forEach((x) => x.cb.addEventListener("change", syncAll));
    search.addEventListener("input", () => {
      const q = search.value.toLowerCase();
      items.forEach((x) => { x.item.style.display = x.v.toLowerCase().includes(q) ? "" : "none"; });
      syncAll();
    });

    const btns = doc.createElement("div"); btns.className = "qcp-hf-btns";
    const clearBtn = doc.createElement("button"); clearBtn.type = "button"; clearBtn.className = "qcp-hf-btn"; clearBtn.textContent = tt("extClear", "Clear");
    const applyBtn = doc.createElement("button"); applyBtn.type = "button"; applyBtn.className = "qcp-hf-btn qcp-hf-apply"; applyBtn.textContent = tt("extApply", "Apply");
    btns.appendChild(clearBtn); btns.appendChild(applyBtn);
    pop.appendChild(btns);

    clearBtn.addEventListener("click", () => { this.setFilter(field, null); this._closeHeaderFilter(); });
    applyBtn.addEventListener("click", () => {
      const checked = items.filter((x) => x.cb.checked).map((x) => x.v);
      if (checked.length === items.length) this.setFilter(field, null);
      else this.setFilter(field, new Set(checked));
      this._closeHeaderFilter();
    });

    doc.body.appendChild(pop);
    const r = anchorEl.getBoundingClientRect();
    const pw = 248;
    let left = r.left;
    if (left + pw > window.innerWidth) left = window.innerWidth - pw - 8;
    pop.style.top = (r.bottom + 4) + "px";
    pop.style.left = Math.max(8, left) + "px";

    this._hfPop = pop;
    setTimeout(() => {
      this._hfOutside = (ev) => { if (ev.target?.closest?.("[data-theme-toggle], #theme-toggle")) return; if (this._hfPop && !this._hfPop.contains(ev.target) && ev.target !== anchorEl) this._closeHeaderFilter(); };
      this._hfEsc = (ev) => { if (ev.key === "Escape") this._closeHeaderFilter(); };
      doc.addEventListener("mousedown", this._hfOutside);
      doc.addEventListener("keydown", this._hfEsc);
    }, 0);
    try { search.focus(); } catch (e) { /* ignore */ }
  }

  _closeHeaderFilter() {
    if (this._hfPop) { try { this._hfPop.remove(); } catch (e) { } this._hfPop = null; }
    if (this._hfOutside) { document.removeEventListener("mousedown", this._hfOutside); this._hfOutside = null; }
    if (this._hfEsc) { document.removeEventListener("keydown", this._hfEsc); this._hfEsc = null; }
  }

  _applyRowValidationStyles(row) {
    // keep selection visible across virtual re-renders
    const rowEl = row.getElement();
    if (rowEl) {
      const sel = this._selRows || null;
      if (sel && sel.has(row.getData()._hash)) rowEl.classList.add("qcp-row-selected");
      else rowEl.classList.remove("qcp-row-selected");
    }
    const data = row.getData();
    const active = this.rulesActive || this.qcheckActive;
    row.getCells().forEach((cell) => {
      const field = cell.getColumn().getField();
      if (!field || (!field.includes(":::") && field !== "_globalId")) return;
      const el = cell.getElement();
      if (!el) return;
      // always clear previous validation paint (so toggling never leaves residue)
      ["background", "background-color", "color", "font-weight", "outline", "outline-offset", "font-style", "cursor"].forEach(
        (p) => el.style.removeProperty(p),
      );
      el.removeAttribute("title");
      if (!active) return;
      const { cls, title } = this._computeCellValidation(data, field);
      if (cls) {
        (VALIDATION_STYLES[cls] || "").split(";").forEach((part) => {
          const idx = part.indexOf(":");
          if (idx === -1) return;
          const prop = part.slice(0, idx).trim();
          const val = part.slice(idx + 1).trim();
          if (prop && val) el.style.setProperty(prop, val, "important");
        });
        if (title) el.setAttribute("title", title);
      }
    });
  }

  _draw() {
    // Worker completions can request another render before Tabulator has built
    // its first columns. Coalesce that render until the documented ready event.
    if (this.grid && this._gridReady === false) { this._pendingDraw = true; return; }
    // 1. filter + search
    this.state.filteredData = this.state.data.filter((row) => {
      // focus filter (3D selection -> show only these elements)
      if (this.state.focusGuids && !this.state.focusGuids.has(row._globalId)) return false;
      // findings filter (rule, source, severity)
      if (this.state.evidenceIds && !this.state.evidenceIds.has(evidenceKey(row._modelId ?? this.evidence?.modelId, row._elementId))) return false;
      for (const colKey in this.state.filters) {
        const cellVal = row[colKey] !== undefined && row[colKey] !== "" ? row[colKey] : "(Empty)";
        if (!this.state.filters[colKey].has(cellVal)) return false;
      }
      if (this.state.globalSearch) {
        let match = false;
        for (let i = 1; i < this.state.columns.length; i++) {
          const v = row[this.state.columns[i]];
          if (v !== undefined && String(v).toLowerCase().includes(this.state.globalSearch)) {
            match = true;
            break;
          }
        }
        if (!match) return false;
      }
      return true;
    });

    // 2. sort
    if (this.state.sort.col) {
      const col = this.state.sort.col;
      const dir = this.state.sort.dir === "asc" ? 1 : -1;
      this.state.filteredData.sort((a, b) => {
        const vA = a[col] != null ? a[col] : "";
        const vB = b[col] != null ? b[col] : "";
        if (col === "_hash") return (Number(vA) - Number(vB)) * dir;
        return String(vA).localeCompare(String(vB), undefined, { numeric: true, sensitivity: "base" }) * dir;
      });
    }

    // 3. uniqueness precompute
    this._buildUniquenessMaps();

    // 4. issues-only filter
    if (this.state.filterIssuesOnly) {
      this.state.filteredData = this.state.filteredData.filter((row) => {
        for (let i = 1; i < this.state.columns.length; i++) {
          const { cls } = this._computeCellValidation(row, this.state.columns[i]);
          if (cls && cls !== "qcp-cell-locked") return true;
        }
        return false;
      });
    }

    // 5. mount Tabulator
    const gridH = Math.max(this.mountEl.clientHeight || 0, 400);
    this.mountEl.style.height = gridH + "px";

    if (this.grid) {
      // B14: scroll back to the left before swapping columns. Tabulator's
      // horizontal renderer caches the visible rows, which still hold cells
      // of the old columns until setData runs; a scroll event in between
      // (scrolled right) throws "reading 'getElement'". The table ends at
      // the left after a redraw anyway, so no position is lost.
      const holder = this.mountEl.querySelector(".tabulator-tableholder");
      if (holder && holder.scrollLeft > 0) holder.scrollLeft = 0;
      this.grid.setColumns(this._buildColumns());
      this.grid.setData(this.state.filteredData).then(() => {
        this.grid.getRows().forEach((r) => this._applyRowValidationStyles(r));
      });
    } else {
      this._gridReady = false;
      this.grid = new this.Tabulator(this.mountEl, {
        index: "_hash",
        // Property/pset names can contain dots (e.g. "Tuerblatt_Material.BS").
        // Tabulator treats a dot in `field` as a nested-data path, so it would
        // look for row["…Material"]["BS"] — which doesn't exist — and that
        // aborts the whole table render. Disabling nested parsing makes every
        // field a literal flat key, so dotted names work.
        nestedFieldSeparator: false,
        data: this.state.filteredData,
        columns: this._buildColumns(),
        layout: "fitDataFill",
        height: gridH + "px",
        renderHorizontal: "virtual",
        renderVertical: "virtual",
        virtualDomBuffer: 600,
        movableColumns: true,
        resizableColumns: "header",
        selectable: false,
        columnDefaults: { tooltip: false, headerTooltip: false },
        rowFormatter: (row) => this._applyRowValidationStyles(row),
      });
      this.grid.on("tableBuilt", () => {
        this._gridReady = true;
        if (this._pendingDraw) { this._pendingDraw = false; this._draw(); }
      });
      this.grid.on("cellClick", (e, cell) => this._onCellClick(e, cell));
      try { this.mountEl.style.position = "relative"; } catch (e) { }
      this.grid.on("renderComplete", () => { this._positionFillHandle(); this._syncMasterCheck(); });
      this.grid.on("dataProcessed", () => this._syncMasterCheck());
      this.grid.on("scrollVertical", () => this._positionFillHandle());
      this.grid.on("scrollHorizontal", () => this._positionFillHandle());
    }
  }

  // ---------------- selection ----------------
  _onCellClick(e, cell) {
    const colKey = cell.getColumn().getField();
    const colIdx = this.state.columns.indexOf(colKey);
    const hash = cell.getData()._hash;
    const rowIdx = this.state.filteredData.findIndex((r) => r._hash === hash);
    if (colIdx === -1 || rowIdx === -1) return;
    if (e.shiftKey && this.sel.start) {
      this.sel.end = { r: rowIdx, c: colIdx };
    } else {
      this.sel.start = { r: rowIdx, c: colIdx };
      this.sel.end = { r: rowIdx, c: colIdx };
      this.sel.active = { r: rowIdx, c: colIdx };
    }
    this.onSelectionChange({ ...this.sel });
    // visual row highlight (persisted across virtual re-render via rowFormatter)
    this._selRows = new Set([cell.getData()._hash]);
    this._markSelectedRow();
    // remember the active editable cell so the fill handle can anchor to it
    const def = cell.getColumn().getDefinition();
    if (this.editable && def && def.editor) {
      this._activeCell = { hash: cell.getData()._hash, colKey };
      this._positionFillHandle();
    } else {
      this._activeCell = null;
      this._hideFillHandle();
    }
    // 3D selection sync: surface the clicked row's GlobalId.
    // Skip while editing — selecting in 3D fits the camera and steals focus
    // from the open cell editor, which would close it before you can type.
    if (this.editable) return;
    const gid = cell.getData()._globalId;
    if (gid) this.onRowActivate(gid, cell.getData()._model || null);
  }

  // ---------------- Excel-style cell editor (Enter = down, Tab = right) ----------------
  _cellEditor(cell, onRendered, success, cancel) {
    // anchor the selection box + fill handle to the cell being edited
    if (this.editable) {
      this._activeCell = { hash: cell.getData()._hash, colKey: cell.getColumn().getField() };
      setTimeout(() => this._positionFillHandle(), 0);
    }
    const input = document.createElement("input");
    input.type = "text";
    input.className = "qcp-cell-editor";
    const cur = cell.getValue();
    input.value = cur === undefined || cur === null ? "" : String(cur);
    onRendered(() => { try { input.focus(); input.select(); } catch (e) { } });

    let done = false;
    const commit = () => { if (done) return; done = true; success(input.value); };
    input.addEventListener("blur", () => commit());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault(); done = true; success(input.value);
        this._editAdjacent(cell, e.shiftKey ? "up" : "down");
      } else if (e.key === "Tab") {
        e.preventDefault(); done = true; success(input.value);
        this._editAdjacent(cell, e.shiftKey ? "left" : "right");
      } else if (e.key === "Escape") {
        e.preventDefault(); done = true; cancel();
      }
    });
    return input;
  }

  // Move to an adjacent cell and open its editor (Excel-like navigation).
  _editAdjacent(cell, dir) {
    if (!this.grid) return;
    const field = cell.getColumn().getField();
    const row = cell.getRow();
    let target = null;
    try {
      if (dir === "down") { const r = row.getNextRow(); if (r) target = r.getCell(field); }
      else if (dir === "up") { const r = row.getPrevRow(); if (r) target = r.getCell(field); }
      else {
        const cells = row.getCells();
        const idx = cells.findIndex((c) => c.getColumn().getField() === field);
        const step = dir === "right" ? 1 : -1;
        for (let i = idx + step; i >= 0 && i < cells.length; i += step) {
          const d = cells[i].getColumn().getDefinition();
          if (d && d.editor) { target = cells[i]; break; }
        }
      }
    } catch (e) { /* ignore */ }
    if (target) setTimeout(() => { try { target.edit(true); } catch (e) { } }, 0);
  }

  // ---------------- Excel-style fill handle ----------------
  _ensureOverlay() {
    if (!this._selBox) {
      const b = document.createElement("div");
      b.className = "qcp-sel-box";
      b.style.display = "none";
      try { this.mountEl.appendChild(b); } catch (e) { }
      this._selBox = b;
    }
    if (!this._fillHandle) {
      const h = document.createElement("div");
      h.className = "qcp-fill-handle";
      h.title = tt("extFillTip", "Drag to fill - double-click to fill to end");
      h.style.display = "none";
      h.addEventListener("mousedown", (e) => this._onFillDragStart(e));
      h.addEventListener("dblclick", (e) => { e.preventDefault(); e.stopPropagation(); this._fillToEnd(); });
      try { this.mountEl.appendChild(h); } catch (e) { }
      this._fillHandle = h;
    }
    return this._fillHandle;
  }

  _cellElFor(hash, colKey) {
    if (!this.grid) return null;
    try {
      const row = this.grid.getRows().find((r) => r.getData()._hash === hash);
      if (!row) return null;
      const cell = row.getCell(colKey);
      return cell ? cell.getElement() : null;
    } catch (e) { return null; }
  }

  _activeCellEl() {
    return this._activeCell ? this._cellElFor(this._activeCell.hash, this._activeCell.colKey) : null;
  }

  // Position the selection box (border) and fill handle over a rectangle that
  // spans from the active cell to an optional `toHash` (during fill drag).
  _positionFillHandle(toHash = null) {
    if (!this._activeCell || !this.editable) { this._hideFillHandle(); return; }
    this._ensureOverlay();
    const srcEl = this._activeCellEl();
    if (!srcEl) { this._hideFillHandle(); return; }
    const host = this.mountEl.getBoundingClientRect();
    const a = srcEl.getBoundingClientRect();
    let top = a.top, bottom = a.bottom;
    const left = a.left, right = a.right;
    if (toHash != null) {
      const tEl = this._cellElFor(toHash, this._activeCell.colKey);
      if (tEl) { const t = tEl.getBoundingClientRect(); top = Math.min(top, t.top); bottom = Math.max(bottom, t.bottom); }
    }
    // hide if fully scrolled out of the holder
    if (bottom < host.top || top > host.bottom) { this._hideFillHandle(); return; }
    const size = 8;
    this._selBox.style.display = "block";
    this._selBox.style.left = (left - host.left) + "px";
    this._selBox.style.top = (top - host.top) + "px";
    this._selBox.style.width = (right - left) + "px";
    this._selBox.style.height = (bottom - top) + "px";
    this._fillHandle.style.display = "block";
    this._fillHandle.style.left = (right - host.left - size) + "px";
    this._fillHandle.style.top = (bottom - host.top - size) + "px";
  }

  _hideFillHandle() {
    if (this._fillHandle) this._fillHandle.style.display = "none";
    if (this._selBox) this._selBox.style.display = "none";
  }

  _onFillDragStart(e) {
    e.preventDefault(); e.stopPropagation();
    if (!this._activeCell) return;
    const colKey = this._activeCell.colKey;
    const data = this.state.filteredData;
    const srcIdx = data.findIndex((r) => r._hash === this._activeCell.hash);
    if (srcIdx === -1) return;
    const sv = data[srcIdx][colKey];
    const value = sv === undefined || sv === null ? "" : String(sv);

    let lastIdx = srcIdx;
    this._lastX = e.clientX;
    const idxAt = (y) => {
      const el = document.elementFromPoint(this._lastX, y);
      const rowEl = el && el.closest ? el.closest(".tabulator-row") : null;
      if (!rowEl) return null;
      for (const r of this.grid.getRows()) {
        if (r.getElement() === rowEl) return data.findIndex((d) => d._hash === r.getData()._hash);
      }
      return null;
    };
    const preview = (toIdx) => {
      const lo = Math.min(srcIdx, toIdx), hi = Math.max(srcIdx, toIdx);
      this.grid.getRows().forEach((r) => {
        const i = data.findIndex((d) => d._hash === r.getData()._hash);
        const el = r.getElement();
        if (i >= lo && i <= hi && i !== srcIdx) el.classList.add("qcp-fill-preview");
        else el.classList.remove("qcp-fill-preview");
      });
      // expand the selection box + move the handle to the current target row
      this._positionFillHandle(data[toIdx] ? data[toIdx]._hash : null);
    };
    const move = (ev) => {
      this._lastX = ev.clientX;
      const idx = idxAt(ev.clientY);
      if (idx != null && idx !== -1) { lastIdx = idx; preview(idx); }
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      this.grid.getRows().forEach((r) => r.getElement().classList.remove("qcp-fill-preview"));
      const lo = Math.min(srcIdx, lastIdx), hi = Math.max(srcIdx, lastIdx);
      const targets = [];
      for (let i = lo; i <= hi; i++) if (i !== srcIdx) targets.push(data[i]._hash);
      if (targets.length) this._fillCells(colKey, value, targets);
      this._positionFillHandle(); // collapse box back to the source cell
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  }

  _fillToEnd() {
    if (!this._activeCell) return;
    const colKey = this._activeCell.colKey;
    const data = this.state.filteredData;
    const srcIdx = data.findIndex((r) => r._hash === this._activeCell.hash);
    if (srcIdx === -1) return;
    const sv = data[srcIdx][colKey];
    const value = sv === undefined || sv === null ? "" : String(sv);
    const targets = [];
    for (let i = srcIdx + 1; i < data.length; i++) targets.push(data[i]._hash);
    if (targets.length) this._fillCells(colKey, value, targets);
  }

  // Fill `value` into the given rows of one column, recording each as an edit.
  _fillCells(colKey, value, targetHashes) {
    if (!colKey || !colKey.includes(":::")) return; // only property columns are editable
    const changes = [];
    targetHashes.forEach((hash) => {
      const row = this.state.data.find((r) => r._hash === hash);
      if (!row) return;
      const oldVal = row[colKey] !== undefined ? String(row[colKey]) : "";
      if (String(value) === oldVal) return;
      row[colKey] = String(value);
      this._commitEdit(row, colKey, String(value));
      changes.push({ hash, colKey, oldVal, newVal: String(value) });
    });
    if (changes.length) { this._pushHistory(changes); this._applyCellUpdates(changes); }
  }

  // Push fill edits into the grid in place (updateData by _hash, no
  // setData/setColumns) so the user's scroll position — both the row and the
  // current column — is preserved. Uniqueness depends on the whole column, so
  // it is recomputed and validation styles reapplied to the active rows.
  _applyCellUpdates(changes) {
    if (!this.grid || !changes || !changes.length) return Promise.resolve();
    const byHash = new Map();
    changes.forEach((c) => {
      const u = byHash.get(c.hash) || { _hash: c.hash };
      u[c.colKey] = c.newVal;
      byHash.set(c.hash, u);
    });
    this._buildUniquenessMaps();
    return this.grid
      .updateData(Array.from(byHash.values()))
      .then(() => {
        this.grid.getRows().forEach((r) => {
          r.reformat();
          this._applyRowValidationStyles(r);
        });
        this._positionFillHandle();
      })
      .catch(() => { });
  }

  // ---------------- checkbox multi-selection ----------------
  _visibleHashes() {
    try { return this.grid.getRows("active").map((r) => r.getData()._hash); }
    catch (e) { return []; }
  }
  _toggleAllChecks(on) {
    const hashes = this._visibleHashes(); // respects current filters
    if (on) hashes.forEach((h) => this._checked.add(h));
    else hashes.forEach((h) => this._checked.delete(h));
    this._repaintChecks();
    this._pushCheckedTo3D();
  }
  _repaintChecks() {
    if (!this.grid) return;
    try {
      this.grid.getRows("active").forEach((r) => {
        const c = r.getCell("_sel");
        const box = c && c.getElement().querySelector("input");
        if (box) box.checked = this._checked.has(r.getData()._hash);
      });
    } catch (e) { /* grid mid-render */ }
    this._syncMasterCheck();
  }
  _syncMasterCheck() {
    const box = this._masterCheck;
    if (!box) return;
    const hashes = this._visibleHashes();
    const n = hashes.filter((h) => this._checked.has(h)).length;
    box.checked = n > 0 && n === hashes.length;
    box.indeterminate = n > 0 && n < hashes.length;
  }
  _pushCheckedTo3D() {
    this._syncMasterCheck();
    if (typeof this.onMultiSelect !== "function") return;
    // checked hashes -> GlobalIds via the currently loaded rows
    const want = this._checked;
    const guids = [];
    for (const row of this.state.data) {
      if (want.has(row._hash) && row._globalId) guids.push(row._globalId);
    }
    this._suppressSel = true;
    try { this.onMultiSelect(guids); }
    finally { setTimeout(() => (this._suppressSel = false), 0); }
  }
  // 3D selection cleared: clear highlight + checkboxes together
  clearExternalSelection() {
    this._selRows = new Set();
    if (this._checked.size) { this._checked.clear(); this._repaintChecks(); }
    this._markSelectedRow();
  }

  _markSelectedRow() {
    if (!this.grid) return;
    const sel = this._selRows || new Set();
    try {
      this.grid.getRows().forEach((row) => {
        const el = row.getElement();
        if (!el) return;
        if (sel.has(row.getData()._hash)) el.classList.add("qcp-row-selected");
        else el.classList.remove("qcp-row-selected");
      });
    } catch (e) { /* ignore */ }
  }

  // Highlight + scroll to one row by GlobalId (3D -> table sync).
  selectByGlobalId(guid) { return this.selectByGlobalIds([guid]); }

  // Highlight every row whose GlobalId is in the list, scroll to the first.
  // Does NOT hide other rows. Returns true if at least one matched.
  selectByGlobalIds(guids) {
    if (!this.grid || !guids || !guids.length) return false;
    const want = new Set(guids);
    try {
      const rows = this.grid.getRows();
      const matches = rows.filter((r) => want.has(r.getData()._globalId));
      if (!matches.length) return false;
      this._selRows = new Set(matches.map((r) => r.getData()._hash));
      // FULL mirror into the checkbox column (own pushes are loop-guarded)
      if (!this._suppressSel) {
        const keys = this._selRows;
        let same = keys.size === this._checked.size;
        if (same) for (const k of keys) if (!this._checked.has(k)) { same = false; break; }
        if (!same) { this._checked = new Set(keys); this._repaintChecks(); }
      }
      this._markSelectedRow();
      try { matches[0].scrollTo(); } catch (e) { /* ignore */ }
      return true;
    } catch (e) { return false; }
  }

  // ---------------- editing ----------------
  _onCellEdited(cell, colKey) {
    const newVal = String(cell.getValue() || "");
    // Tabulator was initialised on state.filteredData, whose row objects are the
    // SAME references as state.data (filtering keeps references). Tabulator has
    // already mutated that shared object by the time this fires, so reading the
    // old value from the row would give newVal → oldVal===newVal → the edit was
    // silently dropped (no model commit, no undo history). Ask Tabulator for the
    // value it tracked BEFORE this edit instead.
    const oldVal = String(cell.getOldValue() ?? "");
    const hash = cell.getData()._hash;
    const row = this.state.data.find((r) => r._hash === hash);
    if (!row) return;
    if (newVal === oldVal) return;

    row[colKey] = newVal;
    this._commitEdit(row, colKey, newVal);
    this._pushHistory([{ hash, colKey, oldVal, newVal }]);

    setTimeout(() => {
      cell.getRow().reformat();
      this._applyRowValidationStyles(cell.getRow());
    }, 0);
  }

  // Writes the new value into the model's entity text (modifications map).
  _commitEdit(row, colKey, newVal) {
    if (!colKey.includes(":::")) return;
    const [psetName, propName] = colKey.split(":::");
    const propId = this._findPropertyEntityId(row._elementId, psetName, propName);
    if (propId == null) {
      // P21 N2: no such property on this element: keep the value as an addition
      if (this._setAddition(row, colKey, newVal)) this.onDirty();
      return;
    }
    if (this._updatePropertyEntity(propId, newVal)) this.onDirty();
  }

  // An empty value drops the addition (undo back to "no property").
  _setAddition(row, colKey, value) {
    if (this._federated || isColumnLocked(colKey) || this._evidenceCols.has(colKey)) return false;
    const key = `${row._elementId}|${colKey}`;
    const v = value == null ? "" : String(value);
    if (v.trim() === "") return this.additions.delete(key);
    this.additions.set(key, { elementId: Number(row._elementId), globalId: row._globalId || "", colKey, value: v });
    return true;
  }

  // ---------------- Excel import (P21 N3) ----------------
  // Workbook -> plan for the shown class; nothing changes yet.
  planImport(workbook, XLSX) {
    if (!this.state.className || !this.model || this._federated) return null;
    const sheet = readPropertySheet(workbook, XLSX, OPEN_RULES);
    return planImportCore({
      sheet, className: this.state.className, rows: this.state.data, columns: this.state.columns,
      evidenceCols: this._evidenceCols, lockReason: explorerRules(isColumnLocked).lockReason,
      classOfGuid: (g) => this._guidClasses().get(g) || [],
      classOfId: (id) => this.model.entities.get(id)?.type || null,
    });
  }

  _guidClasses() {
    if (this._guidClassIndex) return this._guidClassIndex;
    const index = new Map();
    for (const [cls, ids] of Object.entries(this.model.classInstances || {})) {
      for (const id of ids) {
        const ent = this.model.entities.get(id);
        const g = ent ? String(parseArgs(ent.argsString)[0] || "").replace(/^'|'$/g, "") : "";
        if (!g) continue;
        const l = index.get(g) || [];
        if (!l.includes(cls)) l.push(cls);
        index.set(g, l);
      }
    }
    return (this._guidClassIndex = index);
  }

  // Applies a plan as ONE undo step; new columns join the added columns.
  applyImport(plan) {
    if (!plan || !plan.changes.length || this._federated) return 0;
    for (const key of plan.newColumns) this._addedCols.add(this.state.className, key);
    const newCols = this._addAddedColumns();
    const rowMap = new Map(this.state.data.map((r) => [r._hash, r]));
    const applied = [];
    for (const c of plan.changes) {
      const row = rowMap.get(c.hash);
      if (!row) continue;
      row[c.colKey] = c.newVal;
      this._commitEdit(row, c.colKey, c.newVal);
      applied.push(c);
    }
    this._pushHistory(applied);
    const appended = this._appendColumns(newCols);
    if (appended) appended.then(() => this._applyCellUpdates(applied)).catch(() => this._draw());
    else if (newCols.length) this._draw();
    else this._applyCellUpdates(applied);
    return applied.length;
  }

  getAdditions() {
    return [...this.additions.values()].map((a) => {
      const [pset, name] = a.colKey.split(":::");
      return { elementId: a.elementId, globalId: a.globalId, pset, name, value: a.value };
    });
  }

  // One pass over the property relations per model, then a map lookup per
  // cell (fill and Excel import touch thousands of cells). Same rules as the
  // scan it replaces: element -> "pset\u0000prop" -> property id, last wins.
  _findPropertyEntityId(elementId, psetName, propName) {
    if (!this._propIndex) this._propIndex = this._buildPropIndex();
    return this._propIndex.get(parseInt(elementId))?.get(psetName + "\u0000" + propName) ?? null;
  }

  _buildPropIndex() {
    const { entities, allRels } = this.model;
    const index = new Map();
    allRels.forEach((relId) => {
      const rel = entities.get(relId);
      const args = parseArgs(rel.argsString);
      if (args.length < 6) return;
      const relatedIds = args[4]
        .replace(/[()]/g, "")
        .split(",")
        .map((s) => parseInt(s.replace(/[^0-9]/g, "")))
        .filter((n) => !isNaN(n));
      const rootRef = entities.get(parseInt(args[5].replace(/[^0-9]/g, "")));
      const psetsToCheck = [];
      if (rootRef) {
        if (rootRef.type === "IFCPROPERTYSET" || rootRef.type === "IFCELEMENTQUANTITY")
          psetsToCheck.push(rootRef);
        else if (rootRef.type === "IFCPROPERTYSETDEFINITIONSET") {
          parseArgs(rootRef.argsString)[0]
            .replace(/[()]/g, "")
            .split(",")
            .map((s) => parseInt(s.replace(/[^0-9]/g, "")))
            .filter((n) => !isNaN(n))
            .forEach((id) => {
              const inner = entities.get(id);
              if (inner) psetsToCheck.push(inner);
            });
        }
      }

      psetsToCheck.forEach((psetEnt) => {
        const pArgs = parseArgs(psetEnt.argsString);
        const pName = pArgs[2] ? pArgs[2].replace(/^'|'$/g, "") : "";
        const propIdsStr =
          psetEnt.type === "IFCPROPERTYSET" && pArgs.length >= 5
            ? pArgs[4]
            : psetEnt.type === "IFCELEMENTQUANTITY" && pArgs.length >= 6
              ? pArgs[5]
              : "";
        if (!propIdsStr) return;
        propIdsStr
          .replace(/[()]/g, "")
          .split(",")
          .map((s) => parseInt(s.replace(/[^0-9]/g, "")))
          .filter((n) => !isNaN(n))
          .forEach((pId) => {
            const propEnt = entities.get(pId);
            if (!propEnt) return;
            const innerArgs = parseArgs(propEnt.argsString);
            const name = innerArgs[0] ? innerArgs[0].replace(/^'|'$/g, "") : "";
            if (!name) return;
            for (const id of relatedIds) {
              let m = index.get(id);
              if (!m) index.set(id, (m = new Map()));
              m.set(pName + "\u0000" + name, pId);
            }
          });
      });
    });
    return index;
  }

  _updatePropertyEntity(propId, newVal) {
    const propEnt = this.model.entities.get(propId);
    if (!propEnt) return false;
    const args = parseArgs(propEnt.argsString);
    const encoded = encodeIfcString(String(newVal));

    const writeAt = (idx) => {
      const valArg = args[idx];
      const match = valArg.match(/^([A-Z0-9_]+)\((.*)\)$/);
      let type = "",
        oldInner = valArg,
        hasQuotes = false;
      if (match) {
        type = match[1];
        oldInner = match[2];
        hasQuotes = oldInner.startsWith("'") && oldInner.endsWith("'");
      } else {
        hasQuotes = oldInner.startsWith("'") && oldInner.endsWith("'");
      }
      const cleanOld = decodeIfcString(hasQuotes ? oldInner.slice(1, -1) : oldInner);
      // Undo back to the original value must remove the pending STEP rewrite.
      // Otherwise the visible cell and exported/validated IFC disagree.
      if (cleanOld === String(newVal)) return this.modifications.delete(propId);
      const newInner = hasQuotes ? `'${encoded}'` : encoded;
      args[idx] = type ? `${type}(${newInner})` : newInner;
      this.modifications.set(propId, `#${propEnt.id}= ${propEnt.type}(${args.join(",")});`);
      return true;
    };

    // Write a value into a previously-empty ($) nominal value, inferring an
    // IfcValue wrapper type so it round-trips as valid IFC.
    const writeEmpty = (idx) => {
      const v = String(newVal).trim();
      if (v === "") return this.modifications.delete(propId); // undo to original $
      let typed;
      if (/^-?\d+$/.test(v)) typed = `IFCINTEGER(${v})`;
      else if (/^-?\d*\.\d+([eE][+-]?\d+)?$/.test(v)) typed = `IFCREAL(${v})`;
      else if (/^(true|\.t\.)$/i.test(v)) typed = `IFCBOOLEAN(.T.)`;
      else if (/^(false|\.f\.)$/i.test(v)) typed = `IFCBOOLEAN(.F.)`;
      else typed = `IFCLABEL('${encodeIfcString(v)}')`;
      args[idx] = typed;
      this.modifications.set(propId, `#${propEnt.id}= ${propEnt.type}(${args.join(",")});`);
      return true;
    };

    if (propEnt.type === "IFCPROPERTYSINGLEVALUE" && args.length >= 3) {
      if (args[2] === "$") return writeEmpty(2);
      return writeAt(2);
    }
    if (
      ["IFCQUANTITYLENGTH", "IFCQUANTITYAREA", "IFCQUANTITYVOLUME", "IFCQUANTITYCOUNT", "IFCQUANTITYWEIGHT", "IFCQUANTITYTIME"].includes(
        propEnt.type,
      ) &&
      args.length >= 4
    ) {
      return writeAt(3);
    }
    return false;
  }

  // ---------------- history ----------------
  _pushHistory(changes) {
    if (!changes || changes.length === 0) return;
    if (this.historyIndex < this.history.length - 1) {
      this.history.splice(this.historyIndex + 1);
    }
    this.history.push(changes);
    if (this.history.length > this.maxHistory) this.history.shift();
    else this.historyIndex++;
    this._emitHistory();
  }

  _applyChanges(changes, direction) {
    const rowMap = new Map();
    this.state.data.forEach((r) => rowMap.set(r._hash, r));
    changes.forEach((change) => {
      const row = rowMap.get(change.hash);
      if (!row) return;
      const val = direction === "undo" ? change.oldVal : change.newVal;
      row[change.colKey] = val;
      this._commitEdit(row, change.colKey, val);
      this._updateCellDOM(change.hash, change.colKey, val);
    });
  }

  _updateCellDOM(hash, colKey, val) {
    if (!this.grid) return;
    const trow = this.grid.getRows().find((r) => r.getData()._hash === hash);
    if (!trow) return;
    const update = { _hash: hash };
    update[colKey] = val;
    this.grid.updateData([update]).then(() => {
      trow.reformat();
      this._applyRowValidationStyles(trow);
    });
  }

  undo() {
    if (this.historyIndex < 0) return;
    this._applyChanges(this.history[this.historyIndex], "undo");
    this.historyIndex--;
    this._emitHistory();
  }

  redo() {
    if (this.historyIndex >= this.history.length - 1) return;
    this._applyChanges(this.history[this.historyIndex + 1], "redo");
    this.historyIndex++;
    this._emitHistory();
  }

  _emitHistory() {
    this.onHistoryChange({
      canUndo: this.editable && this.historyIndex >= 0,
      canRedo: this.editable && this.historyIndex < this.history.length - 1,
    });
  }

  // ---------------- filter / sort / search controls ----------------
  setFilter(colKey, valueSet) {
    if (!valueSet || valueSet.size === 0) delete this.state.filters[colKey];
    else this.state.filters[colKey] = valueSet;
    this._draw();
  }

  clearFilters() {
    this.state.filters = {};
    this.state.focusGuids = null;
    this.state.evidenceIds = null;
    this.state.evidenceLabel = "";
    this.state.globalSearch = "";
    this._selRows = new Set();
    // reset any active funnel indicators immediately
    try {
      this.mountEl.querySelectorAll(".qcp-hf-icon.qcp-hf-active").forEach((el) => el.classList.remove("qcp-hf-active"));
    } catch (e) { /* ignore */ }
    this._draw();
  }

  // 3D-selection focus: show only rows whose GlobalId is in the set (null clears).
  setFocusGuids(guids) {
    this.state.focusGuids = guids && guids.length ? new Set(guids) : null;
    this._draw();
  }

  setSort(colKey) {
    if (this.state.sort.col === colKey) {
      this.state.sort.dir = this.state.sort.dir === "asc" ? "desc" : "asc";
    } else {
      this.state.sort = { col: colKey, dir: "asc" };
    }
    this._draw();
  }

  setSearch(str) {
    this.state.globalSearch = String(str || "").toLowerCase();
    this._draw();
  }

  setFilterIssuesOnly(bool) {
    this.state.filterIssuesOnly = !!bool;
    this._draw();
  }

  // Distinct values for a column (for building a filter menu).
  getColumnValues(colKey) {
    const out = new Set();
    this.state.data.forEach((row) => {
      const v = row[colKey] !== undefined && row[colKey] !== "" ? row[colKey] : "(Empty)";
      out.add(v);
    });
    return Array.from(out).sort();
  }

  // ---------------- export ----------------
  isDirty() {
    return this.modifications.size > 0 || this.toDelete.size > 0 || this.additions.size > 0;
  }

  getModifiedIfc() {
    if (!this.model) return null;
    const meta = this.model.meta || {};
    const stmts = this.model.statements;

    const COMMENT = [
      "/******************************************************",
      "* IFC Operations with liteAECO.com",
      "* Action: IFC Audited. Values and attributes were changed",
      "******************************************************/",
    ].join("\n");

    // apply edits/deletions to a single DATA statement -> line string (or null)
    const applyMods = (raw) => {
      const s = raw.trim();
      if (s === "") return null;
      if (s.startsWith("#")) {
        const eq = s.indexOf("=");
        if (eq !== -1) {
          const id = parseInt(s.substring(1, eq).trim());
          if (!isNaN(id)) {
            if (this.toDelete.has(id)) return null;
            if (this.modifications.has(id)) return this.modifications.get(id);
          }
        }
      }
      return s + (s.endsWith(";") ? "" : ";");
    };

    // ---- split original tokens into header / data, if available ----
    let headerLines = null;
    let dataLines = null;
    if (stmts && stmts.length) {
      const dataIdx = stmts.findIndex((t) => t.trim().toUpperCase() === "DATA");
      if (dataIdx !== -1) {
        headerLines = stmts
          .slice(0, dataIdx)
          .map((t) => t.trim())
          .filter((t) => t !== "")
          .map((t) => t + ";");
        dataLines = [];
        for (let i = dataIdx + 1; i < stmts.length; i++) {
          const up = stmts[i].trim().toUpperCase();
          if (up === "ENDSEC" || up === "END-ISO-10303-21" || up === "") continue;
          const line = applyMods(stmts[i]);
          if (line) dataLines.push(line);
        }
      }
    }

    // ---- ensure a valid header (must contain FILE_SCHEMA for web-ifc) ----
    if (!headerLines || !headerLines.some((l) => /FILE_SCHEMA/i.test(l))) {
      const schema = (meta.schema || "IFC4").replace(/[()'\s]/g, "") || "IFC4";
      const name = String(meta.modelName || "model").replace(/'/g, "");
      const ts = String(meta.timestamp || new Date().toISOString()).replace(/'/g, "");
      const app = String(meta.application || "liteAECO").replace(/'/g, "");
      headerLines = [
        "ISO-10303-21;",
        "HEADER;",
        "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
        `FILE_NAME('${name}','${ts}',(''),(''),'${app}','liteAECO','');`,
        `FILE_SCHEMA(('${schema}'));`,
        "ENDSEC;",
      ];
    }

    // ---- rebuild DATA body from the entity map if tokens were unavailable ----
    if (!dataLines) {
      dataLines = [];
      if (this.model.entities && this.model.entities.size) {
        const ids = [...this.model.entities.keys()].sort((a, b) => a - b);
        for (const id of ids) {
          if (this.toDelete.has(id)) continue;
          if (this.modifications.has(id)) { dataLines.push(this.modifications.get(id)); continue; }
          const e = this.model.entities.get(id);
          if (e) dataLines.push(`#${id}= ${e.type}(${e.argsString});`);
        }
      }
    }

    if (!dataLines.length) return null;
    dataLines = this._writeAdditions(dataLines);

    return [
      ...headerLines,
      COMMENT,
      "DATA;",
      ...dataLines,
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n") + "\n";
  }

  // P21 N4: additions -> new properties through the prp writer (append to
  // the element's set, a new set, or a copy of a set shared with elements
  // that get no value, D73). Runs over the replayed lines, so rewritten
  // values and additions land in one file. -> the new data lines.
  _writeAdditions(dataLines) {
    this.lastAdditionReport = { written: 0, refused: [] };
    if (!this.additions.size) return dataLines;
    let maxId = 0;
    for (const l of dataLines) { const m = /^#(\d+)\s*=/.exec(l); if (m && +m[1] > maxId) maxId = +m[1]; }
    const index = indexModel(dataLines, maxId);
    const changes = this.getAdditions().map((a) => {
      const type = this._columnType(`${a.pset}:::${a.name}`);
      const bool = /^\.(T|F)\.$/i.exec(a.value.trim());
      const value = bool ? (bool[1].toUpperCase() === "T" ? "true" : "false") : a.value;
      return { guid: a.globalId, expressId: a.elementId, pset: a.pset, name: a.name, value, ...(type ? { type } : {}) };
    });
    const plan = planChanges(index, changes, PRP_RULES);
    const refused = [];
    const add = (list, reason) => list.forEach((x) => { const c = x.change || x; refused.push({ elementId: c.expressId, pset: c.pset, name: c.name, reason: x.reason || reason }); });
    add(plan.notFound, "not-found"); add(plan.locked, "locked"); add(plan.invalid, "invalid"); add(plan.ambiguous, "ambiguous");
    for (const g of plan.duplicateGuid) refused.push({ elementId: null, pset: "", name: g, reason: "duplicate" });
    const written = writeChanges(index, plan);
    this.lastAdditionReport = { written: written.stats.written, refused };
    const out = [];
    for (const l of dataLines) {
      const m = /^#(\d+)\s*=/.exec(l);
      out.push((m && written.modificationsMap.get(m[1])) || l);
    }
    return out.concat(written.generatedLines);
  }

  // Value type of a column where other elements already have the property
  // (FireRating stays a label when "60" is typed); null: inferred from the value.
  _columnType(colKey) {
    if (!this._propIndex) this._propIndex = this._buildPropIndex();
    const key = colKey.replace(":::", "\u0000");
    for (const m of this._propIndex.values()) {
      const id = m.get(key);
      if (id == null) continue;
      const ent = this.model.entities.get(id);
      const t = ent && /^\s*([A-Z0-9_]+)\s*\(/i.exec(parseArgs(ent.argsString)[2] || "");
      const type = t ? t[1].toUpperCase() : null;
      return PRP_TYPES.includes(type) ? type : null;
    }
    return null;
  }

  // Rows as plain objects with friendly keys (pset/prop split kept as-is).
  getExportRows() {
    return this.state.filteredData.map((row) => {
      const o = { "#": row._hash, GlobalId: row._globalId, Name: row._elementName };
      this.state.columns.slice(3).forEach((c) => {
        o[c] = row[c] !== undefined ? row[c] : "";
      });
      return o;
    });
  }

  // Recompute height after the mount becomes visible / resizes (e.g. when
  // the explorer view is shown). Uses the parent container's height.
  resize() {
    if (!this.grid || !this.mountEl) return;
    const parent = this.mountEl.parentElement;
    const h = Math.max((parent && parent.clientHeight) || this.mountEl.clientHeight || 0, 400);
    this.mountEl.style.height = h + "px";
    try {
      this.grid.setHeight(h + "px");
    } catch (e) {
      /* ignore */
    }
  }

  // ---------------- lifecycle ----------------
  _resetEdits() {
    this.modifications = new Map();
    this.toDelete = new Set();
    this.additions = new Map();
    this.history = [];
    this.historyIndex = -1;
    this._emitHistory();
  }

  destroy() {
    if (this.grid) {
      try {
        this.grid.destroy();
      } catch (e) {
        /* ignore */
      }
      this.grid = null;
    }
  }
}

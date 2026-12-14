// qcp-import.js: Import Excel into the Attributes Explorer (P21 N3).
//
// Role:     turns a workbook (Attributes Explorer export or Property
//           Manager export, read by prp-sheet.js) into cell changes for the
//           IFC class shown in the explorer table, plus a report.
// Match:    Global ID first, Element ID as fallback and tie breaker (D67).
// Rules:    attributes are not a property set; prp-rules.js (D74) and the
//           table locks apply; locked columns are never written, and the
//           report lists one only when the file changes a value in it (an
//           export always carries the attributes and quantities).
// Values:   an empty Excel cell never clears a value; numbers and booleans
//           equal to the cell (3 vs "3.0", TRUE vs ".T.") are no change.
// Pure:     no DOM; qcp-audittable.js applies the plan as one undo step.
//
//   explorerRules(isColumnLocked) -> rules for readPropertySheet
//   planImport({ sheet, className, rows, columns, evidenceCols, lockReason, classOfGuid, classOfId })
//     sheet: read with OPEN_RULES so locked columns reach the plan
//     -> { changes: [{ hash, colKey, oldVal, newVal }], newColumns, report }

import { PRP_RULES } from "./prp-rules.js";

export const QCP_IMPORT_BUILD = 1;

export const OPEN_RULES = { ...PRP_RULES, lockReason: () => null };

export function explorerRules(isColumnLocked = () => false) {
  const lockReason = (pset, name) => {
    if (String(pset ?? "").trim().toLowerCase() === "attributes") return "attributes";
    return PRP_RULES.lockReason(pset, name) || (isColumnLocked(`${pset}:::${name}`) ? "name" : null);
  };
  return { ...PRP_RULES, lockReason };
}

// Excel value -> the text the table shows and writes.
export function valueText(v) {
  if (v === true) return ".T.";
  if (v === false) return ".F.";
  return String(v ?? "").trim();
}

const BOOL_T = /^(\.t\.|true)$/i, BOOL_F = /^(\.f\.|false)$/i;
export function sameValue(oldVal, newVal) {
  const a = String(oldVal ?? "").trim(), b = String(newVal ?? "").trim();
  if (a === b) return true;
  if ((BOOL_T.test(a) && BOOL_T.test(b)) || (BOOL_F.test(a) && BOOL_F.test(b))) return true;
  const na = Number(a), nb = Number(b);
  return a !== "" && b !== "" && Number.isFinite(na) && Number.isFinite(nb) && na === nb;
}

export function planImport({ sheet, className, rows = [], columns = [], evidenceCols = [],
  lockReason = () => null, classOfGuid = () => [], classOfId = () => null } = {}) {
  const cls = String(className || "").toUpperCase();
  const byGuid = new Map(), byId = new Map();
  for (const r of rows) {
    if (r._globalId) { const l = byGuid.get(r._globalId) || []; l.push(r); byGuid.set(r._globalId, l); }
    byId.set(Number(r._elementId), r);
  }
  const colByUpper = new Map();
  const missing = new Set([...evidenceCols].map(String));
  for (const c of columns) if (String(c).includes(":::") && !missing.has(c)) colByUpper.set(String(c).toUpperCase(), c);

  const changes = [], newColumns = [], notFound = [], duplicate = [];
  let matched = 0, otherClass = 0, unchanged = 0;
  const changedElements = new Set();
  const lockedChanged = new Map(); // "PSET:::NAME" -> { pset, name, reason }
  const label = (s) => ({ guid: s.guid, expressId: s.expressId, ifcClass: s.ifcClass, name: s.name });

  for (const s of sheet?.rows || []) {
    let row = null;
    if (s.guid) {
      const list = byGuid.get(s.guid) || [];
      if (list.length === 1) row = list[0];
      else if (list.length > 1) {
        row = list.find((r) => Number(r._elementId) === Number(s.expressId)) || null;
        if (!row) { duplicate.push(label(s)); continue; }
      } else {
        const classes = classOfGuid(s.guid) || [];
        if (classes.length && !classes.includes(cls)) otherClass++; else notFound.push(label(s));
        continue;
      }
    } else {
      row = byId.get(Number(s.expressId)) || null;
      if (!row) {
        const c = classOfId(Number(s.expressId));
        if (c && c !== cls) otherClass++; else notFound.push(label(s));
        continue;
      }
    }
    matched++;
    for (const p of s.props) {
      const want = `${p.pset}:::${p.name}`;
      const reason = lockReason(p.pset, p.name);
      if (reason) {
        const cur = colByUpper.get(want.toUpperCase());
        const nv = valueText(p.value), ov = cur && row[cur] != null ? String(row[cur]) : "";
        if (nv !== "" && !sameValue(ov, nv) && !lockedChanged.has(want.toUpperCase()))
          lockedChanged.set(want.toUpperCase(), { pset: p.pset, name: p.name, reason });
        continue;
      }
      let colKey = colByUpper.get(want.toUpperCase());
      if (!colKey) {
        colKey = newColumns.find((c) => c.toUpperCase() === want.toUpperCase()) || want;
        if (!newColumns.includes(colKey)) newColumns.push(colKey);
      }
      const newVal = valueText(p.value);
      const oldVal = row[colKey] === undefined || row[colKey] === null ? "" : String(row[colKey]);
      if (newVal === "" || sameValue(oldVal, newVal)) { unchanged++; continue; }
      changes.push({ hash: row._hash, colKey, oldVal, newVal });
      changedElements.add(row._hash);
    }
  }
  // a column only counts as new when a change lands in it
  const used = new Set(changes.map((c) => c.colKey));
  const keptNew = newColumns.filter((c) => used.has(c));
  return {
    changes, newColumns: keptNew,
    report: {
      elements: sheet?.rows?.length || 0, matched, changedElements: changedElements.size,
      values: changes.length, unchanged, newColumns: keptNew.length,
      notFound, duplicate, otherClass,
      noId: sheet?.errors?.length || 0, lockedColumns: [...(sheet?.locked || []), ...lockedChanged.values()],
      skippedSheets: sheet?.skippedSheets || [],
    },
  };
}

// js/webifc/prp-sheet.js
// Copied from js/ifc/ifc-property-spreadsheet.js (Property Manager) on
// 2026-12-09 for IFCScope P21 (Add properties). js/ifc/ belongs to the
// Property Manager and is never edited from IFCScope: port wanted fixes
// here by hand.
// Changes: ES module; rows keep the Global ID and match by it first,
// Element ID only as fallback (D67); bad rows, locked columns and sheets
// without ids are listed instead of stopping the import; rules from
// prp-rules.js (D74).
//
// Contract: row 1 property set names, row 2 property names. Id columns are
// found by their row 2 header ("IFC Class", "Global ID", "Element ID",
// "Element Name", "Model"); every other column with a set and a name holds
// values. Fits the Property Manager export (values from column 5) and the
// Attributes Explorer export (no Element ID, values from column 4, P21 N3).
// Sheets "INFO" and "Findings" are skipped.

import { PRP_RULES } from "./prp-rules.js";

export const PRP_BUILD = 3; // v3: value columns by header name (Explorer export); v2: importReport
const ID_HEADERS = ["IFC Class", "Global ID", "Element ID", "Element Name", "Model"];
const SKIP_SHEETS = new Set(["INFO", "Findings"]);

// workbook + SheetJS -> { rows, errors, locked, skippedSheets }.
// rows: [{ guid, expressId, ifcClass, name, props: [{ pset, name, value }] }]
// errors: [{ sheet, row (1-based sheet row), reason: "no-id" }]
export function readPropertySheet(workbook, XLSX, rules = PRP_RULES) {
  const merged = new Map();
  const errors = [], locked = [], skippedSheets = [];
  const lockedSeen = new Set();
  for (const sheetName of workbook.SheetNames) {
    if (SKIP_SHEETS.has(sheetName)) continue;
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: "" });
    if (rows.length < 3) { if (rows.length) skippedSheets.push(sheetName); continue; }
    const sets = rows[0], headers = rows[1].map((h) => String(h ?? "").trim());
    const idCol = headers.indexOf("Element ID"), guidCol = headers.indexOf("Global ID");
    if (idCol < 0 && guidCol < 0) { skippedSheets.push(sheetName); continue; }
    const classCol = headers.indexOf("IFC Class"), nameCol = headers.indexOf("Element Name");
    const idCols = new Set(headers.map((h, i) => (ID_HEADERS.includes(h) ? i : -1)).filter((i) => i >= 0));

    // Value columns: set and name present, not locked (locked listed once).
    const columns = [];
    for (let col = 0; col < headers.length; col++) {
      if (idCols.has(col)) continue;
      const pset = String(sets[col] ?? "").trim(), name = headers[col];
      if (!pset || !name) continue;
      const reason = rules.lockReason(pset, name);
      if (reason) {
        const key = pset + "\u0000" + name;
        if (!lockedSeen.has(key)) { lockedSeen.add(key); locked.push({ pset, name, reason }); }
        continue;
      }
      columns.push({ col, pset, name });
    }

    rows.slice(2).forEach((row, i) => {
      if (row.every((v) => v === "" || v == null)) return;
      const guid = guidCol < 0 ? "" : String(row[guidCol] ?? "").trim();
      const idNum = idCol < 0 ? NaN : Number(row[idCol]);
      const expressId = Number.isSafeInteger(idNum) && idNum > 0 ? idNum : null;
      if (!guid && expressId === null) { errors.push({ sheet: sheetName, row: i + 3, reason: "no-id" }); return; }
      const key = guid || "#" + expressId;
      const entry = merged.get(key) || { guid, expressId,
        ifcClass: classCol < 0 ? "" : String(row[classCol] ?? "").trim(),
        name: nameCol < 0 ? "" : String(row[nameCol] ?? "").trim(), props: [] };
      for (const c of columns) {
        const value = row[c.col];
        if (value === "" || value === undefined || value === null) continue;
        entry.props.push({ pset: c.pset, name: c.name, value });
      }
      if (entry.props.length) merged.set(key, entry);
    });
  }
  return { rows: Array.from(merged.values()), errors, locked, skippedSheets };
}

// Sheet rows -> pending changes (prp-write-core change shape).
export function sheetChanges(rows) {
  const out = [];
  for (const r of rows) for (const p of r.props) {
    out.push({ guid: r.guid, expressId: r.expressId, pset: p.pset, name: p.name, value: p.value, source: "excel" });
  }
  return out;
}

// Excel import report (R4). sheet: readPropertySheet result; changes:
// sheetChanges(sheet.rows); results: prp-write-core matchChanges, same order.
// Counts are per element (sheet row merged by id), values per change.
// accepted: the changes to add to the pending list, with the express id
// found in the file (it breaks GlobalId ties at save time).
export function importReport(sheet, changes, results) {
  const keyOf = (c) => (c.guid ? "g:" + c.guid : "#" + c.expressId);
  const state = new Map(); // element key -> "ok" | "not-found" | "duplicate"
  const accepted = [];
  let invalidValues = 0, lockedValues = 0;
  changes.forEach((c, i) => {
    const r = results[i] || { status: "invalid" };
    const k = keyOf(c);
    if (r.status === "ok") {
      state.set(k, "ok");
      accepted.push({ ...c, expressId: r.elementId });
    } else if (r.status === "not-found" || r.status === "duplicate") {
      if (!state.has(k)) state.set(k, r.status);
    } else if (r.status === "locked") lockedValues++;
    else invalidValues++;
  });
  const pick = (status) => sheet.rows.filter((row) => state.get(keyOf(row)) === status)
    .map((row) => ({ guid: row.guid, expressId: row.expressId, ifcClass: row.ifcClass, name: row.name }));
  return {
    elements: sheet.rows.length,
    found: [...state.values()].filter((s) => s === "ok").length,
    notFound: pick("not-found"),
    duplicate: pick("duplicate"),
    noId: sheet.errors.length,
    lockedColumns: sheet.locked,
    skippedSheets: sheet.skippedSheets,
    lockedValues, invalidValues,
    values: accepted.length,
    accepted,
  };
}

// Same two-header layout as the Property Manager export (unchanged copy).
export function sheetRows(rows) {
  const keys = Array.from(new Set(rows.flatMap((row) => Object.keys(row.props)))).sort();
  const psetRow = ["Property Set", "Property Set", "Property Set", "Property Set", ...keys.map((key) => key.split(":::")[0])];
  const header = ["IFC Class", "Global ID", "Element ID", "Element Name", ...keys.map((key) => key.split(":::").slice(1).join(":::"))];
  return [psetRow, header, ...rows.map((row) => [row.cls, row.g, row.i, row.n, ...keys.map((key) => row.props[key] ?? "")])];
}

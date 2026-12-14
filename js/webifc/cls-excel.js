// ============================================================
// cls-excel.js — Clash detection: Excel export / import (C5)
import { projectInfoRows, appendContactsSheet } from "./coo-excel-info.js";
export { appendContactsSheet };   // panel needs it for the project-mode dual write
// ------------------------------------------------------------
// Export (styled, ext-excel conventions, needs the style-capable
// SheetJS bundle already loaded by the app):
//   INFO    — project, date, "Last run" line, sets overview (pair,
//             tolerance, ranAt, counts, stale note)
//   MATRIX  — models × models lower-triangle grid, open/total
//   CLASHES — one row per clash: pair key, clash key, model /
//             class / GlobalId per side, priority, depth mm,
//             volume, center XYZ, method, relation, status, comment,
//             zone (names of the zones holding the clash centre,
//             opts.zoneOf(c, set); empty without zones), issues (the
//             issue numbers linked to the clash; opts.issueOf(pairKey,
//             key) -> list, default: the live issue core)
//   STRUCTURE - Structure check findings (P10 A11), only when the store
//             holds a Structure check: kind, storey, both sides, the
//             measurements, issues (rows from cls-excel-structure.js);
//             INFO gets one overview line per ARC x STR pair
//
// Import: reads the CLASHES sheet and applies STATUS + COMMENT
// by (Pair Key, Clash Key) through store.applyImportedStatuses —
// geometry columns are ignored on purpose (the app re-runs are
// the truth; Excel is the review medium). The STRUCTURE sheet is
// not read back (Release 1).
// ============================================================

import { splitPairKey, pairKeyOf, setCounts, CLS_STATUSES } from "./cls-store.js";
import { sortedPairKey } from "./cls-engine.js";
import { priorityOf } from "./cls-panel.js";
import { BUILTIN_RULES } from "./cls-rules.js";
import { clashTypeOf, CLASH_TYPE_NAMES } from "./cls-type.js";
import { lastRunLine } from "./cls-last-run.js";
import { issueCell, liveIssueOf, structureInfoRows, structureSheetRows, STRUCTURE_WIDTHS } from "./cls-excel-structure.js";

export const CLS_BUILD = 13; // v13: MATRIX diagonal shows a model against itself (clash within one model); v12: INFO pair table "Excluded names" column (last column; terms of each pair's run); v11: Issues column (linked issue numbers, opts.issueOf), STRUCTURE sheet and INFO lines for Structure check findings (cls-excel-structure.js, P10 A11); v10: Zone column (zone names from the panel, opts.zoneOf, zones plan S5; export only); v9: "Last run: <date> - <pairs, clashes, duration>" line in INFO; v8: Type column (clash type, cls-type.js) after Weight; v7: Priority from depth + class-pair weight, Weight column; v6: Rule column uses the current rule list (custom names); v5: Expected status count (INFO) and Rule column; v4: Relation column (crossing / A inside B / B inside A / duplicate)

// Relation column text (export only, never read back on import).
// Empty = unknown: box-only result or a run before engine v17.
function relationLabel(c) {
  if (c.relation === "crossing") return "crossing";
  if (c.relation === "embedded") return c.inner === "a" ? "A inside B" : c.inner === "b" ? "B inside A" : "embedded";
  if (c.relation === "duplicate") return "duplicate";
  return "";
}
// Zone column: zone names, "" when no zone holds the clash or no zoneOf.
function zoneCell(zoneOf, c, set) {
  return typeof zoneOf === "function" ? String(zoneOf(c, set) || "") : "";
}
// Issues column: "#12, #15 (closed)", empty without issues or issueOf.
function issuesCell(issueOf, set, c) {
  return typeof issueOf === "function" ? issueCell(issueOf(set.pairKey, c.key)) : "";
}
// Priority + Weight columns (step 5): the priority the clash list shows
// (depth shifted by the class-pair weight) and the weight that applied
// (High / Medium / Low; Medium also when no weight row matches).
function prioCells(store, c, set) {
  const sev = store?.severityOf?.(c, set);
  if (!sev) return [priorityOf(c.depth), "Medium"];
  return [sev.priority, sev.weight === "high" ? "High" : sev.weight === "low" ? "Low" : "Medium"];
}
// Rule column: the rule's name as stored (built-in names in English, the
// data language, like statuses); empty for statuses set by people. A rule
// deleted since shows its id. Export only.
function ruleLabel(c, store) {
  if (!c.rule) return "";
  const r = store?.ruleById?.(c.rule) || BUILTIN_RULES.find((x) => x.id === c.rule);
  return r?.name || c.rule;
}

const HDR ="FF1E3A8A"; // header fill (ext dark blue family)
const HDR_FONT = { color: { rgb: "FFFFFFFF" }, bold: true };

function styleHeaderRow(XLSX, ws, cols, r = 0) {
  for (let c = 0; c < cols; c++) {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (!ws[addr]) continue;
    ws[addr].s = { fill: { fgColor: { rgb: HDR } }, font: HDR_FONT };
  }
}

// INFO line for the whole run (English, like the rest of the sheet).
// Returns [] when the store knows no run date at all.
function lastRunRows(store, sets) {
  const newestPair = Math.max(0, ...sets.map((s) => +s.ranAt || 0));
  const line = lastRunLine(store.getLastRun?.(), undefined, newestPair);
  return line ? [[line]] : [];
}

export function buildClashWorkbook(store, XLSX, { projectName = "", cde = null, zoneOf = null, issueOf = liveIssueOf() } = {}) {
  const wb = XLSX.utils.book_new();
  const sets = store.listSets();
  const alnSets = store.listStructureSets?.() || [];

  // ---------- INFO ----------
  const pairHeader = ["Pair", "Tolerance (mm)", "Engine", "Class-pair skips", "Last run", "Total", "New", "Active", "Accepted", "Expected", "Resolved", "Excluded names"];
  const info = [
    ["liteAECO — Clash Detection Export"],
    // Project mode: row 2 is the sniffable identifier (same contract as
    // "Org Chart Data"), followed by the federation identity. The hub and
    // any later session can tell WHAT this report is and WHICH exact
    // model versions produced it, independent of the file name.
    ...(cde ? [["Clash Report"], ["Federation:", cde.federationName || "", cde.federationId || ""]] : []),
    // when the results were made; below the sniffed rows (hub-models
    // reads rows 1-2 by position). Older results without a run record
    // fall back to the newest pair date.
    ...lastRunRows(store, sets),
    ...projectInfoRows(),
    [],
    pairHeader,
  ];
  // header row index depends on projectInfoRows() length (client / number
  // rows are optional): compute it, never hardcode it
  const pairHeaderRow = info.length - 1;
  for (const s of sets) {
    const { a, b } = splitPairKey(s.pairKey);
    const c = setCounts(s);
    info.push([
      a + "  ×  " + b,
      Math.round((s.tolerance || 0) * 1000),
      "v" + (s.engine || 1),
      s.skipPairs ? "yes" : "no",
      s.ranAt ? new Date(s.ranAt).toISOString() : "",
      c.total, c.New, c.Active, c.Accepted, c.Expected, c.Resolved,
      // name / type terms of the pair's run (cls-names.js; "" = none)
      (s.excludedNames || []).join(", "),
    ]);
  }

  // Structure check pairs (A11): one line each, under the clash pairs.
  let alnHeaderRow = -1, alnHeaderLen = 0;
  if (alnSets.length) {
    const ov = structureInfoRows(alnSets);
    info.push([], ov.header, ...ov.rows);
    alnHeaderRow = info.length - 1 - ov.rows.length;
    alnHeaderLen = ov.header.length;
  }

  // MODELS: the file IDENTITY each result was produced from. Size and the
  // file date are what tells a reviewer (or a later session) whether the
  // model has been updated since the run — the same fingerprint the app
  // uses to flag a pair as stale.
  const seen = new Map();
  for (const s of [...sets, ...alnSets]) {
    for (const fp of [s.modelA, s.modelB, s.arc, s.str]) {
      if (!fp?.fileName || seen.has(fp.fileName)) continue;
      seen.set(fp.fileName, { fp, ranAt: s.ranAt });
    }
  }
  info.push([], ["Models used in these results"]);
  info.push(["File name", "Size (bytes)", "File date", "Tested on"]);
  const modelHeaderRow = info.length - 1;
  for (const [name, { fp, ranAt }] of seen) {
    info.push([
      name,
      fp.size ?? "",
      fp.lastModified ? new Date(fp.lastModified).toISOString() : "",
      ranAt ? new Date(ranAt).toISOString() : "",
    ]);
  }

  // Project mode: content fingerprints of the models this report was
  // built on (the id the whole CDE uses). A later scan compares these
  // against the current versions -> "built on older models".
  let fpHeaderRow = -1;
  if (cde && Array.isArray(cde.fingerprints) && cde.fingerprints.length) {
    info.push([], ["Model fingerprints (report built on)"]);
    info.push(["Path", "Tag", "Fingerprint"]);
    fpHeaderRow = info.length - 1;
    for (const f of cde.fingerprints) info.push([f.path || "", f.tag || "", f.fp || ""]);
  }

  const wsInfo = XLSX.utils.aoa_to_sheet(info);
  wsInfo["!cols"] = [{ wch: 70 }, { wch: 14 }, { wch: 8 }, { wch: 16 }, { wch: 22 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 10 }, { wch: 10 }];
  styleHeaderRow(XLSX, wsInfo, pairHeader.length, pairHeaderRow);
  styleHeaderRow(XLSX, wsInfo, 4, modelHeaderRow);
  if (fpHeaderRow >= 0) styleHeaderRow(XLSX, wsInfo, 3, fpHeaderRow);
  if (alnHeaderRow >= 0) styleHeaderRow(XLSX, wsInfo, alnHeaderLen, alnHeaderRow);
  XLSX.utils.book_append_sheet(wb, wsInfo, "INFO");

  // ---------- MATRIX (lower triangle, open/total) ----------
  const names = [...new Set(sets.flatMap((s) => {
    const { a, b } = splitPairKey(s.pairKey);
    return [a, b];
  }))].sort();
  const matrix = [["", ...names]];
  for (let i = 0; i < names.length; i++) {
    const row = [names[i]];
    for (let j = 0; j < names.length; j++) {
      // diagonal: a model against itself (clash within one model), when run
      if (j > i) { row.push(""); continue; }
      const set = sets.find((s) => {
        const { a, b } = splitPairKey(s.pairKey);
        return (a === names[i] && b === names[j]) || (a === names[j] && b === names[i]);
      });
      row.push(set ? (() => { const c = setCounts(set); return `${c.open}/${c.total}`; })() : "");
    }
    matrix.push(row);
  }
  const wsMx = XLSX.utils.aoa_to_sheet(matrix);
  wsMx["!cols"] = [{ wch: 45 }, ...names.map(() => ({ wch: 14 }))];
  styleHeaderRow(XLSX, wsMx, names.length + 1, 0);
  XLSX.utils.book_append_sheet(wb, wsMx, "MATRIX");

  // ---------- CLASHES ----------
  const header = [
    "ID", "Status", "Comment",
    "Model A", "Class A", "Name A", "Type A", "Level A", "GlobalId A",
    "Model B", "Class B", "Name B", "Type B", "Level B", "GlobalId B",
    "Priority", "Weight", "Type", "Depth (mm)", "Volume (m3)",
    "Center X", "Center Y", "Center Z",
    "Method", "Relation", "Rule", "Zone", "Issues",
    "Pair Key", "Clash Key", // technical, kept for exact re-import; last so reviewers see people-facing columns first
  ];
  const rows = [header];
  for (const s of sets) {
    const { a, b } = splitPairKey(s.pairKey);
    for (const c of s.clashes.values()) {
      rows.push([
        c.num || "", c.status || "New", c.comment || "",
        a, c.a.cls || "", c.a.name || "", c.a.type || "", c.a.storey || "", c.a.guid || "",
        b, c.b.cls || "", c.b.name || "", c.b.type || "", c.b.storey || "", c.b.guid || "",
        ...prioCells(store, c, s), CLASH_TYPE_NAMES[clashTypeOf(c)],
        Math.round((c.depth || 0) * 1000),
        Number((c.volume || 0).toFixed(4)),
        Number((c.center?.[0] ?? 0).toFixed(3)),
        Number((c.center?.[1] ?? 0).toFixed(3)),
        Number((c.center?.[2] ?? 0).toFixed(3)),
        c.method === "tri" ? "geometry" : "box only", relationLabel(c), ruleLabel(c, store), zoneCell(zoneOf, c, s),
        issuesCell(issueOf, s, c),
        s.pairKey, c.key,
      ]);
    }
  }
  const wsCl = XLSX.utils.aoa_to_sheet(rows);
  wsCl["!cols"] = [
    { wch: 7 }, { wch: 10 }, { wch: 40 },
    { wch: 30 }, { wch: 16 }, { wch: 26 }, { wch: 20 }, { wch: 12 }, { wch: 24 },
    { wch: 30 }, { wch: 16 }, { wch: 26 }, { wch: 20 }, { wch: 12 }, { wch: 24 },
    { wch: 9 }, { wch: 9 }, { wch: 16 }, { wch: 11 }, { wch: 11 },
    { wch: 10 }, { wch: 10 }, { wch: 10 },
    { wch: 10 }, { wch: 12 }, { wch: 40 }, { wch: 24 }, { wch: 22 },
    { wch: 55 }, { wch: 48 },
  ];
  // Status column: data validation dropdown so reviewers pick valid values
  if (rows.length > 1) {
    wsCl["!dataValidation"] = [{
      sqref: "B2:B" + rows.length,
      type: "list", allowBlank: true, formula1: '"' + CLS_STATUSES.join(",") + '"',
    }];
  }
  wsCl["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, rows.length - 1), c: header.length - 1 } }) };
  wsCl["!freeze"] = { xSplit: 3, ySplit: 1 };
  styleHeaderRow(XLSX, wsCl, header.length, 0);
  XLSX.utils.book_append_sheet(wb, wsCl, "CLASHES");

  // ---------- STRUCTURE (P10 A11) ----------
  if (alnSets.length) {
    const srows = structureSheetRows(alnSets, { issueOf });
    const wsSt = XLSX.utils.aoa_to_sheet(srows);
    wsSt["!cols"] = STRUCTURE_WIDTHS.map((wch) => ({ wch }));
    if (srows.length > 1) {
      wsSt["!dataValidation"] = [{
        sqref: "B2:B" + srows.length,
        type: "list", allowBlank: true, formula1: '"' + CLS_STATUSES.join(",") + '"',
      }];
    }
    wsSt["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, srows.length - 1), c: srows[0].length - 1 } }) };
    wsSt["!freeze"] = { xSplit: 4, ySplit: 1 };
    styleHeaderRow(XLSX, wsSt, srows[0].length, 0);
    XLSX.utils.book_append_sheet(wb, wsSt, "STRUCTURE");
  }

  return wb;
}

export function exportClashWorkbook(store, XLSX, opts = {}) {
  const wb = buildClashWorkbook(store, XLSX, opts);
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
  const name = `${stamp}_${opts.projectName ? opts.projectName + "_" : ""}clash-report.xlsx`;
  appendContactsSheet(wb, XLSX);
  XLSX.writeFile(wb, name, { compression: true });
  return name;
}

// ------------------------------------------------------------
// import: CLASHES sheet -> [{pairKey, clashKey, status, comment}]
// ------------------------------------------------------------
// CSV fallback for low-memory machines: same columns as the CLASHES
// sheet, written as text (no cell objects), UTF-8 BOM for umlauts.
export function exportClashCsv(store, { zoneOf = null, issueOf = liveIssueOf() } = {}) {
  const header = [
    "ID", "Status", "Comment",
    "Model A", "Class A", "Name A", "Type A", "Level A", "GlobalId A",
    "Model B", "Class B", "Name B", "Type B", "Level B", "GlobalId B",
    "Priority", "Weight", "Type", "Depth (mm)", "Volume (m3)", "Center X", "Center Y", "Center Z", "Method", "Relation", "Rule", "Zone", "Issues",
    "Pair Key", "Clash Key",
  ];
  const escCsv = (v) => {
    const t = v == null ? "" : String(v);
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const parts = [header.map(escCsv).join(",")];
  let rows = 0;
  for (const s of store.listSets()) {
    const { a, b } = splitPairKey(s.pairKey);
    for (const c of s.clashes.values()) {
      parts.push([
        c.num || "", c.status || "New", c.comment || "",
        a, c.a.cls || "", c.a.name || "", c.a.type || "", c.a.storey || "", c.a.guid || "",
        b, c.b.cls || "", c.b.name || "", c.b.type || "", c.b.storey || "", c.b.guid || "",
        ...prioCells(store, c, s), CLASH_TYPE_NAMES[clashTypeOf(c)], Math.round((c.depth || 0) * 1000), Number((c.volume || 0).toFixed(4)),
        Number((c.center?.[0] ?? 0).toFixed(3)), Number((c.center?.[1] ?? 0).toFixed(3)), Number((c.center?.[2] ?? 0).toFixed(3)),
        c.method === "tri" ? "geometry" : "box only", relationLabel(c), ruleLabel(c, store), zoneCell(zoneOf, c, s),
        issuesCell(issueOf, s, c),
        s.pairKey, c.key,
      ].map(escCsv).join(","));
      rows++;
    }
  }
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const fname = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_clash-report.csv`;
  const blob = new Blob(["\uFEFF" + parts.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const aEl = document.createElement("a");
  aEl.href = URL.createObjectURL(blob);
  aEl.download = fname;
  document.body.appendChild(aEl);
  aEl.click();
  setTimeout(() => { URL.revokeObjectURL(aEl.href); aEl.remove(); }, 0);
  return { fname, rows };
}

export async function importClashWorkbook(store, XLSX, file) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const ws = wb.Sheets["CLASHES"];
  if (!ws) throw new Error('Sheet "CLASHES" not found in the file.');
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
  if (!aoa.length) return { applied: 0, unknown: 0, unchanged: 0, invalidStatus: 0 };

  const head = aoa[0].map((h) => String(h).trim().toLowerCase());
  const col = (label) => head.indexOf(label.toLowerCase());
  const iPair = col("Pair Key");
  const iKey = col("Clash Key");
  const iStatus = col("Status");
  const iComment = col("Comment");
  const iMA = col("Model A"), iMB = col("Model B");
  const iGA = col("GlobalId A"), iGB = col("GlobalId B");
  const canExact = iPair >= 0 && iKey >= 0;
  const canByGuid = iMA >= 0 && iMB >= 0 && iGA >= 0 && iGB >= 0;
  if (!canExact && !canByGuid)
    throw new Error("CLASHES sheet needs either Pair Key + Clash Key, or Model A/B + GlobalId A/B columns.");
  if (iStatus < 0 && iComment < 0)
    throw new Error("CLASHES sheet has neither a Status nor a Comment column: nothing to import.");

  // status matched case-insensitively ("accepted" -> "Accepted"); anything
  // else is reported, not silently dropped
  const statusByLower = new Map(CLS_STATUSES.map((s) => [s.toLowerCase(), s]));
  const rows = [];
  let invalidStatus = 0;
  for (let r = 1; r < aoa.length; r++) {
    const line = aoa[r];
    // exact keys first (technical columns), GUID fallback second: a sheet
    // edited or re-typed in Excel may have lost the separator control
    // character inside Pair Key / Clash Key
    let pairKey = canExact ? String(line[iPair] || "").trim() : "";
    let clashKey = canExact ? String(line[iKey] || "").trim() : "";
    if ((!pairKey || !clashKey || !store.getSet(pairKey)?.clashes?.has(clashKey)) && canByGuid) {
      const ma = String(line[iMA] || "").trim(), mb = String(line[iMB] || "").trim();
      const ga = String(line[iGA] || "").trim(), gb = String(line[iGB] || "").trim();
      if (ma && mb && ga && gb) {
        pairKey = pairKeyOf(ma, mb);
        clashKey = sortedPairKey(ga, gb);
      }
    }
    if (!pairKey || !clashKey) continue;
    let status;
    if (iStatus >= 0) {
      const raw = String(line[iStatus] || "").trim();
      if (raw) {
        status = statusByLower.get(raw.toLowerCase());
        if (!status) invalidStatus++;
      }
    }
    rows.push({
      pairKey,
      clashKey,
      status,
      comment: iComment >= 0 ? String(line[iComment] || "") : undefined,
    });
  }
  const res = store.applyImportedStatuses(rows);
  return { ...res, invalidStatus };
}

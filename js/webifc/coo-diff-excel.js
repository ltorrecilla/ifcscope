// ============================================================
// coo-diff-excel.js — Compare models: Excel export of the Overview (P9 C9, D88)
// ------------------------------------------------------------
// Pure: builds a SheetJS workbook from a compare report; no DOM. The
// panel writes it (XLSX.writeFile). Style follows ins-excel.js:
//
//   INFO      liteAECO lines, project block (coo-excel-info.js, given as
//             projectRows), Property / Value: export, date, Model A,
//             Model B, element counts, rows per kind, filters, colours
//   Added     one line per element only in B (class, GlobalId, name)
//   Removed   one line per element only in A
//   Modified  one line per changed property: set, property, value in A,
//             value in B (a class change is a line of its own)
//
// Rows: every element the Overview filters keep (kind cards, class,
// text, D85 empty values, D90 types), not the drawn page. Each kind
// sheet's header has that kind's colour of the chosen scheme (D89).
//
//   buildDiffWorkbook(XLSX, { report, filters, scheme, info, projectRows, labels })
//   diffFileName({ date, project, a, b })
// ============================================================

import { KINDS, DEFAULT_FILTERS, filterEntries, cardCounts, changeRows } from "./coo-diff-model.js";

export const DIFF_EXCEL_BUILD = 1; // v1: first version (P9 C9)

const WHITE = "FFFFFFFF";
const DARK = "FF1E3A8A";

const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));
const p2 = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
const dateText = (d) => `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())} - ${p2(d.getHours())}:${p2(d.getMinutes())}`;
const safeName = (s) => String(s || "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
const argb = (hex) => "FF" + String(hex || "#64748b").replace("#", "").toUpperCase();
const sheetName = (s) => String(s).replace(/[:\\/?*[\]]/g, " ").slice(0, 31);

/** File name: yyyymmdd_<project>_Compare_<A>_vs_<B>.xlsx (project left out when it is A or B) */
export function diffFileName({ date = new Date(), project = "", a = "", b = "" } = {}) {
  const base = (f) => safeName(String(f || "").replace(/\.[^/.]+$/, ""));
  // the auto project title is often a model's name: not twice in the name
  const proj = safeName(project);
  const own = proj && proj !== base(a) && proj !== base(b) ? proj : "";
  return [stamp(date), own, "Compare", base(a), "vs", base(b)].filter(Boolean).join("_") + ".xlsx";
}

// paint the cells of row r from c0 to c1
function paint(XLSX, ws, r, c0, c1, rgb) {
  for (let c = c0; c <= c1; c++) {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (!ws[addr]) ws[addr] = { t: "s", v: "" };
    ws[addr].s = { fill: { fgColor: { rgb } }, font: { color: { rgb: WHITE }, bold: true } };
  }
}

function labelsOf(labels = {}) {
  const t = labels.t || ((key, fallback, vars) => fill(fallback, vars));
  return {
    t,
    kind: {
      added: t("diffAdded", "Added"),
      removed: t("diffRemoved", "Removed"),
      modified: t("diffModified", "Modified"),
    },
  };
}

function infoSheet(XLSX, { report, filters, scheme, info, projectRows, L }) {
  const t = L.t;
  const yes = t("diffXlsYes", "Yes"), no = t("diffXlsNo", "No");
  const head = [
    [t("diffXlsTitle", "liteAECO Compare models - Overview Export"), ""],
    ["www.liteAECO.com", ""],
    ["info@liteAECO.com (Switzerland)", ""],
    ["", ""],
    ...(projectRows || []),
    ["", ""],
  ];
  const hdr = head.length;
  const counts = cardCounts(report, filters);
  const shown = filterEntries(report, filters);
  const rows = [
    ...head,
    [t("insXlsProperty", "Property"), t("insXlsValue", "Value")],
    [t("insXlsExport", "Export"), t("diffTitle", "Compare models")],
    [t("insXlsDate", "Current Date"), dateText(info.date || new Date())],
    [t("diffViewA", "Model A"), report?.a?.fileName || ""],
    [t("diffViewB", "Model B"), report?.b?.fileName || ""],
    [t("diffXlsElementsA", "Elements in A"), report?.a?.elements ?? ""],
    [t("diffXlsElementsB", "Elements in B"), report?.b?.elements ?? ""],
    ...KINDS.map((k) => [L.kind[k], shown[k].length]),
    ["", ""],
    [t("diffXlsFilters", "Filters"), ""],
    [t("diffXlsKinds", "Kinds shown"), KINDS.filter((k) => !filters.kinds || filters.kinds.has(k)).map((k) => L.kind[k]).join(", ") || t("insXlsNone", "None")],
    [t("insXlsClass", "IFC Class"), filters.cls || t("diffAllClasses", "All classes")],
    [t("diffXlsSearch", "Search"), filters.text ? String(filters.text) : t("insXlsNone", "None")],
    [t("diffHideEmpty", "Hide empty-value changes"), filters.hideEmpty ? yes : no],
    [t("diffTypes", "Types"), filters.types ? yes : no],
    [t("diffSchemeLabel", "Colours"), scheme ? t(scheme.nameKey, scheme.name) : ""],
    ["", ""],
    [t("diffXlsInTotal", "In total (no filter)"), KINDS.map((k) => `${L.kind[k]} ${counts[k].all}`).join(", ")],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [{ wch: 35 }, { wch: 60 }];
  paint(XLSX, ws, hdr, 0, 1, DARK);
  return ws;
}

function kindSheet(XLSX, { kind, entries, report, filters, scheme, L }) {
  const t = L.t;
  const base = [t("insXlsClass", "IFC Class"), t("insXlsGuid", "Global ID"), t("insXlsName", "Element Name")];
  const head = kind === "modified"
    ? [...base, t("diffColSet", "Property set"), t("diffXlsProperty", "Property"), t("diffXlsValueA", "Value in A"), t("diffXlsValueB", "Value in B")]
    : base;
  const rows = [head];
  for (const e of entries) {
    const id = [e.cls ?? "", e.guid ?? "", e.name ?? ""];
    if (kind !== "modified") { rows.push(id); continue; }
    const changes = changeRows(report, e.guid, { hideEmpty: filters.hideEmpty });
    if (!changes.length) rows.push([...id, "", "", "", ""]);
    for (const c of changes) rows.push([...id, c.set ?? "", c.prop ?? "", c.a ?? "", c.b ?? ""]);
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = head.map((_, i) => ({ wch: [22, 25, 34, 26, 26, 30, 30][i] }));
  ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 0), c: head.length - 1 } }) };
  paint(XLSX, ws, 0, 0, head.length - 1, argb(scheme?.[kind]));
  return ws;
}

/**
 * Workbook of the Overview: INFO, Added, Removed, Modified.
 * filters: the panel's active filters (DEFAULT_FILTERS shape).
 * scheme: a DIFF_SCHEMES entry (coo-diff-view.js).
 */
export function buildDiffWorkbook(XLSX, { report, filters = DEFAULT_FILTERS, scheme = null, info = {}, projectRows = [], labels = {} } = {}) {
  const L = labelsOf(labels);
  const f = { ...DEFAULT_FILTERS, ...filters };
  const shown = filterEntries(report, f);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, infoSheet(XLSX, { report, filters: f, scheme, info, projectRows, L }), "INFO");
  for (const kind of KINDS) {
    XLSX.utils.book_append_sheet(wb, kindSheet(XLSX, { kind, entries: shown[kind], report, filters: f, scheme, L }), sheetName(L.kind[kind]));
  }
  return wb;
}

// ============================================================
// ins-excel.js: Model Insights Excel export (P4 S8)
// ============================================================
// Pure: builds a SheetJS workbook from one built view (ins-view.js); no
// DOM. The panel writes it (XLSX.writeFile). Style and layout follow the
// Attributes Explorer table export (qcp-audit.js downloadXlsx):
//
//   INFO          liteAECO lines, project block (coo-excel-info.js, given
//                 as projectRows), Property / Value: view, date, rows,
//                 filter in words, Data quality pick, models
//   ARC + STR/MEP two header rows (group above, column below); fixed
//                 Model, IFC Class, Global ID, Element Name; then Element,
//                 (MEP), Quantities, Source groups in alternating colours
//   Data quality  one line per finding of an exported row
//   Materials     ARC + STR: one line per element and material (share,
//                 allocated net volume); no material / not split keep
//                 their volume, so the lines add up to the table
//   Totals        the groupings behind the bars
//
// Rows: view.sorted, every filtered row in the table's order, not the
// drawn page (plan D36). Numbers stay numbers (m, m², m³).
//
//   buildInsightsWorkbook(XLSX, { mode, view, info, projectRows, labels })
//   buildCustomWorkbook(XLSX, { setup, grouping, info, projectRows, labels })
//     (P20 C5) INFO with the setup, Custom (one row per element: fixed
//     columns, group fields, values in SI), Groups, Data quality
//   insightsFileName({ date, project, mode, setup, ext })
//   reducedCsvBook(XLSX, wb)  (C8) main table only, for the .CSV export
// ============================================================

import { groupTotals, UNALLOCATED, NO_MATERIAL, UNNAMED } from "./ins-aggregate.js";
import { SEVERAL, NONE as MEP_NONE } from "./ins-mep.js";
import { MEASURES, materialText } from "./ins-view.js";
import { fieldOf, rowValue, groupText, measureOf, NO_VALUE, YES, NO } from "./ins-custom.js";

export { INS_BUILD } from "./ins-units.js";

// Attributes Explorer header colours
const DARK = ["FF1E3A8A", "FF0369A1"];
const LIGHT = ["FF3B82F6", "FF0EA5E9"];
const WHITE = "FFFFFFFF";
const NUM_FORMAT = "0.000";

const UNIT = Object.fromEntries(MEASURES.map((m) => [m.key, m.unit]));
const MEASURE_EN = { volumeNet: "Net volume", volumeGross: "Gross volume", areaNet: "Net area", areaGross: "Gross area", length: "Length", mass: "Mass" };
// table columns that hold numbers, per view
const MEASURE_COLS = { arcstr: ["volumeNet", "volumeGross", "areaNet", "length"], mep: ["length"] };

const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));

// Labels: the panel passes its translated ones; English otherwise.
function withDefaults(labels = {}) {
  const t = labels.t || ((key, fallback, vars) => fill(fallback, vars));
  const group = labels.group || ((key, label, name) => {
    if (name === "kinds") return key;
    if (name === "systemTypes" || name === "systems" || name === "sizes") {
      if (key === SEVERAL) return t("insSeveralSystems", "Several systems");
      if (key === MEP_NONE) return name === "sizes" ? t("insNoSize", "No size") : t("insNoSystem", "No system");
      return label ?? key;
    }
    if (key === UNALLOCATED) return t("insNotSplit", "Not split (no shares)");
    if (key === NO_MATERIAL) return t("insNoMaterial", "No material");
    if (key === UNNAMED) return t("insUnnamed", "Unnamed material");
    return label ?? key;
  });
  return {
    t,
    group,
    measure: labels.measure || ((k) => MEASURE_EN[k] || k),
    dq: labels.dq || ((code) => code),
  };
}

const p2 = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
const dateText = (d) => `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())} - ${p2(d.getHours())}:${p2(d.getMinutes())}`;
const num = (v) => (v == null || !Number.isFinite(v) ? "" : v);

const safeName = (s) => String(s || "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");

// C8: formats of the Attributes Explorer export menu
export const EXPORT_FORMATS = ["xlsx", "ods", "csv"];

/** File name: yyyymmdd_<project or model>_Insights_<ARC-STR|MEP|Custom[_setup]>.<xlsx|ods|csv> */
export function insightsFileName({ date = new Date(), project = "", mode = "arcstr", setup = "", ext = "xlsx" } = {}) {
  const name = safeName(String(project || "").replace(/\.[^/.]+$/, ""));
  const view = mode === "mep" ? "MEP" : mode === "custom" ? "Custom" : "ARC-STR";
  const type = EXPORT_FORMATS.includes(ext) ? ext : "xlsx";
  return [stamp(date), name, "Insights", view, mode === "custom" ? safeName(setup) : ""].filter(Boolean).join("_") + "." + type;
}

/**
 * Reduced CSV (like the Attributes Explorer): the main table only (the
 * second sheet of either workbook), with the column row as its only
 * header (the group row above it is dropped).
 */
export function reducedCsvBook(XLSX, wb) {
  const ws = wb.Sheets[wb.SheetNames[1]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true }).slice(1);
  const out = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(out, XLSX.utils.aoa_to_sheet(rows), wb.SheetNames[1].slice(0, 31));
  return out;
}

// paint cells of row r from c0 to c1
function paint(XLSX, ws, r, c0, c1, rgb) {
  for (let c = c0; c <= c1; c++) {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (!ws[addr]) ws[addr] = { t: "s", v: "" };
    ws[addr].s = { fill: { fgColor: { rgb } }, font: { color: { rgb: WHITE }, bold: true } };
  }
}

// number format for every number cell from row r0 on
function formatNumbers(XLSX, ws, r0) {
  const range = XLSX.utils.decode_range(ws["!ref"] || "A1");
  for (let r = r0; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === "n") cell.z = NUM_FORMAT;
    }
  }
}

function sourceText(q) {
  if (!q || !q.set) return "";
  return `${q.set} / ${q.prop ?? ""}` + (q.level === "type" ? " (type)" : "");
}

// ---------- sheets ----------

function infoSheet(XLSX, { mode, view, info, projectRows, L }) {
  const t = L.t;
  const head = [
    [t("insXlsTitle", "liteAECO Model Insights - Table Export"), ""],
    ["www.liteAECO.com", ""],
    ["info@liteAECO.com (Switzerland)", ""],
    ["", ""],
    ...(projectRows || []),
    ["", ""],
  ];
  const hdr = head.length;
  const view_ = mode === "mep" ? t("insModeMep", "MEP") : t("insModeArcStr", "ARC + STR");
  const rows = [
    ...head,
    [t("insXlsProperty", "Property"), t("insXlsValue", "Value")],
    [t("insXlsExport", "Export"), `${t("insTitle", "Model Insights")} - ${view_}`],
    [t("insXlsDate", "Current Date"), dateText(info.date || new Date())],
    [t("insXlsElements", "Elements"), view.sorted.length],
  ];
  if (info.filter && info.filter.length) for (const [k, v] of info.filter) rows.push([k, v]);
  else rows.push([t("insXlsFilter", "Filter"), t("insXlsNone", "None")]);
  rows.push([t("insDataQuality", "Data quality"), info.dq || t("insXlsNone", "None")]);
  rows.push(["", ""]);
  rows.push([t("insXlsModels", "Models"), t("insXlsModelInfo", "Schema | Length unit")]);
  for (const m of info.models || []) rows.push([m.name, [m.schema || "-", m.unit || "-"].join(" | ")]);
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [{ wch: 35 }, { wch: 60 }];
  paint(XLSX, ws, hdr, 0, 1, DARK[0]);
  paint(XLSX, ws, rows.length - (info.models || []).length - 1, 0, 1, DARK[0]);
  return ws;
}

function dataSheet(XLSX, { mode, view, L }) {
  const t = L.t;
  const measures = MEASURE_COLS[mode] || MEASURE_COLS.arcstr;
  const mLabel = (k) => `${L.measure(k)} (${UNIT[k]})`;
  // [group, column, value(row)]
  const element = t("insXlsGroupElement", "Element");
  const cols = [
    ["", t("insColModel", "Model"), (r) => r.modelName ?? r.modelId],
    ["", t("insXlsClass", "IFC Class"), (r) => r.category],
    ["", t("insXlsGuid", "Global ID"), (r) => r.guid ?? ""],
    ["", t("insXlsName", "Element Name"), (r) => r.name ?? ""],
    [element, t("insColStorey", "Storey"), (r) => r.storeyName ?? ""],
    [element, t("insColType", "Type"), (r) => r.typeName ?? ""],
  ];
  if (mode === "mep") {
    const g = t("insModeMep", "MEP");
    cols.push(
      [g, t("insXlsSystemType", "System type"), (r) => (r.systemTypeKey ? L.group(r.systemTypeKey, r.systemType, "systemTypes") : "")],
      [g, t("insColSystem", "System"), (r) => (r.system === SEVERAL ? r.systems.join(", ") : r.systemKey ? L.group(r.systemKey, r.system, "systems") : "")],
      [g, t("insColKind", "Kind"), (r) => (r.kind ? L.group(r.kind, null, "kinds") : "")],
      [g, t("insColSize", "Size"), (r) => (r.sizeKey ? L.group(r.sizeKey, r.size, "sizes") : "")],
    );
  } else {
    cols.push([element, t("insColMaterial", "Material"), (r) => materialText(r) || (r.materials.kind === "none" ? "" : L.group(UNNAMED, null))]);
  }
  const q = t("insXlsGroupQuantities", "Quantities");
  for (const k of measures) cols.push([q, mLabel(k), (r) => num(r.values[k])]);
  if (mode === "mep") cols.push([q, t("insXlsLengthUnit", "Length unit"), (r) => (r.lengthUnit ? L.dq(`unit-${r.lengthUnit}`) : "")]);
  const s = t("insXlsGroupSource", "Source");
  for (const k of measures) cols.push([s, L.measure(k), (r) => sourceText(r.quantities?.[k])]);

  const rows = [cols.map((c) => c[0]), cols.map((c) => c[1])];
  for (let i = 0; i < 4; i++) rows[0][i] = rows[1][i];
  for (const r of view.sorted) rows.push(cols.map((c) => c[2](r)));
  const ws = XLSX.utils.aoa_to_sheet(rows);
  paint(XLSX, ws, 0, 0, 3, DARK[0]);
  paint(XLSX, ws, 1, 0, 3, LIGHT[0]);
  const groups = [...new Set(rows[0].slice(4))];
  for (let c = 4; c < cols.length; c++) {
    const i = groups.indexOf(rows[0][c]) % 2;
    paint(XLSX, ws, 0, c, c, DARK[i]);
    paint(XLSX, ws, 1, c, c, LIGHT[i]);
  }
  ws["!cols"] = cols.map((c, i) => ({ wch: i === 0 ? 30 : i === 1 ? 20 : i === 2 ? 25 : i === 3 ? 30 : c[0] === s ? 36 : 20 }));
  formatNumbers(XLSX, ws, 2);
  return ws;
}

function dqSheet(XLSX, { view, L }) {
  const t = L.t;
  const byKey = new Map(view.sorted.map((r) => [r.key, r]));
  const src = { element: t("insDqSrcElement", "Element"), quantity: t("insDqSrcQuantity", "Quantity"), material: t("insDqSrcMaterial", "Material") };
  const head = [t("insColModel", "Model"), t("insXlsSource", "Source"), t("insXlsCheck", "Check"), t("insXlsMeasure", "Measure"), t("insXlsClass", "IFC Class"), t("insXlsGuid", "Global ID"), t("insXlsName", "Element Name")];
  const rows = [head];
  for (const d of view.dq || []) {
    for (const key of d.keys) {
      const r = byKey.get(key);
      if (!r) continue;
      rows.push([r.modelName ?? r.modelId, src[d.source] || d.source, L.dq(d.code), d.measure ? L.measure(d.measure) : "", r.category, r.guid ?? "", r.name ?? ""]);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [{ wch: 30 }, { wch: 10 }, { wch: 40 }, { wch: 14 }, { wch: 22 }, { wch: 25 }, { wch: 30 }];
  paint(XLSX, ws, 0, 0, head.length - 1, DARK[0]);
  return ws;
}

function materialsSheet(XLSX, { view, L }) {
  const t = L.t;
  const head = [t("insColModel", "Model"), t("insXlsClass", "IFC Class"), t("insXlsGuid", "Global ID"), t("insXlsName", "Element Name"), t("insColMaterial", "Material"), t("insXlsShare", "Share"), `${L.measure("volumeNet")} (${UNIT.volumeNet})`];
  const rows = [head];
  for (const r of view.sorted) {
    const base = [r.modelName ?? r.modelId, r.category, r.guid ?? "", r.name ?? ""];
    for (const p of r.alloc?.rows || []) rows.push([...base, p.material || L.group(UNNAMED, null), num(p.share), num(p.volumeNet)]);
    const rest = r.alloc?.unallocated?.volumeNet;
    if (rest != null) rows.push([...base, L.group(r.materials?.kind === "none" ? NO_MATERIAL : UNALLOCATED, null), "", num(rest)]);
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [{ wch: 30 }, { wch: 20 }, { wch: 25 }, { wch: 30 }, { wch: 30 }, { wch: 10 }, { wch: 18 }];
  paint(XLSX, ws, 0, 0, head.length - 1, DARK[0]);
  formatNumbers(XLSX, ws, 1);
  return ws;
}

function totalsSheet(XLSX, { mode, view, L }) {
  const t = L.t;
  const measures = MEASURE_COLS[mode] || MEASURE_COLS.arcstr;
  const parts = mode === "mep"
    ? [["systemType", t("insBySystemType", "By system type"), "systemTypes"], ["kind", t("insByKind", "By kind"), "kinds"]]
    : [["category", t("insByClass", "By class"), null], ["type", t("insXlsByType", "By type"), null], ["storey", t("insXlsByStorey", "By storey"), null], ["material", t("insByMaterial", "By material"), "materials"]];
  const head = [t("insXlsGroup", "Group"), t("insXlsCount", "Count"), ...measures.map((k) => `${L.measure(k)} (${UNIT[k]})`)];
  const rows = [];
  const titles = [];
  const heads = [];
  for (const [by, title, name] of parts) {
    if (rows.length) rows.push([]);
    titles.push(rows.length);
    rows.push([title]);
    heads.push(rows.length);
    rows.push(head);
    for (const g of groupTotals(view.rows, by)) {
      const label = name ? L.group(g.key, g.label, name)
        : by === "storey" && g.label == null ? t("insNoStorey", "No storey")
          : by === "type" && g.label == null ? t("insNoType", "No type")
            : g.label ?? g.key;
      rows.push([label, g.count, ...measures.map((k) => num(g[k].sum))]);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [{ wch: 40 }, { wch: 10 }, ...measures.map(() => ({ wch: 18 }))];
  for (const r of titles) paint(XLSX, ws, r, 0, head.length - 1, DARK[0]);
  for (const r of heads) paint(XLSX, ws, r, 0, head.length - 1, LIGHT[0]);
  formatNumbers(XLSX, ws, 0);
  return ws;
}

// ---------- Custom view (P20 C5) ----------

const CUSTOM_UNIT = { length: "m", area: "m²", volume: "m³", mass: "kg" };
const BUILTIN_EN = { model: "Model", class: "IFC class", storey: "Storey", type: "Type" };
const CUSTOM_DQ_EN = {
  "no-value": "No value",
  "mixed-kinds": "Mixed kinds of values, no sum",
  "unit-missing": "Model unit missing, value as written",
  "plain-number": "Number without unit",
  "not-number": "Not a number, left out of the sum",
};

function customLabels(labels = {}) {
  const t = labels.t || ((key, fallback, vars) => fill(fallback, vars));
  return {
    t,
    field: labels.field || ((key) => {
      const f = fieldOf(key);
      if (!f) return key || "";
      if (BUILTIN_EN[f.src]) return BUILTIN_EN[f.src];
      return f.src === "attr" ? f.name : `${f.set} / ${f.name}`;
    }),
    group: labels.group || ((key) => (key === NO_VALUE ? "No value" : key === YES ? "Yes" : key === NO ? "No" : String(key))),
    dq: labels.dq || ((code) => CUSTOM_DQ_EN[code] || code),
  };
}
const colHead = (L, c) => L.field(c.key) + (CUSTOM_UNIT[c.kind] ? ` (${CUSTOM_UNIT[c.kind]})` : "");

function customInfoSheet(XLSX, { setup, grouping, info, projectRows, L }) {
  const t = L.t;
  const head = [
    [t("insXlsTitle", "liteAECO Model Insights - Table Export"), ""],
    ["www.liteAECO.com", ""],
    ["info@liteAECO.com (Switzerland)", ""],
    ["", ""],
    ...(projectRows || []),
    ["", ""],
  ];
  const hdr = head.length;
  const rows = [
    ...head,
    [t("insXlsProperty", "Property"), t("insXlsValue", "Value")],
    [t("insXlsExport", "Export"), `${t("insTitle", "Model Insights")} - ${t("insModeCustom", "Custom")}`],
    [t("insXlsSetup", "Setup"), setup.name || t("insXlsNone", "None")],
    [t("insXlsClasses", "IFC classes"), (setup.classes || []).join(", ")],
    [t("insCuGroupBy", "Group by"), L.field(setup.groupBy)],
    [t("insCuThenBy", "Then by"), setup.thenBy ? L.field(setup.thenBy) : t("insCuNone", "None")],
    [t("insCuValues", "Values"), (setup.values || []).map((k) => L.field(k)).join(", ") || t("insXlsNone", "None")],
    [t("insXlsDate", "Current Date"), dateText(info.date || new Date())],
    [t("insXlsElements", "Elements"), grouping.rows.length],
  ];
  if (info.filter && info.filter.length) for (const [k, v] of info.filter) rows.push([k, v]);
  else rows.push([t("insXlsFilter", "Filter"), t("insXlsNone", "None")]);
  rows.push(["", ""]);
  rows.push([t("insXlsModels", "Models"), t("insXlsModelInfo", "Schema | Length unit")]);
  for (const m of info.models || []) rows.push([m.name, [m.schema || "-", m.unit || "-"].join(" | ")]);
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [{ wch: 35 }, { wch: 60 }];
  paint(XLSX, ws, hdr, 0, 1, DARK[0]);
  paint(XLSX, ws, rows.length - (info.models || []).length - 1, 0, 1, DARK[0]);
  return ws;
}

function customDataSheet(XLSX, { setup, grouping, L }) {
  const t = L.t;
  const groupsG = t("insCuGroups", "Groups");
  const valuesG = t("insCuValues", "Values");
  const gtext = (r, key) => L.group(groupText(rowValue(r, key)));
  const cols = [
    ["", t("insColModel", "Model"), (r) => r.model],
    ["", t("insXlsClass", "IFC Class"), (r) => r.category],
    ["", t("insXlsGuid", "Global ID"), (r) => r.guid ?? ""],
    ["", t("insXlsName", "Element Name"), (r) => r.attrs?.Name ?? ""],
    [groupsG, L.field(setup.groupBy), (r) => gtext(r, setup.groupBy)],
  ];
  if (setup.thenBy) cols.push([groupsG, L.field(setup.thenBy), (r) => gtext(r, setup.thenBy)]);
  grouping.columns.forEach((c) => cols.push([valuesG, colHead(L, c), (r) => {
    if (c.mixed) return "";
    const m = measureOf(rowValue(r, c.key), r.units);
    return m && m.kind ? num(m.value) : "";
  }]));
  const rows = [cols.map((c) => c[0]), cols.map((c) => c[1])];
  for (let i = 0; i < 4; i++) rows[0][i] = rows[1][i];
  for (const r of grouping.rows) rows.push(cols.map((c) => c[2](r)));
  const ws = XLSX.utils.aoa_to_sheet(rows);
  paint(XLSX, ws, 0, 0, 3, DARK[0]);
  paint(XLSX, ws, 1, 0, 3, LIGHT[0]);
  const groups = [...new Set(rows[0].slice(4))];
  for (let c = 4; c < cols.length; c++) {
    const i = groups.indexOf(rows[0][c]) % 2;
    paint(XLSX, ws, 0, c, c, DARK[i]);
    paint(XLSX, ws, 1, c, c, LIGHT[i]);
  }
  ws["!cols"] = cols.map((c, i) => ({ wch: i === 0 ? 30 : i === 1 ? 20 : i === 2 ? 25 : i === 3 ? 30 : 24 }));
  formatNumbers(XLSX, ws, 2);
  return ws;
}

function customGroupsSheet(XLSX, { setup, grouping, L }) {
  const t = L.t;
  const two = !!setup.thenBy;
  const head = [L.field(setup.groupBy), ...(two ? [L.field(setup.thenBy)] : []), t("insXlsCount", "Count"), ...grouping.columns.map((c) => colHead(L, c))];
  const sums = (g) => grouping.columns.map((c, i) => (c.mixed ? "" : num(g.sums[i])));
  const rows = [head];
  for (const g of grouping.groups) {
    rows.push([L.group(g.key), ...(two ? [""] : []), g.count, ...sums(g)]);
    if (two) for (const c of g.children || []) rows.push(["", L.group(c.key), c.count, ...sums(c)]);
  }
  rows.push([t("insCuTotal", "Total"), ...(two ? [""] : []), grouping.totals.count, ...sums(grouping.totals)]);
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = head.map((h, i) => ({ wch: i < (two ? 2 : 1) ? 36 : i === (two ? 2 : 1) ? 10 : 20 }));
  paint(XLSX, ws, 0, 0, head.length - 1, DARK[0]);
  paint(XLSX, ws, rows.length - 1, 0, head.length - 1, LIGHT[0]);
  formatNumbers(XLSX, ws, 1);
  return ws;
}

function customDqSheet(XLSX, { grouping, L }) {
  const t = L.t;
  const byKey = new Map(grouping.rows.map((r) => [r.key, r]));
  const head = [t("insXlsCheck", "Check"), t("insXlsField", "Field"), t("insColModel", "Model"), t("insXlsClass", "IFC Class"), t("insXlsGuid", "Global ID"), t("insXlsName", "Element Name")];
  const rows = [head];
  for (const q of grouping.quality || []) {
    for (const key of q.keys) {
      const r = byKey.get(key);
      if (r) rows.push([L.dq(q.code), L.field(q.field), r.model, r.category, r.guid ?? "", r.attrs?.Name ?? ""]);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [{ wch: 36 }, { wch: 36 }, { wch: 30 }, { wch: 20 }, { wch: 25 }, { wch: 30 }];
  paint(XLSX, ws, 0, 0, head.length - 1, DARK[0]);
  return ws;
}

/**
 * Workbook of the Custom view (P20 C5): every filtered row of `grouping`
 * (groupCustom result as drawn). info: { date, models, filter }.
 * labels: { t, field(key), group(key), dq(code) } from the panel.
 */
export function buildCustomWorkbook(XLSX, { setup, grouping, info = {}, projectRows = [], labels = {} } = {}) {
  const L = customLabels(labels);
  const ctx = { setup: setup || {}, grouping, info, projectRows, L };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, customInfoSheet(XLSX, ctx), "INFO");
  XLSX.utils.book_append_sheet(wb, customDataSheet(XLSX, ctx), L.t("insModeCustom", "Custom").slice(0, 31));
  XLSX.utils.book_append_sheet(wb, customGroupsSheet(XLSX, ctx), L.t("insCuGroups", "Groups").slice(0, 31));
  XLSX.utils.book_append_sheet(wb, customDqSheet(XLSX, ctx), L.t("insDataQuality", "Data quality").slice(0, 31));
  return wb;
}

/**
 * Workbook of one view. info: { date, models: [{ name, schema, unit }],
 * filter: [[label, value]] (empty: none), dq: picked finding text | null }.
 * projectRows: the shared project block (coo-excel-info.js).
 * labels: { t, group, measure, dq } from the panel (translated).
 */
export function buildInsightsWorkbook(XLSX, { mode = "arcstr", view, info = {}, projectRows = [], labels = {} } = {}) {
  const L = withDefaults(labels);
  const ctx = { mode, view, info, projectRows, L };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, infoSheet(XLSX, ctx), "INFO");
  const name = (mode === "mep" ? L.t("insModeMep", "MEP") : L.t("insModeArcStr", "ARC + STR")).replace(/[:\\/?*[\]]/g, " ").slice(0, 31);
  XLSX.utils.book_append_sheet(wb, dataSheet(XLSX, ctx), name);
  XLSX.utils.book_append_sheet(wb, dqSheet(XLSX, ctx), L.t("insDataQuality", "Data quality").slice(0, 31));
  if (mode !== "mep") XLSX.utils.book_append_sheet(wb, materialsSheet(XLSX, ctx), L.t("insXlsMaterials", "Materials").slice(0, 31));
  XLSX.utils.book_append_sheet(wb, totalsSheet(XLSX, ctx), L.t("insXlsTotals", "Totals").slice(0, 31));
  return wb;
}

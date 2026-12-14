// ============================================================
// ins-panel.js: Model Insights panel (P4 S5)
// ============================================================
// Renders totals, filters, class and material bars, the element table
// and the Data quality list into one host, in two layouts:
//   "page"  the left-nav section (dashboard on its own)
//   "dock"  the bottom panel over the 3D view (Additional tools)
// Both layouts share one state (collected data, filters, sort), so a
// switch keeps the user's selection.
//
//   initInsPanel(host, { listModels, rawModel }) -> panel
//     panel.setLayout("page" | "dock")
//     panel.show()     collect what is missing, then render
//     panel.hide()     stop rendering (collection keeps its cache)
//
// Data: ins-collect.js per model, cached by model id and engine model
// object (a reloaded model is read again). coo-models-changed marks the
// cache stale; the next show or Refresh reads only what changed. A newer
// collection cancels an older one.
// View: ins-view.js builds everything from the rows; this file only
// draws and turns clicks into state changes.
// 3D (S6, dock layout only): "Isolate in 3D" shows only the filtered
// rows across all models (window.__extViewer.isolate, federated) and fits
// the view; a bar click turns it on. Reset, closing the dock or leaving
// the viewer bring back the viewer's own visibility
// (__cooModels.restoreVisibility). A table row click selects the
// element in its model (activating that model first); a 3D selection
// (qcp-selection) marks its row and pages the table to it. From the page
// layout, "Show in 3D" asks ins-boot to open the viewer with the dock.
// Discipline (S6b): the panel opens on a class overview (element count
// per IFC class and model, from scanModel: no property read). The user
// then opens "ARC + STR" or "MEP" insights; only that discipline's
// elements are read (ins-disciplines.js), cached per model and
// discipline, so a switch reads only what is missing. In the overview a
// class bar picks classes; the 3D link isolates the picked classes.
// Excel (S8): "Export" in the head of a discipline view writes every
// filtered row (ins-excel.js, Attributes Explorer style); C8: as .XLSX,
// .ODS or a reduced .CSV (main table only), like the Attributes Explorer.
// Custom (P20): a fourth view next to Overview; any classes, grouped by
// any field in two levels with several sums (ins-custom-panel.js owns its
// state and HTML; this file keeps the head, the mode switch and 3D).
// Text: lang/en/ifcscope.js keys `ins*`, re-rendered on languageLoaded.
// ============================================================

import { collectModel, scanModel } from "./ins-collect.js";
import { classOverview, idsForDiscipline, classGroups, disciplineDonut, filterScans, scanOptions } from "./ins-disciplines.js";
import { buildRows, UNALLOCATED, NO_MATERIAL, UNNAMED } from "./ins-aggregate.js";
import { SEVERAL, NONE as MEP_NONE } from "./ins-mep.js";
import { buildInsightsWorkbook, buildCustomWorkbook, insightsFileName, reducedCsvBook } from "./ins-excel.js";
import { createCustomView } from "./ins-custom-panel.js";
import {
  createViewBuilder, defaultState, formatMeasure, formatNumber, coverageOf, toggleFilterValue, resetFilter,
  activeFilterCount, materialText, MEASURES, BAR_MEASURES_BY, TABLE_COLUMNS_BY, TABLE_PAGE, FILTER_KEYS_BY,
  isolateGroups, unionBox, selectionKeys, limitToShow,
} from "./ins-view.js";

export { INS_BUILD } from "./ins-units.js";

// UI text: page dictionary (lang/<code>/ifcscope.js), English fallback;
// {name} placeholders filled from vars
function t(key, fallback, vars) {
  const d = (typeof window !== "undefined" && window.BASE_PAGE) || {};
  let v = d[key] || fallback;
  if (typeof v === "function") return v(vars);
  if (vars) v = String(v).replace(/\{(\w+)\}/g, (m, x) => (vars[x] != null ? String(vars[x]) : m));
  return v;
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const locale = () => (typeof document !== "undefined" && document.documentElement.lang) || undefined;

// ---------- labels ----------

const MEASURE_TEXT = {
  count: ["insCount", "Elements"],
  volumeNet: ["insVolumeNet", "Net volume"],
  volumeGross: ["insVolumeGross", "Gross volume"],
  areaNet: ["insAreaNet", "Net area"],
  areaGross: ["insAreaGross", "Gross area"],
  length: ["insLength", "Length"],
  mass: ["insMass", "Mass"],
};
const COLUMN_TEXT = {
  model: ["insColModel", "Model"],
  storey: ["insColStorey", "Storey"],
  category: ["insColClass", "Class"],
  type: ["insColType", "Type"],
  name: ["insColName", "Name"],
  material: ["insColMaterial", "Material"],
  system: ["insColSystem", "System"],
  kind: ["insColKind", "Kind"],
  size: ["insColSize", "Size"],
};
// fixed column widths (px): the table is laid out without measuring cells
const COL_WIDTH = { model: 150, storey: 110, category: 140, type: 160, name: 160, material: 160, system: 200, kind: 120, size: 120 };
const FILTER_TEXT = {
  models: ["insFilterModels", "Models"],
  storeys: ["insFilterStoreys", "Storeys"],
  categories: ["insFilterClasses", "Classes"],
  types: ["insFilterTypes", "Types"],
  materials: ["insFilterMaterials", "Materials"],
  systemTypes: ["insFilterSystemTypes", "System types"],
  systems: ["insFilterSystems", "Systems"],
  kinds: ["insFilterKinds", "Kinds"],
  sizes: ["insFilterSizes", "Sizes"],
};
// S6c: MEP kinds (ins-mep.js)
const KIND_TEXT = {
  pipe: ["insKindPipe", "Pipes"],
  duct: ["insKindDuct", "Ducts"],
  cablecarrier: ["insKindCableCarrier", "Cable carriers"],
  cable: ["insKindCable", "Cables"],
  segment: ["insKindSegment", "Other segments"],
  fitting: ["insKindFitting", "Fittings"],
  terminal: ["insKindTerminal", "Terminals"],
  control: ["insKindControl", "Valves and controls"],
  equipment: ["insKindEquipment", "Equipment"],
  other: ["insKindOther", "Other"],
};
const SCOPE_TEXT = {
  building: ["insScopeBuilding", "Building elements"],
  space: ["insScopeSpaces", "Spaces"],
  site: ["insScopeSites", "Sites and terrain"],
};
// Data quality codes from ins-aggregate / ins-quantities / ins-materials
const DQ_TEXT = {
  "no-material": ["insDqNoMaterial", "No material"],
  "no-quantity": ["insDqNoQuantity", "No quantity"],
  unallocated: ["insDqUnallocated", "Materials without shares (volume not split)"],
  implausible: ["insDqImplausible", "Implausible value dropped"],
  zero: ["insDqZero", "Zero value"],
  conflict: ["insDqConflict", "Different values for the same quantity"],
  duplicate: ["insDqDuplicate", "Same quantity listed twice"],
  "no-unit": ["insDqNoUnit", "Number without unit"],
  ambiguous: ["insDqAmbiguous", "Ambiguous number (1,234)"],
  "not-a-number": ["insDqNotANumber", "Text is not a number"],
  "unit-kind": ["insDqUnitKind", "Unit does not match the quantity"],
  "unit-unknown": ["insDqUnitUnknown", "Model unit unknown"],
  "unit-mix": ["insDqUnitMix", "Mixed units (area times width)"],
  "net-above-gross": ["insDqNetAboveGross", "Net above gross"],
  "layer-thickness": ["insDqLayerThickness", "Layer without thickness"],
  "fraction-sum": ["insDqFractionSum", "Material shares do not add up"],
  "several-sets": ["insDqSeveralSets", "Several material sets"],
  "unnamed-material": ["insDqUnnamedMaterial", "Unnamed material"],
  "no-system": ["insDqNoSystem", "No system"],
  "no-size": ["insDqNoSize", "No size"],
  "no-length": ["insDqNoLength", "Segment without length"],
  "unit-assumed": ["insDqUnitAssumed", "Length without unit, model unit used"],
  "unit-corrected": ["insDqUnitCorrected", "Length without unit, unit from the shape"],
};

// S6b views: class overview, then one discipline
const MODES = ["overview", "custom", "arcstr", "mep"];
const MODE_TEXT = {
  overview: ["insModeOverview", "Overview"],
  custom: ["insModeCustom", "Custom"],
  arcstr: ["insModeArcStr", "ARC + STR"],
  mep: ["insModeMep", "MEP"],
};
const LAUNCH_TEXT = {
  arcstr: ["insArcStrTitle", "Architecture + Structure"],
  mep: ["insMepTitle", "MEP (building services)"],
};

// S6b+: discipline donut colours (inner ring, top classes, Other)
const DONUT_COLORS = {
  arcstr: { ring: "#2563eb", slices: ["#1e40af", "#3b82f6", "#60a5fa", "#93c5fd"], other: "#bfdbfe" },
  mep: { ring: "#ea580c", slices: ["#9a3412", "#f97316", "#fb923c", "#fdba74"], other: "#fed7aa" },
};

// ring sector from angle a0 to a1 (radians, clockwise from 12 o'clock)
// in a 120 x 120 box; a full ring is drawn as two halves
function arcPath(r0, r1, a0, a1) {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) return arcPath(r0, r1, a0, a0 + Math.PI) + arcPath(r0, r1, a0 + Math.PI, a1);
  const p = (r, a) => `${(60 + r * Math.sin(a)).toFixed(2)} ${(60 - r * Math.cos(a)).toFixed(2)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)}A${r1} ${r1} 0 ${large} 1 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 ${large} 0 ${p(r0, a0)}Z`;
}

const txt = (pair) => t(pair[0], pair[1]);
const measureLabel = (k) => txt(MEASURE_TEXT[k]);
const dqLabel = (code) => (DQ_TEXT[code] ? txt(DQ_TEXT[code]) : code);

// name: the filter list the key belongs to; "#none" means no material in
// the material list, no system or no size in the MEP lists (S6c)
function groupLabel(key, label, name = "materials") {
  if (name === "kinds") return KIND_TEXT[key] ? txt(KIND_TEXT[key]) : key;
  if (name === "systemTypes" || name === "systems" || name === "sizes") {
    if (key === SEVERAL) return t("insSeveralSystems", "Several systems");
    if (key === MEP_NONE) return name === "sizes" ? t("insNoSize", "No size") : t("insNoSystem", "No system");
    return label ?? key;
  }
  if (key === UNALLOCATED) return t("insNotSplit", "Not split (no shares)");
  if (key === NO_MATERIAL) return t("insNoMaterial", "No material");
  if (key === UNNAMED) return t("insUnnamed", "Unnamed material");
  return label ?? key;
}
function optionLabel(name, o) {
  if (name === "materials" || name === "kinds" || name === "systemTypes" || name === "systems" || name === "sizes") return groupLabel(o.key, o.label, name);
  if (name === "storeys" && o.label == null) return t("insNoStorey", "No storey");
  if (name === "types" && o.label == null) return t("insNoType", "No type");
  return o.label ?? o.key;
}

// ---------- styles ----------

const STYLE_ID = "ins-style";
const CSS = `
.ins-root{display:flex;flex-direction:column;gap:12px;padding:16px 20px;min-height:0;flex:1;overflow:auto;color:#0f172a;font-size:13px}
.ins-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.ins-title{font-size:16px;font-weight:700}
.ins-sub,.ins-muted{color:#64748b;font-size:12px}
.ins-status{color:#2563eb;font-size:12px;font-weight:600}
.ins-btn{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font-size:12px;font-weight:600;cursor:pointer}
.ins-btn:hover{border-color:#94a3b8;background:#f8fafc}
.ins-btn[disabled]{opacity:.5;cursor:default}
.ins-btn.ins-on{border-color:#2563eb;color:#1d4ed8;background:#eff6ff}
.ins-btn svg{width:14px;height:14px}
.ins-x{display:inline-flex;align-items:center;justify-content:center;padding:2px;border:none;background:transparent;color:#94a3b8;cursor:pointer}
.ins-x:hover{color:#475569}
.ins-x svg{width:16px;height:16px}
.ins-spacer{flex:1}
.ins-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ins-select{padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font-size:12px;font-weight:600}
.ins-pop-wrap{position:relative}
.ins-pop{position:absolute;top:calc(100% + 4px);left:0;z-index:90;width:300px;max-height:340px;display:flex;flex-direction:column;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 8px 24px #0f172a26}
.ins-pop input[type=search]{margin:8px;padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;background:#fff;color:#0f172a}
.ins-pop-list{overflow:auto;padding:0 4px 6px}
.ins-pop-row{display:flex;align-items:center;gap:8px;padding:3px 6px;border-radius:4px;cursor:pointer;font-size:12px}
.ins-pop-row:hover{background:#f1f5f9}
.ins-pop-row span:first-of-type{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ins-count{color:#94a3b8;font-size:11px;font-variant-numeric:tabular-nums}
.ins-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 6px 3px 10px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600}
.ins-chip button{border:0;background:none;color:inherit;cursor:pointer;padding:0 2px}
.ins-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.ins-tile{border:1px solid #e2e8f0;border-radius:8px;background:#fff;padding:10px 12px}
.ins-tile-label{font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.03em}
.ins-tile-value{font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:2px}
.ins-tile-cov{font-size:11px;color:#94a3b8;margin-top:2px}
.ins-tile-cov.ins-low{color:#b45309}
.ins-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;min-height:0}
.ins-card{border:1px solid #e2e8f0;border-radius:8px;background:#fff;padding:12px;min-width:0;display:flex;flex-direction:column;gap:8px}
.ins-card-head{display:flex;align-items:center;gap:8px}
.ins-card-title{font-weight:700;font-size:13px}
.ins-wide{grid-column:1/-1}
.ins-bars{display:flex;flex-direction:column;gap:3px}
.ins-bar{display:grid;grid-template-columns:minmax(90px,38%) 1fr auto;align-items:center;gap:8px;padding:2px 4px;border-radius:4px;font-size:12px;border:0;background:none;text-align:left;color:inherit;width:100%}
button.ins-bar{cursor:pointer}
button.ins-bar:hover{background:#f1f5f9}
.ins-bar.ins-on{background:#eff6ff}
.ins-bar-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ins-bar-track{height:10px;border-radius:3px;background:#f1f5f9;overflow:hidden}
.ins-bar-fill{display:block;height:100%;background:#3b82f6;border-radius:3px}
.ins-bar-fill.ins-grey{background:#94a3b8}
.ins-bar-value{font-variant-numeric:tabular-nums;color:#334155;white-space:nowrap}
.ins-table-wrap{overflow:auto;max-height:480px;border-top:1px solid #e2e8f0}
.ins-table{border-collapse:collapse;width:100%;min-width:1180px;table-layout:fixed;font-size:12px}
.ins-table.ins-table-auto{min-width:0;table-layout:auto}
.ins-table-auto th{cursor:default}
.ins-table th{position:sticky;top:0;background:#f8fafc;text-align:left;font-weight:600;color:#475569;padding:6px 8px;border-bottom:1px solid #e2e8f0;white-space:nowrap;cursor:pointer;user-select:none}
.ins-table th.ins-num,.ins-table td.ins-num{text-align:right}
.ins-table th{overflow:hidden;text-overflow:ellipsis}
.ins-table td{padding:4px 8px;border-bottom:1px solid #f1f5f9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ins-table tr:hover td{background:#f8fafc}
.ins-table tr.ins-sel td{background:#dbeafe}
.ins-layout-dock .ins-table tbody tr{cursor:pointer}
.ins-dq-list{display:flex;flex-direction:column;gap:2px}
.ins-dq-row{display:flex;align-items:center;gap:8px;padding:4px 6px;border:0;border-radius:4px;background:none;color:inherit;font-size:12px;text-align:left;cursor:pointer;width:100%}
.ins-dq-row:hover{background:#f1f5f9}
.ins-dq-row.ins-on{background:#fef3c7}
.ins-dq-row span:nth-child(2){flex:1}
.ins-dq-src{font-size:10px;font-weight:700;text-transform:uppercase;color:#94a3b8;width:64px}
.ins-empty{padding:32px;text-align:center;color:#64748b}
.ins-note{font-size:11px;color:#94a3b8}
/* S6b: discipline switch and class overview */
.ins-modes{display:inline-flex;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden}
.ins-modes button{border:0;border-right:1px solid #cbd5e1;background:#fff;color:#334155;font-size:12px;font-weight:600;padding:4px 10px;cursor:pointer}
.ins-modes button:last-child{border-right:0}
.ins-modes button:hover{background:#f8fafc}
.ins-modes button.ins-on{background:#eff6ff;color:#1d4ed8}
.ins-bars-scroll{max-height:360px;overflow:auto}
/* S6b++: Classes page grid; the dock puts donut and class cards in one row */
.ins-ov{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-template-areas:"filters filters filters filters" "tiles donut donut donut" "hint hint hint hint" "arc arc mep mep" "models models models models";gap:12px;min-height:0}
.ins-ov-filters{grid-area:filters;min-width:0}
.ins-ov-tiles{grid-area:tiles;display:flex;flex-direction:column;gap:12px;min-width:0}
.ins-ov-tiles .ins-tile{flex:1;display:flex;flex-direction:column;justify-content:center}
.ins-ov-donut{grid-area:donut}
.ins-ov-hint{grid-area:hint}
.ins-ov-arcstr{grid-area:arc}
.ins-ov-mep{grid-area:mep}
.ins-ov-models{grid-area:models}
.ins-disc-mep .ins-bar-fill{background:#f97316}
.ins-disc-mep .ins-bar-fill.ins-grey{background:#94a3b8}
.ins-donut-card{flex:0 1 auto}
.ins-donut-body{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.ins-donut{width:132px;height:132px;flex:none}
.ins-donut-slice{stroke:#fff;stroke-width:1;cursor:pointer}
.ins-donut-slice:hover{opacity:.8}
.ins-donut-slice.ins-dim{opacity:.3}
.ins-donut-total{font-size:15px;font-weight:700;fill:currentColor;text-anchor:middle}
.ins-donut-sub{font-size:8px;fill:#64748b;text-anchor:middle}
.ins-donut-legend{flex:1 1 300px;min-width:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 16px;font-size:12px}
.ins-donut-col{display:flex;flex-direction:column;gap:1px;min-width:0}
.ins-donut-row{display:flex;align-items:center;gap:6px;border:0;background:none;color:inherit;font:inherit;padding:2px 4px;border-radius:4px;cursor:pointer;text-align:left}
.ins-donut-row:hover{background:#f1f5f9}
.ins-donut-row.ins-on{background:#eff6ff}
.ins-donut-row.ins-donut-head{font-weight:700}
.ins-swatch{width:10px;height:10px;border-radius:2px;flex:none}
.ins-donut-name{flex:1;min-width:0;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ins-donut-val{color:#64748b;font-variant-numeric:tabular-nums;white-space:nowrap}
.ins-layout-dock .ins-donut{width:96px;height:96px}
.ins-layout-dock .ins-donut-legend{font-size:11px}
.ins-layout-dock .ins-bars-scroll{max-height:none}
.ins-layout-dock .ins-ov{grid-template-columns:minmax(200px,auto) minmax(0,1fr) minmax(0,1fr);grid-template-areas:"filters filters filters" "donut arc mep" "models models models";gap:8px}
.ins-layout-dock :is(.ins-ov-tiles,.ins-ov-hint){display:none}
.ins-layout-dock .ins-ov .ins-card{padding:8px 10px;gap:6px}
.ins-layout-dock .ins-ov .ins-bars-scroll{max-height:max(96px,calc(var(--ins-dock-h,42vh) - 190px))}
.ins-layout-dock .ins-donut-body{flex-wrap:nowrap}
.ins-layout-dock .ins-donut-legend{grid-template-columns:1fr}
.ins-layout-dock .ins-donut-row:not(.ins-donut-head){display:none}
/* dock: bottom panel over the 3D view */
#insightsSection.ins-dock{flex:0 0 var(--ins-dock-h,42vh)!important;height:var(--ins-dock-h,42vh)!important;min-height:160px;max-height:85vh;border-top:2px solid #cbd5e1}
#ins-dock-resizer{display:none}
#insightsSection.ins-dock #ins-dock-resizer{display:block;position:absolute;top:-3px;left:0;right:0;height:8px;cursor:ns-resize;z-index:80;background:transparent}
#insightsSection.ins-dock #ins-dock-resizer:hover{background:rgba(79,70,229,.25)}
.ins-layout-dock{padding:8px 12px;gap:8px}
.ins-layout-dock .ins-title{font-size:14px}
.ins-layout-dock .ins-tile{padding:6px 10px}
.ins-layout-dock .ins-tile-value{font-size:15px}
.ins-layout-dock .ins-grid{grid-template-columns:repeat(4,minmax(0,1fr))}
.ins-layout-dock .ins-table-card{grid-column:span 2}
.ins-layout-dock .ins-table-wrap{max-height:none}
/* tablet: hidden in v1 (D28) */
.viewer-tablet #insightsSection,.viewer-tablet #ins-btn-dock,.viewer-tablet #nav-insights{display:none!important}
html.dark #insightsSection{background:var(--viewer-ui-surface,#171717);border-color:var(--viewer-ui-border,#404040)}
html.dark .ins-root{color:#f5f5f5}
html.dark :is(.ins-tile,.ins-card,.ins-pop){background:#262626;border-color:#404040}
html.dark .ins-modes{border-color:#404040}
html.dark .ins-donut-slice{stroke:#262626}
html.dark :is(.ins-donut-sub){fill:#a3a3a3}
html.dark .ins-donut-val{color:#a3a3a3}
html.dark .ins-donut-row:hover{background:#1f1f1f}
html.dark .ins-donut-row.ins-on{background:#1e293b}
html.dark .ins-modes button{background:#262626;color:#e5e5e5;border-color:#404040}
html.dark .ins-modes button:hover{background:#1f1f1f}
html.dark .ins-modes button.ins-on{background:#1e293b;color:#93c5fd}
html.dark :is(.ins-btn,.ins-select,.ins-pop input[type=search]){background:#262626;border-color:#404040;color:#e5e5e5}
html.dark .ins-btn:hover{background:#1f1f1f;border-color:#737373}
html.dark .ins-x{color:#a3a3a3}
html.dark .ins-x:hover{color:#f5f5f5}
html.dark .ins-btn.ins-on{border-color:#60a5fa;color:#93c5fd;background:#1e293b}
html.dark :is(.ins-sub,.ins-muted,.ins-tile-label,.ins-empty){color:#a3a3a3}
html.dark :is(.ins-count,.ins-tile-cov,.ins-note,.ins-dq-src){color:#737373}
html.dark .ins-status{color:#60a5fa}
html.dark :is(.ins-pop-row:hover,button.ins-bar:hover,.ins-dq-row:hover){background:#1f1f1f}
html.dark .ins-bar.ins-on{background:#1e293b}
html.dark .ins-bar-track{background:#1f1f1f}
html.dark .ins-bar-value{color:#d4d4d4}
html.dark .ins-table th{background:#1f1f1f;color:#d4d4d4;border-color:#404040}
html.dark .ins-table td{border-color:#333}
html.dark .ins-table tr:hover td{background:#1f1f1f}
html.dark .ins-table tr.ins-sel td{background:#1e3a5f}
html.dark .ins-table-wrap{border-color:#404040}
html.dark :is(.ins-chip,.ins-dq-row.ins-on){background:#422006;color:#fcd34d}
html.dark #insightsSection.ins-dock{border-top-color:#404040}
`;

function ensureStyle() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}

// ---------- panel ----------

export function initInsPanel(host, { listModels, rawModel }) {
  ensureStyle();
  const root = document.createElement("div");
  root.className = "ins-root ins-layout-page";
  host.appendChild(root);

  let state = defaultState();
  let layout = "page";
  let visible = false;
  let openPop = null;          // name of the open filter list
  let popSearch = "";
  const cache = new Map();     // "modelId|discipline" -> { model, name, data }; data null: nothing to read
  const scans = new Map();     // modelId -> { model, name, scan } (class index, S6b)
  let mode = "overview";       // "overview" | "arcstr" | "mep"
  let classPick = [];          // classes picked in the overview (3D link)
  let scanVersion = 0;         // bumps when the scans change
  let stale = true;
  let rows = [];
  let generation = 0;
  let progress = null;         // { model, done, total } while collecting
  let rowsVersion = 0;         // bumps when rows are rebuilt
  let rowsPartial = false;     // S6h: rows drawn while reading, totals still rising
  let lastView = null;         // the view drawn last (3D link reads it)
  let isolated = false;        // dock: 3D shows only the filtered rows
  let isoSig = null;           // filter + rows the 3D isolation was made for
  let isoSeq = 0;              // a newer isolation drops an older one
  let painted = false;         // C9: Custom colours shown in 3D (paint owner "insights")
  let isoNote = "";            // status line of the 3D link
  let selKeys = new Set();     // row keys selected in 3D
  let exportOpen = false;      // C8: the Export format list is open
  const buildView = createViewBuilder(); // keeps parts whose inputs did not change
  // P20: the Custom view (its own reading, cache and setups)
  const custom = createCustomView({
    listModels, rawModel, t, esc, locale, arcPath,
    scanFor: (id) => scans.get(id)?.scan || null,
    render: () => { if (mode === "custom") render(); },
    renderStatus: () => { if (mode === "custom") renderStatus(); },
    canDrawPartial: () => canDrawPartial(),
    isCustom: () => mode === "custom",
    onPick: () => { if (layout === "dock") setIsolated(true); },
  });

  // Scan every loaded model (class index), then, outside the overview,
  // read the current discipline of each model not cached for its engine
  // object. Models that left are dropped. A newer call cancels this one.
  async function collect() {
    const gen = ++generation;
    const loaded = (listModels() || []).filter((m) => rawModel(m.id)?.model);
    const ids = new Set(loaded.map((m) => m.id));
    for (const key of [...cache.keys()]) {
      const id = key.slice(0, key.lastIndexOf("|"));
      if (!ids.has(id) || cache.get(key).model !== rawModel(id)?.model) cache.delete(key);
    }
    for (const id of [...scans.keys()]) {
      if (ids.has(id) && scans.get(id).model === rawModel(id)?.model) continue;
      scans.delete(id);
      scanVersion += 1;
    }
    for (const m of loaded) {
      const name = m.fileName || m.id;
      const hit = scans.get(m.id);
      if (hit) { hit.name = name; continue; }
      progress = { model: name, scan: true };
      if (mode === "overview") render(); else renderStatus();
      let scan = null;
      try { scan = await scanModel(rawModel(m.id).model); } catch (err) { console.warn("[ins] class scan failed for", m.id, err); }
      if (gen !== generation) return;
      scans.set(m.id, { model: rawModel(m.id).model, name, scan });
      scanVersion += 1;
    }
    progress = null;
    if (mode === "overview" || mode === "custom") {
      stale = false;
      render();
      if (mode === "custom") custom.activate();
      return;
    }
    const discipline = mode;
    // rows of every model of this discipline read so far; `partial` is the
    // model being read (S6h progressive display)
    const rowsSoFar = (partial = null) => buildRows(loaded
      .map((m) => {
        if (partial && partial.modelId === m.id) return { modelId: m.id, modelName: partial.name, data: partial.data };
        const c = cache.get(`${m.id}|${discipline}`);
        return c?.data ? { modelId: m.id, modelName: c.name, data: c.data } : null;
      })
      .filter(Boolean));
    let lastDraw = 0;           // first chunk draws at once
    let drawEvery = 1000;       // ms; about 3 x the row build time when larger
    // redraw with what is read so far, at most every drawEvery ms
    const drawSoFar = (partial) => {
      if (performance.now() - lastDraw < drawEvery || !canDrawPartial()) return;
      const t0 = performance.now();
      rows = rowsSoFar(partial);
      rowsPartial = true;
      drawEvery = Math.max(1000, 3 * (performance.now() - t0));
      rowsVersion += 1;
      render();
      lastDraw = performance.now();
    };
    const last = loaded[loaded.length - 1];
    for (const m of loaded) {
      const raw = rawModel(m.id);
      const name = m.fileName || m.id;
      const key = `${m.id}|${discipline}`;
      const hit = cache.get(key);
      if (hit) { hit.name = name; continue; }
      const scan = scans.get(m.id)?.scan;
      // no scan (scan failed): read every element, as before S6b
      const only = scan ? idsForDiscipline(scan, discipline) : null;
      if (only && !only.length) { cache.set(key, { model: raw.model, name, data: null }); continue; }
      progress = { model: name, done: 0, total: only ? only.length : 0 };
      render();
      let data = null;
      try {
        data = await collectModel(raw.model, {
          file: raw.file,
          onlyIds: only,
          isCancelled: () => gen !== generation,
          onProgress: (done, total) => {
            if (gen !== generation) return;
            progress = { model: name, done, total };
            renderStatus();
          },
          onChunk: (data) => {
            if (gen !== generation || data.done >= data.total) return;
            drawSoFar({ modelId: m.id, name, data });
          },
        });
      } catch (err) {
        console.warn("[ins] collection failed for", m.id, err);
      }
      if (gen !== generation) return;
      if (data) cache.set(key, { model: raw.model, name, data });
      // a finished model shows at once unless the final draw follows
      if (data && m !== last) drawSoFar(null);
    }
    progress = null;
    stale = false;
    rows = rowsSoFar();
    rowsPartial = false;
    rowsVersion += 1;
    render();
  }

  // S6h: a redraw while reading would close an open filter list or take
  // the focus from a field of the panel: wait for the next chunk then
  function canDrawPartial() {
    if (!visible || openPop) return false;
    const a = document.activeElement;
    return !(a && root.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
  }

  // scanned models, in the viewer's order, for the overview and its 3D link
  const scanList = () => (listModels() || [])
    .filter((m) => scans.get(m.id)?.scan)
    .map((m) => {
      const { scan, name } = scans.get(m.id);
      return { modelId: m.id, modelName: name, classes: scan.classes, elements: scan.elements, storeys: scan.storeys };
    });
  // S6b+3: the Classes page under the shared filter (scope, models, storeys)
  const overviewScans = () => filterScans(scanList(), state.filter);
  const overviewFiltered = () => {
    const f = state.filter;
    return (f.scope || "building") !== "building" || (f.models || []).length > 0 || (f.storeys || []).length > 0;
  };

  // Overview or one discipline. A discipline starts from an empty filter
  // and reads only what is not cached yet.
  function setMode(next) {
    if (next === mode) return;
    mode = next;
    openPop = null;
    // one shared filter (S6b+3): scope, models and storeys carry over
    const base = defaultState();
    const f = state.filter;
    const measures = BAR_MEASURES_BY[next] || BAR_MEASURES_BY.arcstr;
    state = { ...base, discipline: next, barMeasure: measures.includes(state.barMeasure) ? state.barMeasure : "count", filter: { ...base.filter, scope: f.scope || "building", models: [...(f.models || [])], storeys: [...(f.storeys || [])] } };
    rows = [];
    rowsPartial = false;
    lastView = null;
    selKeys = new Set();
    rowsVersion += 1;
    collect(); // draws the reading state, or the cached rows at once
  }

  // ---------- 3D link ----------

  // Isolate the filtered rows in every model and fit the view to them.
  // paint (C9, Custom): [{ modelId, localIds, color }] coloured after.
  async function applyIsolation(groups, paint = null) {
    const seq = ++isoSeq;
    const ev = window.__extViewer;
    if (!ev?.isolate) return;
    if (!groups.length) {
      isoNote = t("insIsolateNone", "No elements match: the 3D view shows all.");
      renderStatus();
      await showViewerDefault();
      return;
    }
    isoNote = "";
    renderStatus();
    await ev.isolate(groups);
    if (seq !== isoSeq) return;
    if (paint?.length) await paintIsolated(paint, seq);
    else await clearPaint();
    if (seq !== isoSeq) return;
    const boxes = [];
    await Promise.all(groups.map(async (g) => {
      try {
        const raw = await rawModel(g.modelId)?.model?.getBoxes?.(g.localIds);
        for (const b of Array.isArray(raw) ? raw : [raw]) if (b) boxes.push({ min: b.min, max: b.max });
      } catch (err) { /* a model without boxes keeps the view */ }
    }));
    if (seq !== isoSeq) return;
    const box = unionBox(boxes);
    // no camera flight: each chart click answers at once
    if (box) window.__cooModels?.fitToBox?.(box, 1, false);
  }

  // Called after each render: re-isolate when the filter or the rows changed.
  // Overview: the picked classes (none picked: the viewer's own view).
  function syncIsolation() {
    if (!isolated || layout !== "dock") return;
    if (mode === "custom") {
      // P20: the filtered rows of the Custom view, once reading ended
      if (custom.busy()) return;
      const sig = JSON.stringify(["custom", custom.isoSig()]);
      if (sig === isoSig) return;
      isoSig = sig;
      const groups = custom.isolateGroups();
      if (!groups.length) { isoSeq += 1; showViewerDefault(); return; }
      applyIsolation(groups, custom.paintGroups()).catch((err) => console.warn("[ins] isolate failed", err));
      return;
    }
    const overview = mode === "overview";
    // S6h: rows still rising while reading; isolate the final rows
    if (!overview && progress) return;
    if (!overview && !lastView) return;
    const sig = JSON.stringify(overview ? ["overview", classPick, state.filter, scanVersion] : [mode, state.filter, state.dq, rowsVersion]);
    if (sig === isoSig) return;
    isoSig = sig;
    if (overview && !classPick.length && !overviewFiltered()) {
      isoSeq += 1;
      isoNote = "";
      renderStatus();
      showViewerDefault();
      return;
    }
    let groups;
    if (overview) {
      const list = overviewScans();
      groups = classGroups(list, classPick.length ? classPick : [...new Set(list.flatMap((x) => [...x.classes.keys()]))]);
    } else groups = isolateGroups(lastView.rows);
    applyIsolation(groups).catch((err) => console.warn("[ins] isolate failed", err));
  }

  // C9: colour the isolated Custom groups like the legend. One painter at
  // a time: the classifier, Filter or External Data colours switch off.
  async function paintIsolated(paint, seq) {
    const ev = window.__extViewer;
    if (!ev?.color) return;
    await window.__paintOwner?.claim?.("insights", releasedPaint);
    if (seq !== isoSeq) return;
    painted = true;
    await ev.color(paint, null);
  }

  // Our own colours go (isolation off, Reset, another view, close).
  async function clearPaint() {
    if (!painted) return;
    painted = false;
    window.__paintOwner?.release?.("insights");
    try { await window.__extViewer?.clearColor?.(); } catch (err) { console.warn("[ins] clear colours failed", err); }
  }

  // Paint-owner release: another tool colours the model now. Isolation
  // stays; the next Custom change paints again.
  async function releasedPaint() {
    if (!painted) return;
    painted = false;
    if (isolated && mode === "custom") {
      isoNote = t("insCuPaintOff", "Colours off: another tool colours the model.");
      renderStatus();
    }
    await window.__extViewer?.clearColor?.();
  }

  // Back to the viewer's own visibility (spaces stay hidden by default).
  // Older main.js without the bridge: show every element.
  function showViewerDefault() {
    clearPaint();
    const m = window.__cooModels;
    const run = m?.restoreVisibility ? m.restoreVisibility() : window.__extViewer?.showAll?.();
    return Promise.resolve(run).catch((err) => console.warn("[ins] restore visibility failed", err));
  }

  // Reset filters (P20 C7): the Insights filters are cleared by the caller;
  // here isolation ends and, in the 3D panel, the viewer's own "Reset all
  // filters" (toolbar) runs, so its isolation, hidden elements and
  // classifier come back too. Page layout: only the Insights side.
  function resetViewer() {
    clearPaint();
    const was = isolated;
    isolated = false;
    isoSig = null;
    isoNote = "";
    isoSeq += 1;
    const run = layout === "dock" && typeof window.resetAllFilters === "function" ? window.resetAllFilters()
      : was ? showViewerDefault() : null;
    return Promise.resolve(run).catch((err) => console.warn("[ins] reset failed", err));
  }

  function setIsolated(on) {
    if (isolated === on) return;
    isolated = on;
    isoSig = null;
    isoNote = "";
    if (!on) {
      isoSeq += 1;
      showViewerDefault();
    }
  }

  // Select a table row's element in its own model and zoom to it.
  async function selectRow(key) {
    const row = lastView?.rows.find((r) => r.key === key);
    const m = window.__cooModels;
    if (!row || !m || typeof window.selectByExpressID !== "function") return;
    const active = (m.list?.() || []).find((x) => x.active);
    if (active?.id !== row.modelId && m.setActive) {
      m.setActive(row.modelId);
      await m.activeSettled?.();
    }
    window.selectByExpressID(row.id, "ins-panel");
    m.focus?.(row.modelId, [row.id]);
  }

  // parts: redraw only these regions (see render); none = all
  function setState(next, parts) {
    state = { ...state, ...next };
    render(parts);
  }

  // ---------- drawing ----------

  function renderStatus() {
    const el = root.querySelector(".ins-status");
    if (!el) return;
    if (mode === "custom") { el.textContent = custom.status() || isoNote; return; }
    el.textContent = !progress ? isoNote
      : progress.scan ? t("insScanning", "Scanning {model}", { model: progress.model })
        : t("insReading", "Reading {model}: {done} of {total} elements", { model: progress.model, done: progress.done, total: progress.total })
          + (rowsPartial ? ` ${t("insRising", "Totals still rising.")}` : "");
  }

  // C8: Export with a format list, like the Attributes Explorer
  function exportMenuHtml(disabled) {
    const item = (fmt, key, fb) => `<label class="ins-pop-row" data-act="excel" data-format="${fmt}"><span>${esc(t(key, fb))}</span></label>`;
    const list = exportOpen && !disabled
      ? `<div class="ins-pop ins-export-pop" role="menu" style="width:180px;left:auto;right:0"><div class="ins-pop-list" style="padding:6px 4px">${item("xlsx", "tbExportAsXlsx", "Export as .XLSX")}${item("ods", "tbExportAsOds", "Export as .ODS")}${item("csv", "tbReducedCsv", "Reduced .CSV")}</div></div>` : "";
    return `<div class="ins-pop-wrap"><button type="button" class="ins-btn" data-act="excel-menu" aria-expanded="${exportOpen}" ${disabled ? "disabled" : ""} title="${esc(t("insExcelTip", "Export every filtered element as an Excel file"))}"><i data-lucide="file-output"></i>${esc(t("tbExport", "Export"))}<i data-lucide="chevron-down"></i></button>${list}</div>`;
  }

  // ov: class overview totals (overview mode), else null
  function headHtml(view, models, ov = null) {
    const cu = mode === "custom" ? custom : null;
    const sub = cu
      ? (cu.hasRows() ? t("insSubtitle", "{models} models, {elements} elements read", { models: cu.modelCount(), elements: formatNumber(cu.rowCount(), 0, locale()) }) : "")
      : ov
      ? t("insOverviewSub", "{models} models, {elements} elements", { models: formatNumber(ov.models.filter((m) => m.total).length, 0, locale()), elements: formatNumber(ov.totals.total, 0, locale()) })
      : models
        ? t("insSubtitle", "{models} models, {elements} elements read", { models, elements: formatNumber(rows.length, 0, locale()) })
        : "";
    const modes = `<div class="ins-modes" role="group" aria-label="${esc(t("insModeGroup", "Insights view"))}">${MODES
      .map((k) => `<button type="button" class="${mode === k ? "ins-on" : ""}" data-act="mode" data-mode="${k}" aria-pressed="${mode === k}">${esc(txt(MODE_TEXT[k]))}</button>`).join("")}</div>`;
    return `<div class="ins-head" data-part="head">
      <div class="ins-title">${esc(t("insTitle", "Model Insights"))}</div>
      ${modes}
      <div class="ins-sub">${esc(sub)}</div>
      <div class="ins-status" role="status"></div>
      <div class="ins-spacer"></div>
      ${!view && !ov && !cu?.hasRows() ? "" : layout === "page"
        ? `<button type="button" class="ins-btn" data-act="show3d" title="${esc(t("insShow3dTip", "Open the 3D viewer with these elements isolated"))}"><i data-lucide="box"></i>${esc(t("insShow3d", "Show in 3D"))}</button>`
        : `<button type="button" class="ins-btn ${isolated ? "ins-on" : ""}" data-act="isolate" aria-pressed="${isolated}" title="${esc(t("insIsolateTip", "Show only the filtered elements in the 3D view"))}"><i data-lucide="scan-eye"></i>${esc(t("insIsolate", "Isolate in 3D"))}</button>`}
      ${(view && !ov) || cu?.hasRows() ? exportMenuHtml(cu ? cu.busy() : progress || !view.rows.length) : ""}
      <button type="button" class="ins-btn" data-act="refresh" ${progress || cu?.busy() ? "disabled" : ""} title="${esc(t("insRefreshTip", "Read the loaded models again"))}"><i data-lucide="refresh-cw"></i>${esc(t("insRefresh", "Refresh"))}</button>
      ${layout === "dock" ? `<button type="button" class="ins-x" data-act="close" title="${esc(t("insClose", "Close"))}" aria-label="${esc(t("insClose", "Close"))}"><i data-lucide="x"></i></button>` : ""}
    </div>`;
  }

  function filtersHtml(view, keys = FILTER_KEYS_BY[mode] || FILTER_KEYS_BY.arcstr) {
    const f = state.filter;
    const scope = `<select class="ins-select" data-act="scope" aria-label="${esc(t("insScope", "Scope"))}">${Object.keys(SCOPE_TEXT)
      .map((k) => `<option value="${k}" ${f.scope === k ? "selected" : ""}>${esc(txt(SCOPE_TEXT[k]))}</option>`).join("")}</select>`;
    const pops = keys.map((name) => {
      const n = (f[name] || []).length;
      const label = txt(FILTER_TEXT[name]) + (n ? ` (${n})` : "");
      return `<div class="ins-pop-wrap"><button type="button" class="ins-btn ${n ? "ins-on" : ""}" data-act="pop" data-name="${name}" aria-expanded="${openPop === name}">${esc(label)}<i data-lucide="chevron-down"></i></button>${openPop === name ? popHtml(name, view) : ""}</div>`;
    }).join("");
    const reset = activeFilterCount(f) || state.dq || (mode === "overview" && classPick.length)
      ? `<button type="button" class="ins-btn" data-act="reset">${esc(t("insResetFilters", "Reset filters"))}</button>` : "";
    const chip = view.dqActive
      ? `<span class="ins-chip">${esc(dqLabel(view.dqActive.code))}${view.dqActive.measure ? `: ${esc(measureLabel(view.dqActive.measure))}` : ""}<button type="button" data-act="dq-clear" aria-label="${esc(t("insClearPick", "Clear"))}">×</button></span>` : "";
    return `<div class="ins-filters" data-part="filters">${scope}${pops}${reset}${chip}</div>`;
  }

  function popHtml(name, view) {
    let opts = view.options[name] || [];
    if (name === "storeys") opts = [...opts].sort((a, b) => String(a.modelId).localeCompare(String(b.modelId)) || (a.elevation ?? Infinity) - (b.elevation ?? Infinity));
    const multiModel = (view.options.models || []).length > 1;
    const q = popSearch.trim().toLowerCase();
    const chosen = new Set(state.filter[name] || []);
    const list = opts
      .map((o) => ({ o, label: optionLabel(name, o) + (multiModel && (name === "storeys" || name === "types") ? ` · ${o.modelId}` : "") }))
      .filter(({ label }) => !q || label.toLowerCase().includes(q));
    const search = opts.length > 10
      ? `<input type="search" data-act="pop-search" value="${esc(popSearch)}" placeholder="${esc(t("insSearch", "Search"))}" aria-label="${esc(t("insSearch", "Search"))}">` : "";
    const items = list.length
      ? list.map(({ o, label }) => `<label class="ins-pop-row"><input type="checkbox" data-act="opt" data-name="${name}" data-key="${esc(o.key)}" ${chosen.has(o.key) ? "checked" : ""}><span title="${esc(label)}">${esc(label)}</span><span class="ins-count">${formatNumber(o.count, 0, locale())}</span></label>`).join("")
      : `<div class="ins-muted" style="padding:6px">${esc(t("insNoValues", "No values"))}</div>`;
    return `<div class="ins-pop" role="dialog" aria-label="${esc(txt(FILTER_TEXT[name]))}">${search}<div class="ins-pop-list">${items}</div></div>`;
  }

  function tilesHtml(view) {
    if (view.mep) return mepTilesHtml(view.mep);
    const tot = view.totals;
    const tile = (label, value, cov) => `<div class="ins-tile"><div class="ins-tile-label">${esc(label)}</div><div class="ins-tile-value">${esc(value || "-")}</div>${cov || ""}</div>`;
    const covLine = (k) => {
      const c = coverageOf(tot[k], tot.count);
      return `<div class="ins-tile-cov ${c.count && c.pct < 50 ? "ins-low" : ""}">${esc(t("insCoverage", "{n} of {count} elements ({pct} %)", { n: formatNumber(c.n, 0, locale()), count: formatNumber(c.count, 0, locale()), pct: c.pct }))}</div>`;
    };
    return `<div class="ins-tiles" data-part="tiles">${tile(measureLabel("count"), formatNumber(tot.count, 0, locale()), "")}${MEASURES
      .map((m) => tile(measureLabel(m.key), formatMeasure(m.key, tot[m.key].sum, locale()), covLine(m.key))).join("")}</div>`;
  }

  // S6c: count, segment length with its coverage, systems
  function mepTilesHtml(m) {
    const tile = (label, value, cov) => `<div class="ins-tile"><div class="ins-tile-label">${esc(label)}</div><div class="ins-tile-value">${esc(value || "-")}</div>${cov || ""}</div>`;
    const c = coverageOf(m.length, m.segments);
    const cov = `<div class="ins-tile-cov ${c.count && c.pct < 50 ? "ins-low" : ""}">${esc(t("insCoverageSegments", "{n} of {count} segments ({pct} %)", { n: formatNumber(c.n, 0, locale()), count: formatNumber(c.count, 0, locale()), pct: c.pct }))}</div>`;
    return `<div class="ins-tiles" data-part="tiles">${tile(measureLabel("count"), formatNumber(m.count, 0, locale()), "")}${tile(measureLabel("length"), formatMeasure("length", m.length.sum, locale()), cov)}${tile(t("insSystems", "Systems"), formatNumber(m.systems, 0, locale()), "")}</div>`;
  }

  function barsHtml(data, filterName) {
    if (!data.bars.length) return `<div class="ins-muted">${esc(t("insNoData", "No values for this measure"))}</div>`;
    const chosen = new Set(state.filter[filterName] || []);
    const rowsHtml = data.bars.map((b) => {
      const label = groupLabel(b.key, b.label, filterName);
      const pct = data.max ? Math.max(1, (b.value / data.max) * 100) : 0;
      const special = b.key === UNALLOCATED || b.key === NO_MATERIAL || b.key === UNNAMED || b.key === SEVERAL;
      const clickable = b.key !== UNALLOCATED;
      const inner = `<span class="ins-bar-label" title="${esc(label)}">${esc(label)}</span><span class="ins-bar-track"><span class="ins-bar-fill ${special ? "ins-grey" : ""}" style="width:${pct.toFixed(1)}%"></span></span><span class="ins-bar-value">${esc(formatMeasure(state.barMeasure, b.value, locale()))}</span>`;
      return clickable
        ? `<button type="button" class="ins-bar ${chosen.has(b.key) ? "ins-on" : ""}" data-act="bar" data-name="${filterName}" data-key="${esc(b.key)}" title="${esc(t("insBarTip", "Filter by {name}", { name: label }))}">${inner}</button>`
        : `<div class="ins-bar">${inner}</div>`;
    }).join("");
    const other = data.other
      ? `<div class="ins-note">${esc(t("insOther", "{groups} more: {value}", { groups: data.other.groups, value: formatMeasure(state.barMeasure, data.other.value, locale()) }))}</div>` : "";
    const missing = data.missing && state.barMeasure !== "count"
      ? `<div class="ins-note">${esc(t("insWithoutValue", "{n} groups without this value", { n: data.missing }))}</div>` : "";
    return `<div class="ins-bars">${rowsHtml}</div>${other}${missing}`;
  }

  function byClassHtml(view) {
    const mep = mode === "mep";
    const measure = `<select class="ins-select" data-act="bar-measure" aria-label="${esc(t("insBarMeasure", "Bar measure"))}">${(BAR_MEASURES_BY[mode] || BAR_MEASURES_BY.arcstr)
      .map((k) => `<option value="${k}" ${state.barMeasure === k ? "selected" : ""}>${esc(measureLabel(k))}</option>`).join("")}</select>`;
    const title = mep ? t("insBySystemType", "By system type") : t("insByClass", "By class");
    return `<section class="ins-card${mep ? " ins-disc-mep" : ""}" data-part="by-class"><div class="ins-card-head"><span class="ins-card-title">${esc(title)}</span><span class="ins-spacer"></span>${measure}</div>${barsHtml(view.byClass, mep ? "systemTypes" : "categories")}</section>`;
  }

  function byMaterialHtml(view) {
    if (mode === "mep") {
      const segNote = state.barMeasure === "length" ? `<div class="ins-note">${esc(t("insSegmentNote", "Only segments carry a length."))}</div>` : "";
      return `<section class="ins-card ins-disc-mep" data-part="by-material"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insByKind", "By kind"))}</span></div>${barsHtml(view.byMaterial, "kinds")}${segNote}</section>`;
    }
    const layerNote = state.barMeasure === "areaNet" || state.barMeasure === "length"
      ? `<div class="ins-note">${esc(t("insLayerNote", "Layered elements count their full area and length for every layer."))}</div>` : "";
    const volNote = state.barMeasure === "count"
      ? `<div class="ins-note">${esc(t("insMaterialCountNote", "An element with several materials counts once for each."))}</div>` : "";
    return `<section class="ins-card" data-part="by-material"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insByMaterial", "By material"))}</span></div>${barsHtml(view.byMaterial, "materials")}${layerNote}${volNote}</section>`;
  }

  function tableHtml(view) {
    const TABLE_COLUMNS = TABLE_COLUMNS_BY[mode] || TABLE_COLUMNS_BY.arcstr;
    const head = TABLE_COLUMNS.map((c) => {
      const num = !COLUMN_TEXT[c];
      const label = num ? measureLabel(c) : txt(COLUMN_TEXT[c]);
      const arrow = state.sort.col === c ? (state.sort.dir === 1 ? " ▲" : " ▼") : "";
      const aria = state.sort.col === c ? (state.sort.dir === 1 ? "ascending" : "descending") : "none";
      return `<th class="${num ? "ins-num" : ""}" data-act="sort" data-col="${c}" aria-sort="${aria}">${esc(label)}${arrow}</th>`;
    }).join("");
    const body = view.table.rows.map((r) => {
      const cells = TABLE_COLUMNS.map((c) => {
        if (!COLUMN_TEXT[c]) return `<td class="ins-num">${esc(formatMeasure(c, r.values[c], locale()))}</td>`;
        const v = c === "model" ? r.modelName ?? r.modelId
          : c === "storey" ? r.storeyName ?? ""
          : c === "category" ? r.category
          : c === "type" ? r.typeName ?? ""
          : c === "name" ? r.name ?? ""
          : c === "system" ? (r.system === SEVERAL ? r.systems.join(", ") : r.system ?? "")
          : c === "kind" ? (r.kind ? groupLabel(r.kind, null, "kinds") : "")
          : c === "size" ? r.size ?? ""
          : materialText(r) || (r.materials.kind === "none" ? "" : t("insUnnamed", "Unnamed material"));
        return `<td title="${esc(v)}">${esc(v)}</td>`;
      }).join("");
      const tip = layout === "dock" ? ` title="${esc(t("insRowTip", "Select in 3D"))}"` : "";
      return `<tr data-key="${esc(r.key)}" class="${selKeys.has(r.key) ? "ins-sel" : ""}"${tip}>${cells}</tr>`;
    }).join("");
    const more = view.table.more
      ? `<button type="button" class="ins-btn" data-act="more">${esc(t("insShowMore", "Show {n} more", { n: Math.min(TABLE_PAGE, view.table.more) }))}</button>` : "";
    const cols = `<colgroup>${TABLE_COLUMNS.map((c) => `<col style="width:${COL_WIDTH[c] || 90}px">`).join("")}</colgroup>`;
    return `<section class="ins-card ins-table-card ins-wide" data-part="table"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insElements", "Elements"))}</span><span class="ins-muted">${esc(t("insShowing", "{shown} of {total}", { shown: formatNumber(view.table.rows.length, 0, locale()), total: formatNumber(view.table.total, 0, locale()) }))}</span><span class="ins-spacer"></span>${more}</div>
      <div class="ins-table-wrap"><table class="ins-table">${cols}<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></section>`;
  }

  function dqHtml(view) {
    const src = { element: t("insDqSrcElement", "Element"), quantity: t("insDqSrcQuantity", "Quantity"), material: t("insDqSrcMaterial", "Material") };
    const list = view.dq.length
      ? view.dq.map((d) => {
        const on = view.dqActive === d;
        const label = dqLabel(d.code) + (d.measure ? `: ${measureLabel(d.measure)}` : "");
        return `<button type="button" class="ins-dq-row ${on ? "ins-on" : ""}" data-act="dq" data-source="${esc(d.source)}" data-code="${esc(d.code)}" data-measure="${esc(d.measure ?? "")}" aria-pressed="${on}"><span class="ins-dq-src">${esc(src[d.source] || d.source)}</span><span>${esc(label)}</span><span class="ins-count">${formatNumber(d.count, 0, locale())}</span></button>`;
      }).join("")
      : `<div class="ins-muted">${esc(t("insDqNone", "No findings"))}</div>`;
    return `<section class="ins-card ins-wide" data-part="dq"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insDataQuality", "Data quality"))}</span><span class="ins-muted">${esc(t("insDqHint", "Click a finding to show its elements."))}</span></div><div class="ins-dq-list">${list}</div></section>`;
  }

  // ---------- class overview (S6b) ----------

  function classBarsHtml(ov, discipline) {
    const list = ov.classes.filter((c) => c.discipline === discipline);
    if (!list.length) return `<div class="ins-muted">${esc(t("insNoValues", "No values"))}</div>`;
    const max = list[0].total;
    const picked = new Set(classPick);
    const multi = ov.models.length > 1;
    return `<div class="ins-bars ins-bars-scroll">${list.map((c) => {
      const pct = max ? Math.max(1, (c.total / max) * 100) : 0;
      const per = multi ? ov.models.filter((m) => c.byModel[m.modelId]).map((m) => `${m.modelName}: ${formatNumber(c.byModel[m.modelId], 0, locale())}`).join("\n") : "";
      const tip = t("insClassTip", "Pick {name} for the 3D view", { name: c.category }) + (per ? "\n" + per : "");
      return `<button type="button" class="ins-bar ${picked.has(c.category) ? "ins-on" : ""}" data-act="class" data-key="${esc(c.category)}" title="${esc(tip)}"><span class="ins-bar-label">${esc(c.category)}</span><span class="ins-bar-track"><span class="ins-bar-fill" style="width:${pct.toFixed(1)}%"></span></span><span class="ins-bar-value">${formatNumber(c.total, 0, locale())}</span></button>`;
    }).join("")}</div>`;
  }

  // S6b+: inner ring per discipline, outer ring top classes plus Other;
  // a slice or legend row picks its classes, like the class bars
  function donutHtml(ov, extra = "") {
    const d = disciplineDonut(ov, 4);
    if (!d.total) return "";
    const n = (v) => formatNumber(v, 0, locale());
    const pct = (s) => `${formatNumber(s.share * 100, 1, locale())} %`;
    const picked = new Set(classPick);
    const on = (s) => s.categories.every((c) => picked.has(c));
    const disc = (k) => txt(MODE_TEXT[k]);
    const rank = { arcstr: 0, mep: 0 };
    const outer = d.outer.map((s) => ({ ...s,
      name: s.category ?? t("insDonutOther", "Other {discipline}", { discipline: disc(s.discipline) }),
      color: s.category == null ? DONUT_COLORS[s.discipline].other : DONUT_COLORS[s.discipline].slices[rank[s.discipline]++] }));
    const inner = d.inner.map((s) => ({ ...s, name: disc(s.discipline), color: DONUT_COLORS[s.discipline].ring }));
    const tip = (s) => t("insDonutTip", "{name}: {count} elements, {share}", { name: s.name, count: n(s.total), share: pct(s) })
      + (s.category == null && s.categories.length > 1 ? "\n" + s.categories.slice(0, 12).join(", ") + (s.categories.length > 12 ? ", ..." : "") : "");
    const keys = (s) => esc(s.categories.join("|"));
    const ring = (list, r0, r1) => {
      let a = 0;
      return list.map((s) => {
        const a1 = a + s.share * Math.PI * 2;
        const path = `<path class="ins-donut-slice${picked.size && !on(s) ? " ins-dim" : ""}" d="${arcPath(r0, r1, a, a1)}" fill="${s.color}" data-act="class-set" data-keys="${keys(s)}"><title>${esc(tip(s))}</title></path>`;
        a = a1;
        return path;
      }).join("");
    };
    const row = (s, head) => `<button type="button" class="ins-donut-row${head ? " ins-donut-head" : ""}${on(s) && picked.size ? " ins-on" : ""}" data-act="class-set" data-keys="${keys(s)}" aria-pressed="${on(s) && picked.size > 0}" title="${esc(tip(s))}"><span class="ins-swatch" style="background:${s.color}"></span><span class="ins-donut-name">${esc(s.name)}</span><span class="ins-donut-val">${esc(n(s.total))} | ${esc(pct(s))}</span></button>`;
    const legend = inner.map((s) => `<div class="ins-donut-col">${row(s, true)}${outer.filter((o) => o.discipline === s.discipline).map((o) => row(o, false)).join("")}</div>`).join("");
    const svg = `<svg class="ins-donut" viewBox="0 0 120 120" role="img" aria-label="${esc(t("insDonutTitle", "Elements by discipline"))}">${ring(inner, 28, 40)}${ring(outer, 42, 58)}<text class="ins-donut-total" x="60" y="62">${esc(n(d.total))}</text><text class="ins-donut-sub" x="60" y="73">${esc(t("insCount", "Elements"))}</text></svg>`;
    const hint = t("insOverviewHint", "Element counts from the model structure. Open insights to read quantities and materials.");
    return `<section class="ins-card ins-donut-card ins-ov-donut"><div class="ins-card-head"><span class="ins-card-title" title="${esc(hint)}">${esc(t("insDonutTitle", "Elements by discipline"))}</span><span class="ins-spacer"></span>${extra}</div><div class="ins-donut-body">${svg}<div class="ins-donut-legend">${legend}</div></div></section>`;
  }

  function overviewHtml(ov, filterView) {
    const n = (v) => formatNumber(v, 0, locale());
    const tile = (label, value) => `<div class="ins-tile"><div class="ins-tile-label">${esc(label)}</div><div class="ins-tile-value">${esc(value)}</div></div>`;
    const head = ["insColModel|Model", "insCount|Elements", "insModeArcStr|ARC + STR", "insModeMep|MEP"]
      .map((x, i) => { const [k, f] = x.split("|"); return `<th class="${i ? "ins-num" : ""}">${esc(t(k, f))}</th>`; }).join("");
    const body = ov.models.map((m) => `<tr><td title="${esc(m.modelName)}">${esc(m.modelName)}</td><td class="ins-num">${n(m.total)}</td><td class="ins-num">${n(m.arcstr)}</td><td class="ins-num">${n(m.mep)}</td></tr>`).join("");
    const card = (k, titleKey, titleFb) => `<section class="ins-card ins-ov-${k} ins-disc-${k}"><div class="ins-card-head"><span class="ins-card-title" title="${esc(txt(LAUNCH_TEXT[k]))}">${esc(t(titleKey, titleFb))}</span><span class="ins-muted">${n(ov.totals[k])}</span><span class="ins-spacer"></span><button type="button" class="ins-btn" data-act="mode" data-mode="${k}" ${ov.totals[k] ? "" : "disabled"}><i data-lucide="chart-column"></i>${esc(t("insOpenInsights", "Open insights"))}</button></div>${classBarsHtml(ov, k)}</section>`;
    return `<div class="ins-ov"><div class="ins-ov-filters">${filtersHtml(filterView, ["models", "storeys"])}</div><div class="ins-ov-tiles">${tile(t("insModels", "Models"), n(ov.models.filter((m) => m.total).length))}${tile(t("insCount", "Elements"), n(ov.totals.total))}</div>${donutHtml(ov)}
      <div class="ins-ov-hint ins-muted">${esc(t("insOverviewHint", "Element counts from the model structure. Open insights to read quantities and materials."))}</div>
      ${card("arcstr", "insArcStrClasses", "ARC + STR classes")}${card("mep", "insMepClasses", "MEP classes")}
      <section class="ins-card ins-ov-models"><div class="ins-card-head"><span class="ins-card-title">${esc(t("insModels", "Models"))}</span></div><div class="ins-table-wrap"><table class="ins-table ins-table-auto"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></section></div>`;
  }

  // Each region carries data-part; a redraw of some parts replaces only
  // those, so a chart click does not lay out the table again.
  const PART_HTML = {
    head: (v, models) => headHtml(v, models),
    filters: (v) => filtersHtml(v),
    tiles: (v) => tilesHtml(v),
    "by-class": (v) => byClassHtml(v),
    "by-material": (v) => byMaterialHtml(v),
    table: (v) => tableHtml(v),
    dq: (v) => dqHtml(v),
  };

  function render(parts) {
    if (!visible) return;
    const cls = `ins-root ins-layout-${layout}`;
    if (root.className !== cls) { root.className = cls; parts = null; }
    if (mode === "custom") {
      const body = custom.html();
      syncIsolation(); // 3D work starts before the DOM work
      root.innerHTML = headHtml(null, 0) + body;
      renderStatus();
      if (window.lucide?.createIcons) window.lucide.createIcons({ nameAttr: "data-lucide", root });
      return;
    }
    if (mode === "overview") {
      const list = scanList();
      if (!list.length) {
        const none = !(listModels() || []).some((m) => rawModel(m.id)?.model);
        root.innerHTML = headHtml(null, 0) + `<div class="ins-empty">${esc(none
          ? t("insNoModels", "Open models in the 3D viewer to see their quantities and materials.")
          : progress ? t("insCollecting", "Reading the models...") : t("insNotRead", "The models could not be read."))}</div>`;
      } else {
        const ov = classOverview(filterScans(list, state.filter));
        syncIsolation(); // 3D work starts before the DOM work
        root.innerHTML = headHtml(null, 0, ov) + overviewHtml(ov, { options: scanOptions(list, state.filter.scope), dqActive: null });
      }
      renderStatus();
      if (window.lucide?.createIcons) window.lucide.createIcons({ nameAttr: "data-lucide", root });
      return;
    }
    // rows are rebuilt when a collection ends: until then show the last
    // complete result, or the reading state on the first read
    const models = new Set(rows.map((r) => r.modelId)).size;
    const partial = parts && models && parts.every((p) => root.querySelector(`[data-part="${p}"]`));
    const touches = (p) => !partial || parts.includes(p);
    const keepScroll = touches("filters") ? root.querySelector(".ins-pop-list")?.scrollTop || 0 : 0;
    const tableScroll = touches("table") ? root.querySelector(".ins-table-wrap")?.scrollTop || 0 : 0;
    if (partial) {
      const view = buildView(rows, state);
      lastView = view;
      syncIsolation(); // 3D work starts before the DOM work
      for (const p of parts) root.querySelector(`[data-part="${p}"]`).outerHTML = PART_HTML[p](view, models);
    } else if (!models && !progress) {
      const none = !(listModels() || []).some((m) => rawModel(m.id)?.model);
      root.innerHTML = headHtml(null, 0) + `<div class="ins-empty">${esc(none
        ? t("insNoModels", "Open models in the 3D viewer to see their quantities and materials.")
        : scans.size && !stale ? t("insNoDiscipline", "The loaded models have no elements of this kind.")
          : t("insNotRead", "The models could not be read."))}</div>`;
    } else if (!models) {
      root.innerHTML = headHtml(null, 0) + `<div class="ins-empty">${esc(t("insCollecting", "Reading the models..."))}</div>`;
    } else {
      const view = buildView(rows, state);
      lastView = view;
      syncIsolation(); // 3D work starts before the DOM work
      root.innerHTML = headHtml(view, models) + filtersHtml(view) + tilesHtml(view)
        + `<div class="ins-grid">${byClassHtml(view)}${byMaterialHtml(view)}${tableHtml(view)}${dqHtml(view)}</div>`;
    }
    renderStatus();
    // a scroll write lays the page out: only for parts drawn again
    const pl = touches("filters") && keepScroll ? root.querySelector(".ins-pop-list") : null;
    if (pl) pl.scrollTop = keepScroll;
    const tw = touches("table") && tableScroll ? root.querySelector(".ins-table-wrap") : null;
    if (tw) tw.scrollTop = tableScroll;
    if (window.lucide?.createIcons) window.lucide.createIcons({ nameAttr: "data-lucide", root });
  }

  // S8: every filtered row of the open view as an Excel file (ins-excel.js)
  // C8: .xlsx / .ods keep every sheet; .csv is the main table only
  function writeBook(XLSX, wb, file, format) {
    if (format === "csv") XLSX.writeFile(reducedCsvBook(XLSX, wb), file, { bookType: "csv" });
    else XLSX.writeFile(wb, file, { bookType: format === "ods" ? "ods" : "xlsx", compression: true });
  }

  async function exportExcel(format = "xlsx") {
    const XLSX = window.XLSX;
    if (!XLSX?.utils || typeof XLSX.writeFile !== "function") {
      isoNote = t("insExcelNoLib", "Excel export is not available (SheetJS not loaded).");
      renderStatus();
      return;
    }
    if (mode === "custom") return exportCustomExcel(XLSX, format);
    if (mode === "overview" || progress) return;
    const view = buildView(rows, state);
    if (!view.rows.length) return;
    const loaded = (listModels() || []).filter((m) => cache.get(`${m.id}|${mode}`)?.data);
    const models = loaded.map((m) => {
      const c = cache.get(`${m.id}|${mode}`);
      return { name: c.name, schema: m.schema || "", unit: c.data.units?.length?.label || "" };
    });
    // the filter in words: scope, then each list with picks
    const f = state.filter;
    const filter = [];
    if ((f.scope || "building") !== "building") filter.push([t("insScope", "Scope"), txt(SCOPE_TEXT[f.scope] || [f.scope, f.scope])]);
    for (const name of FILTER_KEYS_BY[mode] || FILTER_KEYS_BY.arcstr) {
      const keys = f[name] || [];
      if (!keys.length) continue;
      const opts = view.options[name] || [];
      filter.push([txt(FILTER_TEXT[name]), keys.map((k) => { const o = opts.find((x) => x.key === k); return o ? optionLabel(name, o) : k; }).join(", ")]);
    }
    const pick = view.dqActive;
    const dq = pick ? dqLabel(pick.code) + (pick.measure ? `: ${measureLabel(pick.measure)}` : "") : null;
    let projectRows = [];
    try { projectRows = (await import("./coo-excel-info.js")).projectInfoRows(); } catch (err) { console.warn("[ins] project info for Excel failed", err); }
    const info = window.__cooProject?.getInfo?.() || {};
    const project = [info.number, info.title].filter((x) => x && String(x).trim()).join("_") || (loaded[0] ? cache.get(`${loaded[0].id}|${mode}`).name : "");
    const date = new Date();
    const wb = buildInsightsWorkbook(XLSX, {
      mode,
      view,
      info: { date, models, filter, dq },
      projectRows,
      labels: { t, group: groupLabel, measure: measureLabel, dq: dqLabel },
    });
    const file = insightsFileName({ date, project, mode, ext: format });
    writeBook(XLSX, wb, file, format);
    isoNote = t("insExcelDone", "Exported {file}.", { file });
    renderStatus();
  }

  // P20 C5: every filtered row of the Custom view, with its groups
  async function exportCustomExcel(XLSX, format = "xlsx") {
    if (custom.busy()) return;
    const d = custom.exportData();
    if (!d.grouping || !d.grouping.rows.length) return;
    let projectRows = [];
    try { projectRows = (await import("./coo-excel-info.js")).projectInfoRows(); } catch (err) { console.warn("[ins] project info for Excel failed", err); }
    const info = window.__cooProject?.getInfo?.() || {};
    const project = [info.number, info.title].filter((x) => x && String(x).trim()).join("_") || (d.models[0]?.name || "");
    const date = new Date();
    const wb = buildCustomWorkbook(XLSX, { setup: d.setup, grouping: d.grouping, info: { date, models: d.models, filter: d.filter }, projectRows, labels: d.labels });
    const file = insightsFileName({ date, project, mode: "custom", setup: d.setup.name, ext: format });
    writeBook(XLSX, wb, file, format);
    isoNote = t("insExcelDone", "Exported {file}.", { file });
    renderStatus();
  }

  // close the filter list without a full re-draw, so a <select> the
  // user is opening is not replaced
  function closePop() {
    openPop = null;
    root.querySelectorAll(".ins-pop").forEach((p) => p.remove());
    root.querySelectorAll('[data-act="pop"][aria-expanded="true"]').forEach((b) => b.setAttribute("aria-expanded", "false"));
  }

  // ---------- input ----------

  root.addEventListener("click", (e) => {
    const tr = e.target.closest("tbody tr[data-key]");
    if (tr && layout === "dock") { selectRow(tr.dataset.key).catch((err) => console.warn("[ins] select failed", err)); return; }
    const el = e.target.closest("[data-act]");
    if (!el || !root.contains(el)) {
      if (openPop && !e.target.closest(".ins-pop")) closePop();
      return;
    }
    const act = el.dataset.act;
    // handled on change / input; a re-draw here would replace an open
    // <select> and close it at once
    if (act === "opt" || act === "pop-search" || act === "scope" || act === "bar-measure") return;
    if (mode === "custom" && act === "cu-reset") { custom.resetFilter(); resetViewer(); render(); return; }
    if (mode === "custom" && act.startsWith("cu-")) { custom.click(el, act); return; }
    if (mode === "custom" && openPop === null) custom.outside(e.target);
    if (openPop && act !== "pop") openPop = null;
    if (act === "excel-menu") { exportOpen = !el.disabled && !exportOpen; render(["head"]); return; }
    if (act === "excel") { exportOpen = false; render(["head"]); exportExcel(el.dataset.format).catch((err) => { console.warn("[ins] Excel export failed", err); isoNote = t("insExcelFailed", "Excel export failed."); renderStatus(); }); return; }
    if (act === "refresh" && mode === "custom") { custom.refresh(); return; }
    if (act === "refresh") { stale = true; for (const k of [...cache.keys()]) if (k.endsWith(`|${mode}`)) cache.delete(k); if (mode === "overview") scans.clear(); collect(); return; }
    if (act === "mode") { if (!el.disabled) setMode(el.dataset.mode); return; }
    if (act === "class") {
      const k = el.dataset.key;
      classPick = classPick.includes(k) ? classPick.filter((x) => x !== k) : [...classPick, k];
      if (layout === "dock") setIsolated(true);
      render();
      return;
    }
    if (act === "class-set") {
      const keys = (el.dataset.keys || "").split("|").filter(Boolean);
      const all = keys.every((k) => classPick.includes(k));
      classPick = all ? classPick.filter((k) => !keys.includes(k)) : [...classPick, ...keys.filter((k) => !classPick.includes(k))];
      if (layout === "dock") setIsolated(true);
      render();
      return;
    }
    if (act === "close") { host.dispatchEvent(new CustomEvent("ins-close", { bubbles: true })); return; }
    if (act === "pop") {
      openPop = openPop === el.dataset.name ? null : el.dataset.name;
      popSearch = "";
      render(["filters"]);
      root.querySelector(".ins-pop input[type=search]")?.focus();
      return;
    }
    if (act === "show3d") { host.dispatchEvent(new CustomEvent("ins-show-3d", { bubbles: true })); return; }
    if (act === "isolate") { setIsolated(!isolated); render(["head"]); return; }
    if (act === "reset" && mode === "custom") { custom.resetFilter(); resetViewer(); render(); return; }
    if (act === "reset") { resetViewer(); classPick = []; setState({ filter: resetFilter(state.filter), dq: null, limit: TABLE_PAGE }); return; }
    if (act === "dq-clear") { setState({ dq: null, limit: TABLE_PAGE }); return; }
    if (act === "bar") { if (layout === "dock") setIsolated(true); setState({ filter: toggleFilterValue(state.filter, el.dataset.name, el.dataset.key), limit: TABLE_PAGE }); return; }
    if (act === "sort") {
      const col = el.dataset.col;
      const dir = state.sort.col === col ? -state.sort.dir : (COLUMN_TEXT[col] ? 1 : -1);
      setState({ sort: { col, dir } }, ["table"]);
      return;
    }
    if (act === "more") { setState({ limit: state.limit + TABLE_PAGE }, ["table"]); return; }
    if (act === "dq") {
      const pick = { source: el.dataset.source, code: el.dataset.code, measure: el.dataset.measure || null };
      const same = state.dq && state.dq.source === pick.source && state.dq.code === pick.code && (state.dq.measure ?? null) === pick.measure;
      setState({ dq: same ? null : pick, limit: TABLE_PAGE });
      return;
    }
    render();
  });
  root.addEventListener("change", (e) => {
    const el = e.target;
    const act = el.dataset?.act;
    if (mode === "custom" && act?.startsWith("cu-")) { custom.change(el, act); return; }
    if (act === "scope") setState({ filter: resetFilter({ scope: el.value }), dq: null, limit: TABLE_PAGE });
    else if (act === "bar-measure") setState({ barMeasure: el.value }, ["by-class", "by-material"]);
    else if (act === "opt") setState({ filter: toggleFilterValue(state.filter, el.dataset.name, el.dataset.key), limit: TABLE_PAGE });
  });
  root.addEventListener("input", (e) => {
    const act = e.target.dataset?.act;
    if (mode === "custom" && act?.startsWith("cu-")) { custom.input(e.target, act); return; }
    if (act !== "pop-search") return;
    popSearch = e.target.value;
    const pos = e.target.selectionStart;
    render(["filters"]);
    const box = root.querySelector(".ins-pop input[type=search]");
    if (box) { box.focus(); box.setSelectionRange(pos, pos); }
  });
  // a click outside the open filter list closes it
  document.addEventListener("pointerdown", (e) => {
    if (openPop && !e.target.closest?.(".ins-pop-wrap")) closePop();
    if (exportOpen && !e.target.closest?.(".ins-pop-wrap")) { exportOpen = false; root.querySelector(".ins-export-pop")?.remove(); }
    if (mode === "custom") custom.outside(e.target);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && openPop) closePop();
    if (e.key === "Escape" && exportOpen) { exportOpen = false; root.querySelector(".ins-export-pop")?.remove(); }
    if (e.key === "Escape" && mode === "custom") custom.escape();
  });

  window.addEventListener("coo-models-changed", () => {
    custom.modelsChanged();
    stale = true;
    if (visible) collect();
  });
  document.addEventListener("languageLoaded", () => render());
  // 3D selection marks its rows and pages the table to the first one
  window.addEventListener("qcp-selection", (e) => {
    selKeys = new Set(selectionKeys(e.detail));
    if (!visible || !lastView || mode === "overview" || mode === "custom") return;
    const limit = limitToShow(lastView.sorted, [...selKeys], state.limit);
    if (limit === state.limit) {
      // rows already drawn: mark them, no redraw
      root.querySelectorAll("tbody tr.ins-sel").forEach((tr) => tr.classList.remove("ins-sel"));
      root.querySelectorAll("tbody tr[data-key]").forEach((tr) => { if (selKeys.has(tr.dataset.key)) tr.classList.add("ins-sel"); });
    } else {
      state = { ...state, limit };
      render(["table"]);
    }
    root.querySelector("tr.ins-sel")?.scrollIntoView({ block: "nearest" });
  });

  return {
    setLayout(next) {
      layout = next === "dock" ? "dock" : "page";
      render();
    },
    show() {
      visible = true;
      render();
      if (stale) collect();
    },
    hide() {
      visible = false;
      openPop = null;
      setIsolated(false);
    },
    // dock opened by "Show in 3D": isolate the current filter
    show3d() {
      isolated = true;
      isoSig = null;
      render();
    },
    get layout() { return layout; },
  };
}

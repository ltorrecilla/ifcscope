// ============================================================
// js/webifc/cls-excel-structure.js - Excel rows for Structure check
// findings and issue numbers (P10 A11)
// ------------------------------------------------------------
// Pure. cls-excel.js builds the sheets; this module only makes rows.
//
// issueNumberIndex(topics, contextOf, numberOf, isClosed)
//   -> Map(issueKeyOf(pairKey, findingKey) -> [{ num, title, closed }])
//   every finding an issue lists (one finding or a grouped issue, D109)
// liveIssueOf(core) -> issueOf for the live issue core (window.__cooBcf),
//   null without one
// issueCell(list) -> "#12, #15 (closed)"; an issue without a number
//   shows its title
// structureInfoRows(sets) -> { header, rows }   INFO overview per pair
// structureSheetRows(sets, { issueOf }) -> [header, ...rows]
//   issueOf(pairKey, findingKey) -> list for issueCell (or null)
//
// Texts are English, the data language of the export (like statuses).
// Import stays clash only (Release 1): nothing here is read back.
// ============================================================

import { issueKeyOf } from "./cls-review.js";

export const CLS_EXCEL_STRUCTURE_BUILD = 1; // v1: first version (P10 A11)

export const ALN_KIND_NAMES = {
  missing: "Missing in STR",
  extra: "Extra in STR",
  "opening-missing": "Opening missing in STR",
  "opening-extra": "Opening extra in STR",
  "opening-provision": "MEP provision in STR",
  "opening-moved": "Opening moved",
  "opening-resized": "Opening resized",
};
const KIND_ORDER = Object.keys(ALN_KIND_NAMES);
const STATUSES = ["New", "Active", "Accepted", "Expected", "Resolved"];

export function issueNumberIndex(topics, contextOf, numberOf = () => null, isClosed = () => false) {
  const out = new Map();
  for (const tp of topics || []) {
    const guid = tp?.guid || tp?.Guid || "";
    if (!guid) continue;
    let c = null;
    try { c = contextOf?.(guid)?.clash || null; } catch { c = null; }
    if (!c?.pairKey || !c?.clashKey) continue;
    let num = null, closed = false;
    try { num = numberOf?.(guid) ?? null; } catch { num = null; }
    try { closed = !!isClosed(tp); } catch { closed = false; }
    const entry = { num: Number.isFinite(+num) && num !== null && num !== "" ? +num : null, title: String(tp.title || ""), closed };
    const keys = Array.isArray(c.clashKeys) && c.clashKeys.length ? new Set(c.clashKeys) : new Set([c.clashKey]);
    for (const key of keys) {
      const k = issueKeyOf(c.pairKey, key);
      const list = out.get(k) || [];
      list.push(entry);
      out.set(k, list);
    }
  }
  return out;
}

export function liveIssueOf(core = (typeof window !== "undefined" ? window.__cooBcf : null)) {
  if (!core?.topics) return null;
  try {
    const ix = issueNumberIndex(core.topics(), (g) => core.contextOf?.(g), (g) => core.numberOf?.(g), (tp) => core.isClosed?.(tp));
    return (pairKey, key) => ix.get(issueKeyOf(pairKey, key)) || null;
  } catch {
    return null;
  }
}

export function issueCell(list) {
  if (!Array.isArray(list) || !list.length) return "";
  const sorted = [...list].sort((x, y) => (x.num ?? Infinity) - (y.num ?? Infinity));
  return sorted.map((e) => (e.num !== null && e.num !== undefined ? "#" + e.num : e.title || "?") + (e.closed ? " (closed)" : "")).join(", ");
}

const mm = (v) => (Number.isFinite(v) ? Math.round(v * 1000) : "");
const sizeText = (s) => (s && Number.isFinite(s.w) && Number.isFinite(s.h) ? `${Math.round(s.w * 1000)} x ${Math.round(s.h * 1000)}` : "");
const sides = (pairKey) => {
  const i = String(pairKey || "").indexOf("\u001F");
  return i < 0 ? { arc: String(pairKey || ""), str: "" } : { arc: pairKey.slice(0, i), str: pairKey.slice(i + 1) };
};

export function bandNameOf(set, key) {
  if (key === "below") return "Below ARC storeys";
  if (key === "above") return "Above ARC storeys";
  if (!key) return "";
  return (set?.stats?.bands || []).find((b) => b.key === key)?.name || key;
}

export function structureInfoRows(sets) {
  const header = ["Structure check (ARC x STR)", "Tolerance (mm)", "Min. opening (mm)", "Last run", "Total", ...STATUSES, ...KIND_ORDER.map((k) => ALN_KIND_NAMES[k])];
  const rows = [];
  for (const s of sets || []) {
    const { arc, str } = sides(s.pairKey);
    const st = Object.fromEntries(STATUSES.map((x) => [x, 0]));
    const kinds = Object.fromEntries(KIND_ORDER.map((k) => [k, 0]));
    let total = 0;
    for (const c of s.clashes?.values?.() || []) {
      total++;
      const status = STATUSES.includes(c.status) ? c.status : "New";
      st[status]++;
      if (c.kind in kinds) kinds[c.kind]++;
    }
    const tol = Number.isFinite(s.options?.tolerance) ? s.options.tolerance : s.tolerance;
    rows.push([
      arc + "  x  " + str,
      mm(tol),
      mm(s.options?.minOpening),
      s.ranAt ? new Date(s.ranAt).toISOString() : "",
      total, ...STATUSES.map((x) => st[x]), ...KIND_ORDER.map((k) => kinds[k]),
    ]);
  }
  return { header, rows };
}

export const STRUCTURE_HEADER = [
  "ID", "Status", "Comment", "Kind", "Storey", "Class", "Assumed load-bearing",
  "ARC model", "ARC element", "ARC class", "ARC GlobalId", "ARC opening GlobalId",
  "STR model", "STR element", "STR class", "STR GlobalId", "STR opening GlobalId",
  "Moved (mm)", "Along (mm)", "Up (mm)", "Width change (mm)", "Height change (mm)",
  "ARC size (mm)", "STR size (mm)", "MEP provision", "Issues",
  "Pair Key", "Finding Key",
];
export const STRUCTURE_WIDTHS = [
  7, 10, 40, 22, 18, 18, 10,
  30, 30, 18, 24, 24,
  30, 30, 18, 24, 24,
  10, 10, 10, 12, 12,
  14, 14, 30, 22,
  55, 60,
];

// One side's cells: element name, class, GlobalId, opening GlobalId. An
// opening finding names its host element and lists the opening apart.
function sideCells(x) {
  if (!x) return ["", "", "", ""];
  if (x.host) return [x.hostName || "", x.hostCls || "", x.host, x.guid || ""];
  return [x.name || "", x.cls || "", x.guid || "", ""];
}

export function structureSheetRows(sets, { issueOf = null } = {}) {
  const rows = [STRUCTURE_HEADER];
  for (const s of sets || []) {
    const { arc, str } = sides(s.pairKey);
    const recs = [...(s.clashes?.values?.() || [])].sort((x, y) => (x.num || 0) - (y.num || 0));
    for (const c of recs) {
      const moved = c.kind === "opening-moved" || c.kind === "opening-resized";
      rows.push([
        c.num || "", c.status || "New", c.comment || "",
        ALN_KIND_NAMES[c.kind] || c.kind || "", bandNameOf(s, c.band), c.cls || "", c.assumed ? "yes" : "",
        arc, ...sideCells(c.a),
        str, ...sideCells(c.b),
        moved ? mm(c.shift) : "", moved ? mm(c.along) : "", moved ? mm(c.up) : "",
        moved ? mm(c.dw) : "", moved ? mm(c.dh) : "",
        sizeText(c.arcSize), sizeText(c.strSize), c.provision || "",
        issueCell(typeof issueOf === "function" ? issueOf(s.pairKey, c.key) : null),
        s.pairKey, c.key,
      ]);
    }
  }
  return rows;
}

// ============================================================
// js/webifc/aln-check.js - Structure check: one run from two read models
// to store findings (P10 A6)
// ------------------------------------------------------------
// Pure. Input: the aln-ifc.js read of both models ({ arc, str }, one
// building frame). Output: what cls-store.js mergeStructureRun takes.
//
// checkStructure(models, opts) -> {
//   findings: [{ key, kind, a, b, band, cls, ... }]   store records
//   bands:    [{ key, kind, name }]                  ARC storeys + below / above
//   stats:    { arc, str, pairs, openings, ms,       counts for the Overview
//               arcCheckedIds }                      ARC GlobalIds compared (the
//                                                    Architecture view isolates them)
//   options:  the options used (tolerance, minOpening, onlyLoadBearingWalls)
// }
// opts: { tolerance (m, D8 minimum 0.02), minOpening (m, D117, 0.05),
//         onlyLoadBearingWalls (D101, true) }
//
// Keys (D115, without the "aln:" prefix the store adds):
//   missing           arc:<guid>
//   extra             str:<guid>
//   opening-*         <hostGuid>#<openingGuid>   (aln-openings.js)
// a = the ARC side { guid, cls, name } (openings: + host, hostCls,
// hostName, mark), b = the STR side, null
// when absent. band = the storey band the finding is listed under: the
// ARC element's band when there is one, else the STR element's (D100).
// cls = the class shown and filtered on (the element, or the host of an
// opening). assumed: ARC LoadBearing not set (D101).
//
// mark (v2, A7): where to draw the opening in 3D, raw IFC world metres:
//   { c: opening centre, hc: host centre, ax: [w, h, through] unit
//     vectors, half: [w, h, d] / 2 }
// aln-view.js places it relative to the host's box in the viewer, so the
// viewer's offset and model moves need no mapping here. null when the
// opening or its host has no box.
// ============================================================

import { buildBands, bandOf } from "./aln-bands.js";
import { pairElements } from "./aln-pair.js";
import { compareOpenings, effectiveTolerance, ALN_SLIVER } from "./aln-openings.js";

export const ALN_CHECK_BUILD = 4; // v4: stats.arcCheckedIds (the ARC elements compared, for the isolated Architecture view); v3: issueDraft (issue title and text per kind) and ALN_ISSUE_LABEL (P10 A9); v2: opening sides carry a 3D mark (P10 A7); v1: first version (P10 A6)

export const ALN_DEFAULTS = Object.freeze({ tolerance: 0.02, minOpening: ALN_SLIVER, onlyLoadBearingWalls: true });

const side = (e) => (e ? { guid: e.guid, cls: e.cls, name: e.name || "" } : null);
const r3 = (v) => Math.round(v * 1000) / 1000 || 0;
const centreOf = (b) => (b?.min && b?.max ? [0, 1, 2].map((i) => r3((b.min[i] + b.max[i]) / 2)) : null);
const UNIT = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** 3D mark of one opening (see the header), or null. */
export function openingMark(op, host) {
  const c = centreOf(op?.box), hc = centreOf(host?.box);
  if (!c || !hc) return null;
  const sized = [op.w, op.h, op.d].every((v) => Number.isFinite(v) && v > 0) && Array.isArray(op.axes) && op.axes.length === 3;
  // no host-frame sizes: the world box, axis aligned
  const half = sized ? [op.w, op.h, op.d].map((v) => r3(v / 2)) : [0, 1, 2].map((i) => r3((op.box.max[i] - op.box.min[i]) / 2));
  return { c, hc, ax: sized ? op.axes.map((a) => a.map((x) => Math.round(x * 1e6) / 1e6)) : UNIT, half };
}

export function checkStructure(models, opts = {}) {
  const t0 = Date.now();
  const options = {
    tolerance: effectiveTolerance(opts.tolerance),
    minOpening: Number.isFinite(opts.minOpening) && opts.minOpening >= 0 ? opts.minOpening : ALN_DEFAULTS.minOpening,
    onlyLoadBearingWalls: opts.onlyLoadBearingWalls !== false,
  };
  const arc = models.arc, str = models.str;
  const bands = buildBands(arc.storeys, arc.elements, { tolerance: options.tolerance });
  const arcBy = new Map(arc.elements.map((e) => [e.guid, e]));
  const strBy = new Map(str.elements.map((e) => [e.guid, e]));
  const arcBand = (e) => (e ? bandOf(bands, e, { side: "arc", tolerance: options.tolerance }) : "");
  const strBand = (e) => (e ? bandOf(bands, e, { side: "str", tolerance: options.tolerance }) : "");

  const pairing = pairElements(arc.elements, str.elements, { onlyLoadBearingWalls: options.onlyLoadBearingWalls });
  const findings = [];
  for (const m of pairing.missing) {
    const e = arcBy.get(m.guid);
    findings.push({ key: "arc:" + m.guid, kind: "missing", a: side(e), b: null, band: arcBand(e), cls: e.cls, assumed: !!m.assumed });
  }
  for (const x of pairing.extra) {
    const e = strBy.get(x.guid);
    findings.push({ key: "str:" + x.guid, kind: "extra", a: null, b: side(e), band: strBand(e), cls: e.cls, assumed: false });
  }

  const ops = compareOpenings(arc, str, pairing, { tolerance: options.tolerance, minOpening: options.minOpening });
  const arcOps = new Map(arc.openings.map((o) => [o.guid, o]));
  const strOps = new Map(str.openings.map((o) => [o.guid, o]));
  for (const f of ops.findings) {
    const ah = f.arcHost ? arcBy.get(f.arcHost) : null;
    const sh = f.strHost ? strBy.get(f.strHost) : null;
    const host = ah || sh;
    findings.push({
      ...f,
      a: f.arcOpening ? { guid: f.arcOpening, cls: "IFCOPENINGELEMENT", name: "", host: f.arcHost, hostCls: ah?.cls || "", hostName: ah?.name || "", mark: openingMark(arcOps.get(f.arcOpening), ah) } : null,
      b: f.strOpening ? { guid: f.strOpening, cls: "IFCOPENINGELEMENT", name: "", host: f.strHost, hostCls: sh?.cls || "", hostName: sh?.name || "", mark: openingMark(strOps.get(f.strOpening), sh) } : null,
      band: ah ? arcBand(ah) : strBand(sh),
      cls: host?.cls || "",
      assumed: false,
    });
  }

  return {
    findings,
    bands: bands.map((b) => ({ key: b.key, kind: b.kind, name: b.name })),
    options,
    stats: {
      arc: { elements: arc.elements.length, openings: arc.openings.length, storeys: arc.storeys.length, gridAngle: arc.gridAngle },
      str: { elements: str.elements.length, openings: str.openings.length },
      pairs: pairing.counts,
      openings: ops.counts,
      arcCheckedIds: pairing.checked,
      ms: Date.now() - t0,
    },
  };
}

// ---------------- labels for the panel (pure) ----------------
// Overview table: rows = bands (in order), columns = kinds, cells = open
// count (New + Active) and total. records: the store's finding records.
// ---------------- issue from one finding (A9) ----------------
// BCF label on every issue raised from a Structure check finding. A data
// value, not UI text: it travels in the .bcf file, the issue list and the
// Hub filter on it, so it stays the same in every language.
export const ALN_ISSUE_LABEL = "Structure check";

const ISSUE_TEXT = {
  missing: ["alnIssueMissing", "The ARC element {element} ({cls}) has no structural element at its place in the STR model."],
  extra: ["alnIssueExtra", "The STR element {element} ({cls}) has no architectural element at its place in the ARC model."],
  "opening-missing": ["alnIssueOpeningMissing", "The ARC opening in {host} has no opening in the STR model."],
  "opening-extra": ["alnIssueOpeningExtra", "The STR opening in {host} has no opening in the ARC model."],
  "opening-provision": ["alnIssueOpeningProvision", "The STR opening in {host} is an MEP provision with no opening in the ARC model."],
  "opening-moved": ["alnIssueOpeningMoved", "The opening in {host} sits elsewhere in the STR model: {measure}."],
  "opening-resized": ["alnIssueOpeningResized", "The opening in {host} has another size in the STR model: {measure}."],
};

/**
 * Title and description of an issue raised from one finding.
 * rec: a store record. h: { t(key, fallback, vars), kindLabel(kind),
 * bandName(band), measure(rec) -> text, clsLabel(cls), pairKey } (pairKey: the
 * structure set key, for the model names).
 */
export function issueDraft(rec, h) {
  const t = h.t;
  const side = rec.a || rec.b || {};
  const element = side.hostName || side.name || side.host || side.guid || "";
  const host = side.hostName || side.host || "";
  const measure = h.measure(rec) || "";
  const [key, fb] = ISSUE_TEXT[rec.kind] || ISSUE_TEXT.missing;
  const files = String(h.pairKey || rec.pairKey || "").split("\u001F");
  const lines = [
    t(key, fb, { element, cls: h.clsLabel(rec.cls), host, measure }),
    `${t("alnStorey", "Storey")}: ${h.bandName(rec.band)}`,
    measure ? `${t("alnColMeasure", "Measure")}: ${measure}` : "",
    rec.a ? `ARC: ${rec.a.guid}${rec.a.host ? " (" + t("alnReviewIn", "in") + " " + rec.a.host + ")" : ""}` : "",
    rec.b ? `STR: ${rec.b.guid}${rec.b.host ? " (" + t("alnReviewIn", "in") + " " + rec.b.host + ")" : ""}` : "",
    rec.assumed ? t("alnAssumedTip", "LoadBearing is not set in the ARC model: checked as load-bearing.") : "",
    files.length === 2 ? `${t("alnIssueModels", "Models")}: ${files[0]} / ${files[1]}` : "",
  ];
  return {
    title: t("alnIssueTitle", "Structure check #{num}: {kind}, {element}", { num: rec.num || "?", kind: h.kindLabel(rec.kind), element }),
    description: lines.filter(Boolean).join("\n"),
  };
}

export const ALN_KINDS = ["missing", "extra", "opening-missing", "opening-extra", "opening-provision", "opening-moved", "opening-resized"];
export function overviewTable(records, bands) {
  const rows = new Map((bands || []).map((b) => [b.key, { band: b, cells: {} }]));
  const unbanded = { band: { key: "", kind: "none", name: "" }, cells: {} };
  for (const r of records) {
    const row = rows.get(r.band || "") || unbanded;
    const c = row.cells[r.kind] || (row.cells[r.kind] = { open: 0, total: 0 });
    c.total++;
    if (r.status === "New" || r.status === "Active") c.open++;
  }
  const out = [...rows.values()];
  if (Object.keys(unbanded.cells).length) out.push(unbanded);
  return out;
}

// One short measurement text per finding, in mm ("" when none).
// f: a store record. Returns { key, fb, vars } for the panel's t().
export function measureText(f) {
  const mm = (v) => Math.round(v * 1000);
  const size = (s) => (s ? `${mm(s.w)} x ${mm(s.h)}` : "");
  switch (f.kind) {
    case "opening-moved":
      return { key: "alnMeasureMoved", fb: "moved {mm} mm", vars: { mm: mm(f.shift || 0) } };
    case "opening-resized": {
      const parts = [];
      if (Math.abs(f.dw || 0) >= 0.0005) parts.push(`W ${f.dw > 0 ? "+" : ""}${mm(f.dw)}`);
      if (Math.abs(f.dh || 0) >= 0.0005) parts.push(`H ${f.dh > 0 ? "+" : ""}${mm(f.dh)}`);
      if (!parts.length) {
        const e = f.edges || {};
        const off = Object.values(e).reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0);
        parts.push(`${off > 0 ? "+" : ""}${mm(off)}`);
      }
      return { key: "alnMeasureResized", fb: "{change} mm (ARC {arc})", vars: { change: parts.join(", "), arc: size(f.arcSize) } };
    }
    case "opening-missing":
      return { key: "alnMeasureSize", fb: "{size} mm", vars: { size: size(f.arcSize) } };
    case "opening-extra":
    case "opening-provision":
      return { key: "alnMeasureSize", fb: "{size} mm", vars: { size: size(f.strSize) } };
    default:
      return null;
  }
}

// Default role picks (D106): discipline tags first, then the file name
// ("A-" / "STR-"). models: __cooModels.list() entries. -> { arc, str } ids
export function defaultRoles(models) {
  const list = models || [];
  const tagged = (code) => list.find((m) => String(m.tag || "").toUpperCase() === code);
  const named = (re) => list.find((m) => re.test(String(m.fileName || "")));
  const arc = tagged("ARC") || named(/^(A|ARC)[-_]/i) || null;
  const str = tagged("STR") || named(/^(S|STR|TWP)[-_]/i) || null;
  const arcId = arc ? arc.id : list[0]?.id ?? "";
  const strId = str && str.id !== arcId ? str.id : list.find((m) => m.id !== arcId)?.id ?? "";
  return { arc: arcId, str: strId };
}

// ============================================================
// js/webifc/aln-bands.js - Structure check: storey bands (P10 A2, D100)
// ------------------------------------------------------------
// Pure. The ARC storeys define height bands; every element of both models
// gets one band, so findings can be listed and walked storey by storey.
//
// buildBands(arcStoreys, arcElements, { tolerance }) -> bands
//   arcStoreys: [{ guid, name, z }] (aln-ifc.js readStructureModel storeys)
//   arcElements: [{ storey, box }], to find how high the top storey goes
//   bands, bottom up:
//     { key: "below", kind: "below", name: "", zMin: -Infinity, zMax }
//     { key: <storey guid>, kind: "storey", name, guid, zMin, zMax } ...
//     { key: "above", kind: "above", name: "", zMin, zMax: Infinity }
//   A storey band runs from its elevation to the next one; the top storey
//   ends at the highest ARC element top of that storey (or never, when it
//   has no boxed element). The UI names "below" / "above" (lang keys).
//
// bandOf(bands, element, { side, tolerance }) -> band key
//   ARC elements keep their own storey (IFC containment) when it is one
//   of the bands; otherwise, and for STR elements, the height decides
//   (refZ): slabs, roofs and footings by their top lifted by
//   FLOOR_BUILD_UP (a floor slab belongs to the level on it, even when
//   the ARC level is the finished floor above the concrete), everything
//   else by its mid-height (a wall or column sits inside its storey,
//   whatever its base offset).
//   Measured on the three test pairs (A2): an STR element lands in the
//   band of the ARC element it overlaps in 95% (M_4, M_5) and 93% (Labor)
//   of cases; "bottom + tolerance" (the first D100 wording) gave 76%,
//   62%, 91%; the STR model's own storeys 68%, 93%, 76%.
//   No box and no storey: "" (unbanded; the caller lists it apart).
// ============================================================

export const ALN_BANDS_BUILD = 1; // v1: first version (P10 A2)

// Classes placed by their top: they carry the level they belong to.
const TOP_CLASSES = new Set(["IFCSLAB", "IFCSLABSTANDARDCASE", "IFCSLABELEMENTEDCASE", "IFCROOF", "IFCFOOTING"]);

const DEFAULT_TOLERANCE = 0.02; // m, D8
// ARC levels are finished floors, STR levels the top of the concrete: on
// the test pairs 0.05 to 0.15 m apart. A slab top this far under a level
// still belongs to it.
export const FLOOR_BUILD_UP = 0.3; // m

export function buildBands(arcStoreys, arcElements = [], { tolerance = DEFAULT_TOLERANCE } = {}) {
  const storeys = [...(arcStoreys || [])].filter((s) => Number.isFinite(s.z)).sort((a, b) => a.z - b.z);
  if (!storeys.length) return [{ key: "below", kind: "below", name: "", zMin: -Infinity, zMax: Infinity }];

  // how high the top storey reaches: its highest ARC element
  const top = storeys[storeys.length - 1];
  let topEnd = -Infinity;
  for (const e of arcElements) if (e.storey === top.guid && e.box) topEnd = Math.max(topEnd, e.box.max[2]);
  const topZMax = Number.isFinite(topEnd) ? topEnd + tolerance : Infinity;

  const bands = [{ key: "below", kind: "below", name: "", zMin: -Infinity, zMax: storeys[0].z }];
  storeys.forEach((s, i) => {
    const next = storeys[i + 1];
    bands.push({ key: s.guid, kind: "storey", name: s.name, guid: s.guid, zMin: s.z, zMax: next ? next.z : Math.max(topZMax, s.z) });
  });
  if (Number.isFinite(topZMax)) bands.push({ key: "above", kind: "above", name: "", zMin: bands[bands.length - 1].zMax, zMax: Infinity });
  return bands;
}

// The height that places an element (see header).
export function refZ(element, tolerance = DEFAULT_TOLERANCE) {
  if (!element?.box) return null;
  const b = element.box;
  if (TOP_CLASSES.has(element.cls)) return b.max[2] + Math.max(tolerance, FLOOR_BUILD_UP);
  return (b.min[2] + b.max[2]) / 2;
}

export function bandOf(bands, element, { side = "str", tolerance = DEFAULT_TOLERANCE } = {}) {
  if (side === "arc" && element?.storey && bands.some((b) => b.key === element.storey)) return element.storey;
  const z = refZ(element, tolerance);
  if (z === null) return "";
  for (const b of bands) if (z >= b.zMin && z < b.zMax) return b.key;
  return bands[bands.length - 1].key; // exactly on the last bound
}

// All elements of one side by band: Map(bandKey -> [element]), "" = unbanded.
export function groupByBand(bands, elements, opts = {}) {
  const out = new Map(bands.map((b) => [b.key, []]));
  for (const e of elements) {
    const k = bandOf(bands, e, opts);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(e);
  }
  return out;
}

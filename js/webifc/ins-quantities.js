// ============================================================
// ins-quantities.js: Model Insights quantity rules (P4 S2)
// ============================================================
// Pure module. One value per element and measure, in SI units, with the
// place it came from. Input: an element record and its type record from
// ins-collect.js, and the model's unit scales from ins-units.js.
//
//   resolveElementQuantities(element, type, units)
//     -> { volumeNet, volumeGross, areaNet, areaGross, length, mass, issues }
//   each measure: { value, basis, source, rank, level, set, prop } | null
//
// Rules (plan "Quantity rules", user-approved 2026-12-07):
//   - Source order: occurrence before type; within each, quantity sets
//     named Qto_* (rank 1), other quantity sets such as BaseQuantities
//     (rank 2), known authoring-tool property sets (rank 3). Generic
//     property sets are not used. No geometry estimate in v1.
//   - Convert with the model's unit for that measure (Revit: mm lengths,
//     m² areas). A missing unit leaves the value missing.
//   - Net and gross stay separate. Names without net/gross ("Area",
//     "Volume") fill the net slot with basis "unspecified".
//   - Height, width, perimeter and depth are never a length. Walls never
//     fall back to their footprint; cross sections are never an area.
//   - The same name twice in one set (Revit, F4): implausible values
//     (above a per-element cap, zero or negative) are dropped; equal
//     values count once; different plausible values leave it missing.
//   - Net and gross of one element must agree (Revit, S2): a ratio of
//     1000, 10^6 or 10^9 is a unit mix (the larger value is dropped);
//     net more than 5 % above gross is not a net value (net dropped).
//   - Text values need an explicit unit; "1,234" is ambiguous (missing).
// Missing is null, never zero. Every dropped value becomes an issue
// (Data quality list, S4).
// ============================================================

// ---------- text values ----------

// unit text -> [measure kind, factor to SI]
const TEXT_UNITS = {
  mm: ["length", 1e-3], cm: ["length", 1e-2], dm: ["length", 1e-1], m: ["length", 1], km: ["length", 1e3],
  in: ["length", 0.0254], ft: ["length", 0.3048],
  mm2: ["area", 1e-6], cm2: ["area", 1e-4], dm2: ["area", 1e-2], m2: ["area", 1], in2: ["area", 0.00064516], ft2: ["area", 0.09290304],
  mm3: ["volume", 1e-9], cm3: ["volume", 1e-6], dm3: ["volume", 1e-3], l: ["volume", 1e-3], m3: ["volume", 1], ft3: ["volume", 0.028316846592],
  g: ["mass", 1e-3], kg: ["mass", 1], t: ["mass", 1e3], lb: ["mass", 0.45359237],
};

// Number text with thousands groups and decimal comma or dot.
// Returns a number, NaN (not a number) or null (ambiguous "1,234").
function parseNumberText(raw) {
  const s = raw.replace(/[\s']/g, "");
  if (/^[-+]?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^[-+]?\d+,\d+$/.test(s)) return /,\d{3}$/.test(s) ? null : Number(s.replace(",", "."));
  if (/^[-+]?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) return Number(s.replace(/\./g, "").replace(",", "."));
  if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ""));
  return NaN;
}

// Scale a number by a unit factor without float noise in the last digit
// (2500 mm -> 2.5, not 2.5000000000000004).
const scaled = (n, factor) => Number((n * factor).toPrecision(15));

/**
 * Quantity from property text, e.g. "1,85 m²" or "2500 mm".
 * Returns { value (SI), unit } or { error } with error one of
 * "not-a-number", "ambiguous", "no-unit", "unit-kind".
 */
export function parseQuantityText(raw, kind) {
  const s = String(raw ?? "").trim().replace(/²/g, "2").replace(/³/g, "3");
  const m = /^([-+]?\d[\d.,']*(?:\s\d{3}[\d.,']*)*)\s*([a-zA-Z]+[23]?)?$/.exec(s);
  if (!m) return { error: "not-a-number" };
  const n = parseNumberText(m[1]);
  if (n === null) return { error: "ambiguous" };
  if (!Number.isFinite(n)) return { error: "not-a-number" };
  if (!m[2]) return { error: "no-unit" };
  const unit = m[2].toLowerCase();
  const known = TEXT_UNITS[unit];
  if (!known || known[0] !== kind) return { error: "unit-kind" };
  return { value: scaled(n, known[1]), unit };
}

// ---------- names ----------

const NET_VOLUME = ["NetVolume", "Volume (Net)", "Net Volume", "Volumen netto"];
const GROSS_VOLUME = ["GrossVolume", "Volume (Gross)", "Gross Volume", "Volumen brutto"];
const ANY_VOLUME = ["Volume", "Volumen"];

const NET_AREA = ["NetArea", "NetSideArea", "NetSurfaceArea", "Area (Net)", "Net Area"];
const GROSS_AREA = ["GrossArea", "GrossSideArea", "GrossSurfaceArea", "Area (Gross)", "Gross Area"];
const ANY_AREA = ["Area", "Fläche", "Superficie", "Surface", "Surface Area"];

// class-specific areas: only these names count for the class (no fallback)
const AREA_BY_CLASS = {
  wall: { net: ["NetSideArea"], gross: ["GrossSideArea"], any: [] },
  plate: { net: ["NetArea"], gross: ["GrossArea"], any: ["Area"] },
  space: { net: ["NetFloorArea"], gross: ["GrossFloorArea"], any: [] },
  opening: { net: [], gross: [], any: ["Area"] },
  // OuterSurfaceArea left out: Revit writes it in mixed units (9759 "m²"
  // for a 6 m column)
  linear: { net: ["NetSurfaceArea"], gross: ["GrossSurfaceArea"], any: [] },
};
const CLASS_AREA = {
  IFCWALL: "wall", IFCWALLSTANDARDCASE: "wall", IFCWALLELEMENTEDCASE: "wall",
  IFCSLAB: "plate", IFCROOF: "plate", IFCCOVERING: "plate", IFCPLATE: "plate", IFCCURTAINWALL: "plate",
  IFCSPACE: "space",
  IFCDOOR: "opening", IFCWINDOW: "opening",
  IFCBEAM: "linear", IFCMEMBER: "linear", IFCCOLUMN: "linear",
};

const LENGTH = ["Length", "NetLength", "GrossLength", "Länge", "Longitud", "Longueur"];
const MASS = ["NetWeight", "GrossWeight", "Weight", "Mass", "Gewicht", "Peso", "Poids"];

const basisOf = (name) => (/net/i.test(name) || /netto/i.test(name) ? "net" : /gross|brutto/i.test(name) ? "gross" : "unspecified");

// names that compare equal ("NetVolume" / "Net Volume") are tried once
const unique = (names) => names.filter((n, i) => names.findIndex((o) => norm(o) === norm(n)) === i);

// slot -> { kind, names (in priority order) } for one IFC class
function slotsFor(category) {
  const a = AREA_BY_CLASS[CLASS_AREA[String(category || "").toUpperCase()]];
  return {
    volumeNet: { kind: "volume", names: unique([...NET_VOLUME, ...ANY_VOLUME]) },
    volumeGross: { kind: "volume", names: unique(GROSS_VOLUME) },
    areaNet: { kind: "area", names: unique(a ? [...a.net, ...a.any] : [...NET_AREA, ...ANY_AREA]) },
    areaGross: { kind: "area", names: unique(a ? a.gross : GROSS_AREA) },
    length: { kind: "length", names: unique(LENGTH) },
    mass: { kind: "mass", names: unique(MASS) },
  };
}
export const MEASURE_SLOTS = ["volumeNet", "volumeGross", "areaNet", "areaGross", "length", "mass"];

// ---------- sources ----------

// authoring-tool property sets holding quantities (rank 3)
const VENDOR_SETS = [
  /^ArchiCAD\s*Quantities$/i, /^Tekla\s*Quantity$/i,
  /^(Dimensions|Abmessungen|Cotas|Cotes|Dimensioni)$/i, /^Allplan/i,
];
/** Authoring-tool property set the quantity rules read (rank 3). */
export const isVendorSet = (name) => VENDOR_SETS.some((re) => re.test(String(name || "")));

const MEASURE_TYPE_KIND = {
  IFCLENGTHMEASURE: "length", IFCPOSITIVELENGTHMEASURE: "length", IFCNONNEGATIVELENGTHMEASURE: "length",
  IFCAREAMEASURE: "area", IFCVOLUMEMEASURE: "volume", IFCMASSMEASURE: "mass",
};

const norm = (k) => String(k || "").toLowerCase().replace(/[\s_()-]/g, "");

// Ordered sources for one record: Qto_* sets, other quantity sets, vendor psets.
function sourcesOf(rec, level) {
  const out = [];
  for (const s of rec?.qto || []) if (/^Qto_/i.test(s.set || "")) out.push({ level, rank: 1, source: "qto", set: s.set, qto: s.quantities });
  for (const s of rec?.qto || []) if (!/^Qto_/i.test(s.set || "")) out.push({ level, rank: 2, source: "base", set: s.set, qto: s.quantities });
  for (const s of rec?.psets || []) if (isVendorSet(s.set)) out.push({ level, rank: 3, source: "vendor", set: s.set, props: s.props });
  return out;
}

// Raw entries of one name in one source, each { raw, si } or { raw, error }.
function entriesOf(src, name, kind, units) {
  const key = norm(name);
  const out = [];
  if (src.qto) {
    for (const q of src.qto) {
      if (q.kind !== kind || norm(q.name) !== key) continue;
      const scale = units?.[kind]?.scale;
      out.push(scale == null ? { raw: q.value, error: "unit-unknown" } : { raw: q.value, si: scaled(q.value, scale) });
    }
  } else {
    for (const p of src.props) {
      if (norm(p.name) !== key) continue;
      const typeKind = MEASURE_TYPE_KIND[String(p.type || "").toUpperCase()];
      if (typeof p.value === "number") {
        if (typeKind !== kind) { if (!typeKind) out.push({ raw: p.value, error: "no-unit" }); continue; }
        const scale = units?.[kind]?.scale;
        out.push(scale == null ? { raw: p.value, error: "unit-unknown" } : { raw: p.value, si: scaled(p.value, scale) });
      } else {
        const r = parseQuantityText(p.value, kind);
        out.push(r.error ? { raw: p.value, error: r.error } : { raw: p.value, si: r.value });
      }
    }
  }
  return out;
}

// Largest believable value for one element, in SI. Revit's mm-valued
// duplicates (8.4e9 "m³") land far above; real elements stay far below.
const PLAUSIBLE_MAX = { length: 1e4, area: 1e6, volume: 1e6, mass: 1e8 };
const sameValue = (a, b) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-6;

/**
 * Resolves all measures of one element. `type` may be null.
 * `units` is the unitScales() result of the element's model.
 */
export function resolveElementQuantities(element, type, units) {
  const sources = [...sourcesOf(element, "occurrence"), ...sourcesOf(type, "type")];
  const slots = slotsFor(element?.category);
  const out = { issues: [] };
  for (const slot of MEASURE_SLOTS) {
    const { kind, names } = slots[slot];
    out[slot] = null;
    search: for (const src of sources) {
      for (const name of names) {
        const entries = entriesOf(src, name, kind, units);
        if (!entries.length) continue;
        const where = { measure: slot, set: src.set, prop: name, level: src.level };
        const raw = entries.map((e) => e.raw);
        const usable = entries.filter((e) => e.si != null);
        const failed = entries.find((e) => e.error);
        const plausible = usable.filter((e) => e.si > 0 && e.si <= PLAUSIBLE_MAX[kind]);
        if (!plausible.length) {
          const why = failed ? failed.error : usable.some((e) => e.si === 0) ? "zero" : "implausible";
          out.issues.push({ ...where, kind: why, values: raw, kept: null });
          continue; // a lower source may still hold a usable value
        }
        const distinct = plausible.filter((e, i) => plausible.findIndex((o) => sameValue(o.si, e.si)) === i);
        if (distinct.length > 1) {
          out.issues.push({ ...where, kind: "conflict", values: raw, kept: null });
          break search;
        }
        const kept = distinct[0].si;
        if (plausible.length < entries.length) {
          out.issues.push({ ...where, kind: failed ? failed.error : "implausible", values: raw, kept });
        } else if (entries.length > 1) {
          out.issues.push({ ...where, kind: "duplicate", values: raw, kept });
        }
        out[slot] = { value: kept, basis: basisOf(name), source: src.source, rank: src.rank, level: src.level, set: src.set, prop: name };
        break search;
      }
    }
  }
  checkAreaTimesWidth(out, "volumeNet", element, type, units);
  checkAreaTimesWidth(out, "volumeGross", element, type, units);
  checkNetGross(out, "volumeNet", "volumeGross");
  checkNetGross(out, "areaNet", "areaGross");
  return out;
}

// Volume equal to an area of the same set times the RAW width / depth /
// thickness number (Revit roof: 6.576 m² x 338 = 2222.8 "m³") was
// computed with the length in mm. Only checked when lengths are not
// metres (otherwise the raw number is already in metres).
function checkAreaTimesWidth(out, slot, element, type, units) {
  const found = out[slot];
  const lengthScale = units?.length?.scale;
  const areaScale = units?.area?.scale;
  if (!found || found.source === "vendor" || !(lengthScale > 0) || lengthScale === 1 || !(areaScale > 0)) return;
  const set = [...(element?.qto || []), ...(type?.qto || [])].find((s) => s.set === found.set);
  const qs = set?.quantities || [];
  const widths = qs.filter((x) => x.kind === "length" && /^(width|depth|thickness)$/i.test(x.name || "")).map((x) => x.value);
  const areas = qs.filter((x) => x.kind === "area" && !/crosssection/i.test(norm(x.name))).map((x) => x.value * areaScale);
  const mixed = widths.some((w) => areas.some((a) => a > 0 && w > 0 && Math.abs(found.value / (a * w) - 1) < 0.02));
  if (!mixed) return;
  out.issues.push({ measure: slot, kind: "unit-mix", set: found.set, prop: found.prop, level: found.level, values: [found.value], kept: null });
  out[slot] = null;
}

// Net and gross of one element, both found: Revit writes gross slab
// volumes as m² x mm (exactly 1000 x net) and slab NetArea as all faces
// (twice the gross area). Drop the value that cannot be right.
function checkNetGross(out, netSlot, grossSlot) {
  const net = out[netSlot];
  const gross = out[grossSlot];
  if (!net || !gross || net.basis !== "net") return;
  const drop = (slot, kind) => {
    out.issues.push({ measure: slot, kind, set: out[slot].set, prop: out[slot].prop, level: out[slot].level, values: [net.value, gross.value], kept: null });
    out[slot] = null;
  };
  const ratio = Math.log10(Math.max(net.value, gross.value) / Math.min(net.value, gross.value));
  if ([3, 6, 9].some((k) => Math.abs(ratio - k) < 0.005)) drop(net.value > gross.value ? netSlot : grossSlot, "unit-mix");
  else if (net.value > gross.value * 1.05) drop(netSlot, "net-above-gross");
}

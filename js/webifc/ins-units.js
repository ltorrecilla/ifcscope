// ============================================================
// ins-units.js: Model Insights unit scales (P4 S1)
// ============================================================
// Pure module, no DOM, no engine. Turns a model's declared units into
// scale factors to SI: length m, area m², volume m³, mass kg.
//
// Two sources:
//   - fragments: IFCPROJECT.UnitsInContext as getItemsData returns it.
//     SI units come with UnitType, Prefix (when set) and Name.
//     Conversion-based units (feet, degrees) come through as empty items.
//   - IFC text: used only when a needed measure is missing and the
//     fragments dropped unit items (needsTextFallback). Resolves
//     IfcConversionBasedUnit through IfcMeasureWithUnit.
//
// Only the project's IfcUnitAssignment counts: files often declare more
// units than they assign (Archicad: an unassigned DECI length unit).
// A missing measure stays missing (null); nothing defaults to metres.
// ============================================================

import { parseArgs, refId, refList, unquote } from "./qcp-ifctext.js";

export const INS_BUILD = 1; // all ins-* modules carry the same value; 1: S1 units + collection

const SI_PREFIX = {
  EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3,
  HECTO: 1e2, DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3,
  MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18,
};
const PREFIX_SYMBOL = { KILO: "k", HECTO: "h", DECA: "da", DECI: "d", CENTI: "c", MILLI: "m", MICRO: "µ" };

// unit type -> measure key, SI base name, power of the prefix, base scale
const MEASURES = {
  LENGTHUNIT: { key: "length", name: "METRE", power: 1, base: 1, symbol: "m" },
  AREAUNIT: { key: "area", name: "SQUARE_METRE", power: 2, base: 1, symbol: "m²" },
  VOLUMEUNIT: { key: "volume", name: "CUBIC_METRE", power: 3, base: 1, symbol: "m³" },
  MASSUNIT: { key: "mass", name: "GRAM", power: 1, base: 1e-3, symbol: "g" },
};
export const MEASURE_KEYS = ["length", "area", "volume", "mass"];

const clean = (v) => (v == null ? null : String(v).replace(/^\.|\.$/g, "").trim().toUpperCase() || null);

/**
 * Scale to SI for one SI unit, e.g. MILLI SQUARE_METRE -> 1e-6.
 * Returns null when the type is not a measure we use, the name does not
 * match the type, or the prefix is unknown.
 */
export function siUnitScale({ unitType, prefix, name }) {
  const m = MEASURES[clean(unitType)];
  if (!m || clean(name) !== m.name) return null;
  const p = clean(prefix);
  if (p && p !== "$" && !(p in SI_PREFIX)) return null;
  const factor = p && p !== "$" ? SI_PREFIX[p] : 1;
  return m.base * factor ** m.power;
}

function siLabel(unitType, prefix) {
  const m = MEASURES[clean(unitType)];
  const p = clean(prefix);
  if (!m) return "";
  if (m.key === "mass") return p === "KILO" ? "kg" : (PREFIX_SYMBOL[p] || "") + "g";
  return (p && p !== "$" ? PREFIX_SYMBOL[p] || p.toLowerCase() : "") + m.symbol;
}

const v = (attr) => (attr && typeof attr === "object" && "value" in attr ? attr.value : attr);

/**
 * Unit list from the fragments' IFCPROJECT item, read with
 * relations { UnitsInContext: { attributes: true, relations: true } }.
 * Returns { list: [{ unitType, prefix, name, scale?, label? }], unknown }.
 * `unknown` counts items the fragments kept without a category
 * (conversion-based or derived units).
 */
export function unitsFromProjectItem(project) {
  const list = [];
  let unknown = 0;
  for (const assignment of project?.UnitsInContext || []) {
    for (const u of assignment?.Units || []) {
      const cat = clean(v(u?._category));
      if (cat === "IFCSIUNIT") {
        list.push({ unitType: clean(v(u.UnitType)), prefix: clean(v(u.Prefix)), name: clean(v(u.Name)) });
      } else {
        unknown++;
      }
    }
  }
  return { list, unknown };
}

/**
 * Unit list from IFC text (conversion-based units resolved).
 * Reads only the unit statements and the project; returns
 * { list: [{ unitType, scale, label }] } (empty without one project).
 */
export function unitsFromIfcText(text) {
  const entities = new Map(); // id -> { type, args }
  const re = /#(\d+)\s*=\s*(IFCPROJECT|IFCUNITASSIGNMENT|IFCSIUNIT|IFCCONVERSIONBASEDUNIT(?:WITHOFFSET)?|IFCMEASUREWITHUNIT)\s*\(([\s\S]*?)\)\s*;/gi;
  for (const m of String(text || "").matchAll(re)) {
    entities.set(Number(m[1]), { type: m[2].toUpperCase(), args: parseArgs(m[3]) });
  }
  const projects = [...entities.values()].filter((e) => e.type === "IFCPROJECT");
  if (projects.length !== 1) return { list: [] };
  const assignment = entities.get(refId(projects[0].args[8]));
  if (assignment?.type !== "IFCUNITASSIGNMENT") return { list: [] };

  const resolve = (id, seen = new Set()) => {
    const e = entities.get(id);
    if (!e || seen.has(id) || seen.size > 16) return null;
    seen.add(id);
    if (e.type === "IFCSIUNIT") {
      const unit = { unitType: clean(e.args[1]), prefix: clean(e.args[2]), name: clean(e.args[3]) };
      const scale = siUnitScale(unit);
      return scale == null ? null : { unitType: unit.unitType, scale, label: siLabel(unit.unitType, unit.prefix) };
    }
    if (e.type.startsWith("IFCCONVERSIONBASEDUNIT")) {
      const measure = entities.get(refId(e.args[3]));
      if (measure?.type !== "IFCMEASUREWITHUNIT") return null;
      // IFCLENGTHMEASURE(0.3048) -> 0.3048
      const factor = Number(String(measure.args[0] || "").replace(/^[A-Z0-9_]+\((.*)\)$/i, "$1"));
      const base = resolve(refId(measure.args[1]), seen);
      if (!base || !(factor > 0) || !Number.isFinite(factor * base.scale)) return null;
      return { unitType: clean(e.args[1]), scale: factor * base.scale, label: unquote(e.args[2]).toLowerCase() };
    }
    return null;
  };

  const list = [];
  for (const id of refList(assignment.args[0])) {
    const unit = resolve(id);
    if (unit && MEASURES[unit.unitType]) list.push(unit);
  }
  return { list };
}

/**
 * Scales per measure from a unit list (either source). The first unit of
 * each measure type wins (IFC allows one per type in an assignment).
 * Returns { length, area, volume, mass: { scale, label } | null, missing }.
 */
export function unitScales(list) {
  const out = { length: null, area: null, volume: null, mass: null, missing: [] };
  for (const u of list || []) {
    const m = MEASURES[clean(u.unitType)];
    if (!m || out[m.key]) continue;
    const scale = u.scale != null ? u.scale : siUnitScale(u);
    if (scale == null) continue;
    out[m.key] = { scale, label: u.label || siLabel(u.unitType, u.prefix) };
  }
  out.missing = MEASURE_KEYS.filter((k) => !out[k]);
  return out;
}

/**
 * True when the IFC text should be read: length, area or volume is
 * missing and the fragments dropped some unit items (maybe feet).
 * Mass alone does not trigger it: most files declare no mass unit.
 */
export function needsTextFallback(scales, unknownCount) {
  if (!unknownCount) return false;
  return ["length", "area", "volume"].some((k) => !scales?.[k]);
}

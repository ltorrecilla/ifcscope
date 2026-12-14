// ============================================================
// ins-mep.js: Model Insights MEP fields (P4 S6c)
// ============================================================
// Pure module. What the MEP view groups by, from one element record and
// its type record (ins-collect.js):
//
//   mepKindOf(category, typeCategory)  -> kind key | null (not MEP)
//   systemOf(element, type)            -> { system, systemType, systems }
//   sizeOf(element, type, units)       -> size label | null
//   segmentLength(element, type, units) -> { value, set, prop, unit? } | null
//   realLengthSource(element, type)    -> { raw, set, prop } | null
//   mepFields(element, type, units)    -> { kind, system, systemType, systems, size }
//
// Rules (plan D34, user-approved 2026-12-07):
//   - System from properties: "System Name"; system type from "System
//     Classification", else "System Type". Occurrence before type. A value
//     equal to its own property name is a Revit placeholder: skipped.
//   - A list ("A,B") means several systems: SEVERAL, the list in systems.
//   - Kind from the class; IFC2x3 generic classes from the type class.
//   - Size as written ("25 mmø"); a nominal diameter number becomes "32 mm".
//   - Older Revit exports keep segment lengths in "PSet_Revit_Dimensions",
//     which the quantity rules do not read: used for segments only, in the
//     model's length unit, IFC length measures only, plausible values only.
//     Same for quantities written as property sets, "Pset_Quantity*" and
//     "Qto_*" (D34.8).
//   - Last, "Length" as IfcReal (no unit) in those sets (D34.9): model unit
//     when it fits the element box, else mm or m when only that fits
//     ("corrected"), else not used. No box: model unit, plausible only.
// ============================================================

import { disciplineOf } from "./ins-disciplines.js";

export { INS_BUILD } from "./ins-units.js";

export const MEP_KINDS = ["pipe", "duct", "cablecarrier", "cable", "segment", "fitting", "terminal", "control", "equipment", "other"];
export const SEGMENT_KINDS = new Set(["pipe", "duct", "cablecarrier", "cable", "segment"]);
export const SEVERAL = "#several";
export const NONE = "#none";

const BY_CLASS = [
  ["pipe", /^IFCPIPESEGMENT(TYPE)?$/],
  ["duct", /^IFCDUCTSEGMENT(TYPE)?$/],
  ["cablecarrier", /^IFCCABLECARRIERSEGMENT(TYPE)?$/],
  ["cable", /^IFC(CABLESEGMENT|CABLESEGMENTTYPE)$/],
  ["fitting", /FITTING(TYPE)?$|^IFCJUNCTIONBOX(TYPE)?$/],
  ["terminal", /TERMINAL(TYPE)?$|^IFC(LIGHTFIXTURE|LAMP|OUTLET|SPACEHEATER|ELECTRICAPPLIANCE|AUDIOVISUALAPPLIANCE|COMMUNICATIONSAPPLIANCE|MOBILETELECOMMUNICATIONSAPPLIANCE|MEDICALDEVICE)(TYPE)?$/],
  ["control", /^IFC(FLOWCONTROLLER|VALVE|DAMPER|SWITCHINGDEVICE|PROTECTIVEDEVICE\w*|FLOWMETER|ELECTRICTIMECONTROL|DISTRIBUTIONCONTROLELEMENT|SENSOR|ACTUATOR|ALARM|CONTROLLER|UNITARYCONTROLELEMENT|FLOWINSTRUMENT)(TYPE)?$/],
  ["equipment", /^IFC(ENERGYCONVERSIONDEVICE|FLOWMOVINGDEVICE|FLOWSTORAGEDEVICE|FLOWTREATMENTDEVICE|PUMP|FAN|COMPRESSOR|BOILER|BURNER|CHILLER|COIL|COOLEDBEAM|COOLINGTOWER|CONDENSER|EVAPORATOR|EVAPORATIVECOOLER|HEATEXCHANGER|HUMIDIFIER|AIRTOAIRHEATRECOVERY|TANK|FILTER|INTERCEPTOR|ENGINE|TUBEBUNDLE|TRANSFORMER|MOTORCONNECTION|SOLARDEVICE|UNITARYEQUIPMENT|ELECTRICDISTRIBUTIONBOARD|ELECTRICFLOWSTORAGEDEVICE|ELECTRICGENERATOR|ELECTRICMOTOR|ELECTRICFLOWTREATMENTDEVICE)(TYPE)?$/],
];
const kindByName = (c) => (BY_CLASS.find(([, re]) => re.test(c)) || [null])[0];

/** MEP kind of a class; IFC2x3 generic classes ask their type class. null: not MEP. */
export function mepKindOf(category, typeCategory = null) {
  const c = String(category || "").toUpperCase();
  if (disciplineOf(c) !== "mep") return null;
  const own = kindByName(c);
  if (own) return own;
  if (c === "IFCFLOWSEGMENT") return kindByName(String(typeCategory || "").toUpperCase()) || "segment";
  const byType = typeCategory ? kindByName(String(typeCategory).toUpperCase()) : null;
  return byType || "other";
}

const norm = (k) => String(k || "").toLowerCase().replace(/[\s_()-]/g, "");

// First text value of one of `names` (priority order), occurrence before type
function textOf(element, type, names) {
  for (const want of names.map(norm)) {
    for (const rec of [element, type]) {
      for (const s of rec?.psets || []) {
        for (const p of s.props || []) {
          if (norm(p.name) !== want || typeof p.value !== "string") continue;
          const v = p.value.trim();
          if (v && norm(v) !== want) return v;
        }
      }
    }
  }
  return null;
}

const listOf = (v) => (v == null ? [] : v.split(",").map((x) => x.trim()).filter(Boolean));

/** System and system type (D34); SEVERAL when the value lists more than one. */
export function systemOf(element, type) {
  const name = textOf(element, type, ["System Name", "SystemName"]);
  const kind = textOf(element, type, ["System Classification", "System Type", "SystemType"]);
  const systems = listOf(name);
  const kinds = listOf(kind);
  return {
    system: systems.length > 1 ? SEVERAL : systems[0] ?? null,
    systemType: kinds.length > 1 ? SEVERAL : kinds[0] ?? null,
    systems,
  };
}

const LENGTH_TYPES = /^IFC(POSITIVE|NONNEGATIVE)?LENGTHMEASURE$/;

// First numeric length property of `names` in the given sets, in metres
function lengthOf(element, type, names, units, setTest = () => true) {
  const scale = units?.length?.scale;
  if (!(scale > 0)) return null;
  for (const want of names.map(norm)) {
    for (const rec of [element, type]) {
      for (const s of rec?.psets || []) {
        if (!setTest(s.set)) continue;
        for (const p of s.props || []) {
          if (norm(p.name) !== want || typeof p.value !== "number" || !LENGTH_TYPES.test(String(p.type || "").toUpperCase())) continue;
          const m = Number((p.value * scale).toPrecision(15));
          if (m > 0 && m <= 1e4) return { value: m, set: s.set, prop: p.name };
        }
      }
    }
  }
  return null;
}

/** Size label (D34): "Size" as written, else the nominal diameter in mm. */
export function sizeOf(element, type, units) {
  const label = textOf(element, type, ["Size", "NominalSize", "Nominal Size"]);
  if (label) return label;
  const d = lengthOf(element, type, ["NominalDiameter", "Nominal Diameter"], units);
  return d ? `${Math.round(d.value * 1000)} mm` : null;
}

// property sets the quantity rules do not read, used for segment length
const SEGMENT_LENGTH_SET = /^PSet_Revit_Dimensions$|^Pset_Quantity|^Qto_/i;

// quantity-like sets where "Length" may come as a plain number (D34.9)
const REAL_LENGTH_SET = /^Pset_Quantity|^Qto_/i;
// candidate units for a number without unit: millimetres, metres
const REAL_SCALES = [0.001, 1];

/** First "Length" written as IfcReal in "Pset_Quantity*" / "Qto_*", occurrence before type. */
export function realLengthSource(element, type) {
  for (const rec of [element, type]) {
    for (const s of rec?.psets || []) {
      if (!REAL_LENGTH_SET.test(String(s.set || ""))) continue;
      for (const p of s.props || []) {
        if (norm(p.name) !== "length" || String(p.type || "").toUpperCase() !== "IFCREAL") continue;
        if (typeof p.value === "number" && p.value > 0 && Number.isFinite(p.value)) return { raw: p.value, set: s.set, prop: p.name };
      }
    }
  }
  return null;
}

// a length in metres fits the element box (metres): from half of (longest
// minus shortest side; a stub can be shorter than its diameter) up to twice
// the diagonal; no box: plausible only
const fitsBox = (m, box) => (box ? m > 0 && m >= 0.5 * (box.long - (box.short ?? 0)) && m <= 2 * box.diag : m > 0 && m <= 1e4);

/**
 * Segment length from property sets: older Revit "PSet_Revit_Dimensions",
 * "Pset_Quantity*", "Qto_*" (Length, length measure); else Length as IfcReal
 * in "Pset_Quantity*" / "Qto_*" with unit "assumed" or "corrected" (D34.9).
 * element.box: { long, short, diag } in metres, read by ins-collect for these.
 */
export function segmentLength(element, type, units) {
  const measured = lengthOf(element, type, ["Length"], units, (set) => SEGMENT_LENGTH_SET.test(String(set || "")));
  if (measured) return measured;
  const src = realLengthSource(element, type);
  if (!src) return null;
  const box = element?.box || null;
  const scale = units?.length?.scale;
  const metres = (s) => Number((src.raw * s).toPrecision(15));
  if (scale > 0 && fitsBox(metres(scale), box)) return { value: metres(scale), set: src.set, prop: src.prop, unit: "assumed" };
  if (!box) return null;
  const fit = REAL_SCALES.filter((s) => s !== scale && fitsBox(metres(s), box));
  return fit.length === 1 ? { value: metres(fit[0]), set: src.set, prop: src.prop, unit: "corrected" } : null;
}

/** All MEP fields of one element; null for a class that is not MEP. */
export function mepFields(element, type, units) {
  const kind = mepKindOf(element?.category, type?.category);
  if (!kind) return null;
  return { kind, ...systemOf(element, type), size: sizeOf(element, type, units) };
}

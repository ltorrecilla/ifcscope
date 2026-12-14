// ============================================================
// cls-type.js — Clash review: clash type (what kind of problem)
// ------------------------------------------------------------
// Pure, node-testable. Derived from data every clash already stores
// (IFC classes of both sides and the relation): no new detection run.
//
//   opening   a service crosses a structural element. The geometry
//             engine already subtracts modelled openings, so a crossing
//             means the opening (or sleeve) is missing.
//   embedded  a service sits fully inside a structural element.
//   mep       service against service (pipe vs duct, duplicates...).
//   soft      one side is a covering or furniture (usually minor).
//   other     anything else (architecture vs structure, doors...).
//
// Checked in this order: soft, then service × structure, then
// service × service. Type ids are data (stored nowhere, exported in
// English); labels come from the dictionary.
// ============================================================

import { familyOf } from "./cls-rules.js";

export const CLS_TYPE_BUILD = 1; // v1: opening / embedded / mep / soft / other

export const CLASH_TYPES = ["opening", "embedded", "mep", "soft", "other"];

// English names: Excel / CSV export (data language, like statuses)
export const CLASH_TYPE_NAMES = {
  opening: "Missing opening",
  embedded: "Inside structure",
  mep: "MEP × MEP",
  soft: "Soft host",
  other: "Other",
};

// soft hosts: finishes and furniture
const SOFT = new Set([
  "IFCCOVERING", "IFCFURNISHINGELEMENT", "IFCFURNITURE", "IFCSYSTEMFURNITUREELEMENT",
]);
// structural hosts beyond the rule families (walls, slabs, columns, beams)
const STRUCTURE_EXTRA = new Set(["IFCROOF", "IFCMEMBER", "IFCFOOTING", "IFCPILE"]);
const STRUCTURE_FAMILIES = new Set(["walls", "slabs", "columns", "beams"]);
// services: IFC2x3 distribution classes and their IFC4 subtypes
// (types and occurrences; "...TYPE" classes never reach a clash)
const SERVICE_RE = new RegExp("^IFC(" + [
  "FLOW", "DISTRIBUTION", "ENERGYCONVERSIONDEVICE",
  "PIPE", "DUCT", "CABLE", "VALVE", "PUMP", "FAN", "TANK", "BOILER", "CHILLER", "COIL",
  "COOLINGTOWER", "COOLEDBEAM", "AIRTERMINAL", "AIRTOAIRHEATRECOVERY", "SANITARYTERMINAL",
  "LIGHTFIXTURE", "LAMP", "OUTLET", "SWITCHINGDEVICE", "JUNCTIONBOX", "DAMPER", "FILTER",
  "COMPRESSOR", "CONDENSER", "EVAPORAT", "HEATEXCHANGER", "HUMIDIFIER", "UNITARYEQUIPMENT",
  "SPACEHEATER", "BURNER", "FIRESUPPRESSIONTERMINAL", "STACKTERMINAL", "WASTETERMINAL",
  "INTERCEPTOR", "ELECTRIC", "PROTECTIVEDEVICE", "TRANSFORMER", "MOTORCONNECTION", "ALARM",
  "SENSOR", "ACTUATOR", "CONTROLLER", "FLOWINSTRUMENT", "UNITARYCONTROLELEMENT",
  "MEDICALDEVICE", "AUDIOVISUALAPPLIANCE", "COMMUNICATIONSAPPLIANCE", "SOLARDEVICE", "ENGINE",
  "TUBEBUNDLE", "DUCTSILENCER", "VIBRATIONISOLATOR",
].join("|") + ")");

const clsOf = (side) => String(side?.cls || "").toUpperCase();
/** Is one clash side a building service (MEP element)? */
export function isService(side) {
  return SERVICE_RE.test(clsOf(side));
}
/** Is one clash side a structural host (wall, slab, column, beam...)? */
export function isStructure(side) {
  const cls = clsOf(side);
  return STRUCTURE_EXTRA.has(cls) || STRUCTURE_FAMILIES.has(familyOf(side));
}
/** Is one clash side a soft host (covering, furniture)? */
export function isSoft(side) {
  return SOFT.has(clsOf(side));
}

/** Clash type id of one clash (see the header). */
export function clashTypeOf(c) {
  if (!c) return "other";
  const a = c.a, b = c.b;
  if (isSoft(a) || isSoft(b)) return "soft";
  const sa = isService(a), sb = isService(b);
  if ((sa && isStructure(b)) || (sb && isStructure(a))) {
    // embedded only when the SERVICE is the inner side
    const serviceInside = c.relation === "embedded" &&
      ((c.inner === "a" && sa) || (c.inner === "b" && sb));
    return serviceInside ? "embedded" : "opening";
  }
  if (sa && sb) return "mep";
  return "other";
}

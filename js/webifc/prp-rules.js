// js/webifc/prp-rules.js
// Copied from js/ifc/ifc-property-rules.js (Property Manager, pset worker
// protocol 12) on 2026-12-09 for IFCScope P21 (Add properties). js/ifc/
// belongs to the Property Manager and is never edited from IFCScope: port
// wanted fixes here by hand.
// Changes: ES module; values may be written into Pset_*Common (D74), every
// other lock stays; lockReason() names why a change is refused.

export const PRP_BUILD = 1;

// Same patterns as the Property Manager; only Pset_*Common is opened.
const PM_LOCKED_SET = (name) => /^(IfcRelDefinesByType|BaseQuantities)$/i.test(name)
  || /(^Qto_|Common$|Dimensions$|Constraints$|Quantity$|Requirements$)/i.test(name);
const OPEN_COMMON = /^Pset_.*Common$/i;
const LOCKED_NAMES = ["_hash", "_globalId", "_elementName", "Length", "Width", "Height", "Thickness",
  "GrossVolume", "NetVolume", "GrossArea", "NetArea", "CrossSectionArea", "IsExternal"];

const isPsetLocked = (name) => !OPEN_COMMON.test(String(name)) && PM_LOCKED_SET(String(name));
const isPropertyLocked = (name) => LOCKED_NAMES.includes(String(name))
  || /(storey|level|opening\s*id|layer|omniclass)/i.test(String(name));

// "set" when the property set is locked, "name" when the property name is, else null.
function lockReason(psetName, propName) {
  if (isPsetLocked(psetName)) return "set";
  if (isPropertyLocked(propName)) return "name";
  return null;
}

export const PRP_RULES = Object.freeze({ isPsetLocked, isPropertyLocked, lockReason });

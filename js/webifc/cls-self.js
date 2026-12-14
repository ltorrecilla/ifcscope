// ==========================================
// liteAECO - CLASH WITHIN ONE MODEL (self-clash rules, pure core)
// save as js/webifc/cls-self.js
// ------------------------------------------
// Plan: .claude/cls-self-clash-plan.md (S2; decisions D4, D5 and the
// S1 probe). A self run tests the elements of ONE model against each
// other. These rules say which element pairs a self run leaves out:
//
//   - the element itself (same localId or same GlobalId)
//   - parent and part (stair and its flight, curtain wall and its
//     plate): the part's nearest NON-spatial ancestor is the other
//   - parts of the same parent (mullion and plate of one curtain wall,
//     railing and flight of one stair)
//   - the self skip list: class pairs that are near-always a host and
//     what sits in it (covering, door, window against wall / slab)
//
// Parents come from the fragments spatial tree (getSpatialStructure):
// one call per model. Spatial containers (storey, building, space, ...)
// are parents in that tree too and are ignored, or every pair on one
// level would count as "same parent".
// No DOM, no I/O, no engine import (cls-engine.js pulls in workers);
// keys use the engine's classPairKey format "CLSA|CLSB".
// ==========================================

export const CLS_SELF_BUILD = 1; // v1: parent map, self skip list, selfSkip(), rules signature

// spatial containers: never a "parent" for the self rules
export const CLS_SELF_SPATIAL = new Set([
  "IFCPROJECT", "IFCSITE", "IFCBUILDING", "IFCBUILDINGSTOREY", "IFCSPACE",
  "IFCFACILITY", "IFCFACILITYPART", "IFCBRIDGE", "IFCBRIDGEPART", "IFCROAD", "IFCROADPART",
  "IFCRAILWAY", "IFCRAILWAYPART", "IFCMARINEFACILITY", "IFCMARINEPART", "IFCSPATIALZONE",
  "IFCEXTERNALSPATIALELEMENT",
]);

/** Order-normalized class pair key, same format as cls-engine classPairKey. */
export function selfPairKey(clsA, clsB) {
  const a = String(clsA || "").toUpperCase();
  const b = String(clsB || "").toUpperCase();
  return a < b ? a + "|" + b : b + "|" + a;
}

// D5 (approved 2026-12-14 after the S1 probe): a host and what sits in it
const HOSTS = ["IFCWALL", "IFCWALLSTANDARDCASE", "IFCSLAB"];
export const CLS_SELF_SKIP_PAIRS = new Set([
  ...[...HOSTS, "IFCROOF"].map((h) => selfPairKey("IFCCOVERING", h)),
  ...HOSTS.map((h) => selfPairKey("IFCDOOR", h)),
  ...HOSTS.map((h) => selfPairKey("IFCWINDOW", h)),
]);

/** The list for people (tooltip, help): "IFCCOVERING x IFCSLAB", one per line. */
export function selfSkipListText() {
  return [...CLS_SELF_SKIP_PAIRS].sort().map((k) => k.replace("|", " x ")).join("\n");
}

/**
 * Signature of the self rules, stored with a self pair's results: a pair
 * computed under other rules reruns (panel skip-unchanged rule).
 */
export function selfRulesSig() {
  return "self" + CLS_SELF_BUILD + ":" + [...CLS_SELF_SKIP_PAIRS].sort().join(",");
}

/**
 * Spatial tree -> Map(localId -> parent localId), the parent being the
 * nearest NON-spatial ancestor. Elements under a storey only get no entry.
 * tree: { localId, category?, children? } (fragments getSpatialStructure).
 * clsOf: Map or function localId -> IFC class (upper case); a node's own
 * `category` is used when clsOf does not know the id.
 */
export function parentMapFromTree(tree, clsOf) {
  const out = new Map();
  const classOf = (node) => {
    const id = node?.localId;
    const known = typeof clsOf === "function" ? clsOf(id) : clsOf?.get?.(id);
    return String(known || node?.category || "").toUpperCase();
  };
  // iterative walk (deep trees must not hit the call stack limit)
  const stack = [[tree, null]];
  while (stack.length) {
    const [node, parent] = stack.pop();
    if (!node || typeof node !== "object") continue;
    const id = node.localId;
    const hasId = id !== null && id !== undefined;
    if (hasId && parent !== null) out.set(Number(id), parent);
    // this node is a parent for its children only when it is an element;
    // category group nodes (no localId) and spatial nodes pass on nothing
    const next = hasId && !CLS_SELF_SPATIAL.has(classOf(node)) ? Number(id) : (hasId ? null : parent);
    for (const child of node.children || []) stack.push([child, next]);
  }
  return out;
}

/**
 * true when a self run leaves the pair (ea, eb) out.
 * ea, eb: engine items { localId, guid, cls }; parentOf: Map from
 * parentMapFromTree (or null: no parent rules).
 */
export function selfSkip(ea, eb, parentOf) {
  if (!ea || !eb) return true;
  if (ea.localId === eb.localId) return true;
  if (ea.guid && eb.guid && ea.guid === eb.guid) return true;
  if (CLS_SELF_SKIP_PAIRS.has(selfPairKey(ea.cls, eb.cls))) return true;
  if (parentOf && parentOf.size) {
    const pa = parentOf.get(ea.localId);
    const pb = parentOf.get(eb.localId);
    if (pa === eb.localId || pb === ea.localId) return true;
    if (pa !== undefined && pa === pb) return true;
  }
  return false;
}

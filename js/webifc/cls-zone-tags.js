// ============================================================
// cls-zone-tags.js - clash zones: which zones hold each clash
// ------------------------------------------------------------
// Zones plan S5 (.claude/cls-zones-plan.md). A clash belongs to every
// zone that holds its centre point (boundary included), so a clash in
// two overlapping zones carries both. Tags are never stored: they follow
// the zones as they are now (an edited zone re-tags at once).
//
// The clash centre is in the run's A-side data space; worldOf(set) gives
// that model's world matrix (column-major 16 numbers) or null when the
// model is not loaded. A clash whose model is not loaded has no tag.
//
// Cache: tags per clash object, sets' matrices and scene zones, all
// dropped by invalidate() (zones edited, models loaded, a pose moved).
// No DOM, no window: node-testable.
// ============================================================

import { pointInZones, zoneToScene } from "./cls-zones.js";

export const CLS_ZONE_TAGS_BUILD = 1; // v1: first version (zones plan S5)

// "inside no zone" value of the zone filter; never collides with a zone id
export const NO_ZONE = "\u0001none";

const applyMat4 = (m, x, y, z) => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];

/**
 * deps: { worldOf(set) -> matrix | null, getOffset() -> {x,y,z} | null }
 * Returns {
 *   setZones(list)  stored zones (cls-zones.js shape), list order kept
 *   invalidate()    drop every cached tag and matrix
 *   zones()         the current zone list
 *   get(id)         one zone or null
 *   of(c, set)      ids of the zones holding the clash ([] = none)
 *   names(ids)      zone names for ids (unknown ids skipped)
 *   label(c, set)   names joined with ", " ("" = none)
 *   passes(c, set, selected)  zone filter: empty Set = all; NO_ZONE
 *                   matches clashes in no zone; else any tag ticked
 *   options()       filter values: zone ids, then NO_ZONE
 * }
 */
export function createZoneTags(deps = {}) {
  let list = [];
  let byId = new Map();
  let version = 0;
  let sceneZones = null; // built on first use per version
  let matrices = new Map(); // set -> matrix | null, per version
  let tags = new WeakMap(); // clash -> { v, ids }

  function invalidate() {
    version++;
    sceneZones = null;
    matrices = new Map();
    tags = new WeakMap();
  }

  function setZones(zones) {
    list = Array.isArray(zones) ? zones.filter((z) => z && z.id) : [];
    byId = new Map(list.map((z) => [z.id, z]));
    invalidate();
  }

  function scene() {
    if (!sceneZones) {
      const offset = deps.getOffset?.() || null;
      sceneZones = list.map((z) => zoneToScene(z, offset)).filter(Boolean);
    }
    return sceneZones;
  }

  function matrixOf(set) {
    if (!matrices.has(set)) matrices.set(set, deps.worldOf?.(set) || null);
    return matrices.get(set);
  }

  function of(c, set) {
    if (!list.length || !c || !Array.isArray(c.center)) return [];
    const hit = tags.get(c);
    if (hit && hit.v === version) return hit.ids;
    const m = matrixOf(set);
    let ids = [];
    if (m) {
      const [x, y, z] = applyMat4(m, c.center[0], c.center[1], c.center[2]);
      ids = pointInZones({ x, y, z }, scene());
    }
    tags.set(c, { v: version, ids });
    return ids;
  }

  const names = (ids) => (ids || []).map((id) => byId.get(id)?.name).filter(Boolean);

  function passes(c, set, selected) {
    if (!selected || !selected.size) return true;
    const ids = of(c, set);
    if (!ids.length) return selected.has(NO_ZONE);
    return ids.some((id) => selected.has(id));
  }

  return {
    setZones,
    invalidate,
    zones: () => list,
    get: (id) => byId.get(id) || null,
    of,
    names,
    label: (c, set) => names(of(c, set)).join(", "),
    passes,
    options: () => (list.length ? [...list.map((z) => z.id), NO_ZONE] : []),
  };
}

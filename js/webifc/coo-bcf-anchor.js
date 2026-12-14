// ============================================================
// coo-bcf-anchor.js - where a new issue's marker goes (P13, B2)
// ------------------------------------------------------------
// A new issue gets its marker without a click:
//   1. elements selected: the point where the view ray through the centre
//      of their box meets a surface, when that point lies on the selection
//      (inside its box, with a small margin); otherwise the box centre
//      (something in front of the selection, or the selection off screen)
//   2. nothing selected: the surface at the centre of the view
//   3. no surface there: no marker ("Place marker on model" stays manual)
// A clash issue keeps the clash centre (cls-panel.js), not this.
//
// Pure: the engine work comes through a bridge (window.__cooBcfCtx in the
// viewer, fakes in tests/coo-bcf-anchor.test.cjs):
//   selectionBoxes() -> [{ min:{x,y,z}, max:{x,y,z} }] | null   scene space
//   toClient(point)  -> { clientX, clientY, inView }
//   viewCentre()     -> { clientX, clientY } | null
//   raycastPoint(clientX, clientY) -> { point:{x,y,z} } | null
// Points come back as plain { x, y, z } (scene coordinates).
// ============================================================

export const BCF_ANCHOR_BUILD = 1;

const finite = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
const plain = (p) => ({ x: p.x, y: p.y, z: p.z });

// one box around every valid box; null when there is none
export function unionBox(boxes) {
  let out = null;
  for (const b of boxes || []) {
    if (!b || !finite(b.min) || !finite(b.max)) continue;
    if (b.min.x > b.max.x || b.min.y > b.max.y || b.min.z > b.max.z) continue;   // empty box
    if (!out) { out = { min: plain(b.min), max: plain(b.max) }; continue; }
    for (const k of ["x", "y", "z"]) {
      out.min[k] = Math.min(out.min[k], b.min[k]);
      out.max[k] = Math.max(out.max[k], b.max[k]);
    }
  }
  return out;
}

export function boxCenter(b) {
  return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2, z: (b.min.z + b.max.z) / 2 };
}

// tolerance for "on the selection": 5 cm, or 5% of the box diagonal for
// large selections (raycast points sit on faces; thin plates need slack)
export function boxMargin(b) {
  const diag = Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
  return Math.max(0.05, 0.05 * diag);
}

export function insideBox(p, b, margin = 0) {
  return p.x >= b.min.x - margin && p.x <= b.max.x + margin &&
    p.y >= b.min.y - margin && p.y <= b.max.y + margin &&
    p.z >= b.min.z - margin && p.z <= b.max.z + margin;
}

// box: union of the selection or null; hit: surface point or null
// -> { point, source } | null; source: selection-surface | selection-box | view-centre
export function chooseAnchor({ box, hit }) {
  const h = finite(hit) ? plain(hit) : null;
  if (box) {
    if (h && insideBox(h, box, boxMargin(box))) return { point: h, source: "selection-surface" };
    return { point: boxCenter(box), source: "selection-box" };
  }
  return h ? { point: h, source: "view-centre" } : null;
}

// Runs the rules above on a bridge. Never throws: a failed raycast falls
// back to the box centre (or no marker), it never blocks a new issue.
export async function findMarkerAnchor(bridge) {
  if (!bridge || typeof bridge.raycastPoint !== "function") return null;
  const cast = async (at) => {
    try { return (await bridge.raycastPoint(at.clientX, at.clientY))?.point || null; }
    catch (err) { console.warn("[coo-bcf] marker anchor raycast failed", err); return null; }
  };
  let box = null;
  try { box = unionBox(typeof bridge.selectionBoxes === "function" ? await bridge.selectionBoxes() : null); }
  catch (err) { console.warn("[coo-bcf] selection boxes failed", err); }
  if (box) {
    const at = typeof bridge.toClient === "function" ? bridge.toClient(boxCenter(box)) : null;
    return chooseAnchor({ box, hit: at?.inView ? await cast(at) : null });
  }
  const at = typeof bridge.viewCentre === "function" ? bridge.viewCentre() : null;
  return chooseAnchor({ box: null, hit: at ? await cast(at) : null });
}

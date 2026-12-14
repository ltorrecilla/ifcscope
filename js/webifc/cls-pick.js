// cls-pick.js: hit selection for picking during clash review.
//
// Role:     while a clash is shown, only its clashed elements may be picked.
//           The nearest engine hit is usually a ghost or context element in
//           front of them; rejecting it after a nearest-hit search left
//           nothing to pick. This takes ALL hits per model, drops the
//           forbidden and clipped ones first, then keeps the nearest.
// Contract: pure, no DOM or engine. src/main.js gathers the hits
//           (model.raycastAll) and supplies the filters.
// Input:    candidates [{ modelId, model, hits }]; hits may be null and are
//           not assumed to be sorted. opts.allow(model, localId) -> boolean,
//           opts.isClipped(hit) -> boolean, opts.distanceOf(hit) -> number.
// Returns:  the winning hit with its modelId added, or null.

export const CLS_PICK_BUILD = 1; // v1: first version (IFCScope P2)

export function nearestAllowedHit(candidates, { allow, isClipped, distanceOf }) {
  let best = null;
  let bestDistance = Infinity;
  for (const { modelId, model, hits } of candidates || []) {
    for (const hit of hits || []) {
      if (!hit || hit.localId == null || !hit.point) continue;
      if (isClipped(hit) || !allow(model, Number(hit.localId))) continue;
      const distance = distanceOf(hit);
      if (distance < bestDistance) { best = { ...hit, modelId }; bestDistance = distance; }
    }
  }
  return best;
}

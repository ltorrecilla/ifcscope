// coo-axes.js: IFC <-> scene axis conversion for points and offsets.
//
// Role:     one owner of the axis mapping. IFC is Z up (x east, y north);
//           the scene is three.js Y up. Fragments bakes the same flip into
//           the model data at conversion, so these helpers match it:
//             IFC (x, y, z) -> scene (x, z, -y)
//             scene (x, y, z) -> IFC (x, -z, y)
//           Use them wherever an IFC-axes value (project offset, pose,
//           picked point) meets scene-axes geometry, and the other way.
// Contract: pure, no THREE, no DOM. Inputs are { x, y, z } (a
//           THREE.Vector3 works). Missing or non-numeric parts count as 0.
// Returns:  a new plain { x, y, z }; the input is never changed.

export const COO_AXES_BUILD = 1; // v1: first version (positioning plan 1.1)

const num = (v) => +v || 0;

/** IFC axes (Z up) -> scene axes (Y up). */
export function ifcToScene(p) {
  return { x: num(p?.x), y: num(p?.z), z: -num(p?.y) };
}

/** Scene axes (Y up) -> IFC axes (Z up). */
export function sceneToIfc(p) {
  return { x: num(p?.x), y: -num(p?.z), z: num(p?.y) };
}

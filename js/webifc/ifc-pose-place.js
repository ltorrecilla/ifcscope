// ============================================================
// js/webifc/ifc-pose-place.js - write a viewer pose into IFC placements
// ------------------------------------------------------------
// P19 (one merged IFC). Pure: bytes in, bytes out, no DOM, no engine.
//
// The viewer shows a model at   S = R(rot) * s * (q - c) + t
//   q   model coordinates as converted (far root placements rebased by
//       the shared project offset O, see ifc-convert.js applyGeoOffsetInPlace)
//   c   O when the viewer shifted the whole model from its box
//       (root.userData.__projOffsetApplied), else 0
//   t, rot, s   the Positioning pose (IFC axes, metres, degrees, factor)
// Exported coordinates are world metres: W = S + O.
//
// The pose is folded into every top-level IfcLocalPlacement (PlacementRelTo
// $): each gets a NEW IfcAxis2Placement3D (new point and directions, since
// the old ones may be shared) with  loc' = R*loc + T/(s*unit),
// axis' = R*axis, ref' = R*ref.  Elements placed absolutely follow too.
// The roots stay roots, with their survey-sized locations, so the viewer's
// georeference rebase (root placements only, ifc-convert.js) still finds
// them when the merged file is loaded again. A wrapper placement above the
// roots broke that (B1, 2026-12-09: a moved georeferenced model loaded
// 35 km away from the other one, the scene looked empty).
// Scale is NOT written here: the merge worker multiplies the child's
// coordinates by `scale` (ifc-merge.worker.js extraScale), hence T/s.
//
// placeModelPose(bytes, frame) -> { bytes, stats }
//   frame: { pose: {x,y,z,rot,scale}, offset: {x,y,z}|null, offsetApplied }
//   stats: { roots, far, near, placed, otherRoots, toMeters }
// Same bytes back (stats.placed 0) when the transform is the identity.
// ============================================================

import { getProjectUnits } from "./ifc-merge-step-reader.js";

// Same limit and unit rule as the viewer's byte rebase (ifc-convert.js).
export const POSE_FAR_LIMIT = 20000; // metres from the origin
const EPS = 1e-9;

// Length unit of the file in metres, the way ifc-convert.js decided which
// root placements are "far" (first SI length unit; unknown = metres).
function rebaseToMeters(text) {
  const um = /IFCSIUNIT\s*\(\s*\*\s*,\s*\.LENGTHUNIT\.\s*,\s*(\$|\.MILLI\.|\.CENTI\.|\.DECI\.)\s*,\s*\.METRE\.\s*\)/i.exec(text);
  if (!um) return 1;
  return um[1] === ".MILLI." ? 0.001 : um[1] === ".CENTI." ? 0.01 : um[1] === ".DECI." ? 0.1 : 1;
}

// Project length unit in metres (IfcUnitAssignment, conversion units too),
// read from the few unit entities only, not the whole file.
const UNIT_LINE = /^#\d+\s*=\s*(IFCPROJECT|IFCUNITASSIGNMENT|IFCSIUNIT|IFCCONVERSIONBASEDUNIT|IFCMEASUREWITHUNIT|IFCDIMENSIONALEXPONENTS)\s*\([\s\S]*?\);\s*$/gim;
export function projectLengthToMeters(text) {
  const lines = text.match(UNIT_LINE) || [];
  try {
    const u = getProjectUnits(lines.join("\n"));
    if (u.length?.factor > 0) return u.length.factor;
  } catch { /* fall back below */ }
  return rebaseToMeters(text);
}

// The two wrapper transforms in world metres: W = R*s*q + T.
// far roots: T = t + O - R*s*O_c (O_c = O)   near roots: O_c = 0, unless the
// whole model was shifted from its box, then every root uses c = O.
export function poseShifts(frame) {
  const p = frame?.pose || {};
  const s = +p.scale > 0 ? +p.scale : 1;
  const rot = +p.rot || 0;
  const a = (rot * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const t = { x: +p.x || 0, y: +p.y || 0, z: +p.z || 0 };
  const O = frame?.offset ? { x: +frame.offset.x || 0, y: +frame.offset.y || 0, z: +frame.offset.z || 0 } : { x: 0, y: 0, z: 0 };
  const shiftFor = (c) => ({
    x: t.x + O.x - s * (cos * c.x - sin * c.y),
    y: t.y + O.y - s * (sin * c.x + cos * c.y),
    z: t.z + O.z - s * c.z,
  });
  const zero = { x: 0, y: 0, z: 0 };
  const far = shiftFor(O);
  const near = frame?.offsetApplied ? far : shiftFor(zero);
  return { rot, cos, sin, scale: s, far, near };
}

function isIdentity(shift, rot) {
  return Math.abs(rot) < EPS && Math.abs(shift.x) < EPS && Math.abs(shift.y) < EPS && Math.abs(shift.z) < EPS;
}

// STEP real: always a dot, never exponent notation. `decimals` 9 for
// lengths; directions use 15, since a turn error of 1e-9 already moves
// survey-sized coordinates (2,600 km) by millimetres.
export function stepReal(v, decimals = 9) {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-15) return "0.";
  const f = 10 ** decimals;
  let s = String(Math.round(v * f) / f);
  if (s === "0" || s === "-0") return "0.";
  if (/e/i.test(s)) s = v.toFixed(12).replace(/0+$/, "");
  return s.includes(".") ? s : s + ".";
}

const ROOT_RE = /^#(\d+)\s*=\s*IFCLOCALPLACEMENT\s*\(\s*\$\s*,\s*#(\d+)/gim;
const OTHER_ROOT_RE = /^#\d+\s*=\s*IFC(?:GRIDPLACEMENT|LINEARPLACEMENT)\s*\(/gim;

// one STEP entity body by id: "#12=IFCX(...);" -> "IFCX(...)"
function entityBody(text, id) {
  if (!/^\d+$/.test(String(id))) return null;
  const re = new RegExp(String.raw`^#${id}\s*=\s*([A-Z0-9]+\s*\([\s\S]*?\))\s*;`, "im");
  const m = re.exec(text);
  return m ? m[1] : null;
}
const numsOf = (body) => (body ? body.slice(body.indexOf("((") + 2, body.lastIndexOf("))")).split(",").map(parseFloat) : null);
const refAt = (args, i) => (/^#\d+$/.test(args[i] || "") ? args[i].slice(1) : null);

export function placeModelPose(input, frame) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const sh = poseShifts(frame);
  const stats = { roots: 0, far: 0, near: 0, placed: 0, otherRoots: 0, toMeters: 1 };
  const needFar = !isIdentity(sh.far, sh.rot);
  const needNear = !isIdentity(sh.near, sh.rot);
  if (!needFar && !needNear) return { bytes, stats };

  const text = new TextDecoder("latin1").decode(bytes);
  const rebaseUnit = rebaseToMeters(text);
  const toMeters = projectLengthToMeters(text);
  stats.toMeters = toMeters;
  stats.otherRoots = (text.match(OTHER_ROOT_RE) || []).length;

  const roots = [];
  let m;
  ROOT_RE.lastIndex = 0;
  while ((m = ROOT_RE.exec(text))) roots.push({ id: m[1], axis: m[2], at: m.index, len: m[0].length });
  stats.roots = roots.length;
  if (!roots.length) return { bytes, stats };

  // new ids after the highest one in the file
  let maxId = 0;
  const idRe = /^#(\d+)\s*=/gm;
  while ((m = idRe.exec(text))) { const n = +m[1]; if (n > maxId) maxId = n; }
  const added = [];
  const rot = (v) => [sh.cos * v[0] - sh.sin * v[1], sh.sin * v[0] + sh.cos * v[1], v[2] || 0];
  const dir = (v) => `IFCDIRECTION((${v.map((n) => stepReal(n, 15)).join(",")}))`;

  // each root: read its placement, write a turned and moved copy
  const parts = [];
  let last = 0;
  for (const r of roots) {
    const body = entityBody(text, r.axis);
    const is3d = /^IFCAXIS2PLACEMENT3D/i.test(body || "");
    const is2d = /^IFCAXIS2PLACEMENT2D/i.test(body || "");
    if (!is3d && !is2d) { stats.otherRoots++; continue; }
    const args = body.slice(body.indexOf("(") + 1, body.lastIndexOf(")")).split(",").map((a) => a.trim());
    const loc = numsOf(entityBody(text, refAt(args, 0)));
    if (!loc || loc.length < 2 || loc.some((n) => !Number.isFinite(n))) { stats.otherRoots++; continue; }
    const p = [loc[0], loc[1], loc[2] || 0];
    // far / near decides which shift applies (see poseShifts)
    const far = frame?.offsetApplied || !frame?.offset ? true : Math.hypot(p[0], p[1]) * rebaseUnit >= POSE_FAR_LIMIT;
    if (far) stats.far++; else stats.near++;
    const shift = far ? sh.far : sh.near;
    if (isIdentity(shift, sh.rot)) continue;
    const axis = is3d ? numsOf(entityBody(text, refAt(args, 1))) || [0, 0, 1] : [0, 0, 1];
    const refIdx = is3d ? 2 : 1;
    const ref2 = numsOf(entityBody(text, refAt(args, refIdx))) || [1, 0, 0];
    const ref = [ref2[0], ref2[1], ref2[2] || 0];
    const k = toMeters * sh.scale;
    const q = rot(p);
    const loc2 = [q[0] + shift.x / k, q[1] + shift.y / k, q[2] + shift.z / k];
    const n = maxId;
    added.push(
      `#${n + 1}=IFCCARTESIANPOINT((${loc2.map((v) => stepReal(v)).join(",")}));`,
      `#${n + 2}=${dir(rot([axis[0], axis[1], axis[2] ?? 1]))};`,
      `#${n + 3}=${dir(rot(ref))};`,
      `#${n + 4}=IFCAXIS2PLACEMENT3D(#${n + 1},#${n + 2},#${n + 3});`,
    );
    maxId += 4;
    stats.placed++;
    const head = text.slice(r.at, r.at + r.len);
    parts.push(text.slice(last, r.at), head.replace(/#\d+$/, `#${n + 4}`));
    last = r.at + r.len;
  }
  if (!stats.placed) return { bytes, stats };
  parts.push(text.slice(last));
  let out = parts.join("");

  // new entities go at the end of the DATA section
  const end = out.lastIndexOf("ENDSEC;");  if (end < 0) throw new Error("Not a readable IFC file: no end of the DATA section.");
  const nl = out.includes("\r\n") ? "\r\n" : "\n";
  out = out.slice(0, end) + added.join(nl) + nl + out.slice(end);
  const buf = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) buf[i] = out.charCodeAt(i) & 0xff;
  return { bytes: buf, stats };
}

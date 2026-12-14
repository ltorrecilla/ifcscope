// Minimap maths (P16 N1, 2026-12-14).
//
// Pure core, no DOM and no engine: main.js captures one top picture of the
// main model (D100) and the map view (src/nav-minimap-view.js) draws it with
// the camera marker computed here.
//
// Plan convention: the scene is Y-up and the map looks straight down with
// project north up (D101). +X is right and +Z is down on the map, because
// scene -Z is IFC +Y (north). Map pixels: (0, 0) top left, `size` square.

/**
 * Square capture area around a plan box (scene X/Z), with a margin.
 * @param {{ min: { x: number, z: number }, max: { x: number, z: number } }|null} box
 * @param {number} [margin] 1.05 = 5 % around the model
 * @returns {{ cx: number, cz: number, half: number }|null}
 */
export function captureSquare(box, margin = 1.05) {
  if (!box?.min || !box?.max) return null;
  const sx = box.max.x - box.min.x;
  const sz = box.max.z - box.min.z;
  // a point or a line still needs an area to look at
  const half = Math.max(sx, sz, 1) / 2 * margin;
  return { cx: (box.min.x + box.max.x) / 2, cz: (box.min.z + box.max.z) / 2, half };
}

/**
 * World plan <-> map pixels for a capture square drawn `size` px wide.
 * @param {{ cx: number, cz: number, half: number }} square
 * @param {number} size map size in px
 */
export function mapFrame(square, size) {
  const k = size / (2 * square.half); // px per metre
  const x0 = square.cx - square.half;
  const z0 = square.cz - square.half;
  return {
    size,
    k,
    toMap: (x, z) => ({ x: (x - x0) * k, y: (z - z0) * k }),
    toWorld: (px, py) => ({ x: x0 + px / k, z: z0 + py / k }),
  };
}

/** Horizontal field of view (deg) from the vertical one and the aspect. */
export function hfovFrom(vfovDeg, aspect) {
  const v = (vfovDeg * Math.PI) / 180;
  return (2 * Math.atan(Math.tan(v / 2) * aspect) * 180) / Math.PI;
}

/**
 * Camera marker on the map.
 * @param {{ pos: {x:number,y:number,z:number}, dir: {x:number,y:number,z:number},
 *           ortho?: boolean, hfovDeg?: number, orthoWidth?: number }} cam
 * @param {ReturnType<typeof mapFrame>} frame
 * @param {{ coneLen?: number, edge?: number }} [opts]
 * @returns {{ x: number, y: number, inside: boolean, angle: number|null,
 *             cone: number[][]|null, arrow: number|null }}
 *   angle: screen angle of the view (rad, 0 = right, y down); null when
 *   looking straight down. cone: wedge (perspective, 3 points) or band
 *   (orthographic, 4 points). arrow: direction to a camera outside the
 *   map, drawn at the clamped dot (D104).
 */
export function cameraMarker(cam, frame, { coneLen = 24, edge = 6 } = {}) {
  const p = frame.toMap(cam.pos.x, cam.pos.z);
  const lo = edge;
  const hi = frame.size - edge;
  const inside = p.x >= 0 && p.x <= frame.size && p.y >= 0 && p.y <= frame.size;
  const x = Math.min(hi, Math.max(lo, p.x));
  const y = Math.min(hi, Math.max(lo, p.y));
  const c = frame.size / 2;
  const arrow = inside ? null : Math.atan2(p.y - c, p.x - c);

  const len = Math.hypot(cam.dir.x, cam.dir.y, cam.dir.z) || 1;
  const plan = Math.hypot(cam.dir.x, cam.dir.z);
  const angle = plan / len < 1e-3 ? null : Math.atan2(cam.dir.z, cam.dir.x);
  if (!inside || angle === null) return { x, y, inside, angle, cone: null, arrow };

  let cone;
  if (cam.ortho) {
    const w = Math.max(2, (cam.orthoWidth || 0) * frame.k) / 2;
    const fx = Math.cos(angle), fy = Math.sin(angle);
    const nx = -fy, ny = fx;
    cone = [
      [x + nx * w, y + ny * w],
      [x - nx * w, y - ny * w],
      [x - nx * w + fx * coneLen, y - ny * w + fy * coneLen],
      [x + nx * w + fx * coneLen, y + ny * w + fy * coneLen],
    ];
  } else {
    const h = ((cam.hfovDeg || 60) * Math.PI) / 360;
    cone = [
      [x, y],
      [x + Math.cos(angle - h) * coneLen, y + Math.sin(angle - h) * coneLen],
      [x + Math.cos(angle + h) * coneLen, y + Math.sin(angle + h) * coneLen],
    ];
  }
  return { x, y, inside, angle, cone, arrow };
}

/**
 * Plan direction (unit, scene X/Z) from the camera dot to the pointer.
 * null while the pointer is too close to give a direction.
 */
export function dirFromDrag(dot, pointer, minPx = 3) {
  const dx = pointer.x - dot.x;
  const dy = pointer.y - dot.y;
  const d = Math.hypot(dx, dy);
  return d < minPx ? null : { x: dx / d, z: dy / d };
}

/**
 * Grey copy of an RGBA picture (D107): luminance, stretched to lo..hi over
 * the drawn pixels so model colours never show. Transparent pixels stay
 * transparent. The input is not changed.
 */
export function grayPixels(rgba, { lo = 40, hi = 220 } = {}) {
  const out = new Uint8ClampedArray(rgba.length);
  let min = Infinity;
  let max = -Infinity;
  const lum = new Float32Array(rgba.length / 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
    if (!rgba[i + 3]) continue;
    const l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    lum[j] = l;
    if (l < min) min = l;
    if (l > max) max = l;
  }
  const span = max - min;
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
    if (!rgba[i + 3]) continue;
    const v = span > 1e-6 ? lo + ((lum[j] - min) / span) * (hi - lo) : (lo + hi) / 2;
    out[i] = out[i + 1] = out[i + 2] = Math.round(v);
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

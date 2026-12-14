// AEC navigation conventions. IFC (x, y, z) maps to scene (x, z, -y).
// Keep the engine Y-up; labels, colors and endpoint signs expose IFC Z-up.
export function aecGizmoOptions() {
  const red = 0xff3653, green = 0x8adb00, blue = 0x2c8fff;
  const positive = (label, color) => ({
    label, color, line: true, scale: 0.7, hover: { scale: 0.7 },
  });
  const negative = (label, color) => ({
    label, color, line: false, scale: 0.45, hover: { scale: 0.5 },
  });
  return {
    type: "sphere",
    x: positive("X", red),
    nx: negative("-X", red),
    y: positive("Z", blue),
    ny: negative("-Z", blue),
    z: negative("-Y", green),
    nz: positive("Y", green),
  };
}

// Capture permission per model, instead of consulting a mutable queue flag
// after async work. Frame only the first usable box, never a later refinement.
export function createLoadCameraFramer({ enabled, isCurrent, fit }) {
  let framed = false;
  return (box) => {
    if (!enabled || framed || !isCurrent() || !box || box.isEmpty()) return false;
    const { min, max } = box;
    if (![min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite)) return false;
    if (min.x === max.x && min.y === max.y && min.z === max.z) return false;
    framed = true;
    fit(box);
    return true;
  };
}

// ── Projection: gizmo axis views (no DOM, no three: node-testable) ──
// "axis" is the automatic orthographic view and reverts to perspective;
// "manual" is the user's Settings choice and is only undone by the user
// (or by restoring a perspective issue view).
export function createProjectionPolicy() {
  let mode = "perspective";
  let walking = false;
  let manualBeforeWalk = false;
  const leaveAxis = () => { if (mode === "axis") mode = "perspective"; };
  const enterAxis = () => { if (mode === "perspective") mode = "axis"; };
  return {
    get mode() { return mode; },
    get walking() { return walking; },
    get orthographic() { return mode !== "perspective"; },
    axisClick() { if (!walking) enterAxis(); },
    // rotation, reset, marker flight, DXF perpendicular view, tablet mode
    leaveAxis,
    setManual(on) { mode = on ? "manual" : "perspective"; },
    restoreView(orthographic) {
      if (walking) return;
      if (orthographic) enterAxis();
      else mode = "perspective";
    },
    startWalk() {
      if (walking) return;
      walking = true;
      manualBeforeWalk = mode === "manual";
      mode = "perspective";
    },
    endWalk() {
      if (!walking) return;
      walking = false;
      mode = manualBeforeWalk ? "manual" : "perspective";
      manualBeforeWalk = false;
    },
  };
}

const halfTan = (fovDeg) => Math.tan((fovDeg * Math.PI) / 360);

// Visible height at a depth. The library uses atan here (about 20% off).
export function orthoHeight(depth, fovDeg) {
  return 2 * depth * halfTan(fovDeg);
}

export function perspectiveDepth(height, zoom, fovDeg) {
  return height / (zoom || 1) / (2 * halfTan(fovDeg));
}

// An orthographic camera clips by depth: keep it in front of the model sphere.
// centerDepth = sphere centre's distance ahead of the camera.
export function orthoClip(centerDepth, radius) {
  const pushBack = Math.max(0, radius * 1.02 + 1 - centerDepth);
  return { pushBack, far: Math.max(1000, centerDepth + pushBack + radius * 2 + 100) };
}

// Exact axis nearest a direction. Zeros are +0: atan2(+0, -0) would turn
// a top view south-up.
export function nearestAxis({ x, y, z }) {
  const v = [x, y, z], out = [0, 0, 0];
  let i = 0;
  for (let k = 1; k < 3; k++) if (Math.abs(v[k]) > Math.abs(v[i])) i = k;
  out[i] = v[i] < 0 ? -1 : 1;
  return out;
}

// How far `point` must move along `back` to reach the box's nearest face plane.
export function nearFaceShift({ min, max }, point, back) {
  let shift = 0;
  for (const k of ["x", "y", "z"])
    shift += ((back[k] >= 0 ? max[k] : min[k]) - point[k]) * back[k];
  return shift;
}

export function angleDelta(to, from) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

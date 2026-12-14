// ============================================================
// cls-zones.js - Clash detection: zones (run only inside boxes)
// ------------------------------------------------------------
// A zone is a named, coloured box turned about the vertical axis
// (plan rotation, like the section box on a rotated building). A run
// limited to zones checks every element whose box TOUCHES a zone.
// Plan: .claude/cls-zones-plan.md.
//
// Stored zone (project coordinates: IFC axes, Z up, metres, project
// offset ADDED, so a rebase never moves a zone):
//   { id, name, color "#rrggbb", center {x,y,z},
//     halfSizes {x,y,z} (local x, y in plan, z up), rot (deg about Z),
//     rev, by, at }
//
// Scene zone (what the tests run against): scene axes (Y up), project
// offset removed, like the element boxes from model.getBoxes:
//   { id, c {x,y,z}, u [ax, ay, az] (unit axes), e [hx, hy, hz] }
//
// Sharing: clash.zone / clash.zone.delete project log events, written
// by admins only (cls panel gates that). liteaeco-ltc.js reduceZones()
// turns the log into a list (shape safety only); cleanZone() here adds
// the viewer defaults.
//
// Pure: no DOM, no THREE. Node-testable (tests/cls-zones.test.cjs).
// ============================================================

import { ifcToScene, sceneToIfc } from "./coo-axes.js";

export const CLS_ZONES_BUILD = 4; // v4: classifier colour palette (ZONE_PALETTE), stronger shades for new zones; v3: scoped runs (scopeKeyOf, zoneScopeSig, zoneScopeRecord, zoneScopeChanged, itemsInZones); v2: pending edits over the shared list (applyPendingZones, settlePendingZones); v1: first version (zones plan S1)

export const ZONE_EVENT = "clash.zone";
export const ZONE_DELETE_EVENT = "clash.zone.delete";
export const ZONE_MAX = 100;

// Zone colours: the classifier colour palette (CLASSIFIER_COLOR_PALETTE
// in src/main.js, same order; tests/cls-zones.test.cjs checks they match).
export const ZONE_PALETTE = [
  "#d4d4d8", "#fecaca", "#fca5a5", "#fde68a", "#fcd34d", "#d9f99d", "#bef264", "#a7f3d0",
  "#6ee7b7", "#a5f3fc", "#67e8f9", "#bfdbfe", "#93c5fd", "#ddd6fe", "#c4b5fd",
];
// New zones take the stronger shades, hues spread apart.
const ZONE_DEFAULTS = ["#fca5a5", "#93c5fd", "#bef264", "#c4b5fd", "#fcd34d", "#67e8f9", "#6ee7b7", "#d4d4d8"];

// Touching counts as inside: boxes that share a face, an edge or a
// corner are kept. EPS absorbs float noise in metres.
const EPS = 1e-6;
const MAX_COORD = 1e7;  // like pose limits: real-world coordinates fit
const MAX_HALF = 1e5;   // 200 km box: larger means bad data
const MIN_HALF = 1e-4;  // 0.1 mm: a zero-thick zone is a mistake

const num = (v) => {
  const n = typeof v === "number" ? v : Number(String(v == null ? "" : v).replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};
const str = (v, n) => String(v == null ? "" : v).slice(0, n);
const round6 = (v) => Math.round(v * 1e6) / 1e6;

/** Rotation to (-180, 180] degrees. */
export function normRot(deg) {
  let r = num(deg);
  if (!Number.isFinite(r)) return 0;
  r %= 360;
  if (r > 180) r -= 360;
  if (r <= -180) r += 360;
  return round6(r);
}

/** Default colour of the i-th zone. */
export function paletteColor(i) {
  const n = Math.abs(Math.trunc(num(i))) || 0;
  return ZONE_DEFAULTS[n % ZONE_DEFAULTS.length];
}

/** New zone id; rand injectable for tests. Ids are never reused. */
export function newZoneId(rand = Math.random) {
  let s = "";
  while (s.length < 12) s += Math.floor(rand() * 36).toString(36);
  return "z_" + s.slice(0, 12);
}

/**
 * Viewer-side validation and defaults. index: position in the list
 * (default colour and name). Returns null when the zone is unusable
 * (no id, non-numeric or out-of-range geometry).
 */
export function cleanZone(z, index = 0) {
  if (!z || typeof z !== "object") return null;
  const id = str(z.id, 60);
  if (!id) return null;
  const c = z.center || {};
  const h = z.halfSizes || {};
  const center = { x: num(c.x), y: num(c.y), z: num(c.z) };
  const halfSizes = { x: num(h.x), y: num(h.y), z: num(h.z) };
  if (Object.values(center).some((v) => !Number.isFinite(v) || Math.abs(v) > MAX_COORD)) return null;
  if (Object.values(halfSizes).some((v) => !Number.isFinite(v) || v < MIN_HALF || v > MAX_HALF)) return null;
  const color = /^#[0-9a-f]{6}$/i.test(String(z.color || "")) ? String(z.color).toLowerCase() : paletteColor(index);
  const rev = Math.max(0, Math.trunc(num(z.rev)) || 0);
  const out = {
    id,
    name: str(z.name, 120).trim(),
    color,
    center: { x: round6(center.x), y: round6(center.y), z: round6(center.z) },
    halfSizes: { x: round6(halfSizes.x), y: round6(halfSizes.y), z: round6(halfSizes.z) },
    rot: normRot(z.rot),
    rev,
  };
  if (z.by) out.by = str(z.by, 120);
  if (z.at) out.at = str(z.at, 40);
  return out;
}

/** Clean a list: invalid zones dropped, duplicate ids keep the first, at most ZONE_MAX. */
export function cleanZoneList(list) {
  const out = [];
  const seen = new Set();
  for (const z of Array.isArray(list) ? list : []) {
    if (out.length >= ZONE_MAX) break;
    const c = cleanZone(z, out.length);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  return out;
}

// ------------------------------------------------------------
// frames
// ------------------------------------------------------------
// Plan axes of a zone in IFC axes (x east, y north, z up).
function ifcAxes(rotDeg) {
  const a = (normRot(rotDeg) * Math.PI) / 180;
  const cs = Math.cos(a), sn = Math.sin(a);
  return [{ x: cs, y: sn, z: 0 }, { x: -sn, y: cs, z: 0 }, { x: 0, y: 0, z: 1 }];
}

/**
 * Stored zone -> scene zone. offset: project offset in IFC axes
 * (state.projectOffset), null when none. The axis flip is linear, so
 * the same helper maps points and directions.
 */
export function zoneToScene(zone, offset) {
  const o = offset || { x: 0, y: 0, z: 0 };
  const c = ifcToScene({ x: zone.center.x - num(o.x || 0), y: zone.center.y - num(o.y || 0), z: zone.center.z - num(o.z || 0) });
  const u = ifcAxes(zone.rot).map((v) => ifcToScene(v));
  return { id: zone.id, c, u, e: [zone.halfSizes.x, zone.halfSizes.y, zone.halfSizes.z] };
}

/**
 * Scene box -> zone geometry (center, halfSizes, rot), project
 * coordinates. box: { center {x,y,z}, axes [3 unit vectors], half [3] }
 * in scene axes, e.g. the section box (axes = rotation matrix columns,
 * half = halfSizes). The axis nearest to vertical becomes the zone's z;
 * the first remaining axis gives the plan rotation. A tilt is dropped:
 * zones only turn in plan.
 */
export function zoneGeometryFromScene(box, offset) {
  const o = offset || { x: 0, y: 0, z: 0 };
  const axes = (box.axes || []).map((v) => sceneToIfc(v));
  const half = (box.half || []).map((v) => Math.abs(num(v)));
  if (axes.length !== 3 || half.length !== 3 || half.some((v) => !Number.isFinite(v))) return null;
  let up = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(axes[i].z) > Math.abs(axes[up].z)) up = i;
  const plan = [0, 1, 2].filter((i) => i !== up);
  const ax = axes[plan[0]];
  if (Math.hypot(ax.x, ax.y) < EPS) return null;
  const c = sceneToIfc(box.center || {});
  return {
    center: { x: round6(c.x + num(o.x || 0)), y: round6(c.y + num(o.y || 0)), z: round6(c.z + num(o.z || 0)) },
    halfSizes: { x: round6(half[plan[0]]), y: round6(half[plan[1]]), z: round6(half[up]) },
    rot: normRot((Math.atan2(ax.y, ax.x) * 180) / Math.PI),
  };
}

/**
 * Zone geometry around scene AABBs (e.g. selected elements), turned by
 * rotDeg in plan, grown by margin (m) on every side. boxes: [{min, max}]
 * in scene axes. Returns null without a finite box.
 */
export function zoneGeometryAround(boxes, { offset = null, rot = 0, margin = 0 } = {}) {
  const [ax, ay] = ifcAxes(rot);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes || []) {
    if (!b || !b.min || !b.max) continue;
    for (let k = 0; k < 8; k++) {
      const p = sceneToIfc({
        x: k & 1 ? b.max.x : b.min.x,
        y: k & 2 ? b.max.y : b.min.y,
        z: k & 4 ? b.max.z : b.min.z,
      });
      const v = [p.x * ax.x + p.y * ax.y, p.x * ay.x + p.y * ay.y, p.z];
      if (v.some((x) => !Number.isFinite(x))) continue;
      for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], v[i]); hi[i] = Math.max(hi[i], v[i]); }
    }
  }
  if (!Number.isFinite(lo[0])) return null;
  const m = Math.max(0, num(margin) || 0);
  const mid = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2);
  const half = [0, 1, 2].map((i) => Math.max(MIN_HALF, (hi[i] - lo[i]) / 2 + m));
  // local plan centre back to IFC axes
  const o = offset || { x: 0, y: 0, z: 0 };
  return {
    center: {
      x: round6(mid[0] * ax.x + mid[1] * ay.x + num(o.x || 0)),
      y: round6(mid[0] * ax.y + mid[1] * ay.y + num(o.y || 0)),
      z: round6(mid[2] + num(o.z || 0)),
    },
    halfSizes: { x: round6(half[0]), y: round6(half[1]), z: round6(half[2]) },
    rot: normRot(rot),
  };
}

// ------------------------------------------------------------
// tests
// ------------------------------------------------------------
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * True when an axis-aligned scene box {min, max} touches a scene zone
 * (separating-axis test, 15 axes; touching counts). The element box
 * contains the element, so false means the element cannot be inside.
 */
export function boxTouchesZone(box, sz) {
  const a = [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2];
  const h = [(box.max.x - box.min.x) / 2, (box.max.y - box.min.y) / 2, (box.max.z - box.min.z) / 2];
  if (h.some((v) => !Number.isFinite(v) || v < 0)) return false;
  const t = [sz.c.x - a[0], sz.c.y - a[1], sz.c.z - a[2]];
  const e = sz.e;
  // R[i][j] = world axis i . zone axis j
  const R = [0, 1, 2].map((i) => [0, 1, 2].map((j) => [sz.u[j].x, sz.u[j].y, sz.u[j].z][i]));
  const A = R.map((row) => row.map((v) => Math.abs(v) + EPS));
  // world axes
  for (let i = 0; i < 3; i++) {
    const rb = e[0] * A[i][0] + e[1] * A[i][1] + e[2] * A[i][2];
    if (Math.abs(t[i]) > h[i] + rb + EPS) return false;
  }
  // zone axes
  for (let j = 0; j < 3; j++) {
    const ra = h[0] * A[0][j] + h[1] * A[1][j] + h[2] * A[2][j];
    const tj = t[0] * R[0][j] + t[1] * R[1][j] + t[2] * R[2][j];
    if (Math.abs(tj) > ra + e[j] + EPS) return false;
  }
  // cross products world_i x zone_j
  for (let i = 0; i < 3; i++) {
    const i1 = (i + 1) % 3, i2 = (i + 2) % 3;
    for (let j = 0; j < 3; j++) {
      const j1 = (j + 1) % 3, j2 = (j + 2) % 3;
      const ra = h[i1] * A[i2][j] + h[i2] * A[i1][j];
      const rb = e[j1] * A[i][j2] + e[j2] * A[i][j1];
      const tt = t[i2] * R[i1][j] - t[i1] * R[i2][j];
      if (Math.abs(tt) > ra + rb + EPS) return false;
    }
  }
  return true;
}

/** True when the box touches any of the scene zones. */
export function boxTouchesAnyZone(box, sceneZones) {
  for (const sz of sceneZones || []) if (boxTouchesZone(box, sz)) return true;
  return false;
}

/** Ids of the scene zones holding a scene point (boundary included). */
export function pointInZones(p, sceneZones) {
  const out = [];
  for (const sz of sceneZones || []) {
    const d = { x: p.x - sz.c.x, y: p.y - sz.c.y, z: p.z - sz.c.z };
    if (sz.u.every((u, i) => Math.abs(dot(d, u)) <= sz.e[i] + EPS)) out.push(sz.id);
  }
  return out;
}

// ------------------------------------------------------------
// log events
// ------------------------------------------------------------
/**
 * Pending zone edits -> project log events. items: [{ zone }] for a
 * save (the zone as stored, rev already bumped) or [{ deleteId }].
 */
export function zoneEvents(items) {
  const out = [];
  for (const it of items || []) {
    if (!it) continue;
    if (it.deleteId) {
      out.push({ type: ZONE_DELETE_EVENT, target: String(it.deleteId), payload: {} });
      continue;
    }
    const z = cleanZone(it.zone);
    if (!z) continue;
    const payload = { ...z };
    delete payload.by; // the log entry carries author and time
    delete payload.at;
    out.push({ type: ZONE_EVENT, target: z.id, payload: { zone: payload } });
  }
  return out;
}

// ------------------------------------------------------------
// pending admin edits against the shared list
// ------------------------------------------------------------
// pending: Map(id -> { id, zone } | { id, deleted: true }), each with
// baseRev = the zone's rev when the edit started (0 for a new zone).
// Until published, a pending edit is shown over the shared list.

/** Shared list with the pending edits laid over it (saves replace or add, deletes remove). */
export function applyPendingZones(remote, pending) {
  const out = [];
  const seen = new Set();
  for (const z of remote || []) {
    const p = pending && pending.get(z.id);
    seen.add(z.id);
    if (p && p.deleted) continue;
    out.push(p && p.zone ? p.zone : z);
  }
  for (const p of pending ? pending.values() : []) {
    if (!seen.has(p.id) && p.zone) out.push(p.zone);
  }
  return out;
}

/**
 * After a refresh: drop pending edits that another admin overtook (the
 * shared zone's rev moved past baseRev, or the zone was deleted there).
 * Their version is shown. Returns { kept: Map, conflicts: [{ id, name, by }] }.
 */
export function settlePendingZones(remote, pending) {
  const byId = new Map((remote || []).map((z) => [z.id, z]));
  const kept = new Map();
  const conflicts = [];
  for (const [id, p] of pending || []) {
    const r = byId.get(id);
    const base = p.baseRev || 0;
    const overtaken = r ? (r.rev || 0) > base : base > 0;
    if (overtaken) conflicts.push({ id, name: (r && r.name) || (p.zone && p.zone.name) || p.name || id, by: (r && r.by) || "" });
    else kept.set(id, p);
  }
  return { kept, conflicts };
}

// ------------------------------------------------------------
// scoped runs (S4)
// ------------------------------------------------------------
/** Element identity across runs: GlobalId, else the model-local id. */
export function scopeKeyOf(el) {
  return el && el.guid ? String(el.guid) : "#" + (el ? el.localId : "");
}

/** Signature of a run scope: "" = whole model, else "id@rev" sorted. */
export function zoneScopeSig(zones) {
  if (!Array.isArray(zones) || !zones.length) return "";
  return zones.map((z) => z.id + "@" + (z.rev || 0)).sort().join(",");
}

/** What a scoped run records (Last run, Run details): [{ id, rev, name }]. */
export function zoneScopeRecord(zones) {
  return (Array.isArray(zones) ? zones : []).slice(0, ZONE_MAX)
    .map((z) => ({ id: String(z.id).slice(0, 60), rev: z.rev || 0, name: String(z.name || "").slice(0, 120) }));
}

/** True when a recorded zone is gone or edited since (rev moved). */
export function zoneScopeChanged(record, zones) {
  if (!Array.isArray(record) || !record.length) return false;
  const now = new Map((zones || []).map((z) => [z.id, z.rev || 0]));
  return record.some((r) => !now.has(r.id) || now.get(r.id) !== (r.rev || 0));
}

/**
 * Elements touching any zone. items: [{ box }] in the model's data
 * frame; toWorld(box) carries a box to scene space (the model's world
 * matrix, or identity). sceneZones: zoneToScene() results.
 */
export function itemsInZones(items, toWorld, sceneZones) {
  const out = [];
  for (const it of items || []) {
    if (!it || !it.box) continue;
    const b = toWorld ? toWorld(it.box) : it.box;
    if (b && boxTouchesAnyZone(b, sceneZones)) out.push(it);
  }
  return out;
}

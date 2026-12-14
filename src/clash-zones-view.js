// Clash zone outlines and edit handles (zones plan S3, 2026-12-07).
//
// Role: draws every shown clash zone as its 12 box edges in the zone
// colour, and lets the zone being edited be stretched with one dot per
// face (src/section-handles.js, kind "zone"). Plan:
// .claude/cls-zones-plan.md.
//
// Drawing: each zone has two LineSegments on one geometry. "front" is
// depth tested, full colour; "behind" ignores depth at low opacity, so a
// shaft zone inside the building still reads through walls. The
// materials are ShaderMaterials with clipping off: section planes and the
// section box (global clipping) never cut a zone outline. Not pickable:
// picking only intersects the model roots.
//
// Ownership: main.js creates this layer, hands it the scene, camera,
// canvas and project offset, and forwards the zone list. The zone list
// itself belongs to js/webifc/cls-zone-share.js; this module never
// changes it. A finished face drag goes out through onEdited(id,
// geometry) with geometry in project coordinates (cls-zones.js shape).
import {
  BufferGeometry, Color, Float32BufferAttribute, Group, LineSegments,
  Object3D, ShaderMaterial, Vector3,
} from "three";
import { zoneToScene, zoneGeometryFromScene } from "../js/webifc/cls-zones.js";
import { createSectionHandles } from "./section-handles.js";

const BEHIND_OPACITY = 0.3;
const RENDER_ORDER = 990; // after the model, before HTML-like overlays
const MIN_HALF = 0.05;    // a dragged face stops 10 cm from its opposite face

// corner i: bit 0 = +x, bit 1 = +y, bit 2 = +z (zone local axes)
const EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7], // along x
  [0, 2], [1, 3], [4, 6], [5, 7], // along y
  [0, 4], [1, 5], [2, 6], [3, 7], // along z
];

/** The 8 corners of a scene zone { c, u, e }, as plain {x,y,z}. */
export function zoneCorners(sz) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const s = [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1];
    const p = { x: sz.c.x, y: sz.c.y, z: sz.c.z };
    for (let k = 0; k < 3; k++) {
      p.x += s[k] * sz.e[k] * sz.u[k].x;
      p.y += s[k] * sz.e[k] * sz.u[k].y;
      p.z += s[k] * sz.e[k] * sz.u[k].z;
    }
    out.push(p);
  }
  return out;
}

/** 12 edges as a flat position array (24 points, 72 numbers). */
export function zoneEdgePositions(sz) {
  const c = zoneCorners(sz);
  const out = new Float32Array(72);
  EDGES.forEach(([a, b], i) => {
    out.set([c[a].x, c[a].y, c[a].z, c[b].x, c[b].y, c[b].z], i * 6);
  });
  return out;
}

/** Centre point and outward normal of face (axis k, sign +1 / -1). */
export function zoneFace(sz, k, sign) {
  const u = sz.u[k];
  return {
    point: { x: sz.c.x + sign * sz.e[k] * u.x, y: sz.c.y + sign * sz.e[k] * u.y, z: sz.c.z + sign * sz.e[k] * u.z },
    normal: { x: sign * u.x, y: sign * u.y, z: sign * u.z },
  };
}

/**
 * Scene zone with face (k, sign) moved to `point` (projected on the
 * axis); the opposite face stays. Returns a new scene zone; the face
 * never passes its opposite (MIN_HALF).
 */
export function moveZoneFace(sz, k, sign, point) {
  const u = sz.u[k];
  const along = (point.x - sz.c.x) * u.x + (point.y - sz.c.y) * u.y + (point.z - sz.c.z) * u.z;
  const fixed = -sign * sz.e[k];
  let moved = along;
  if (sign > 0) moved = Math.max(moved, fixed + 2 * MIN_HALF);
  else moved = Math.min(moved, fixed - 2 * MIN_HALF);
  const mid = (moved + fixed) / 2;
  const e = sz.e.slice();
  e[k] = Math.abs(moved - fixed) / 2;
  return {
    id: sz.id,
    c: { x: sz.c.x + mid * u.x, y: sz.c.y + mid * u.y, z: sz.c.z + mid * u.z },
    u: sz.u,
    e,
  };
}

const VERTEX = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
const FRAGMENT = /* glsl */ `
uniform vec3 color;
uniform float opacity;
#include <common>
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  gl_FragColor = vec4(color, opacity);
  #include <colorspace_fragment>
}`;

function lineMaterial(hex, behind) {
  return new ShaderMaterial({
    uniforms: { color: { value: new Color(hex) }, opacity: { value: behind ? BEHIND_OPACITY : 1 } },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: behind,
    depthTest: !behind,
    depthWrite: false,
    clipping: false, // never cut by section planes (global clipping)
    toneMapped: false,
  });
}

/**
 * deps:
 *   scene            THREE.Scene (the viewer's)
 *   getCamera(), getCanvas()   for the face dots
 *   getOffset()      project offset in IFC axes, or null
 *   createIcon(name), text(key, fallback)   as for the section handles
 *   requestRender()  one redraw
 *   onEdited(id, geometry)   a face drag ended with a change
 *   onEditEnd()      editing ended from the view (Esc, dot menu Done)
 *   doc              document (tests)
 * Returns { setZones(zones, display), setEditing(id), editing(), refresh(),
 *           entries(), dispose() }.
 */
export function createClashZonesView(deps = {}) {
  const doc = deps.doc || globalThis.document;
  const root = new Group();
  root.name = "clash-zones";
  root.renderOrder = RENDER_ORDER;
  deps.scene?.add(root);
  const render = () => deps.requestRender?.();

  const entries = new Map(); // id -> { zone, sz, geometry, front, behind, group }
  let zones = [];
  let display = { shown: true, hidden: new Set(), focus: new Set() };
  let editingId = null;
  let faces = []; // [{ helper, normal, k, sign }] of the zone being edited
  let dragging = false;

  const handles = createSectionHandles({
    doc,
    getCamera: deps.getCamera,
    getCanvas: deps.getCanvas,
    createIcon: deps.createIcon,
    text: deps.text,
    onRemove: () => endEditing(true),
    onFlip: () => { },
    onDragStart: () => { dragging = true; },
    onDragMove: (plane, kind, point) => {
      const en = entries.get(editingId);
      if (!en || !plane.zoneFace) return;
      en.sz = moveZoneFace(en.sz, plane.zoneFace.k, plane.zoneFace.sign, point);
      updateGeometry(en);
      placeFaces(en);
      render();
    },
    onDragEnd: (plane, kind, moved) => {
      dragging = false;
      const en = entries.get(editingId);
      if (!moved || !en) return;
      const geometry = zoneGeometryFromScene({ center: en.sz.c, axes: en.sz.u, half: en.sz.e }, deps.getOffset?.() || null);
      if (geometry) deps.onEdited?.(en.zone.id, geometry);
    },
  });

  function updateGeometry(en) {
    en.geometry.setAttribute("position", new Float32BufferAttribute(zoneEdgePositions(en.sz), 3));
    en.geometry.computeBoundingSphere();
  }

  function makeEntry(zone, sz) {
    const geometry = new BufferGeometry();
    const front = new LineSegments(geometry, lineMaterial(zone.color, false));
    const behind = new LineSegments(geometry, lineMaterial(zone.color, true));
    front.renderOrder = RENDER_ORDER + 1;
    behind.renderOrder = RENDER_ORDER;
    front.frustumCulled = behind.frustumCulled = false;
    const group = new Group();
    group.name = "clash-zone:" + zone.id;
    group.add(behind, front);
    root.add(group);
    const en = { zone, sz, geometry, front, behind, group };
    updateGeometry(en);
    return en;
  }

  function disposeEntry(en) {
    en.group.removeFromParent();
    en.geometry.dispose();
    en.front.material.dispose();
    en.behind.material.dispose();
  }

  // ---- face dots of the zone being edited ----
  function placeFaces(en) {
    for (const f of faces) {
      const face = zoneFace(en.sz, f.zoneFace.k, f.zoneFace.sign);
      f.helper.position.set(face.point.x, face.point.y, face.point.z);
      f.normal.set(face.normal.x, face.normal.y, face.normal.z);
      f.helper.updateMatrixWorld(true);
    }
  }
  function buildFaces(en) {
    clearFaces();
    for (let k = 0; k < 3; k++) {
      for (const sign of [1, -1]) {
        const helper = new Object3D();
        helper.name = "clash-zone-face";
        root.add(helper);
        faces.push({ helper, normal: new Vector3(), zoneFace: { k, sign } });
      }
    }
    placeFaces(en);
    handles.sync(faces.map((plane) => ({ plane, kind: "zone" })));
    // the dot takes the zone colour (dot and normal line use --color-accent)
    for (const d of handles.list()) d.element.style?.setProperty?.("--color-accent", en.zone.color);
  }
  function clearFaces() {
    handles.sync([]);
    for (const f of faces) f.helper.removeFromParent();
    faces = [];
  }

  function onKey(e) {
    if (e.key === "Escape" && editingId) endEditing(true);
  }
  function endEditing(fromView) {
    if (!editingId) return;
    editingId = null;
    dragging = false;
    clearFaces();
    doc?.removeEventListener?.("keydown", onKey);
    applyDisplay();
    render();
    if (fromView) deps.onEditEnd?.();
  }

  function applyDisplay() {
    for (const [id, en] of entries) {
      // the zone being edited and the zones of the focused clash always
      // show, whatever the display choice
      en.group.visible = id === editingId || display.focus.has(id) || (display.shown && !display.hidden.has(id));
    }
  }

  /** Draws `zones` (stored shape). display: { shown, hidden: [id], focus: [id] }
   *  (focus: zones of the focused clash, drawn even when hidden). */
  function setZones(list, disp) {
    zones = Array.isArray(list) ? list : [];
    if (disp) display = { shown: disp.shown !== false, hidden: new Set(disp.hidden || []), focus: new Set(disp.focus || []) };
    const offset = deps.getOffset?.() || null;
    const keep = new Set();
    for (const zone of zones) {
      keep.add(zone.id);
      const sz = zoneToScene(zone, offset);
      const en = entries.get(zone.id);
      if (!en) { entries.set(zone.id, makeEntry(zone, sz)); continue; }
      // a drag in progress owns the geometry until it ends
      if (dragging && zone.id === editingId) { en.zone = zone; continue; }
      en.front.material.uniforms.color.value.set(zone.color);
      en.behind.material.uniforms.color.value.set(zone.color);
      en.zone = zone;
      en.sz = sz;
      updateGeometry(en);
      if (zone.id === editingId) buildFaces(en);
    }
    for (const [id, en] of [...entries]) {
      if (keep.has(id)) continue;
      if (id === editingId) endEditing(true);
      disposeEntry(en);
      entries.delete(id);
    }
    applyDisplay();
    render();
  }

  /** Shows the face dots of one zone (null ends editing). */
  function setEditing(id) {
    if (id === editingId) return;
    if (editingId) endEditing(false);
    const en = id ? entries.get(id) : null;
    if (!en) return;
    editingId = id;
    buildFaces(en);
    doc?.addEventListener?.("keydown", onKey);
    applyDisplay();
    render();
  }

  return {
    setZones,
    setEditing,
    editing: () => editingId,
    /** Rebuilds every outline (project offset changed). */
    refresh: () => setZones(zones),
    /** For checks: [{ id, visible, positions, dots }]. */
    entries: () => [...entries].map(([id, en]) => ({
      id, visible: en.group.visible,
      positions: Array.from(en.geometry.getAttribute("position").array),
      dots: id === editingId ? handles.list().length : 0,
    })),
    dispose() {
      endEditing(false);
      for (const en of entries.values()) disposeEntry(en);
      entries.clear();
      root.removeFromParent();
      handles.dispose();
    },
  };
}

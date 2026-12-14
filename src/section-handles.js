// Section plane handles (P11, 2026-12-01).
//
// Role: one round HTML dot per section plane, drawn in the renderer's CSS2D
// layer. The Clipper runs in global mode, so every plane cuts every WebGL
// object: the library arrows vanished where planes crossed. An HTML dot is
// never clipped, so it replaces the arrow as the plane's only handle (D21).
// Dragging a dot moves its cut along the plane normal (D15). A 1 px line
// from the dot shows the normal, towards the kept side (not on clash zone
// faces: a zone has no kept side).
//
// Ownership: main.js owns the planes (state.userSectionPlanes,
// state.horizontalPlane, the section box). This module owns only the dots:
// their DOM, their scene objects and their pointer input. It never imports
// main.js; plane changes come in through sync(), user actions go out through
// the callbacks given to createSectionHandles(). It never moves a plane
// itself: onDragMove hands main.js the new handle point.
//
// A dot is a CSS2DObject child of the plane's helper (the point the plane is
// rebuilt from), so it follows drags, the tablet slider and box recentring
// with no extra code, and hides with the helper.
import { Raycaster, Vector2, Vector3 } from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";

// Above this |cos| between the pointer ray and the plane normal, the ray
// runs (almost) along the normal line and cannot pick a point on it.
export const ALONG_NORMAL_LIMIT = 0.98;
// Pointer travel (px) before a press counts as a drag.
const DRAG_THRESHOLD_PX = 3;
// Touch / pen hold (ms) that opens the dot menu.
const LONG_PRESS_MS = 550;

/**
 * Parameter s of the point on the line origin + s * normal that is closest
 * to the ray. normal must be unit length. Returns null when the ray runs
 * along the normal (|cos| > ALONG_NORMAL_LIMIT): no stable closest point.
 */
export function axisParam(ray, origin, normal) {
  const d = ray.direction;
  const b = normal.dot(d);
  if (Math.abs(b) > ALONG_NORMAL_LIMIT) return null;
  // w0 = origin - ray.origin; closest-points formula with |n| = |d| = 1
  const wx = origin.x - ray.origin.x, wy = origin.y - ray.origin.y, wz = origin.z - ray.origin.z;
  const nw = normal.x * wx + normal.y * wy + normal.z * wz;
  const dw = d.x * wx + d.y * wy + d.z * wz;
  return (b * dw - nw) / (1 - b * b);
}

/**
 * World length of one screen pixel at `point`, for a perspective or an
 * orthographic camera. heightPx: drawing height of the canvas in CSS px.
 */
export function worldPerPixel(camera, point, heightPx) {
  if (!(heightPx > 0)) return 0;
  if (camera.isOrthographicCamera) {
    return (camera.top - camera.bottom) / (camera.zoom || 1) / heightPx;
  }
  const view = new Vector3();
  camera.getWorldDirection(view);
  const camPos = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const depth = Math.max(1e-6, view.dot(point.clone().sub(camPos)));
  const fov = ((camera.fov || 50) * Math.PI) / 180;
  return (2 * depth * Math.tan(fov / 2)) / heightPx;
}

// Nominal on-screen length (px) of the normal pointer at full length.
const POINTER_PX = 40;
// Below this foreshortening the normal points (almost) at the viewer: the
// pointer gives way to an into / out of screen symbol.
const ALONG_VIEW_FACTOR = 0.3;

/**
 * Where the plane normal points on screen, seen from `camera`.
 * Returns { angle, factor, towardCamera }:
 *   angle         screen angle in radians (x right, y down), for CSS rotate()
 *   factor        0..1, on-screen length relative to a normal seen side-on
 *   towardCamera  the normal (the kept side) points towards the viewer
 * widthPx, heightPx: drawing size of the canvas in CSS px.
 */
export function screenDirection(camera, point, normal, widthPx, heightPx) {
  const view = new Vector3();
  camera.getWorldDirection(view);
  const towardCamera = normal.dot(view) < 0;
  const wpp = worldPerPixel(camera, point, heightPx);
  if (!(wpp > 0) || !(widthPx > 0)) return { angle: 0, factor: 0, towardCamera };
  const a = point.clone().project(camera);
  const b = point.clone().addScaledVector(normal, wpp * POINTER_PX).project(camera);
  const dx = ((b.x - a.x) * widthPx) / 2;
  const dy = (-(b.y - a.y) * heightPx) / 2;
  const factor = Math.min(1, Math.hypot(dx, dy) / POINTER_PX);
  return { angle: Math.atan2(dy, dx), factor, towardCamera };
}

/**
 * Creates the handle layer.
 * deps:
 *   doc            document (injectable for tests)
 *   getCamera()    current THREE camera
 *   getCanvas()    the WebGL canvas (pointer rays are built against it)
 *   createIcon(name)  a Lucide SVG element by icon name (e.g. "CircleDot"),
 *                  or null; without it the dot shows no along-view symbol
 *   text(key, fallback)  translated label (read when the menu opens)
 *   onFlip(plane, kind), onRemove(plane, kind)  dot menu actions
 *   longPressMs    touch hold before the menu opens (default 550; tests)
 *   onDragStart(plane, kind), onDragMove(plane, kind, point),
 *   onDragEnd(plane, kind, moved)   main.js moves the plane and refreshes
 * Returns { sync(targets), list(), dispose() }.
 *   targets: [{ plane, kind }] with plane a components SimplePlane and kind
 *   "free" | "horizontal" | "box" | "zone". Dots of planes not listed are
 *   removed. A "zone" plane is any { helper: Object3D, normal: Vector3 }.
 */
export function createSectionHandles(deps = {}) {
  const doc = deps.doc || globalThis.document;
  const dots = new Map(); // SimplePlane -> { object, element, kind, pointer, pointerKey, off() }
  const raycaster = new Raycaster();
  const ndc = new Vector2();
  let drag = null; // { plane, kind, pointerId, start, normal, s0, y0, moved, delta }

  function pointerRay(e) {
    const canvas = deps.getCanvas?.();
    const camera = deps.getCamera?.();
    if (!canvas || !camera) return null;
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.ray;
  }

  // Signed move along the normal for the current pointer. Uses the ray when
  // it crosses the normal line at an angle; looking along the normal it falls
  // back to vertical pointer travel (up = towards the camera).
  function dragDelta(e) {
    if (drag.s0 !== null) {
      const ray = pointerRay(e);
      const s = ray ? axisParam(ray, drag.start, drag.normal) : null;
      return s === null ? drag.delta : s - drag.s0;
    }
    const camera = deps.getCamera?.();
    const canvas = deps.getCanvas?.();
    if (!camera || !canvas) return drag.delta;
    const wpp = worldPerPixel(camera, drag.start, canvas.getBoundingClientRect().height);
    const camPos = new Vector3().setFromMatrixPosition(camera.matrixWorld);
    const towardsCamera = Math.sign(drag.normal.dot(camPos.sub(drag.start))) || 1;
    return (drag.y0 - e.clientY) * wpp * towardsCamera;
  }

  function onPointerDown(plane, e) {
    if (e.button !== 0 || drag) return;
    const dot = dots.get(plane);
    if (!dot) return;
    // the dot is not part of the canvas: keep the press away from the
    // document handlers and from text selection
    e.preventDefault();
    e.stopPropagation();
    // throws for a pointer the browser no longer tracks; the drag still works
    // while the pointer stays on the dot
    try { dot.element.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
    const normal = plane.normal.clone().normalize();
    const start = plane.helper.position.clone();
    const ray = pointerRay(e);
    drag = {
      plane, kind: dot.kind, pointerId: e.pointerId, start, normal,
      s0: ray ? axisParam(ray, start, normal) : null,
      x0: e.clientX, y0: e.clientY, moved: false, delta: 0, pressTimer: null,
    };
    // touch and pen have no right button: holding still opens the dot menu
    if (e.pointerType === "touch" || e.pointerType === "pen") {
      drag.pressTimer = setTimeout(onLongPress, deps.longPressMs ?? LONG_PRESS_MS);
    }
    dot.element.classList.add("dragging");
    deps.onDragStart?.(plane, dot.kind);
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < DRAG_THRESHOLD_PX) return;
    if (!drag.moved) clearTimeout(drag.pressTimer); // a drag, not a long press
    drag.moved = true;
    drag.delta = dragDelta(e);
    const point = drag.start.clone().addScaledVector(drag.normal, drag.delta);
    deps.onDragMove?.(drag.plane, drag.kind, point);
  }

  // Ends the current press: releases the pointer and reports to main.js.
  function endDrag() {
    if (!drag) return null;
    const ended = drag;
    clearTimeout(ended.pressTimer);
    const dot = dots.get(ended.plane);
    try { dot?.element.releasePointerCapture?.(ended.pointerId); } catch { /* already released */ }
    dot?.element.classList.remove("dragging");
    drag = null;
    deps.onDragEnd?.(ended.plane, ended.kind, ended.moved);
    return ended;
  }

  function onPointerEnd(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag();
  }

  function onLongPress() {
    if (!drag || drag.moved) return;
    const { plane, kind, x0, y0 } = endDrag();
    openMenu(plane, kind, x0, y0);
  }

  // Normal vector: a 1 px line turned towards the kept side (+normal) and
  // shortened by foreshortening; seen along the normal, a Lucide circle-dot
  // (kept side towards the viewer) or circle-x (away) on the dot instead.
  function addPointer(element) {
    const pointer = doc.createElement("span");
    pointer.className = "section-handle-pointer";
    const line = doc.createElement("span");
    line.className = "section-handle-line";
    pointer.appendChild(line);
    const glyph = doc.createElement("span");
    glyph.className = "section-handle-glyph";
    const toward = deps.createIcon?.("CircleDot");
    const away = deps.createIcon?.("CircleX");
    if (toward) { toward.classList?.add("is-toward"); glyph.appendChild(toward); }
    if (away) { away.classList?.add("is-away"); glyph.appendChild(away); }
    element.appendChild(pointer);
    element.appendChild(glyph);
    return pointer;
  }

  // Runs once per frame for a visible dot (CSS2DObject.onBeforeRender).
  // Writes the DOM only when the rounded result changes.
  function updatePointer(dot, plane, css2d, camera) {
    if (!dot.pointer || !plane.normal) return;
    const size = css2d?.getSize?.() || { width: 0, height: 0 };
    const pos = new Vector3().setFromMatrixPosition(plane.helper.matrixWorld);
    const dir = screenDirection(camera, pos, plane.normal, size.width, size.height);
    const view = dir.factor < ALONG_VIEW_FACTOR ? (dir.towardCamera ? "toward" : "away") : "side";
    const deg = Math.round((dir.angle * 180) / Math.PI);
    const scale = Math.round(dir.factor * 20) / 20;
    const key = `${view}|${deg}|${scale}`;
    if (key === dot.pointerKey) return;
    dot.pointerKey = key;
    dot.element.dataset.view = view;
    dot.pointer.style.transform = `rotate(${deg}deg) scaleX(${scale})`;
  }

  // ---- dot menu (right-click): Flip direction, Remove plane; box faces
  // only offer Remove section box (a box keeps its six faces) ----
  let menu = null; // { element, plane }
  const label = (key, fallback) => deps.text?.(key, fallback) ?? fallback;
  // [action, [key, English]]: the inner pair is what tools/i18n-scan.js reads.
  // Clash zone faces (src/clash-zones-view.js) only offer Done: onRemove
  // ends the zone edit, it never deletes the zone.
  const menuItems = (kind) => {
    if (kind === "box") return [["remove", ["vctxRemoveSectionBox", "Remove section box"]]];
    if (kind === "zone") return [["remove", ["clsZoneDone", "Done"]]];
    return [["flip", ["vctxFlipSectionPlane", "Flip direction"]],
      ["remove", ["vctxRemoveSectionPlane", "Remove section plane"]]];
  };

  function closeMenu() {
    if (!menu) return;
    menu.element.remove();
    menu = null;
    doc.removeEventListener?.("pointerdown", onDocPointerDown, true);
    doc.removeEventListener?.("keydown", onDocKey, true);
    doc.defaultView?.removeEventListener?.("blur", closeMenu);
    doc.defaultView?.removeEventListener?.("resize", closeMenu);
    doc.defaultView?.removeEventListener?.("wheel", closeMenu, true);
  }
  function onDocPointerDown(e) {
    if (menu && !menu.element.contains?.(e.target)) closeMenu();
  }
  function onDocKey(e) {
    if (e.key === "Escape") closeMenu();
  }

  function openMenu(plane, kind, clientX, clientY) {
    closeMenu();
    const element = doc.createElement("div");
    element.className = "viewer-context-menu section-handle-menu";
    element.dataset.viewerTheme = ""; // same dark-theme hook as the viewer menu
    element.setAttribute("role", "menu");
    for (const [action, [key, fallback]] of menuItems(kind)) {
      const item = doc.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.dataset.action = action;
      item.textContent = label(key, fallback);
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        closeMenu();
        if (!dots.has(plane)) return; // removed meanwhile
        if (action === "flip") deps.onFlip?.(plane, kind);
        else deps.onRemove?.(plane, kind);
      });
      element.appendChild(item);
    }
    element.style.left = `${clientX}px`;
    element.style.top = `${clientY}px`;
    (doc.body || doc.layer)?.appendChild(element);
    menu = { element, plane };
    // keep the menu inside the window
    const win = doc.defaultView;
    const rect = element.getBoundingClientRect?.();
    if (win && rect) {
      const margin = 8;
      element.style.left = `${Math.max(margin, Math.min(clientX, win.innerWidth - rect.width - margin))}px`;
      element.style.top = `${Math.max(margin, Math.min(clientY, win.innerHeight - rect.height - margin))}px`;
    }
    doc.addEventListener?.("pointerdown", onDocPointerDown, true);
    doc.addEventListener?.("keydown", onDocKey, true);
    win?.addEventListener?.("blur", closeMenu);
    win?.addEventListener?.("resize", closeMenu);
    win?.addEventListener?.("wheel", closeMenu, true);
  }

  function makeDot(plane, kind) {
    const element = doc.createElement("div");
    element.className = "section-handle";
    element.dataset.kind = kind;
    element.dataset.view = "side";
    // clash zone faces: the dot only, no normal line (a zone face has no kept side)
    const pointer = kind === "zone" ? null : addPointer(element);
    const object = new CSS2DObject(element);
    object.name = "section-handle";
    plane.helper.add(object);
    const dot = { object, element, kind, pointer, pointerKey: "" };
    object.onBeforeRender = (css2d, scene, camera) => updatePointer(dot, plane, css2d, camera);
    const down = (e) => onPointerDown(plane, e);
    // right-click: the dot menu, never the browser or viewer menu
    const onMenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!drag) openMenu(plane, kind, e.clientX, e.clientY);
    };
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("pointerup", onPointerEnd);
    element.addEventListener("pointercancel", onPointerEnd);
    element.addEventListener("contextmenu", onMenu);
    dot.off = () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerup", onPointerEnd);
      element.removeEventListener("pointercancel", onPointerEnd);
      element.removeEventListener("contextmenu", onMenu);
    };
    return dot;
  }

  function removeDot(plane) {
    const dot = dots.get(plane);
    if (!dot) return;
    if (drag?.plane === plane) { clearTimeout(drag.pressTimer); drag = null; } // removed mid-drag
    if (menu?.plane === plane) closeMenu();
    dot.off();
    // removeFromParent fires CSS2DObject's "removed" listener, which takes
    // the element out of the CSS2D layer; remove() covers a detached element
    dot.object.removeFromParent();
    dot.element.remove?.();
    dots.delete(plane);
  }

  /** Makes the dots match the given planes: adds new ones, drops stale ones. */
  function sync(targets = []) {
    const wanted = new Map();
    for (const t of targets) {
      if (t?.plane?.helper) wanted.set(t.plane, t.kind || "free");
    }
    for (const plane of [...dots.keys()]) {
      const kind = wanted.get(plane);
      // a plane can only change role through delete + create; a different
      // kind means a reused object, so the dot is rebuilt
      if (kind === undefined || kind !== dots.get(plane).kind) removeDot(plane);
    }
    for (const [plane, kind] of wanted) {
      if (!dots.has(plane)) dots.set(plane, makeDot(plane, kind));
    }
  }

  return {
    sync,
    /** Current dots, for checks: [{ plane, kind, element }]. */
    list: () => [...dots].map(([plane, d]) => ({ plane, kind: d.kind, element: d.element })),
    /** True while a dot is being dragged. */
    isDragging: () => !!drag,
    /** The open dot menu element, or null (for checks). */
    menuElement: () => menu?.element || null,
    closeMenu,
    dispose() {
      closeMenu();
      for (const plane of [...dots.keys()]) removeDot(plane);
    },
  };
}

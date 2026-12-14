// ============================================================
// coo-bcf.js — Coordination: BCF data core (Issue Management B1)
// ------------------------------------------------------------
// Wraps ThatOpen's OBC.BCFTopics + OBC.Viewpoints and adds what
// the UI layers (right dock, Issue Management section) need:
//
//   - PERSISTENCE: the whole topic set is auto-exported as a
//     standard .bcf blob into IndexedDB, keyed by project, on a
//     debounce after every topic/comment change, and re-imported
//     when the project opens. Round-tripping through the official
//     format means zero custom serialization to maintain.
//   - SNAPSHOTS: canvas capture per topic (dataURL), stored in a
//     side table (BCF snapshot embedding varies per OBC build;
//     the side table guarantees the UI always has an image).
//   - QUERIES: search / status filter / sorting / dashboard
//     counters + cumulative created-vs-closed timeline.
//   - EVENTS: "coo-bcf-changed" fires after any mutation so both
//     UI layers re-render from one source of truth.
//
// Engine access only via window.__cooBcfCtx from main.js.
// UI lives in coo-bcf-panel.js (dock) and coo-bcf-board.js
// (sidebar section) — this file has no DOM except the canvas grab.
// ============================================================

import { attachBcfCde } from "./coo-bcf-cde.js";
import { imageStamp, markupApplies } from "./coo-markup.js";
import { clashLinkOf, runTopicBatch } from "./coo-bcf-batch.js";
import {
  BCF_STATUSES, BCF_TYPES, BCF_DISCIPLINES, BCF_PRIORITIES, BCF_STAGES, createTopicQueries,
} from "./coo-bcf-shared.js";

// value lists live in coo-bcf-shared.js (shared with the hub); re-exported
// here for the dock and older importers
export { BCF_STATUSES, BCF_TYPES, BCF_DISCIPLINES, BCF_PRIORITIES, BCF_STAGES };

export const COO_BUILD = 14; // v14: issues from code (P10 A10): createTopic takes selection GUIDs and grouped finding keys (clashKeys), createTopics runs a batch (rights once, prepare per item, Stop, one change event; coo-bcf-batch.js); v13: the clash link keeps a finding kind (P10 A9: Structure check findings), a structure-born topic repaints its finding through __alnRestoreIssue; v12: markup kept in this browser for "Edit markup" (markupOf, D17); v11: setSnapshotImage (a marked-up screenshot replaces the viewpoint snapshot); v10: viewpoints restore without transition, linked clash painted through __clsRestoreIssue; v9: issue cameras keep ortho zoom and a valid up vector; v8: touchMeta (a reassigned federation shows at once); v7: v7: federation / models per topic (federationOf, modelsOf, setTopicMeta) for the scope filter; v6: running issue number (setNumbers / numberOf), search by number; v5: value lists + search/dashboard from coo-bcf-shared.js (same answers as the hub); v4: project mode (M4)

const AUTHOR_KEY = "coo_bcf_author";
const DB_NAME = "liteaeco-bcf";
const DB_VERSION = 1;
const STORE = "projects"; // key: projectKey -> { bcf: ArrayBuffer, snapshots: {topicGuid: dataURL}, savedAt }

// issue marker fill by status (In Progress and In Review share amber)
export const BCF_MARKER_COLORS = {
  "Active": "#f87171",
  "In Progress": "#fbbf24",
  "In Review": "#fbbf24",
  "Done": "#2dd4bf",
  "Closed": "#94a3b8",
};

// ------------------------------------------------------------
// IndexedDB (same minimal pattern as the frag cache in main.js)
// ------------------------------------------------------------
function openDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE))
        req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}
async function dbGet(key) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    tx.onsuccess = () => resolve(tx.result || null);
    tx.onerror = () => resolve(null);
  });
}
async function dbDel(key) {
  const db = await openDb();
  if (!db) return;
  return new Promise((res) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => res();
    tx.onerror = () => res();
  });
}
async function dbPut(key, value) {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key);
    tx.onsuccess = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

// ------------------------------------------------------------
// viewpoint camera
// ------------------------------------------------------------
// Up of a camera that never rolls (the viewer's never does), scene axes (Y up).
// Looking straight down, the turn of the plan survives in the tiny horizontal
// part of the direction; with none at all, north is up (south from below).
export function cameraUpOf({ x, y, z }) {
  const len = Math.hypot(x, y, z) || 1;
  const dx = x / len, dy = y / len, dz = z / len;
  const flat = Math.hypot(dx, dz);
  if (flat < 1e-12) return { x: 0, y: 0, z: dy < 0 ? -1 : 1 };
  return { x: (-dx * dy) / flat, y: flat, z: (-dz * dy) / flat };
}

// The library writes the direction turned 90 degrees about X as the up vector:
// parallel to the view looking east or west, upside down looking south.
// BCF is Z up: scene (x, y, z) is written as (x, -z, y).
export function fixUpVectorXml(xml, direction) {
  const u = cameraUpOf(direction);
  return xml.replace(
    /<CameraUpVector>[\s\S]*?<\/CameraUpVector>/,
    `<CameraUpVector>
      <X>${u.x}</X>
      <Y>${-u.z}</Y>
      <Z>${u.y}</Z>
    </CameraUpVector>`,
  );
}

// ============================================================
// core
// ============================================================
let core = null;

export function getBcfCore() {
  return core;
}

export function initBcfCore() {
  if (core) return core;
  const ctx = window.__cooBcfCtx;
  if (!ctx?.components || !ctx?.OBC?.BCFTopics) return null;
  const { components, world, OBC } = ctx;

  const bcf = components.get(OBC.BCFTopics);
  const viewpoints = components.get(OBC.Viewpoints);
  // per the Viewpoints tutorial: the component carries the world; without it
  // imported viewpoints cannot restore the camera (go() is a silent no-op)
  viewpoints.world = world;
  bcf.setup({
    author: localStorage.getItem(AUTHOR_KEY) || "user@project",
    types: new Set(BCF_TYPES),
    statuses: new Set(BCF_STATUSES),
    version: "2.1", // widest compatibility; import handles 2.1 + 3.0
  });

  const snapshots = new Map(); // topicGuid -> dataURL
  const markers = new Map();   // topicGuid -> { x, y, z } scene coords
  // view context per topic (app-side, mirrors what cannot travel in BCF):
  //   models: [{ fileName, tag, size, lastModified }]  visible at creation
  //   clash:  { pairKey, clashKey, engine } when raised on a focused clash;
  //           + kind (P10 A9) when raised on a Structure check finding
  //           ("missing", "opening-moved", ...; "aln:" clash keys);
  //           + clashKeys (P10 A10) when one issue groups several findings
  //           (clashKey stays the first of them; coo-bcf-batch.js)
  //   planes: [{ normal, point }] user section planes (also written to the
  //           viewpoint's native clippingPlanes when the library supports it)
  const contexts = new Map();  // topicGuid -> { models, clash, planes }
  // markup kept for re-editing (D17), this browser only, never in a .bcf:
  // { original: dataURL, shapes: [...], stamp: imageStamp(applied PNG) }
  const markups = new Map();   // topicGuid -> markup record
  let loadedProjectKey = null;
  let saveTimer = null;
  let suspended = false; // true while (re)loading, to avoid save loops

  // ---- project mode hooks (M4, coo-bcf-cde.js) ----
  // touch(): which topic changed and which fields. The project layer saves
  // one file per topic and merges by field, so it needs both. Scratch mode
  // has no listeners: IndexedDB persistence below is unchanged.
  const touchFns = new Set();
  function touch(guid, fields) {
    if (!guid) return;
    for (const fn of touchFns) { try { fn(guid, fields || []); } catch (e) { console.warn("[coo-bcf] touch listener failed", e); } }
  }
  // write gate: project mode without upload right on the issues folder
  let gate = null;          // () => true | string (refusal text)
  function refused() {
    if (!gate) return false;
    const r = gate();
    if (r === true) return false;
    window.dispatchEvent(new CustomEvent("coo-bcf-notice", { detail: { message: String(r || "") } }));
    return true;
  }

  const emit = () =>
    window.dispatchEvent(new CustomEvent("coo-bcf-changed"));

  // ---------- persistence ----------
  function projectKey() {
    return (
      window.__cooProject?.sessionKey?.() ||
      "file:" + (window.__pendingIfcFile?.name || "default")
    );
  }

  function scheduleSave() {
    if (suspended) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 1200);
  }

  // topics created by older builds (or imported) may carry labels: undefined,
  // which the library's serializer cannot iterate; normalize before export
  function healTopics() {
    try {
      for (const t of bcf.list.values()) if (!(t.labels instanceof Set)) t.labels = new Set(t.labels || []);
    } catch (e) { /* read-only list variant */ }
  }
  // every .bcf we write goes through this first. Project folders only take
  // viewpoint files that are new or edited here, so stored ones stay as they are.
  const healedViewpoints = new WeakSet();
  function healViewpoints() {
    try {
      for (const vp of viewpoints.list.values()) {
        if (healedViewpoints.has(vp) || typeof vp.serialize !== "function") continue;
        const serialize = vp.serialize.bind(vp);
        vp.serialize = async (...args) => {
          const xml = await serialize(...args);
          return vp.camera?.camera_direction ? fixUpVectorXml(xml, vp.direction) : xml;
        };
        healedViewpoints.add(vp);
      }
    } catch (err) {
      console.warn("[coo-bcf] viewpoint up vector fix failed", err);
    }
  }
  // updateCamera() stores the frustum height without the zoom, and a fixed up
  async function captureCamera(vp) {
    const height = ctx.orthoViewHeight?.(); // before the await: the view may move
    const done = await vp.updateCamera?.();
    const cam = vp.camera;
    if (cam && height > 0 && "view_to_world_scale" in cam) cam.view_to_world_scale = height;
    if (cam?.camera_direction) cam.camera_up_vector = cameraUpOf(cam.camera_direction);
    return done;
  }

  async function saveNow() {
    healTopics();
    healViewpoints();
    try {
      const data = await bcf.export();
      const buf = data instanceof Blob ? await data.arrayBuffer() : data.buffer || data;
      await dbPut(projectKey(), {
        bcf: buf,
        snapshots: Object.fromEntries(snapshots),
        markers: Object.fromEntries(markers),
        contexts: Object.fromEntries(contexts),
        markups: Object.fromEntries(markups),
        savedAt: Date.now(),
      });
    } catch (err) {
      console.warn("[coo-bcf] persist failed", err);
    }
  }

  async function loadForProject() {
    const key = projectKey();
    if (key === loadedProjectKey) return;
    loadedProjectKey = key;
    const rec = await dbGet(key);
    if (!rec?.bcf) { emit(); return; }
    suspended = true;
    try {
      await bcf.load(new Uint8Array(rec.bcf));
      snapshots.clear();
      for (const [g, url] of Object.entries(rec.snapshots || {}))
        snapshots.set(g, url);
      markers.clear();
      for (const [g, p] of Object.entries(rec.markers || {}))
        if (p && isFinite(p.x)) markers.set(g, { x: p.x, y: p.y, z: p.z });
      contexts.clear();
      for (const [g, c] of Object.entries(rec.contexts || {}))
        if (c && typeof c === "object") contexts.set(g, c);
      markups.clear();
      for (const [g, m] of Object.entries(rec.markups || {}))
        if (m && typeof m.original === "string" && m.stamp) markups.set(g, m);
      hydrateSnapshotsFromViewpoints(); // natives win over the stored cache
    } catch (err) {
      console.warn("[coo-bcf] restore failed", err);
    } finally {
      suspended = false;
      emit();
    }
  }

  // every mutation persists + notifies the UIs (a batch of issues from
  // code notifies once at its end: createTopics sets batching)
  let batching = false;
  for (const ev of ["onItemSet", "onItemUpdated", "onItemDeleted"]) {
    bcf.list[ev]?.add?.(() => { scheduleSave(); if (!batching) emit(); });
  }

  // (re)load when a project opens / changes
  // Project rename: the in-memory state is already the current project;
  // only the persistence key changed. Adopt the new key synchronously
  // (so the follow-up "coo-project-changed" load is a no-op), then move
  // the stored record old -> new in the background.
  window.addEventListener("coo-project-renamed", (e) => {
    const { oldKey, newKey } = e.detail || {};
    if (!oldKey || !newKey) return;
    if (loadedProjectKey === oldKey) loadedProjectKey = newKey;
    (async () => {
      try {
        const rec = await dbGet(oldKey);
        if (rec && !(await dbGet(newKey))) {
          await dbPut(newKey, rec);
          await dbDel(oldKey);
        }
      } catch (err) {
        console.warn("[coo-bcf] rename re-key failed", err);
      }
    })();
  });
  // the project layer waits for this: its folder topics must land AFTER
  // the IndexedDB cache, never be overwritten by it
  let loadingP = loadForProject();
  window.addEventListener("coo-project-changed", () => { loadingP = loadForProject(); });

  // ---------- snapshots ----------
  // Native pipeline (Viewpoints tutorial): updateCamera()/takeSnapshot()
  // store PNG bytes in viewpoints.snapshots keyed by vp.snapshot, and the
  // BCF export embeds them per viewpoint. The side map below is only a
  // DISPLAY cache (dataURLs for <img>), hydrated from the native store —
  // that is what makes screenshots survive the export/import round trip.
  function nativeSnapshotDataUrl(vp) {
    try {
      const raw = viewpoints.snapshots?.get?.(vp?.snapshot);
      if (!raw) return null;
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      let bin = "";
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK)
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      return "data:image/png;base64," + btoa(bin);
    } catch (err) {
      console.warn("[coo-bcf] native snapshot read failed", err);
      return null;
    }
  }

  function firstViewpointOf(topic) {
    const vpGuid = topic ? [...topic.viewpoints][0] : null;
    return vpGuid ? viewpoints.list.get(vpGuid) : null;
  }

  function hydrateSnapshotsFromViewpoints() {
    for (const topic of bcf.list.values()) {
      const vp = firstViewpointOf(topic);
      const url = vp ? nativeSnapshotDataUrl(vp) : null;
      if (url) snapshots.set(topic.guid, url);
    }
  }

  // WebGL canvases read black outside a render (no preserveDrawingBuffer):
  // force a draw right before any native capture
  function forceRenderNow() {
    try { world?.renderer?.three?.render?.(world.scene.three, world.camera.three); }
    catch (e) { /* composer pipelines render on their own */ }
  }

  function captureSnapshot() {
    try {
      const renderer = world?.renderer?.three;
      const canvas =
        renderer?.domElement ||
        document.querySelector("#viewer-3d canvas, canvas");
      if (!canvas) return null;
      // WebGL canvases read BLACK unless the pixels are grabbed in the same
      // frame as a render (no preserveDrawingBuffer). Force a synchronous
      // draw right before copying.
      try {
        renderer?.render?.(world.scene.three, world.camera.three);
      } catch (e) { /* fall through: some pipelines render via composer */ }
      // modest size: dock thumbnail + BCF viewing, not print quality
      const scale = Math.min(1, 800 / canvas.width);
      const c2 = document.createElement("canvas");
      c2.width = Math.round(canvas.width * scale);
      c2.height = Math.round(canvas.height * scale);
      c2.getContext("2d").drawImage(canvas, 0, 0, c2.width, c2.height);
      return c2.toDataURL("image/jpeg", 0.75);
    } catch (err) {
      console.warn("[coo-bcf] snapshot failed", err);
      return null;
    }
  }

  // ---------- topic operations ----------
  // createTopic(fields, opts): the one way to make an issue, for the form
  // and for code (P10 A10). fields: title, description, type, priority,
  // stage, labels, assignedTo, dueDate, marker {x,y,z} (scene),
  // clash (link: pairKey, clashKey | clashKeys, engine, kind),
  // selection [GlobalId] (replaces the viewer selection in the viewpoint).
  // The camera, section planes and visible models are read from the viewer
  // as it is now: a caller sets the view first. opts.batch: no fallback to
  // the clash focused in the review dock; opts.quiet: no change event (the
  // batch sends one at the end). Resolves the topic, or null when refused.
  async function createTopic(fields, opts = {}) {
    if (refused()) return null;
    const topic = bcf.create({
      title: fields.title || "Untitled issue",
      description: fields.description || undefined,
      type: fields.type || "Task",
      priority: fields.priority || undefined,
      stage: fields.stage || undefined,
      labels: new Set(fields.labels || []), // the BCF serializer iterates labels: never undefined
      assignedTo: fields.assignedTo || undefined,
      dueDate: fields.dueDate ? new Date(fields.dueDate) : undefined,
    });
    // marker anchor chosen during creation (scene coords)
    if (fields.marker && isFinite(fields.marker.x))
      markers.set(topic.guid, { x: fields.marker.x, y: fields.marker.y, z: fields.marker.z });
    // view context: visible models, focused clash, section planes
    const context = captureContext(fields, opts);
    if (context.models.length || context.clash || context.planes.length)
      contexts.set(topic.guid, context);
    // viewpoint from the current camera + selection GUIDs; the NATIVE
    // snapshot (updateCamera) is what travels inside the exported .bcf
    // every step isolated: a failure in selection or clipping must never
    // lose the viewpoint itself (the camera is what makes an issue usable)
    const diag = { viewpoint: false, camera: false, selection: 0, native: false };
    let vp = null;
    try { vp = viewpoints.create(); vp.world = world; diag.viewpoint = true; }
    catch (err) { console.warn("[coo-bcf] viewpoint create failed", err); }
    if (vp) {
      try { forceRenderNow(); await captureCamera(vp); diag.camera = true; }
      catch (err) { console.warn("[coo-bcf] viewpoint camera/snapshot failed", err); }
      try {
        const guids = Array.isArray(fields.selection) ? fields.selection.filter((g) => typeof g === "string" && g)
          : await ctx.selectionGuids?.();
        if (guids?.length) {
          const target =
            vp.selectionComponents instanceof Set ? vp.selectionComponents
            : vp.components instanceof Set ? vp.components : null;
          if (target) for (const g of guids) target.add(g);
          diag.selection = guids.length;
        }
      } catch (err) { console.warn("[coo-bcf] viewpoint selection failed", err); }
      // section planes into the native viewpoint too (portable to other
      // BCF viewers); best effort, shapes differ across library builds
      writeNativeClipping(vp, context.planes);
      try { topic.viewpoints.add(vp.guid); }
      catch (err) { console.warn("[coo-bcf] attaching viewpoint failed", err); }
      try {
        const native = nativeSnapshotDataUrl(vp);
        if (native) { snapshots.set(topic.guid, native); diag.native = true; }
      } catch (err) { console.warn("[coo-bcf] native snapshot failed", err); }
    }
    console.info(
      `[coo-bcf] topic ${topic.guid}: viewpoint ${diag.viewpoint ? "yes" : "NO"}, camera ${diag.camera ? "yes" : "NO"}, ` +
      `selection ${diag.selection}, native snapshot ${diag.native ? "yes" : "no"}, ` +
      `models ${context.models.length}, planes ${context.planes.length}, clash ${context.clash ? "yes" : "no"}` +
      (typeof ctx.visibleModels !== "function" ? " (viewer bridge OLD: models/planes not available, deploy main.js)" : ""),
    );
    if (!snapshots.has(topic.guid)) {
      const snap = captureSnapshot();
      if (snap) snapshots.set(topic.guid, snap);
    }
    touch(topic.guid, ["__new"]);
    scheduleSave();
    if (!opts.quiet) emit();
    return topic;
  }

  // createTopics(items, { prepare, signal, onProgress }): issues from code
  // (P10 A10). items: [{ fields, ... }]. Rights are asked once (one notice
  // when refused); prepare(item, i) sets the view of each issue before it
  // is captured; an AbortSignal stops between issues and keeps the ones
  // made. One change event at the end. Same write gate, project files and
  // numbering as the form (each issue goes through createTopic).
  async function createTopics(items, hooks = {}) {
    let res;
    batching = true;
    try {
      res = await runTopicBatch(items, {
        canWrite: () => (gate ? gate() : true),
        prepare: hooks.prepare,
        signal: hooks.signal,
        onProgress: hooks.onProgress,
        create: (fields) => createTopic(fields, { quiet: true, batch: true }),
      });
    } finally { batching = false; }
    if (res.refused) window.dispatchEvent(new CustomEvent("coo-bcf-notice", { detail: { message: res.refused } }));
    if (res.created.length) emit();
    return res;
  }

  function updateTopic(guid, fields) {
    const topic = bcf.list.get(guid);
    if (!topic) return false;
    if (refused()) { emit(); return false; }   // re-render: undo the control
    const patch = { ...fields };
    if (patch.dueDate) patch.dueDate = new Date(patch.dueDate);
    if (Array.isArray(patch.labels)) patch.labels = new Set(patch.labels);
    else if ("labels" in patch && !(patch.labels instanceof Set)) patch.labels = new Set();
    if (typeof topic.set === "function") topic.set(patch);
    else Object.assign(topic, patch);
    touch(guid, Object.keys(patch));
    scheduleSave();
    emit();
    return true;
  }

  async function addComment(guid, text, imageDataUrl = null) {
    const topic = bcf.list.get(guid);
    const body = String(text || "").trim();
    if (!topic || (!body && !imageDataUrl)) return null;
    if (refused()) return null;
    const c = topic.createComment(body || "(photo)");
    if (imageDataUrl) {
      // BCF-native transport: the photo becomes the snapshot of a viewpoint
      // referenced by the comment. Any BCF tool then shows it with the
      // comment; nothing proprietary leaves the app.
      try {
        const vp = viewpoints.create();
        vp.world = world;
        forceRenderNow();
        await captureCamera(vp); // valid camera required by the schema
        const bytes = dataUrlToBytes(imageDataUrl);
        if (bytes && vp.snapshot) viewpoints.snapshots.set(vp.snapshot, bytes);
        topic.viewpoints.add(vp.guid);
        c.viewpoint = vp.guid;
      } catch (err) {
        console.warn("[coo-bcf] comment photo viewpoint failed", err);
      }
    }
    touch(guid, ["__comments"]);
    scheduleSave();
    emit();
    return c;
  }

  function dataUrlToBytes(dataUrl) {
    try {
      const b64 = String(dataUrl).split(",")[1];
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    } catch { return null; }
  }

  // image attached to a comment (via its viewpoint), or null
  function commentImage(comment) {
    const vpGuid = comment?.viewpoint;
    if (!vpGuid) return null;
    const vp = viewpoints.list.get(vpGuid);
    return vp ? nativeSnapshotDataUrl(vp) : null;
  }

  // ---------- markers ----------
  function markerOf(guid) { return markers.get(guid) || null; }
  function setMarker(guid, point) {
    if (!bcf.list.has(guid)) return false;
    if (refused()) { emit(); return false; }
    if (point && isFinite(point.x))
      markers.set(guid, { x: point.x, y: point.y, z: point.z });
    else markers.delete(guid);
    // best-effort BCF interop: encode the marker as a small 3-axis line
    // cross in the topic viewpoint, visible in other BCF viewers. The
    // IndexedDB record above stays the exact source of truth.
    try {
      const vp = firstViewpointOf(bcf.list.get(guid));
      const lines = vp?.lines;
      if (lines && point && typeof lines.add === "function") {
        const r = 0.15;
        lines.clear?.();
        lines.add({ start_point: { x: point.x - r, y: point.y, z: point.z }, end_point: { x: point.x + r, y: point.y, z: point.z } });
        lines.add({ start_point: { x: point.x, y: point.y - r, z: point.z }, end_point: { x: point.x, y: point.y + r, z: point.z } });
        lines.add({ start_point: { x: point.x, y: point.y, z: point.z - r }, end_point: { x: point.x, y: point.y, z: point.z + r } });
      }
    } catch (e) { /* viewpoint lines unsupported by this engine build */ }
    touch(guid, ["__marker"]);
    scheduleSave();
    emit();
    return true;
  }
  function allMarkers() {
    return [...markers.entries()].map(([guid, p]) => ({ guid, ...p }));
  }

  async function updateSnapshot(guid) {
    if (refused()) return false;
    try {
      const topic = bcf.list.get(guid);
      const vp = firstViewpointOf(topic);
      if (vp) {
        vp.world = world;
        forceRenderNow();
        await captureCamera(vp); // camera + NATIVE snapshot in one step
        const native = nativeSnapshotDataUrl(vp);
        if (native) snapshots.set(guid, native);
      }
    } catch (err) {
      console.warn("[coo-bcf] viewpoint camera update failed", err);
    }
    if (!snapshots.has(guid)) {
      const snap = captureSnapshot();
      if (!snap) return false;
      snapshots.set(guid, snap);
    }
    markups.delete(guid);   // a new camera screenshot: the old markup is gone
    touch(guid, ["__snapshot"]);
    scheduleSave();
    emit();
    return true;
  }

  // Replace the issue screenshot with an edited image (markup editor, P13).
  // The PNG becomes the first viewpoint's snapshot: it travels in the
  // exported .bcf and, through "__snapshot", in the project file (the Hub
  // shows it from there). The display cache shows it at once.
  // bytes: PNG Uint8Array; dataUrl: the same image for <img>.
  // markup (optional): { original, shapes } kept here for "Edit markup";
  // the original is the clean screenshot the shapes were drawn on.
  function setSnapshotImage(guid, bytes, dataUrl, markup = null) {
    const topic = bcf.list.get(guid);
    if (!topic || !(bytes instanceof Uint8Array) || !bytes.length) return false;
    if (refused()) { emit(); return false; }
    const vp = firstViewpointOf(topic);
    if (!vp?.snapshot) {
      console.warn("[coo-bcf] no viewpoint to carry the edited screenshot", guid);
      return false;
    }
    viewpoints.snapshots.set(vp.snapshot, bytes);
    snapshots.set(guid, dataUrl || nativeSnapshotDataUrl(vp));
    if (markup && typeof markup.original === "string" && markup.original)
      markups.set(guid, { original: markup.original, shapes: Array.isArray(markup.shapes) ? markup.shapes : [], stamp: imageStamp(bytes) });
    else markups.delete(guid);
    touch(guid, ["__snapshot"]);
    scheduleSave();
    emit();
    return true;
  }

  // { original, shapes } to continue the markup of an issue, or null: none
  // kept in this browser, or the issue now shows another image
  function markupOf(guid) {
    const rec = markups.get(guid);
    if (!rec) return null;
    const vp = firstViewpointOf(bcf.list.get(guid));
    const current = vp ? viewpoints.snapshots?.get?.(vp.snapshot) : null;
    return markupApplies(rec, current) ? { original: rec.original, shapes: rec.shapes } : null;
  }

  function captureContext(fields, opts = {}) {
    const out = { models: [], clash: null, planes: [] };
    try { out.models = (ctx.visibleModels?.() || []).map(({ fileName, tag, size, lastModified }) => ({ fileName, tag, size, lastModified })); }
    catch (e) { /* bridge older than this feature */ }
    try { out.planes = ctx.clippingPlanes?.() || []; } catch (e) { /* ditto */ }
    // explicit clash from the caller wins; otherwise the clash currently
    // focused in the review dock (raised "while looking at it"). A batch
    // never borrows the focused clash.
    const focused = fields?.clash || (opts.batch ? null : window.__clsFocused?.()) || null;
    out.clash = clashLinkOf(focused);
    return out;
  }
  function writeNativeClipping(vp, planes) {
    if (!planes?.length) return;
    try {
      const target = vp.clippingPlanes;
      if (target instanceof Set) {
        for (const p of planes)
          target.add({ location: { x: p.point[0], y: p.point[1], z: p.point[2] }, direction: { x: p.normal[0], y: p.normal[1], z: p.normal[2] } });
      } else if (Array.isArray(target)) {
        for (const p of planes)
          target.push({ location: { x: p.point[0], y: p.point[1], z: p.point[2] }, direction: { x: p.normal[0], y: p.normal[1], z: p.normal[2] } });
      }
    } catch (e) { /* not supported by this build: app-side copy still restores */ }
  }
  // native clipping planes of a viewpoint -> bridge shape [{normal, point}]
  function nativeClippingOf(vp) {
    const out = [];
    try {
      const src = vp?.clippingPlanes;
      const list = src instanceof Set ? [...src] : Array.isArray(src) ? src : [];
      for (const cp of list) {
        const l = cp?.location, d = cp?.direction;
        if (!l || !d) continue;
        out.push({ normal: [Number(d.x), Number(d.y), Number(d.z)], point: [Number(l.x), Number(l.y), Number(l.z)] });
      }
    } catch (e) { /* unsupported shape */ }
    return out;
  }
  // context of a topic (app-side); null when the topic carries none
  function contextOf(guid) { return contexts.get(guid) || null; }
  // compare the topic's expected models with what is loaded now
  function modelCheck(guid) {
    const c = contexts.get(guid);
    if (!c?.models?.length) return { missing: [], changed: [], expected: [] };
    const now = ctx.visibleModels?.() || [];
    // same fold as ext-match/main bridge: extension, fragments "_size_mtime"
    // tail, then every non-alphanumeric run to "_"
    const norm = (x) => String(x || "").toLowerCase()
      .replace(/\.(ifc|frag|frags)$/, "").replace(/_\d+_\d+$/, "")
      .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    const missing = [], changed = [];
    for (const m of c.models) {
      const hit = now.find((n) => n.fileName === m.fileName || norm(n.fileName) === norm(m.fileName));
      if (!hit) { missing.push(m); continue; }
      const sizeDiff = m.size != null && hit.size != null && m.size !== hit.size;
      const timeDiff = m.lastModified != null && hit.lastModified != null && m.lastModified !== hit.lastModified;
      if (sizeDiff || timeDiff) changed.push(m);
    }
    return { missing, changed, expected: c.models };
  }

  async function goToViewpoint(guid) {
    const topic = bcf.list.get(guid);
    const vp = firstViewpointOf(topic);
    const c = contexts.get(guid);
    // section planes: our copy is authoritative for our own topics; for
    // imported topics fall back to the viewpoint's native clippingPlanes.
    // Applied through the app bridge (go() does not drive OBC.Clipper here).
    const applyPlanes = () => {
      if (typeof ctx.applyClippingPlanes !== "function") return;
      const planes = c?.planes?.length ? c.planes : nativeClippingOf(vp);
      if (planes.length) {
        try { ctx.applyClippingPlanes(planes); } catch (e) { /* logged in bridge */ }
      }
    };
    let ok = false, going = null;
    const failed = (err) => console.warn("[coo-bcf] viewpoint restore failed", err);
    const aim = () => {
      if (vp) {
        try {
          vp.world = world; // imported viewpoints arrive without one
          // Trap: never with a transition. With smoothTime 0 the controls skip
          // "rest", so go() stayed pending until some later eased move.
          // Visibility is show()'s: go() would not wait for the paint queue.
          going = vp.go({ transition: false, applyVisibility: false }).then(() => true, failed);
          // go() has already switched and aimed when it returns its promise
          ctx.completeViewpointRestore?.(vp.camera?.view_to_world_scale);
        } catch (err) {
          failed(err);
        }
      }
      applyPlanes();
    };
    const show = async () => {
      if (!(await going)) return;
      try {
        await vp.applyVisibility();
        updateFragmentsAfterCameraJump();
        ok = true;
      } catch (err) {
        failed(err);
      }
    };
    // clash-born topic: bring the review paint back (colors, bubble, in the
    // user's current review mode) once both models are present.
    // Structure check findings ("aln:" keys, P10 A9) live in their own
    // sets: they are painted after the restore, through __alnRestoreIssue.
    const structure = !!c?.clash?.pairKey && String(c.clash.clashKey || "").startsWith("aln:");
    let clash = null;
    if (c?.clash?.pairKey && !structure) {
      const store = (typeof window.__clsStoreGet === "function" ? window.__clsStoreGet() : window.__clsStore);
      const exists = store?.getSet?.(c.clash.pairKey)?.clashes?.has?.(c.clash.clashKey);
      if (exists && !modelCheck(guid).missing.length) clash = c.clash;
    }
    // the clash panel owns the paint queue; without it there is nothing to paint
    if (typeof window.__clsRestoreIssue === "function") {
      await window.__clsRestoreIssue({ aim, show, clash });
    } else {
      aim();
      await show();
    }
    // a structure finding is painted on top of the restored view (camera
    // kept); any other topic takes a pinned structure paint away
    if (typeof window.__alnRestoreIssue === "function") {
      const link = structure && ok && !modelCheck(guid).missing.length ? c.clash : null;
      try { await window.__alnRestoreIssue(link); } catch (err) { console.warn("[coo-bcf] structure finding restore failed", err); }
    }
    return ok;
  }

  function updateFragmentsAfterCameraJump() {
    try { ctx.components.get(ctx.OBC.FragmentsManager)?.core?.update?.(true); }
    catch (e) { /* viewer render loop catches up anyway */ }
  }

  // ---------- queries ----------
  function topics() {
    return [...bcf.list.values()];
  }

  // search / closed rule / dashboard: coo-bcf-shared.js (the hub's file core uses the same)
  // running issue number per project (coo-bcf-cde.js computes it from the files)
  let numbers = {};
  const numberOf = (g) => (g && numbers[g]) || null;
  const { commentsOf, query, isClosed, dashboard } = createTopicQueries(topics, numberOf);

  // ---------- import / export ----------
  async function exportBcfFile() {
    healTopics();
    healViewpoints();
    const data = await bcf.export();
    const file = new File([data], (window.__cooProject?.currentName || "project") + ".bcf");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  // Import validation: BCF topics carry no project identity, only viewpoint
  // component IfcGuids. Those are the honest cross-tool test — a Solibri or
  // BIMcollab export for the SAME building resolves against the loaded
  // federation, a foreign one does not. importBcfFile therefore returns a
  // match report and the board decides (confirm dialog + rollback below a
  // threshold). Validation is skipped when the file references no components
  // or no model is loaded — foreign-tool round trips stay possible.
  const GUID_SAMPLE_CAP = 300;

  function componentGuidsOf(topicGuids) {
    const out = new Set();
    for (const tg of topicGuids) {
      const topic = bcf.list.get(tg);
      if (!topic?.viewpoints) continue;
      for (const vg of topic.viewpoints) {
        const vp = viewpoints.list.get(vg);
        if (!vp) continue;
        const comp =
          vp.selectionComponents instanceof Set ? vp.selectionComponents
          : vp.components instanceof Set ? vp.components : null;
        if (!comp) continue;
        for (const g of comp) {
          out.add(String(g));
          if (out.size >= GUID_SAMPLE_CAP) return out;
        }
      }
    }
    return out;
  }

  async function countResolvedGuids(guids) {
    const list = [...guids];
    if (!list.length) return 0;
    const found = new Set();
    let models = [];
    try {
      models = [...(components.get(OBC.FragmentsManager)?.core?.models?.list?.values?.() || [])];
    } catch { models = []; }
    for (const m of models) {
      if (typeof m?.getLocalIdsByGuids !== "function") continue;
      try {
        const ids = await m.getLocalIdsByGuids(list);
        for (let i = 0; i < list.length; i++)
          if (ids?.[i] !== null && ids?.[i] !== undefined) found.add(list[i]);
      } catch { /* model without guid index: skip */ }
      if (found.size === list.length) break;
    }
    return found.size;
  }

  function removeTopics(guids) {
    suspended = true;
    let removed = 0;
    try {
      for (const g of guids || []) {
        try { if (bcf.list.delete(g)) removed++; }
        catch { /* read-only list variant */ }
        snapshots.delete(g);
        markers.delete(g);
        contexts.delete(g);
        markups.delete(g);
      }
    } finally {
      suspended = false;
    }
    scheduleSave();
    emit();
    return removed;
  }

  async function importBcfFile(file) {
    if (refused()) return { imported: [], sampled: 0, matched: 0, modelsLoaded: 0, refused: true };
    const before = new Set(bcf.list.keys());
    await bcf.load(new Uint8Array(await file.arrayBuffer()));
    hydrateSnapshotsFromViewpoints(); // embedded snapshot.png -> display cache
    const imported = [...bcf.list.keys()].filter((g) => !before.has(g));
    // match report for the board: sampled 0 means "nothing to validate"
    let sampled = 0;
    let matched = 0;
    let modelsLoaded = 0;
    try {
      modelsLoaded = (ctx.visibleModels?.() || []).length;
    } catch { modelsLoaded = 0; }
    if (imported.length && modelsLoaded) {
      const guids = componentGuidsOf(imported);
      sampled = guids.size;
      if (sampled) matched = await countResolvedGuids(guids);
    }
    scheduleSave();
    emit();
    return { imported, sampled, matched, modelsLoaded };
  }

  function setAuthor(v) {
    const a = String(v || "").trim() || "user@project";
    localStorage.setItem(AUTHOR_KEY, a);
    bcf.config.author = a;
  }

  /* ---- project mode API (coo-bcf-cde.js) ---- */
  // one topic as .bcf bytes (the library may ignore the subset argument in
  // old builds: the project layer strips foreign topic folders anyway)
  async function exportTopicBytes(guid) {
    const topic = bcf.list.get(guid);
    if (!topic) return null;
    healTopics();
    healViewpoints();
    const data = await bcf.export([topic]);
    const buf = data instanceof Blob ? await data.arrayBuffer() : (data.buffer || data);
    return new Uint8Array(buf);
  }
  // load .bcf bytes WITHOUT marking anything dirty; returns the topic guids
  // in the file. A topic with the same guid is REPLACED by the file's one.
  async function loadTopicBytes(bytes) {
    const before = new Map([...bcf.list.entries()]);
    suspended = true;
    try {
      await bcf.load(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      hydrateSnapshotsFromViewpoints();
    } finally { suspended = false; }
    const out = [];
    for (const [g, t] of bcf.list.entries()) if (before.get(g) !== t) out.push(g);
    scheduleSave();
    emit();
    return out;
  }
  // app-side data carried in the project file (marker, view context)
  // the federation / models an issue belongs to (liteaeco.json): scope filter
  const meta = new Map();   // guid -> { federation, models: [path] }
  function setTopicMeta(guid, extras) {
    if (!guid || !extras) return;
    const models = Array.isArray(extras.models) ? extras.models.map((m) => (typeof m === "string" ? m : m && (m.path || m.fileName))).filter(Boolean) : [];
    meta.set(guid, { federation: extras.federation && extras.federation.path ? extras.federation : null, models });
  }
  function adoptExtras(guid, extras) {
    if (!extras || !bcf.list.has(guid)) return;
    if ("federation" in extras || "models" in extras) setTopicMeta(guid, extras);
    const m = extras.marker;
    if (m && isFinite(m.x)) markers.set(guid, { x: m.x, y: m.y, z: m.z });
    else if ("marker" in extras) markers.delete(guid);
    if (extras.context && typeof extras.context === "object") contexts.set(guid, extras.context);
  }
  // remove topics deleted from the project folder: no dirty mark, no gate
  function dropTopics(guids) {
    suspended = true;
    try {
      for (const g of guids || []) {
        try { bcf.list.delete(g); } catch { /* read-only list variant */ }
        snapshots.delete(g); markers.delete(g); contexts.delete(g); meta.delete(g); markups.delete(g);
      }
    } finally { suspended = false; }
    scheduleSave();
    emit();
  }

  core = {
    numberOf,
    setNumbers(map) { numbers = Object.assign({}, map || {}); emit(); },
    setTopicMeta,
    touchMeta(guid, extras) { setTopicMeta(guid, extras); emit(); },
    federationOf: (g) => (meta.get(g) || {}).federation || null,
    modelsOf: (g) => (meta.get(g) || {}).models || [],
    // project mode (M4)
    onTouch(fn) { touchFns.add(fn); return () => touchFns.delete(fn); },
    markDirty(guids, fields) { for (const g of guids || []) touch(g, fields || ["__new"]); },
    setWriteGate(fn) { gate = typeof fn === "function" ? fn : null; },
    canWrite() { return !gate || gate() === true; },
    ready: () => loadingP,
    useAuthor(a) { if (a) bcf.config.author = String(a); },   // project author: not persisted
    exportTopicBytes,
    loadTopicBytes,
    adoptExtras,
    dropTopics,
    bcf,
    viewpoints,
    topics,
    commentsOf,
    query,
    dashboard,
    isClosed,
    createTopic,
    createTopics,
    updateTopic,
    addComment,
    commentImage,
    markerOf,
    setMarker,
    allMarkers,
    snapshots,
    updateSnapshot,
    setSnapshotImage,
    markupOf,
    goToViewpoint,
    contextOf,
    modelCheck,
    exportBcfFile,
    importBcfFile,
    removeTopics,
    setAuthor,
    get author() { return bcf.config.author; },
    saveNow,
  };
  window.__cooBcf = core;
  attachBcfCde(core, window);   // project mode (M4): no-op until a project context exists
  return core;
}

import { Matrix4, Vector3 } from "three";
import { skyPalette, sunAltitude } from "./daylight-sky.js";

// Scene snapshots for the Daylight BVH worker, shared by path tracing and
// probe lighting. Geometry comes from the fragment API, not camera-culled tiles,
// so offscreen reflectors and walls behind the observer are included.

const GEOMETRY_BUDGET = 192 * 1024 * 1024;
// The tracer and the probe bake honour at most 16 section planes.
const MAX_PLANES = 16;

/** Thrown by `uploadScene` over the budget. Callers wait for a smaller scene. */
export class SceneTooLarge extends Error {
  constructor(bytes) {
    super("Daylight geometry exceeds the worker budget");
    this.bytes = bytes;
    this.budget = GEOMETRY_BUDGET;
  }
}

// True when the world box lies wholly on the cut side of one plane. The rays
// ignore that side, so leaving the item out keeps the image unchanged.
function cutAway(box, planes) {
  const corner = new Vector3();
  return planes.some(plane => {
    const n = plane.normal;
    corner.set(n.x > 0 ? box.max.x : box.min.x, n.y > 0 ? box.max.y : box.min.y, n.z > 0 ? box.max.z : box.min.z);
    return plane.distanceToPoint(corner) < -0.01;
  });
}

/**
 * Watch model visibility, transforms and section planes. `onScene(scene)` runs
 * after a change, with `scene` = [{ model, matrix, visible:[localId] }]. Items
 * wholly outside the section cuts are left out (S9e). Unchanged scenes are skipped.
 * `onError(error)` receives failures of the latest inspection only.
 */
export function createSceneWatcher({ models, clippingPlanes = () => [], onScene, onError }) {
  const idsByModel = new WeakMap();
  // World boxes per model, valid for one model matrix.
  const boxesByModel = new WeakMap();
  let inspection = 0, timer, lastScene = null, stopped = false;

  async function worldBoxes(model, all) {
    const cached = boxesByModel.get(model);
    if (cached && cached.matrix.equals(model.object.matrixWorld)) return cached.boxes;
    const list = await model.getBoxes(all);
    const boxes = new Map(all.map((id,i) => [id,list[i]]));
    boxesByModel.set(model,{ matrix:model.object.matrixWorld.clone(), boxes });
    return boxes;
  }

  async function inspect(token) {
    const scene = [];
    const planes = clippingPlanes();
    const cuts = planes.length <= MAX_PLANES ? planes : [];
    for (const model of models()) {
      model.object.updateWorldMatrix(true,false);
      if (!model.object.visible || !model.object.parent) continue;
      const all = await (idsByModel.get(model) ?? model.getItemsIdsWithGeometry());
      if (token !== inspection) return;
      idsByModel.set(model,all);
      const flags = await model.getVisible(all);
      if (token !== inspection) return;
      let visible = all.filter((id,i)=>flags[i]);
      if (cuts.length) {
        const boxes = await worldBoxes(model,all);
        if (token !== inspection) return;
        visible = visible.filter(id => { const box = boxes.get(id); return !box || box.isEmpty() || !cutAway(box,cuts); });
      }
      scene.push({model, matrix:model.object.matrixWorld.clone(), visible});
    }
    const same = lastScene?.length === scene.length && scene.every((s,i) => {
      const prev = lastScene[i];
      return s.model === prev.model && s.matrix.equals(prev.matrix) &&
        s.visible.length === prev.visible.length && s.visible.every((id,j)=>id===prev.visible[j]);
    });
    if (same) return;
    lastScene = scene;
    await onScene(scene);
  }
  // Debounced: visibility edits and section drags arrive in bursts. A rebuild
  // restarts the worker, so wait until the section box rests.
  function refresh() {
    if (stopped) return;
    clearTimeout(timer);
    const token = ++inspection;
    timer = setTimeout(() => inspect(token).catch(error => { if (token === inspection) onError(error); }),300);
  }
  function dispose() {
    stopped = true;
    clearTimeout(timer);
    inspection++;
    lastScene = null;
  }
  return { refresh, dispose };
}

// Geometry bytes per item, per model. Item geometry does not change.
const itemBytes = new WeakMap();

/**
 * Send a scene to a fresh worker in batches of 32 items, then ask it to build.
 * Stops quietly when `isCurrent()` turns false. Throws over the geometry budget.
 */
export async function uploadScene(worker, scene, glazing, isCurrent) {
  // Sizes seen in earlier uploads: a scene known to be too large fails at once
  // (the other Daylight mode, a section edit that is still too large).
  let known = 0;
  for (const {model,visible} of scene) {
    const sizes = itemBytes.get(model);
    if (sizes) for (const id of visible) known += sizes.get(id) ?? 0;
  }
  if (known > GEOMETRY_BUDGET) throw new SceneTooLarge(known);
  let bytes = 0;
  for (const {model,visible,matrix} of scene) {
    const panes = await glazing(model);
    let sizes = itemBytes.get(model);
    if (!sizes) itemBytes.set(model,sizes = new Map());
    for (let i=0; i<visible.length; i+=32) {
      if (!isCurrent()) return;
      const groups = await model.getItemsGeometry(visible.slice(i,i+32));
      if (!isCurrent()) return;
      const parts = [];
      for (const group of groups) {
        let size = 0;
        for (const part of group) {
          if (part.positions?.length && part.indices?.length !== 0) size += part.positions.byteLength + (part.indices?.byteLength ?? 0);
        }
        if (group.length) sizes.set(group[0].localId,size);
        bytes += size;
      }
      if (bytes > GEOMETRY_BUDGET) throw new SceneTooLarge(bytes);
      for (const group of groups) for (const part of group) {
        if (!part.positions?.length || part.indices?.length === 0) continue;
        parts.push({positions:part.positions,indices:part.indices,glass:!!panes.get(part.localId)?.has(part.sampleId),
          matrix:new Matrix4().multiplyMatrices(matrix,part.transform).elements});
      }
      // Clone fragment arrays. They may also be used by the native renderer.
      if (parts.length) worker.postMessage({type:"parts",parts});
    }
  }
  if (isCurrent()) worker.postMessage({type:"build"});
}

// A worker with the Daylight BVH. Module workers resolve relative to this file.
export function createSceneWorker() {
  return new Worker(new URL("./daylight-trace-worker.js",import.meta.url),{type:"module"});
}

// Sun direction and power in path-tracer units. Read outside a Daylight render:
// the raster boost applies only while a frame is drawn.
// The sky and the sun tint follow the sun altitude (S9f).
export function sunState(sun) {
  const direction = new Vector3().subVectors(sun.position,sun.target.position).normalize();
  const palette = skyPalette(sunAltitude(direction.y));
  return { sun:direction.toArray(), sunPower:Math.max(0,sun.intensity)*1.45, sunTint:palette.sunTint,
    sky:[...palette.zenith,...palette.horizon,...palette.ground] };
}

/**
 * Key of the light a probe bake or a traced path depends on: sun direction,
 * sun power and section planes (`light` as from sunState plus `planes`).
 * Probe light baked under one key may light paths traced under the same key.
 */
export function lightKey(light) {
  return JSON.stringify(light, (k, v) => typeof v === "number" ? Math.round(v * 1e4) : v);
}

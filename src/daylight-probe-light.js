import { SceneTooLarge, createSceneWatcher, createSceneWorker, lightKey as keyOfLight, sunState, uploadScene } from "./daylight-scene.js";
import { PROBE_CAP } from "./daylight-probes.js";

// Real-time Daylight probe lighting, viewer side. Builds the BVH worker for the
// visible scene, bakes the probe cascades while the camera rests and hands each
// finished cascade to `onData`. Motion pauses the bake; rest resumes it.
//
// Invalidation: a scene change (visibility, transform, models) rebuilds the
// worker. A light change (sun direction or power, section planes) starts a new
// bake round in the same worker. Each round has an id; replies of older rounds
// are ignored. The previous probe light stays until the new far cascade
// arrives. An empty scene calls `onClear` at once.
//
// BVH: when a worker is ready it also sends copies of its BVH textures to
// `onBvh(data)` for the viewer context; a scene change first calls `onBvh(null)`.
//
// The probe state is mirrored on the viewer canvas as `data-daylight-probes`:
// { state, round, cascade, cascades: { far, near } } with counts and times.

// The coarse far cascade first: it covers the model quickly. The near cascade
// then refines around the camera with the probes the far one left in the cap.
const CASCADES = [{ name:"far", spacing:2 }, { name:"near", spacing:1 }];
const REST_MS = 240;
// The path-traced shader takes up to 16 section planes. Beyond that, ignore cuts.
const MAX_PLANES = 16;

export function createDaylightProbeLight({ world, models, glazing, sun, clippingPlanes, onData, onClear, onBvh, onError, onTooLarge = () => {} }) {
  const native = world.renderer.three.domElement;
  const controls = world.camera.controls;
  let worker = null, version = 0, ready = false, stopped = false;
  let bakeState = "idle", restTimer, viewKey, lightKey, round = 0, step = 0, used = 0, resting = true;
  let published = {};

  function publish(state) {
    published = state;
    native.dataset.daylightProbes = JSON.stringify(state);
  }
  // Per-cascade counts and times. `fresh` starts the entry for a new round.
  function cascadeInfo(name, values, fresh = false) {
    const entry = fresh ? { round, ...values } : { ...published.cascades?.[name], ...values };
    return { ...published, cascades:{ ...published.cascades, [name]:entry } };
  }
  function failure(error) {
    if (stopped) return;
    dispose();
    onError(error);
  }

  // Light the bake depends on. Read outside the raster sun boost of a Daylight frame.
  function lightState() {
    const planes = clippingPlanes().map(p => [...p.normal.toArray(), p.constant]);
    return { ...sunState(sun), planes:planes.length > MAX_PLANES ? [] : planes };
  }

  function startBake() {
    const { name, spacing } = CASCADES[step];
    const eye = world.camera.three.getWorldPosition(world.camera.three.position.clone());
    worker.postMessage({ type:"probes", id:round, cascade:name, spacing, cap:PROBE_CAP-used, eye:eye.toArray(), ...lightState(), deliver:true });
    bakeState = "baking";
    publish({ ...published, state:"baking", round, cascade:name });
  }
  // Begin a new round from the far cascade at the next rest. Old probes stay.
  function newRound() {
    round++;
    step = used = 0;
    if (bakeState === "baking") worker.postMessage({ type:"pause" });
    bakeState = "idle";
    publish({ ...published, state:"idle", round });
    clearTimeout(restTimer);
    restTimer = setTimeout(atRest, REST_MS);
  }

  // Camera damping and shadow fitting move the matrix by tiny amounts at rest.
  function cameraKey() {
    world.camera.three.updateWorldMatrix(true,false);
    return world.camera.three.matrixWorld.elements.map(v => Math.round(v*1e4)).join();
  }
  // Pause on real motion; resume or start once the camera has rested.
  function onCamera() {
    const key = cameraKey();
    if (key === viewKey) return;
    viewKey = key;
    resting = false;
    if (bakeState === "baking") { worker.postMessage({ type:"pause" }); bakeState = "paused"; publish({ ...published, state:"paused" }); }
    clearTimeout(restTimer);
    restTimer = setTimeout(atRest, REST_MS);
  }
  function atRest() {
    resting = true;
    if (!ready) return;
    if (bakeState === "idle") startBake();
    else if (bakeState === "paused") { worker.postMessage({ type:"probes-resume" }); bakeState = "baking"; publish({ ...published, state:"baking" }); }
  }
  // Called on every Daylight frame. Sun date, time, latitude and north all
  // arrive here as a new sun direction.
  function observeLight() {
    if (stopped) return;
    const key = keyOfLight(lightState());
    if (key === lightKey) return;
    const first = lightKey === undefined;
    lightKey = key;
    if (!first && ready) newRound();
  }

  async function build(scene) {
    const current = ++version;
    worker?.terminate();
    worker = null;
    ready = false;
    round++;
    step = used = 0;
    bakeState = "idle";
    onBvh(null);
    if (!scene.some(s => s.visible.length)) {
      onClear();
      publish({ state:"empty", round });
      return;
    }
    const task = createSceneWorker();
    worker = task;
    task.onerror = event => { if (version === current) failure(Error(event.message)); };
    task.onmessage = ({ data }) => {
      if (version !== current || stopped) return;
      if (data.type === "failed") failure(Error(data.reason));
      else if (data.type === "ready") {
        ready = true;
        publish({ state:"ready", round, triangles:data.triangles });
        task.postMessage({ type:"export-bvh" });
        clearTimeout(restTimer);
        restTimer = setTimeout(atRest, REST_MS);
      } else if (data.type === "bvh") onBvh(data);
      else if (data.id !== round) return;
      else if (data.type === "probes" && data.stage === "done") {
        used += data.baked;
        publish(cascadeInfo(data.cascade, { near:data.near, baked:data.baked, total:data.total,
          gpuMs:Math.round(data.gpuMs), ms:Math.round(data.ms) }, true));
      } else if (data.type === "probe-data") {
        const last = ++step === CASCADES.length;
        bakeState = last ? "done" : "idle";
        publish({ ...cascadeInfo(data.cascade, { exportMs:Math.round(data.exportMs),
          bytes:data.irradiance.byteLength + data.depth.byteLength }), state:last ? "delivered" : "idle" });
        // The light key of this round: the path tracer may reuse the probes under it.
        onData(data, lightKey);
        if (!last && resting) startBake();
      }
    };
    await uploadScene(task, scene, glazing, () => version === current);
  }
  // Over the budget: no probes for this scene (hemisphere light), and wait
  // for a smaller one (section box, hidden items). The watcher stays on.
  function tooLarge(error) {
    worker?.terminate();
    worker = null;
    ready = false;
    bakeState = "idle";
    onClear();
    publish({ state:"too-large", round, bytes:error.bytes, budget:error.budget });
    onTooLarge(error);
  }
  const sceneWatcher = createSceneWatcher({ models, clippingPlanes, onError:failure, onScene(scene) {
    const building = build(scene);
    const buildingVersion = version;
    return building.catch(error => {
      if (version !== buildingVersion) return;
      if (error instanceof SceneTooLarge) tooLarge(error);
      else failure(error);
    });
  } });

  function dispose() {
    stopped = true;
    clearTimeout(restTimer);
    sceneWatcher.dispose();
    version++;
    worker?.terminate();
    worker = null;
    controls.removeEventListener("update",onCamera);
    controls.removeEventListener("controlstart",onCamera);
    published = {};
    delete native.dataset.daylightProbes;
  }
  if (typeof OffscreenCanvas === "undefined") {
    failure(Error("Offscreen rendering unavailable"));
    return null;
  }
  controls.addEventListener("update",onCamera);
  controls.addEventListener("controlstart",onCamera);
  viewKey = cameraKey();
  sceneWatcher.refresh();
  return { observeLight, refreshScene:() => { if (!stopped) sceneWatcher.refresh(); }, dispose };
}

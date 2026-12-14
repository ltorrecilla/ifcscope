import { SceneTooLarge, createSceneWatcher, createSceneWorker, lightKey, sunState, uploadScene } from "./daylight-scene.js";

const TARGET_SAMPLES = 64;
// Live frames while the camera moves: one traced pixel per block of CSS pixels.
// Levels run from cheapest to richest. On a GTX 1050 a sample costs about as
// much as halving the block, and block 8 already stalls the raster orbit.
const LIVE_LEVELS = [{block:32,samples:1},{block:16,samples:1},{block:16,samples:2},{block:8,samples:2}];
const LIVE_BUDGET_MS = 33;
const LIVE_SLOW_MS = LIVE_BUDGET_MS*1.25, LIVE_SLOW_FRAMES = 3;
const LIVE_FAST_MS = LIVE_BUDGET_MS*.6, LIVE_FAST_FRAMES = 6;
// At rest, coarse levels sharpen the view before full-resolution accumulation.
// A level is skipped when it has more than half the full-resolution pixels.
const REST_DELAY_MS = 120;
const REST_LEVELS = [{block:4,samples:2}];

// Path-traced Daylight: live frames while moving, refinement at rest. The scene
// snapshot and upload are shared with probe lighting (daylight-scene.js).
// Radiance cache (S9): `getProbes()` returns the probe cascades baked in
// real-time mode ({ key, cascades }) or null; `getProbeCache()` is the user
// setting. The worker ends paths in the probes only under the same light key.
export function createDaylightTracing({ world, models, glazing, sun, clippingPlanes, getPixelLimit, getLivePreview,
  getProbes = () => null, getProbeCache = () => true, onFallback, onTooLarge = () => {} }) {
  const native = world.renderer.three.domElement;
  const canvas = document.createElement("canvas");
  canvas.className = "daylight-refinement";
  canvas.setAttribute("aria-hidden","true");
  const status = document.createElement("span");
  status.hidden = true;
  status.className = "daylight-progress";
  status.setAttribute("role","status");
  native.after(canvas,status);
  // The status keeps its key and values, so a language switch can rewrite it.
  let statusText = null;
  function showStatus(key, fallback, vars) {
    statusText = {key,fallback,vars};
    status.textContent = window.t?.(key,fallback,vars) ??
      fallback.replace(/\{(\w+)\}/g,(m,k) => vars?.[k] ?? m);
    status.hidden = false;
  }
  function relabel() { if (statusText && !status.hidden) showStatus(statusText.key,statusText.fallback,statusText.vars); }
  document.addEventListener("languageLoaded",relabel);
  const context = canvas.getContext("bitmaprenderer");
  let worker, ready = false, stopped = false, version = 0;
  // Display exposure factor from the viewer (S9h). Redisplays, never retraces.
  let exposure = 1;
  let viewKey, timer, generation = 0;
  // Light key of the probe cascades the worker holds.
  let sentProbes = null;
  // Copy of the last image that reached all samples, with the view it shows.
  // A restart without camera motion (same view key) can still save it.
  let finished = null;
  // Generation of the image on screen, and whether it is a live frame.
  // At most one live frame is in flight; a newer view waits as `livePending`.
  let shownGeneration = -1, shownLive = false, liveBusy = false, livePending = false;
  // The chosen live level persists across motions and scene rebuilds.
  let liveLevel = 1, slowStreak = 0, fastStreak = 0;
  // Rest ladder: the level being traced and the ones still to come.
  let restStep = null, restSteps = [], restQueued = false;
  const controls = world.camera.controls;

  function hide() {
    canvas.style.display = "none";
    delete canvas.dataset.live;
    delete canvas.dataset.level;
    shownGeneration = -1;
  }
  // Stop the current refinement. A live frame request also interrupts it,
  // so `pause` is only needed when no live frame follows.
  function interrupt(live) {
    clearTimeout(timer);
    generation++;
    restStep = null;
    restSteps = [];
    restQueued = false;
    canvas.dataset.samples = "0";
    if (!live) {
      hide();
      liveBusy = livePending = false;
      if (ready) worker.postMessage({type:"pause"});
    }
  }
  function viewData() {
    const camera = world.camera.three;
    camera.updateWorldMatrix(true,false);
    const w = native.clientWidth, h = native.clientHeight;
    const scale = Math.min(1,Math.sqrt(getPixelLimit()/Math.max(1,w*h)));
    const light = { ...sunState(sun), planes:clippingPlanes().map(p => [...p.normal.toArray(),p.constant]) };
    return {camera:camera.matrixWorld.toArray(), projection:camera.projectionMatrixInverse.toArray(),
      ...light, width:Math.round(w*scale), height:Math.round(h*scale),
      probeKey:lightKey(light), cache:getProbeCache()};
  }
  // Send the probe cascades once per light key. Structured clone copies them;
  // the viewer keeps its own arrays.
  function syncProbes() {
    const probes = getProbes();
    if (!ready || !probes || probes.key === sentProbes) return;
    worker.postMessage({type:"probe-cache", key:probes.key, cascades:probes.cascades});
    sentProbes = probes.key;
  }
  function observeView() {
    if (stopped) return;
    const view = viewData();
    // Shadow fitting and camera damping can change the last few bits at rest.
    // Subpixel drift must not repeatedly discard the accumulated lighting.
    const key = JSON.stringify(view, (key, value) =>
      typeof value === "number" ? Math.round(value * 1e5) : value);
    if (key === viewKey) return;
    viewKey = key;
    const traceable = ready && view.width && view.height && view.planes.length <= 16;
    // With live preview off, motion hides the traced layer until the rest ladder.
    const live = traceable && getLivePreview();
    interrupt(live);
    if (!traceable) return;
    syncProbes();
    status.hidden = true;
    if (live) requestLive();
    timer = setTimeout(() => {
      showStatus("v3dDaylightRefining","Refining daylight…");
      restSteps = restLadder(view);
      // A rest request would cancel the live frame still in flight. Let it and
      // any pending live frame of this view finish; they show until level one.
      if (liveBusy) restQueued = true;
      else refine();
    },REST_DELAY_MS);
  }
  function restLadder(view) {
    const steps = REST_LEVELS.map(({block,samples}) => ({...view,block,samples,
      width:Math.max(1,Math.round(native.clientWidth/block)),
      height:Math.max(1,Math.round(native.clientHeight/block))}))
      .filter(step => step.width*step.height*2 <= view.width*view.height);
    return [...steps,{...view,samples:TARGET_SAMPLES}];
  }
  // Trace the next rest level. Each level starts its own accumulation.
  function refine() {
    restStep = restSteps.shift();
    worker.postMessage({...restStep,type:"view",generation,diffuseLimit:4});
  }
  // A newer message cancels the worker's current frame. Sending one per camera
  // update would cancel every frame, so requests coalesce while one is busy.
  function requestLive() {
    if (liveBusy) { livePending = true; return; }
    const {block,samples} = LIVE_LEVELS[liveLevel];
    const view = viewData();
    view.width = Math.max(1,Math.round(native.clientWidth/block));
    view.height = Math.max(1,Math.round(native.clientHeight/block));
    liveBusy = true;
    livePending = false;
    worker.postMessage({...view,type:"live",generation,diffuseLimit:4,samples,block});
  }
  // Step to a cheaper level after a few slow frames, a richer one after a run
  // of fast frames. Outliers such as a first shader compile are ignored.
  function adaptLive(ms) {
    if (!(ms < 250)) return;
    slowStreak = ms > LIVE_SLOW_MS ? slowStreak+1 : 0;
    fastStreak = ms < LIVE_FAST_MS ? fastStreak+1 : 0;
    const step = slowStreak >= LIVE_SLOW_FRAMES ? -1 : fastStreak >= LIVE_FAST_FRAMES ? 1 : 0;
    if (!step) return;
    liveLevel = Math.min(LIVE_LEVELS.length-1,Math.max(0,liveLevel+step));
    slowStreak = fastStreak = 0;
  }
  function motion() { viewKey = null; observeView(); }
  function failure(error) {
    if (stopped) return;
    dispose();
    onFallback(error);
  }
  async function build(scene) {
    const current = ++version;
    interrupt(false);
    worker?.terminate();
    ready = false;
    sentProbes = null;
    finished = null;
    if (!scene.some(s => s.visible.length)) { status.hidden = true; return; }
    showStatus("v3dDaylightPreparing","Preparing daylight…");
    const task = createSceneWorker();
    worker = task;
    task.onerror = event => { if (version === current) failure(Error(event.message)); };
    task.onmessage = ({data}) => {
      if (version !== current || stopped) { data.image?.close(); return; }
      if (data.type === "failed") { failure(Error(data.reason)); return; }
      if (data.type === "ready") {
        ready = true;
        canvas.dataset.scene = JSON.stringify(data);
        if (exposure !== 1) task.postMessage({type:"exposure",value:exposure});
        motion();
      } else if (data.type === "image") {
        if (data.live) {
          liveBusy = false;
          adaptLive(data.gpuMs);
          if (livePending) requestLive();
          else if (restQueued) { restQueued = false; refine(); }
        }
        // Live frames may trail the camera by a frame, but never replace a
        // newer image or a rest image of the same view.
        const current = data.live
          ? data.generation > shownGeneration || (data.generation === shownGeneration && shownLive)
          : data.generation === generation;
        if (!current) { data.image.close(); return; }
        canvas.width = data.image.width;
        canvas.height = data.image.height;
        context.transferFromImageBitmap(data.image);
        canvas.style.display = "block";
        shownGeneration = data.generation;
        shownLive = data.live;
        if (data.live) {
          canvas.dataset.live = String(data.block);
          delete canvas.dataset.level;
          return;
        }
        delete canvas.dataset.live;
        // Coarse rest levels keep `data-samples` at 0, so it still means full-resolution samples.
        if (data.block) {
          canvas.dataset.level = String(data.block);
          if (data.count === restStep?.samples) refine();
          else task.postMessage({type:"presented",generation});
          return;
        }
        delete canvas.dataset.level;
        canvas.dataset.samples = String(data.count);
        canvas.dataset.cached = String(!!data.cached);
        if (data.count === TARGET_SAMPLES) { keepFinished(); status.hidden = true; return; }
        showStatus("v3dDaylightRefiningProgress","Refining daylight {count}/{total}",{count:data.count,total:TARGET_SAMPLES});
        task.postMessage({type:"presented",generation});
      } else if (data.type === "empty") {
        status.hidden = true;
      }
    };
    await uploadScene(task, scene, glazing, () => version === current);
  }
  // Over the budget: stop this build, say so, and wait for a smaller scene
  // (section box, hidden items). The watcher stays on.
  function tooLarge(error) {
    worker?.terminate();
    worker = null;
    ready = false;
    showStatus("v3dDaylightTooLargeTrace","Too large to path trace. Use a section box to reduce the area.");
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
  function refreshScene() { if (!stopped) sceneWatcher.refresh(); }
  const resize = new ResizeObserver(observeView);
  function dispose() {
    stopped = true;
    clearTimeout(timer);
    sceneWatcher.dispose();
    version++;
    worker?.terminate();
    worker = null;
    ready = false;
    resize.disconnect();
    document.removeEventListener("languageLoaded",relabel);
    controls.removeEventListener("update",observeView);
    controls.removeEventListener("controlstart",motion);
    canvas.remove();
    status.remove();
  }
  if (!context || typeof OffscreenCanvas === "undefined") {
    failure(Error("Offscreen rendering unavailable"));
    return null;
  }
  resize.observe(native);
  controls.addEventListener("update",observeView);
  controls.addEventListener("controlstart",motion);
  refreshScene();
  function keepFinished() {
    finished ??= { canvas:document.createElement("canvas") };
    finished.canvas.width = canvas.width;
    finished.canvas.height = canvas.height;
    finished.canvas.getContext("2d").drawImage(canvas,0,0);
    finished.samples = TARGET_SAMPLES;
    finished.key = viewKey;
  }
  // The traced image for this view: the full-resolution image on screen
  // (samples so far), else the finished copy of the same view, else null.
  function image() {
    const samples = Number(canvas.dataset.samples);
    const onScreen = canvas.style.display === "block" && !canvas.dataset.live && !canvas.dataset.level && samples > 0;
    if (onScreen && !(finished?.key === viewKey && samples < finished.samples)) return { canvas, samples };
    return finished && finished.key === viewKey ? { canvas:finished.canvas, samples:finished.samples } : null;
  }
  function setExposure(value) {
    if (Math.abs(value-exposure) < 1e-3) return;
    exposure = value;
    if (worker && ready) worker.postMessage({type:"exposure",value});
  }
  return { observeView,refreshScene,dispose,image,setExposure };
}

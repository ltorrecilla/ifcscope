import * as THREE from "three";
import { classifyDaylightGlazing } from "./daylight-glazing.js";
import { createDaylightTracing } from "./daylight-tracing.js";
import { createDaylightProbeLight } from "./daylight-probe-light.js";
import { createProbeShading } from "./daylight-probe-shading.js";
import { createExposureMeter } from "./daylight-exposure.js";
import { exposureFactor } from "./daylight-grade.js";
import { createViewerBvh } from "./daylight-viewer-bvh.js";
import { createDaylightReflections, createReflectionComposite } from "./daylight-reflections.js";
import { cssColor, linearToSrgb, skyPalette, skyRadiance, sunAltitude } from "./daylight-sky.js";

// Simplified LOD strips are unlit lines. A light grey matches the shaded
// white walls better than the white finish itself.
const LOD_GREY = new THREE.Color(0xc9c8c3);

// One environment supplies both the visible sky and its reflection in the panes.
// In real-time mode `composite` swaps the painted sky for traced reflections.
function createFinishes(composite, skyScale) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  function skyTexture() {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.mapping = THREE.EquirectangularReflectionMapping;
    return texture;
  }
  // The sky follows the sun altitude (S9f). Repaint only when the warmth changes.
  // three.js caches the cube map made from an equirectangular texture per
  // texture and ignores `needsUpdate`, so each repaint gets a new texture.
  let painted = null, finishes = null;
  function paintSky(palette) {
    const key = Math.round(palette.warmth * 200);
    if (key === painted) return;
    painted = key;
    // Equirectangular rows, top = straight up. The traced sky radiance is
    // scaled so the real-time tone curve shows it as the path tracer does (S9g).
    for (let row = 0; row < canvas.height; row++) {
      const y = Math.cos(Math.PI * (row + 0.5) / canvas.height);
      ctx.fillStyle = cssColor(linearToSrgb(skyRadiance(y, palette).map(c => c * skyScale)));
      ctx.fillRect(0, row, canvas.width, 1);
    }
    if (!finishes) return;
    finishes.environment.dispose();
    finishes.environment = finishes.glass.envMap = skyTexture();
  }
  paintSky(skyPalette(90));
  const environment = skyTexture();
  const white = new THREE.MeshStandardMaterial({
    color: 0xf0efe9, metalness: 0, roughness: 0.96, side: THREE.DoubleSide,
  });
  const glass = new THREE.MeshPhongMaterial({
    color: 0xbed6e4, envMap: environment, combine: THREE.MixOperation, reflectivity: 0.90,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, shininess: 80,
  });
  glass.forceSinglePass = true;
  glass.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      float eyeCos = abs(dot(normal, isOrthographic ? vec3(0., 0., 1.) : normalize(vViewPosition)));
      diffuseColor.a = mix(0.13, 0.86, pow(1.0 - clamp(eyeCos, 0.0, 1.0), 3.0));
      #include <opaque_fragment>`);
    composite.patch(shader);
  };
  finishes = { environment, white, glass, paintSky };
  return finishes;
}

// Intersect the worker's current visible groups with the product ranges.
// A hidden native group never makes its replacement window visible.
function tileDraws(tile, ranges) {
  const materials = tile.material;
  const groups = Array.isArray(materials) ? tile.geometry.groups :
    [{ start: 0, count: tile.geometry.index.count, materialIndex: 0 }];
  const matte = [];
  const products = new Set();
  const limit = tile.geometry.index.count;
  for (const group of groups) {
    const material = Array.isArray(materials) ? materials[group.materialIndex] : materials;
    if (!material?.visible) continue;
    let cursor = Math.max(group.start, tile.geometry.drawRange.start);
    const end = Math.min(limit, group.start + group.count,
      tile.geometry.drawRange.start + tile.geometry.drawRange.count);
    for (const range of ranges) {
      if (range.end <= cursor) continue;
      if (range.start >= end || cursor >= end) break;
      if (cursor < range.start) matte.push({ start: cursor, count: range.start - cursor, materialIndex: 0 });
      products.add(range.product);
      cursor = Math.max(cursor, range.end);
    }
    if (cursor < end) matte.push({ start: cursor, count: end - cursor, materialIndex: 0 });
  }
  return { matte, products };
}

function productMesh(part, material, glass) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
  if (part.indices) geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
  if (part.normals?.length === part.positions.length) {
    geometry.setAttribute("normal", new THREE.BufferAttribute(part.normals, 3, true));
  } else geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(part.transform);
  mesh.castShadow = !glass;
  mesh.receiveShadow = !glass;
  return mesh;
}

/** Owns preview resources for one model. Native tiles and buffers remain worker-owned. */
function trackModel(model, finishes, glazing, changed, failed) {
  const root = new THREE.Group();
  root.name = "Daylight windows";
  root.matrixAutoUpdate = false;
  const products = new Map();
  let ranges = new WeakMap();
  let disposed = false;
  let indexing = false;
  let dirty = false;
  let timer;

  // Compare tile identity across each asynchronous lookup. A recycled tile ID
  // must never inherit the previous tile's index ranges.
  async function indexTiles() {
    if (disposed || indexing || !products.size) return;
    indexing = true;
    dirty = false;
    try {
      const snapshot = new Map(model.tiles);
      const next = new Map();
      const ids = [...products.keys()];
      for (let i = 0; i < ids.length && !disposed; i += 24) {
        await Promise.all(ids.slice(i, i + 24).map(async id => {
          const chunks = await model.getItemDrawChunks([id]);
          for (const chunk of chunks) {
            const tile = snapshot.get(chunk.tileId);
            if (!tile || tile !== model.tiles.get(chunk.tileId)) continue;
            if (!next.has(tile)) next.set(tile, []);
            for (let j = 0; j < chunk.position.length; j++) {
              const start = chunk.position[j];
              next.get(tile).push({ start, end: start + chunk.size[j], product: products.get(id) });
            }
          }
        }));
      }
      if (disposed) return;
      for (const entries of next.values()) entries.sort((a, b) => a.start - b.start);
      ranges = new WeakMap(next);
      changed();
    } catch (error) { if (!disposed) failed(error); }
    finally {
      indexing = false;
      if (dirty && !disposed) schedule();
    }
  }

  function schedule() {
    dirty = true;
    if (disposed || indexing || timer || !products.size) return;
    timer = setTimeout(() => { timer = null; void indexTiles(); }, 24);
  }

  async function prepare() {
    const panes = await glazing(model);
    const ids = [...panes.keys()];
    for (let i = 0; i < ids.length && !disposed; i += 32) {
      const batch = await model.getItemsGeometry(ids.slice(i, i + 32));
      if (disposed) return;
      for (const parts of batch) {
        if (!parts.length) continue;
        const id = parts[0].localId;
        const product = new THREE.Group();
        product.userData.localId = id;
        product.visible = false;
        for (const part of parts) {
          const glass = panes.get(id).has(part.sampleId);
          product.add(productMesh(part, glass ? finishes.glass : finishes.white, glass));
        }
        root.add(product);
        products.set(id, product);
      }
    }
    schedule();
  }

  model.tiles.onItemSet.add(schedule);
  void prepare().catch(error => { if (!disposed) failed(error); });
  return {
    root,
    get ranges() { return ranges; },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      model.tiles.onItemSet.remove(schedule);
      root.removeFromParent();
      root.traverse(obj => obj.geometry?.dispose());
      products.clear();
      ranges = new WeakMap();
    },
  };
}

/** Applies appearance only inside a viewer render. Picking, export and subsequent
 * classifier updates continue to see the original tile materials and groups. */
export function createDaylightPreview({ world, hemiLight, sunLights, models, clippingPlanes, getPixelLimit, getLivePreview,
  getProbeCache = () => true, scansGlazing = () => true, skyScale = 1, fillScale = 1, muteLights = [], getExposure = () => ({ auto: false, ev: 0 }), onError, onFallback, onTooLarge = () => {}, shadowChanged }) {
  const scene = world.scene.three;
  const tracked = new Map();
  let cache = new WeakMap();
  const originalSkyColor = new THREE.Color();
  const originalGroundColor = new THREE.Color();
  const skyDirection = new THREE.Vector3(), sunTint = new THREE.Color();
  let finishes = null;
  let frame = null;
  let whiteArray;
  let tracing;
  // Real-time mode only: the probe baker. Its atlases shade the white material.
  let probeLight = null, probeShading = null;
  // Real-time mode only: the scene BVH on the viewer context and the glass
  // reflections traced with it. `composite` feeds the glass shader.
  let viewerBvh = null, reflections = null, composite = null;
  // Auto exposure (S9h): metered after each frame, applied as a factor on the
  // tone-curve exposure inside the frame only, so leaving restores the preset.
  let exposureMeter = null;
  const renderer = world.renderer.three;
  // Delivered probe cascades and the light key of their bake round, kept for
  // the path tracer's radiance cache (S9). A scene change drops them.
  const probeCascades = new Map();
  let probeCascadeKey = null;
  function dropProbeCascades() { probeCascades.clear(); probeCascadeKey = null; }
  function probesForTracing() {
    const cascades = ["far", "near"].map(name => probeCascades.get(name)).filter(Boolean);
    return cascades.length ? { key: probeCascadeKey, cascades } : null;
  }
  // Glass is looked for only in models `scansGlazing` accepts (architectural
  // disciplines); others stay matte white. Decided once per model.
  let classified = new WeakMap();
  function glazing(model) {
    if (!classified.has(model))
      classified.set(model, scansGlazing(model) ? classifyDaylightGlazing(model) : Promise.resolve(new Map()));
    return classified.get(model);
  }
  const redraw = () => { world.renderer.needsUpdate = true; };
  function geometryChanged() { shadowChanged(); redraw(); }

  function syncModels() {
    dropProbeCascades();
    if (!finishes) return;
    const live = new Set(models());
    for (const [model, entry] of tracked) {
      if (live.has(model)) continue;
      tracked.delete(model);
      entry.dispose();
    }
    for (const model of live) {
      if (!tracked.has(model)) tracked.set(model, trackModel(model, finishes, glazing, geometryChanged, onError));
    }
    tracing?.refreshScene();
    probeLight?.refreshScene();
    redraw();
  }

  function before() {
    if (!finishes || frame) return;
    tracing?.observeView();
    probeLight?.observeLight();
    frame = { background: scene.background, sun: sunLights.map(light => light.intensity),
      sunColor: sunLights.map(light => light.color.clone()), hemi: hemiLight.intensity,
      muted: muteLights.map(light => light.intensity), tiles: [], lod: new Map(),
      exposure: renderer.toneMappingExposure };
    const { auto, ev } = getExposure();
    const factor = exposureFactor(exposureMeter?.gain ?? 1, auto, ev);
    renderer.toneMappingExposure *= factor;
    tracing?.setExposure(factor);
    // The tracer has no camera light, and its sky fill is weaker than the
    // viewer's preset fill on its tone curve (S9g). Baked probes replace the fill.
    hemiLight.intensity *= fillScale;
    for (const light of muteLights) light.intensity = 0;
    const sun = sunLights[0];
    const palette = skyPalette(sunAltitude(skyDirection.subVectors(sun.position, sun.target.position).normalize().y));
    finishes.paintSky(palette);
    scene.background = finishes.environment;
    originalSkyColor.copy(hemiLight.color);
    originalGroundColor.copy(hemiLight.groundColor);
    hemiLight.color.setRGB(...palette.hemiSky, THREE.SRGBColorSpace);
    hemiLight.groundColor.setRGB(...palette.hemiGround, THREE.SRGBColorSpace);
    // Keep both sun cascades in step with the user's solar angle and intensity.
    // A low sun warms (S9f); the tint is linear like the traced sun.
    for (const light of sunLights) {
      light.intensity *= 1.35;
      light.color.multiply(sunTint.setRGB(...palette.sunTint, THREE.LinearSRGBColorSpace));
    }
    const planes = clippingPlanes();
    const roots = [];
    finishes.white.clippingPlanes = finishes.glass.clippingPlanes = planes;
    for (const [model, entry] of tracked) {
      if (!model.object.parent || !model.object.visible) continue;
      for (const product of entry.root.children) product.visible = false;
      model.object.updateWorldMatrix(true, false);
      entry.root.matrix.copy(model.object.matrixWorld);
      entry.root.matrixWorldNeedsUpdate = true;
      scene.add(entry.root);
      roots.push(entry.root);
      for (const tile of model.tiles.values()) {
        if (!tile.visible || !tile.parent) continue;
        const materials = tile.material;
        // LOD tiles (line geometry, no normals) keep their geometry; only their
        // flat colour turns grey for this frame. Materials may be shared.
        if ((Array.isArray(materials) ? materials[0] : materials)?.isLodMaterial) {
          for (const material of Array.isArray(materials) ? materials : [materials]) {
            if (!material?.isLodMaterial || frame.lod.has(material)) continue;
            frame.lod.set(material, material.lodColor);
            material.lodColor = LOD_GREY;
          }
          continue;
        }
        if (!tile.geometry?.index || !tile.geometry.attributes.normal) continue;
        const groups = tile.geometry.groups;
        const ranges = entry.ranges.get(tile);
        let plan = cache.get(tile);
        if (!plan || plan.groups !== groups || plan.materials !== materials || plan.ranges !== ranges ||
            plan.start !== tile.geometry.drawRange.start || plan.count !== tile.geometry.drawRange.count) {
          plan = { groups, materials, ranges, start: tile.geometry.drawRange.start,
            count: tile.geometry.drawRange.count, ...tileDraws(tile, ranges ?? []) };
          cache.set(tile, plan);
        }
        for (const product of plan.products) product.visible = true;
        frame.tiles.push({ tile, groups, materials });
        tile.geometry.groups = plan.matte;
        tile.material = whiteArray;
      }
    }
    // After the window products are placed: their glass is what reflects.
    reflections?.render({ camera: world.camera.three, roots, planes });
  }

  function after() {
    if (!frame) return;
    for (const { tile, groups, materials } of frame.tiles) {
      tile.material = materials;
      tile.geometry.groups = groups;
    }
    for (const [material, color] of frame.lod) material.lodColor = color;
    for (const entry of tracked.values()) entry.root.removeFromParent();
    scene.background = frame.background;
    renderer.toneMappingExposure = frame.exposure;
    hemiLight.color.copy(originalSkyColor);
    hemiLight.groundColor.copy(originalGroundColor);
    hemiLight.intensity = frame.hemi;
    muteLights.forEach((light, index) => { light.intensity = frame.muted[index]; });
    sunLights.forEach((light, index) => {
      light.intensity = frame.sun[index];
      light.color.copy(frame.sunColor[index]);
    });
    frame = null;
  }

  // First after-render handler: overlays drawn after the frame (gizmo,
  // selection) keep the normal exposure. The frame's own `after` runs later.
  function restoreExposure() {
    if (frame) renderer.toneMappingExposure = frame.exposure;
  }

  // After a viewer frame: restore, then meter the finished image (auto only).
  // Real-time only: under a traced image the raster has no probe light, so
  // path tracing keeps the gain metered last in real-time (S9h).
  function afterFrame() {
    const rendered = !!frame;
    after();
    if (rendered && exposureMeter && !tracing && getExposure().auto) exposureMeter.meter();
  }

  function currentMode() {
    if (!finishes) return "off";
    return tracing ? "path-traced" : "real-time";
  }

  // Probe light failures leave real-time Daylight on its hemisphere light.
  function startProbeLight() {
    viewerBvh = createViewerBvh(world.renderer.three);
    reflections = createDaylightReflections({ renderer: world.renderer.three, viewerBvh, probes: probeShading,
      glass: finishes.glass, white: finishes.white, sun: sunLights[0], hemiLight,
      shadowLight: sunLights[1], composite });
    probeLight = createDaylightProbeLight({
      world, models, glazing, sun: sunLights[0], clippingPlanes,
      onData(data, key) {
        if (data.cascade === "far") probeCascades.clear();
        probeCascades.set(data.cascade, data);
        probeCascadeKey = key;
        try { probeShading.setData(data); } catch (error) { console.warn("[Daylight] probe light", error); }
        redraw();
      },
      onClear() { probeShading.clear(); dropProbeCascades(); redraw(); },
      onBvh(data) { if (data) viewerBvh.setData(data); else viewerBvh.clear(); },
      onTooLarge(error) { onTooLarge("real-time", error); },
      onError(error) {
        probeLight = null;
        probeShading?.clear();
        dropProbeCascades();
        viewerBvh?.clear();
        console.warn("[Daylight] probe light", error);
      },
    });
  }

  // Both modes share the raster materials and model tracking. The path-traced
  // mode owns a tracing worker; real-time mode owns a probe-baking worker.
  function setMode(mode) {
    if (mode === currentMode()) return;
    const entering = !finishes;
    if (entering) {
      composite = createReflectionComposite();
      finishes = createFinishes(composite, skyScale);
      whiteArray = [finishes.white];
      probeShading = createProbeShading(finishes.white);
      exposureMeter = createExposureMeter(renderer, redraw);
      world.renderer.onBeforeUpdate.add(before);
      world.renderer.onAfterUpdate.add(afterFrame);
      world.renderer.onAfterUpdate.handlers.unshift(restoreExposure);
      syncModels();
    }
    if (mode === "path-traced") {
      tracing = createDaylightTracing({
        world, models, glazing, sun: sunLights[0], clippingPlanes, getPixelLimit, getLivePreview,
        getProbes: probesForTracing, getProbeCache,
        onTooLarge(error) { onTooLarge("path-traced", error); },
        onFallback(error) {
          tracing = null;
          onFallback(error);
        },
      });
    } else {
      tracing?.dispose();
      tracing = null;
    }
    if (mode === "real-time") startProbeLight();
    else {
      probeLight?.dispose();
      probeLight = null;
      probeShading.clear();
      reflections?.dispose();
      reflections = null;
      viewerBvh?.dispose();
      viewerBvh = null;
    }
    if (mode === "off") {
      after();
      dropProbeCascades();
      classified = new WeakMap();
      world.renderer.onBeforeUpdate.remove(before);
      world.renderer.onAfterUpdate.remove(afterFrame);
      world.renderer.onAfterUpdate.remove(restoreExposure);
      exposureMeter.dispose();
      exposureMeter = null;
      for (const entry of tracked.values()) entry.dispose();
      tracked.clear();
      cache = new WeakMap();
      probeShading.dispose();
      probeShading = null;
      for (const resource of Object.values(finishes)) resource.dispose?.();
      finishes = null;
      composite = null;
      whiteArray = null;
    }
    if (entering || mode === "off") geometryChanged();
    else redraw();
  }
  // Exposure settings changed: auto off drops the metered gain.
  function exposureChanged() {
    if (!getExposure().auto) exposureMeter?.reset();
    redraw();
  }
  return { setMode, syncModels, exposureChanged, refreshVisibility:() => { dropProbeCascades(); tracing?.refreshScene(); probeLight?.refreshScene(); }, get mode() { return currentMode(); }, tracedImage:() => tracing?.image() ?? null, get viewerBvh() { return viewerBvh; }, get reflections() { return reflections; } };
}

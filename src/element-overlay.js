// Element overlay: draws chosen elements as translucent colour fills, on top
// of the scene and visible through other geometry, with an optional
// screen-space outline. Created 2026-11-25 as selection-overlay.js
// (.claude/selection-outline-plan.md); generalised 2026-11-26 for IDS and
// QCheck results (P12, .claude/ifcscope-update-plan.md section 12e).
//
// Why an overlay: painting into the model (setColor/highlight) rebatches
// fragment tiles and fights classifier, filter and clash colours. This
// module never touches the model. It only reads it.
//
// How it draws, once per frame while anything is shown:
//   1. model.getItemDrawChunks(ids) gives index ranges per fragment tile.
//   2. One proxy mesh per tile and channel shares the tile's GPU buffers and
//      draws only those ranges (the technique the That Open Outliner uses).
//   3. The proxies render into an offscreen RGBA mask: one channel each
//      (r, g, b, a), so up to four colours cost one mask.
//   4. One full-screen quad reads the mask: the first channel present wins
//      the fill colour; channel 0 can also get an outline at its edge.
// Nothing is drawn, and the mask is released, while nothing is shown.
// Items hidden with model.setVisible() are skipped (P12b, 2026-11-26);
// the host calls refreshVisibility() after every visibility change.
//
// Ownership: this module owns the proxies, the mask target and the quad.
// Fragment tiles, their geometry buffers and the models belong to fragments.
// Proxy geometry must therefore NEVER be disposed: BufferGeometry.dispose()
// would free the GPU buffers of the tile it aliases.

export const MAX_CHANNELS = 4;
const MAX_OUTLINE_PX = 8; // shader loop bound; thickness is clamped to it

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// Fill: the first mask channel present picks the colour (priority order).
// Outline (optional): outside channel 0 but within `radius` px of it.
// Eight directions per ring keep the cost bounded (radius x 8 reads).
const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tMask;
uniform vec2 texel;
uniform float radius;
uniform bool outlineOn;
uniform vec3 fillColor[${MAX_CHANNELS}];
uniform float fillOpacity[${MAX_CHANNELS}];
uniform vec3 outlineColor;
varying vec2 vUv;
void main() {
  vec4 m = texture2D(tMask, vUv);
  if (m.r > 0.5) { gl_FragColor = vec4(fillColor[0], fillOpacity[0]); return; }
  if (m.g > 0.5) { gl_FragColor = vec4(fillColor[1], fillOpacity[1]); return; }
  if (m.b > 0.5) { gl_FragColor = vec4(fillColor[2], fillOpacity[2]); return; }
  if (m.a > 0.5) { gl_FragColor = vec4(fillColor[3], fillOpacity[3]); return; }
  if (!outlineOn) discard;
  float hit = 0.0;
  for (int i = 1; i <= ${MAX_OUTLINE_PX}; i++) {
    float d = float(i);
    if (d > radius) break;
    for (int k = 0; k < 8; k++) {
      float a = float(k) * 0.7853982;
      hit = max(hit, texture2D(tMask, vUv + vec2(cos(a), sin(a)) * d * texel).r);
    }
  }
  if (hit < 0.5) discard;
  gl_FragColor = vec4(outlineColor, 1.0);
}`;

/**
 * Creates an element overlay. All engine access is injected; nothing is
 * imported from main.js.
 *
 * @param {object} opts
 * @param {object} opts.THREE            three.js namespace.
 * @param {object} opts.renderer         THREE.WebGLRenderer that draws the canvas.
 * @param {() => object} opts.getCamera  Current camera (it changes with projection).
 * @param {() => object[]} [opts.getClipPlanes] Active world-space clip planes.
 * @param {() => object} opts.getStyle   Read on every render:
 *        { channels: [{ color, opacity }] (up to 4, index = priority),
 *          outline: null | { color, thickness } (outlines channel 0) }.
 * @param {() => void} [opts.onChange]   Asks the host for a new frame.
 * @param {(err: unknown) => void} [opts.onError] Background rebuild failures.
 */
export function createElementOverlay({
  THREE, renderer, getCamera, getClipPlanes = () => [], getStyle,
  onChange = () => {}, onError = (err) => console.warn("[ElementOverlay]", err),
}) {
  const maskScene = new THREE.Scene(); // private: never raycast, fitted or edge-detected
  // One mask material per channel. MAX blending merges overlapping
  // channels; rgb channels write alpha 0, the alpha channel writes only alpha.
  const maskMaterials = [
    [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1],
  ].map(([r, g, b, a]) => new THREE.MeshBasicMaterial({
    color: new THREE.Color(r, g, b),
    opacity: a,
    transparent: true,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    blendEquationAlpha: THREE.MaxEquation,
  }));
  const quadMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tMask: { value: null },
      texel: { value: new THREE.Vector2() },
      radius: { value: 2 },
      outlineOn: { value: false },
      fillColor: { value: Array.from({ length: MAX_CHANNELS }, () => new THREE.Vector3()) },
      fillOpacity: { value: new Array(MAX_CHANNELS).fill(0) },
      outlineColor: { value: new THREE.Vector3() },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), quadMaterial);
  quad.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(quad);
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  let maskTarget = null;
  let requestSeq = 0; // increases on every setModel(), across all models and states
  const size = new THREE.Vector2();
  const tmpColor = new THREE.Color();
  const tmpRgb = { r: 0, g: 0, b: 0 };
  const saved = { viewport: new THREE.Vector4(), scissor: new THREE.Vector4(), clear: new THREE.Color() };

  /**
   * Shown models.
   * @type {Map<object, { groups: number[][], request: number, unbind: () => void, timer: any }>}
   */
  const shown = new Map();
  /** One entry per (tile, channel): { model, tile, channel, proxy, geometry, index } */
  const proxies = new Map();
  const proxyKey = (tile, channel) => tile.uuid + "|" + channel;

  function removeProxy(key) {
    const entry = proxies.get(key);
    if (!entry) return;
    entry.proxy.removeFromParent(); // geometry deliberately not disposed
    proxies.delete(key);
  }

  function removeModelProxies(model) {
    for (const [key, entry] of [...proxies]) if (entry.model === model) removeProxy(key);
  }

  // Proxy geometry: the tile's own attributes and index, limited by groups.
  function buildProxyGeometry(tile, chunk) {
    const src = tile.geometry;
    const geometry = new THREE.BufferGeometry();
    geometry.attributes = src.attributes;
    if (src.index) geometry.setIndex(src.index);
    geometry.boundingBox = src.boundingBox;
    geometry.boundingSphere = src.boundingSphere;
    for (let i = 0; i < chunk.position.length; i++) {
      geometry.addGroup(chunk.position[i], chunk.size[i], 0);
    }
    return geometry;
  }

  // Tiles swap with LOD and culling; rebuild that model once the burst settles.
  function scheduleRebuild(model) {
    const state = shown.get(model);
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      rebuildModel(model, state.request).catch(onError);
    }, 30);
  }

  function bindTiles(model) {
    const tiles = model?.tiles;
    if (!tiles?.onItemSet?.add) return () => {};
    const handler = () => scheduleRebuild(model);
    tiles.onItemSet.add(handler);
    tiles.onItemDeleted?.add?.(handler);
    return () => {
      tiles.onItemSet.remove?.(handler);
      tiles.onItemDeleted?.remove?.(handler);
    };
  }

  // Items hidden with model.setVisible(ids, false) keep their draw chunks
  // and fire no tile event, so visibility is checked here on every rebuild.
  // Models without getVisible() show every id.
  async function visibleOnly(model, ids) {
    if (!ids.length || typeof model.getVisible !== "function") return ids;
    const flags = await model.getVisible(ids);
    if (!Array.isArray(flags) || flags.length !== ids.length) return ids;
    return ids.filter((_, i) => flags[i] !== false);
  }

  // Replaces one model's proxies with the current draw chunks of its groups.
  async function rebuildModel(model, forRequest) {
    const state = shown.get(model);
    if (!state || state.request !== forRequest) return;
    let results;
    try {
      results = await Promise.all(state.groups.map(async (ids) => {
        const visible = await visibleOnly(model, ids);
        return visible.length ? model.getItemDrawChunks(visible) : [];
      }));
    } catch (err) {
      if (shown.get(model)?.request !== forRequest) return;
      removeModelProxies(model); // model disposed or not ready: nothing, not stale geometry
      releaseIfIdle();
      onChange();
      throw err;
    }
    if (shown.get(model)?.request !== forRequest) return; // a newer call won

    const keep = new Set();
    results.forEach((chunks, channel) => {
      for (const chunk of chunks) {
        const tile = model.tiles?.get?.(chunk.tileId);
        if (!tile?.geometry || !chunk.position?.length) continue;
        const key = proxyKey(tile, channel);
        keep.add(key);
        removeProxy(key); // chunk ranges may have changed: rebuild groups
        const geometry = buildProxyGeometry(tile, chunk);
        const proxy = new THREE.Mesh(geometry, [maskMaterials[channel]]);
        proxy.matrixAutoUpdate = false;
        proxy.matrixWorldAutoUpdate = false;
        proxy.frustumCulled = false;
        proxy.matrixWorld.copy(tile.matrixWorld);
        maskScene.add(proxy);
        proxies.set(key, { model, tile, channel, proxy, geometry: tile.geometry, index: tile.geometry.index });
      }
    });
    for (const [key, entry] of [...proxies]) {
      if (entry.model === model && !keep.has(key)) removeProxy(key);
    }
    releaseIfIdle();
    onChange();
  }

  // A tile drawn by a hidden model, or removed from the scene, must not show.
  function tileVisible(tile) {
    if (!tile.parent) return false;
    for (let o = tile; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  // Keeps proxies in step with their tiles; a tile whose buffers were
  // replaced in place gets its model rebuilt on the next settle.
  function syncProxies() {
    let anyVisible = false;
    const stale = new Set();
    for (const entry of proxies.values()) {
      const { tile, proxy } = entry;
      if (tile.geometry !== entry.geometry || tile.geometry?.index !== entry.index) {
        proxy.visible = false;
        stale.add(entry.model);
        continue;
      }
      const visible = tileVisible(tile);
      proxy.visible = visible;
      if (visible) {
        proxy.matrixWorld.copy(tile.matrixWorld); // follows model moves
        anyVisible = true;
      }
    }
    for (const model of stale) if (!shown.get(model)?.timer) scheduleRebuild(model);
    return anyVisible;
  }

  function toOutputRgb(value, target) {
    tmpColor.set(value);
    if (THREE.SRGBColorSpace && typeof tmpColor.getRGB === "function") {
      tmpColor.getRGB(tmpRgb, THREE.SRGBColorSpace);
      target.set(tmpRgb.r, tmpRgb.g, tmpRgb.b);
    } else {
      target.set(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  }

  function ensureMaskTarget(width, height) {
    if (maskTarget && maskTarget.width === width && maskTarget.height === height) return;
    maskTarget?.dispose();
    maskTarget = new THREE.WebGLRenderTarget(width, height, {
      depthBuffer: false,
      samples: 4, // antialiased mask edge
    });
  }

  // The mask costs a full-resolution multisampled target: free it when idle.
  function releaseIfIdle() {
    if (proxies.size || !maskTarget) return;
    maskTarget.dispose();
    maskTarget = null;
  }

  /**
   * Shows `groups` of `model`, replacing that model's previous groups.
   * groups[i] = local ids drawn in channel i (index = priority, max 4).
   * Other models are left as they are. Resolves once built (or superseded);
   * rejects when the model cannot report draw chunks (it then shows nothing).
   */
  async function setModel(model, groups) {
    const clean = Array.from(groups || []).slice(0, MAX_CHANNELS)
      .map((ids) => Array.from(ids || []));
    if (!model || !clean.some((ids) => ids.length)) { clearModel(model); return; }
    let state = shown.get(model);
    if (!state) {
      state = { groups: clean, request: 0, unbind: bindTiles(model), timer: null };
      shown.set(model, state);
    }
    state.groups = clean;
    // One counter for the whole overlay (Q4, 2026-11-30): a rebuild started
    // before clearModel() must never match the request of a newer state.
    state.request = ++requestSeq;
    await rebuildModel(model, state.request);
  }

  /** Stops showing one model and drops every reference to it. */
  function clearModel(model) {
    const state = shown.get(model);
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    state.unbind();
    shown.delete(model);
    const had = [...proxies.values()].some((e) => e.model === model);
    removeModelProxies(model);
    releaseIfIdle();
    if (had) onChange();
  }

  /** Stops showing every model. */
  function clear() {
    for (const model of [...shown.keys()]) clearModel(model);
  }

  /**
   * Rebuilds every shown model after a visibility change (debounced like
   * tile events). Call after model.setVisible(); hiding fires no tile event.
   */
  function refreshVisibility() {
    for (const model of shown.keys()) scheduleRebuild(model);
  }

  /**
   * Draws the overlay over the current canvas content. Call after the scene
   * render (renderer.onAfterUpdate). Restores every renderer state it changes.
   */
  function render() {
    if (!proxies.size) return;
    const camera = getCamera?.();
    if (!camera || !syncProxies()) return;

    renderer.getDrawingBufferSize(size);
    if (!size.x || !size.y) return;
    ensureMaskTarget(size.x, size.y);

    const style = getStyle() || {};
    const channels = style.channels || [];
    const outline = style.outline || null;
    const u = quadMaterial.uniforms;
    u.tMask.value = maskTarget.texture;
    u.texel.value.set(1 / size.x, 1 / size.y);
    for (let i = 0; i < MAX_CHANNELS; i++) {
      const ch = channels[i];
      toOutputRgb(ch?.color ?? 0x000000, u.fillColor.value[i]);
      u.fillOpacity.value[i] = ch ? ch.opacity : 0;
    }
    u.outlineOn.value = !!outline;
    if (outline) {
      const pixelRatio = renderer.getPixelRatio?.() || 1;
      u.radius.value = Math.min(MAX_OUTLINE_PX, Math.max(1, outline.thickness * pixelRatio));
      toOutputRgb(outline.color, u.outlineColor.value);
    }
    const planes = getClipPlanes() || [];
    for (const m of maskMaterials) m.clippingPlanes = planes;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(saved.clear);
    renderer.getViewport(saved.viewport);
    renderer.getScissor(saved.scissor);
    const prevScissorTest = renderer.getScissorTest();
    try {
      renderer.setScissorTest(false);
      renderer.setRenderTarget(maskTarget);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.render(maskScene, camera);

      renderer.setRenderTarget(prevTarget);
      renderer.setViewport(saved.viewport);
      renderer.autoClear = false;
      renderer.render(quadScene, quadCamera);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.setClearColor(saved.clear, prevAlpha);
      renderer.setViewport(saved.viewport);
      renderer.setScissor(saved.scissor);
      renderer.setScissorTest(prevScissorTest);
    }
  }

  /** Releases the overlay's own GPU resources. Tile buffers stay untouched. */
  function dispose() {
    clear();
    maskTarget?.dispose();
    maskTarget = null;
    for (const m of maskMaterials) m.dispose();
    quadMaterial.dispose();
    quad.geometry.dispose();
  }

  return {
    setModel,
    clearModel,
    clear,
    refreshVisibility,
    render,
    dispose,
    /** Models currently shown. */
    get models() { return [...shown.keys()]; },
    /** True while at least one proxy exists. */
    get active() { return proxies.size > 0; },
  };
}

/**
 * Selection flavour: one model at a time, channel 0, with an outline.
 * getStyle returns { fillColor, fillOpacity, outlineColor, thickness }.
 */
export function createSelectionOverlay({ getStyle, ...opts }) {
  const core = createElementOverlay({
    ...opts,
    getStyle: () => {
      const s = getStyle();
      return {
        channels: [{ color: s.fillColor, opacity: s.fillOpacity }],
        outline: { color: s.outlineColor, thickness: s.thickness },
      };
    },
  });
  let model = null;

  /** Shows `localIds` of `targetModel`, replacing any previous selection. */
  async function set(targetModel, localIds) {
    const ids = Array.from(localIds || []);
    if (!targetModel || !ids.length) { clear(); return; }
    if (model && model !== targetModel) core.clearModel(model);
    model = targetModel;
    await core.setModel(targetModel, [ids]);
  }

  function clear() {
    model = null;
    core.clear();
  }

  return {
    set,
    clear,
    refreshVisibility: core.refreshVisibility,
    render: core.render,
    dispose: () => { model = null; core.dispose(); },
    /** Model currently shown, or null. */
    get model() { return model; },
    get active() { return core.active; },
  };
}

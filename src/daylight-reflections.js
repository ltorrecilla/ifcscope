import * as THREE from "three";
import { PROBE_SHADING_GLSL } from "./daylight-probe-shading.js";
import { sunState } from "./daylight-scene.js";

// Real-time Daylight glass reflections, traced on the viewer context.
//
// Each frame the Daylight glass meshes are drawn into a small target: a depth
// prepass of glass and frames, then the nearest glass layer with a trace
// material (stacked panes would otherwise trace once each). Every glass texel
// traces one mirror ray through the viewer BVH; an opaque hit is shaded like
// the real-time white material (probe light, raster sun). Misses keep the
// painted sky. No camera rays are traced.
//
// Cost control (user priority: performance while Daylight renders):
// - Moving: a cheap variant over the whole target. One mirror ray, sky where
//   it meets another pane, sun shadow from the viewer's far shadow map. The
//   scale is picked from measured GPU time (timer query) to stay near
//   BUDGET_MS; without a timer it stays 0.25.
// - Resting: the full variant (passes through two further panes, traced sun
//   shadow rays) at half resolution, in horizontal bands within the same
//   budget, then reused. Nothing is traced while nothing changes.
// Mirror reflections have no noise, so there is no accumulation or denoiser.
//
// Owner: daylight-preview.js in real-time mode. render(frame) runs inside the
// Daylight frame, after the glass products are placed. The glass shader reads
// the result through `composite` (see createReflectionComposite).

const BUDGET_MS = 4;
const MOTION_SCALES = [0.125, 0.25, 0.33];
const DEFAULT_SCALE = 0.25;
const REST_SCALE = 0.5;
// Frames with an unchanged view before the rest result starts.
const REST_FRAMES = 6;
// Linear albedo of the Daylight white finish (0xf0efe9).
const ALBEDO = new THREE.Color(0xf0efe9);

const VERTEX = `
#include <common>
#include <clipping_planes_pars_vertex>
out vec3 vWorld;
out vec3 vWorldNormal;
void main() {
  // Same projection code as the depth prepass, so depths match exactly.
  #include <begin_vertex>
  #include <project_vertex>
  #include <clipping_planes_vertex>
  vWorld = (modelMatrix * vec4(position, 1.)).xyz;
  vWorldNormal = inverseTransformDirection(normalMatrix * normal, viewMatrix);
}`;

const fragment = bvhGlsl => `
precision highp isampler2D;
precision highp usampler2D;
precision highp isampler3D;
#include <common>
#include <clipping_planes_pars_fragment>
${bvhGlsl}
${PROBE_SHADING_GLSL}
uniform BVH tree;
uniform uint firstGlass;
uniform vec3 sunDirection, sunColor, hemiSky, hemiGround, albedo;
// Far sun shadow map of the viewer (whole model), for the moving variant.
uniform bool useShadowMap;
uniform sampler2DShadow sunShadowMap;
uniform mat4 sunShadowMatrix;
uniform float sunShadowBias, sunShadowNormalBias;
in vec3 vWorld;
in vec3 vWorldNormal;
out vec4 result;
// Alpha: 1 = scene hit (rgb is its colour), .5 = sky, 0 = no glass here.
void main() {
  #include <clipping_planes_fragment>
  vec3 d = isOrthographic ? normalize(vec3(-viewMatrix[0][2], -viewMatrix[1][2], -viewMatrix[2][2]))
    : normalize(vWorld - cameraPosition);
  vec3 N = normalize(vWorldNormal);
  if (dot(N, d) > 0.) N = -N;
  vec3 r = reflect(d, N), o = vWorld + N * .002;
  uvec4 face; vec3 n, bary; float side, dist;
  result = vec4(0., 0., 0., .5);
  // PASSES 3 passes through up to two further panes; PASSES 1 shows sky
  // where the mirror ray meets another pane. Stop at the first opaque surface.
  for (int i = 0; i < PASSES; i++) {
    if (!bvhIntersectFirstHit(tree, o, r, face, n, bary, side, dist)) return;
    vec3 p = o + r * dist;
    if (face.x >= firstGlass) { o = p + r * .002; continue; }
    vec3 lift = p + n * .002, direct = vec3(0.);
    float cosine = max(dot(n, sunDirection), 0.);
    if (cosine > 0.) {
      float lit = 1.;
      #ifdef SHADOW_MAP
      if (useShadowMap) {
        vec4 c = sunShadowMatrix * vec4(p + n * sunShadowNormalBias, 1.);
        c.xyz /= c.w;
        c.z += sunShadowBias;
        if (all(greaterThanEqual(c.xyz, vec3(0.))) && all(lessThanEqual(c.xyz, vec3(1.)))) lit = texture(sunShadowMap, c.xyz);
      } else
      #endif
      {
        uvec4 blockFace; vec3 blockNormal, blockBary; float blockSide, blockDist;
        bool blocked = bvhIntersectFirstHit(tree, lift, sunDirection, blockFace, blockNormal, blockBary, blockSide, blockDist)
          && blockFace.x < firstGlass;
        lit = blocked ? 0. : 1.;
      }
      direct = sunColor * cosine * lit;
    }
    vec3 hemi = mix(hemiGround, hemiSky, .5 * n.y + .5);
    vec3 indirect = probeIrradiance(p, n, -r, hemi).rgb;
    result = vec4((direct + indirect) * albedo * RECIPROCAL_PI, 1.);
    return;
  }
}`;

// Glass shader side. Replaces the painted sky colour with the traced colour
// where a glass texel exists; the glass keeps its own blend weights.
const COMPOSITE_PARS = `
uniform bool reflectionReady;
uniform sampler2D reflectionMap;
uniform vec2 reflectionSize, reflectionViewport;
// 4-tap upsample over glass texels only, so walls never bleed into pane edges.
vec3 tracedReflection(vec3 sky) {
  if (!reflectionReady) return sky;
  vec2 p = gl_FragCoord.xy / reflectionViewport * reflectionSize - .5;
  vec2 base = floor(p), f = p - base;
  vec3 sum = vec3(0.);
  float total = 0.;
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(float(i & 1), float(i >> 1));
    vec4 t = texture(reflectionMap, (base + o + .5) / reflectionSize);
    if (t.a <= 0.) continue;
    float w = (o.x > 0. ? f.x : 1. - f.x) * (o.y > 0. ? f.y : 1. - f.y) + 1e-4;
    sum += w * (t.a > .75 ? t.rgb : sky);
    total += w;
  }
  return total > 0. ? sum / total : sky;
}`;

/** Uniforms and shader patch for the Daylight glass material. */
export function createReflectionComposite() {
  const uniforms = {
    reflectionReady: { value: false },
    reflectionMap: { value: null },
    reflectionSize: { value: new THREE.Vector2(1, 1) },
    reflectionViewport: { value: new THREE.Vector2(1, 1) },
  };
  // Includes are still unresolved in onBeforeCompile: patch a copy of the chunk.
  const lookup = "vec4 envColor = textureCube( envMap, envMapRotation * reflectVec );";
  const envmap = THREE.ShaderChunk.envmap_fragment;
  if (!envmap.includes(lookup)) throw Error("three envmap_fragment changed: reflection composite needs an update");
  const traced = envmap.replace(lookup, `${lookup}\n\t\tenvColor.rgb = tracedReflection( envColor.rgb );`);
  function patch(shader) {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <envmap_pars_fragment>", `#include <envmap_pars_fragment>\n${COMPOSITE_PARS}`)
      .replace("#include <envmap_fragment>", traced);
  }
  return { uniforms, patch };
}

function reflectionTarget() {
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true });
  target.texture.minFilter = target.texture.magFilter = THREE.NearestFilter;
  target.texture.generateMipmaps = false;
  return target;
}

/**
 * @param renderer  the viewer's THREE.WebGLRenderer
 * @param viewerBvh  createViewerBvh() result (uniforms.tree null until loaded)
 * @param probes  createProbeShading() result (uniforms, version)
 * @param glass, white  the Daylight finishes; meshes using them are swapped during the pass
 * @param sun, hemiLight  raster lights, read inside the Daylight frame
 * @param shadowLight  the viewer's far sun shadow light (whole model); its map
 *   shades the moving result. Without a map the moving result traces shadow rays.
 * @param composite  createReflectionComposite() result, written here
 */
export function createDaylightReflections({ renderer, viewerBvh, probes, glass, white, sun, hemiLight, shadowLight, composite }) {
  const uniforms = { ...probes.uniforms, tree: { value: null }, firstGlass: { value: 0 },
    sunDirection: { value: new THREE.Vector3() }, sunColor: { value: new THREE.Vector3() },
    hemiSky: { value: new THREE.Vector3() }, hemiGround: { value: new THREE.Vector3() },
    albedo: { value: new THREE.Vector3(ALBEDO.r, ALBEDO.g, ALBEDO.b) },
    useShadowMap: { value: false }, sunShadowMap: { value: null }, sunShadowMatrix: { value: new THREE.Matrix4() },
    sunShadowBias: { value: 0 }, sunShadowNormalBias: { value: 0 } };
  const traceMaterial = defines => new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader: fragment(viewerBvh.glsl), defines, uniforms,
    side: THREE.DoubleSide, clipping: true, depthWrite: false, depthFunc: THREE.EqualDepth,
  });
  // Measured on ARC (S6b): one mirror ray costs about a third of the full
  // variant; shadow rays and pane pass-through take the rest.
  const moving = traceMaterial({ PASSES: 1, SHADOW_MAP: "" });
  const resting = traceMaterial({ PASSES: 3 });
  // Depth prepass for glass and frames; then only the nearest glass layer traces.
  const occluder = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  const skip = new THREE.MeshBasicMaterial({ visible: false });
  const motion = reflectionTarget(), rest = reflectionTarget();
  const gl = renderer.getContext();
  const timer = renderer.extensions.get("EXT_disjoint_timer_query_webgl2");
  const drawing = new THREE.Vector2(), clearColor = new THREE.Color();
  // GPU ms per target texel: motion from whole-target traces, rest from bands
  // (rises at once, falls slowly: a band may hold much more glass than the last).
  const cost = { motion: null, rest: null };
  let pending = null, lastKey = null, still = 0, restRow = 0, restDone = false;
  let motionScale = DEFAULT_SCALE, traces = 0, lastMs = null;

  // Results of the previous timer query, when the GPU has them.
  function pollTimer() {
    if (!pending || !gl.getQueryParameter(pending.query, gl.QUERY_RESULT_AVAILABLE)) return;
    if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) {
      lastMs = gl.getQueryParameter(pending.query, gl.QUERY_RESULT) / 1e6;
      const sample = lastMs / pending.texels, old = cost[pending.kind];
      cost[pending.kind] = old === null ? sample
        : pending.kind === "rest" ? Math.max(sample, old * .8 + sample * .2) : old * .7 + sample * .3;
    }
    gl.deleteQuery(pending.query);
    pending = null;
  }
  function chooseScale() {
    if (cost.motion === null) return DEFAULT_SCALE;
    const fits = MOTION_SCALES.filter(s => cost.motion * drawing.x * s * drawing.y * s <= BUDGET_MS);
    return fits.length ? fits[fits.length - 1] : MOTION_SCALES[0];
  }

  // Everything a traced result depends on.
  function viewKey(camera, planes) {
    const values = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, drawing.x, drawing.y,
      ...sunState(sun).sun, sun.intensity, probes.version, planes.length, ...planes.flatMap(p => [...p.normal.toArray(), p.constant])];
    return values.map(v => Math.round(v * 1e4)).join() + (viewerBvh.uniforms.tree ? "" : "-");
  }

  // Draw the glass products of `roots` into `target`, rows y … y + rows - 1.
  function trace(target, material, kind, camera, roots, planes, y, rows) {
    const texels = target.width * rows;
    const swapped = [];
    for (const root of roots) root.traverse(mesh => {
      if (mesh.isMesh && (mesh.material === glass || mesh.material === white)) {
        swapped.push([mesh, mesh.material]);
        mesh.material = occluder;
      }
    });
    material.clippingPlanes = occluder.clippingPlanes = planes;
    const previous = renderer.getRenderTarget(), autoClear = renderer.autoClear;
    const shadowsNeedUpdate = renderer.shadowMap.needsUpdate, alpha = renderer.getClearAlpha();
    renderer.getClearColor(clearColor);
    // The target's own scissor: renderer.setScissor would change the canvas scissor.
    target.scissor.set(0, y, target.width, rows);
    target.scissorTest = true;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    renderer.clear(true, true, false);
    const timing = timer && !pending;
    let query = null;
    if (timing) { query = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, query); }
    for (const root of roots) renderer.render(root, camera);
    for (const [mesh, original] of swapped) mesh.material = original === glass ? material : skip;
    for (const root of roots) renderer.render(root, camera);
    if (timing) { gl.endQuery(timer.TIME_ELAPSED_EXT); pending = { query, texels, kind }; }
    target.scissorTest = false;
    renderer.autoClear = autoClear;
    renderer.setClearColor(clearColor, alpha);
    renderer.setRenderTarget(previous);
    renderer.shadowMap.needsUpdate = shadowsNeedUpdate;
    for (const [mesh, original] of swapped) mesh.material = original;
    traces++;
  }
  function show(target) {
    const u = composite.uniforms;
    u.reflectionMap.value = target.texture;
    u.reflectionSize.value.set(target.width, target.height);
    u.reflectionViewport.value.copy(drawing);
    u.reflectionReady.value = true;
  }
  function updateUniforms() {
    uniforms.tree.value = viewerBvh.uniforms.tree;
    uniforms.firstGlass.value = viewerBvh.uniforms.firstGlass;
    uniforms.sunDirection.value.fromArray(sunState(sun).sun);
    uniforms.sunColor.value.set(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity);
    uniforms.hemiSky.value.set(hemiLight.color.r, hemiLight.color.g, hemiLight.color.b).multiplyScalar(hemiLight.intensity);
    uniforms.hemiGround.value.set(hemiLight.groundColor.r, hemiLight.groundColor.g, hemiLight.groundColor.b).multiplyScalar(hemiLight.intensity);
    // The map matches shadow.matrix of its last bake; both are three's own.
    const shadow = shadowLight?.shadow, map = shadow?.map?.depthTexture;
    uniforms.useShadowMap.value = !!(map && shadowLight.parent && shadowLight.castShadow && renderer.shadowMap.enabled);
    uniforms.sunShadowMap.value = uniforms.useShadowMap.value ? map : null;
    if (uniforms.useShadowMap.value) {
      uniforms.sunShadowMatrix.value.copy(shadow.matrix);
      uniforms.sunShadowBias.value = shadow.bias;
      uniforms.sunShadowNormalBias.value = shadow.normalBias;
    }
  }

  /**
   * Inside a Daylight frame. `roots`: the window product groups now in the
   * scene; `planes`: section planes in world space.
   */
  function render({ camera, roots, planes }) {
    if (timer) pollTimer();
    renderer.getDrawingBufferSize(drawing);
    if (!viewerBvh.uniforms.tree || !roots.length) { composite.uniforms.reflectionReady.value = false; lastKey = null; return; }
    updateUniforms();
    const key = viewKey(camera, planes);
    if (key !== lastKey) {
      // Moving or changed: trace the whole motion target now, cheap variant.
      lastKey = key;
      still = restRow = 0;
      restDone = false;
      motionScale = chooseScale();
      motion.setSize(Math.max(1, Math.round(drawing.x * motionScale)), Math.max(1, Math.round(drawing.y * motionScale)));
      trace(motion, moving, "motion", camera, roots, planes, 0, motion.height);
      show(motion);
      return;
    }
    if (restDone || ++still < REST_FRAMES) return;
    // Resting: full variant at half resolution, in bands within the budget.
    if (restRow === 0) rest.setSize(Math.max(1, Math.round(drawing.x * REST_SCALE)), Math.max(1, Math.round(drawing.y * REST_SCALE)));
    const rows = cost.rest === null ? Math.ceil(rest.height / 8)
      : Math.max(8, Math.floor(BUDGET_MS / (cost.rest * rest.width)));
    const count = Math.min(rows, rest.height - restRow);
    trace(rest, resting, "rest", camera, roots, planes, restRow, count);
    restRow += count;
    if (restRow >= rest.height) { restDone = true; show(rest); }
  }

  function dispose() {
    if (pending) gl.deleteQuery(pending.query);
    pending = null;
    composite.uniforms.reflectionReady.value = false;
    composite.uniforms.reflectionMap.value = null;
    for (const item of [moving, resting, occluder, skip, motion, rest]) item.dispose();
  }
  return {
    render, dispose,
    get info() {
      return { timer: !!timer, msPerTexel: cost.motion, restMsPerTexel: cost.rest, lastMs, motionScale, traces,
        shadowMap: uniforms.useShadowMap.value, resting: still >= REST_FRAMES, restDone,
        motion: [motion.width, motion.height], rest: [rest.width, rest.height] };
    },
  };
}

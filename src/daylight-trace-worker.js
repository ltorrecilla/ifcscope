import * as T from "three";
import { MeshBVH, MeshBVHUniformStruct, BVHShaderGLSL } from "three-mesh-bvh";
import traceCommon from "./daylight-trace-common.glsl?raw";
import pathShader from "./daylight-path.glsl?raw";
import probeRayShader from "./daylight-probe-rays.glsl?raw";
import { createDaylightDenoiser } from "./daylight-denoise.js";
import { createDaylightProbes, PROBE_GLSL } from "./daylight-probes.js";
import { createProbeTextures, PROBE_SHADING_GLSL } from "./daylight-probe-shading.js";
import { FILMIC_CURVE_GLSL, TRACED_EXPOSURE } from "./daylight-grade.js";

// The worker owns its BVH, GPU context and accumulation buffers. Only complete
// images cross back to the viewer. Terminating the worker cancels a scene build.
let parts = [], vertexCount = 0, indexCount = 0;
let renderer, quad, pathMaterial, displayMaterial, denoiser, targets, guideTarget, timer;
// Probe grids by cascade name ("near", "far"; tests use the default "probes").
let probeGrids = new Map(), probeGrid, sceneBounds, nearGeometry, bake = null;
let fence, resume, activeGeneration;
// Last finished full-resolution image, redisplayed when the exposure changes (S9h).
let lastFinal = null;
// Radiance cache (S9): probe cascades from real-time mode and their light key.
let cacheProbes, cacheKey = null;
// Diffuse hit at which cached paths end: 1 = the first surface seen.
// Depth 1 chosen in S9: 8–14× faster to 64 samples, less grain (see the plan).
const CACHE_DEPTH = 1;
const camera = new T.Camera();
const vertexShader = "void main(){gl_Position=vec4(position.xy,0.,1.);}";
// Display only. Spatial filtering happens in the denoiser before this pass.
const displayShader = `
  precision highp float;
  uniform sampler2D lightMap;
  uniform float exposure;
  out vec4 result;
  void main() {
    vec3 c=${TRACED_EXPOSURE.toFixed(4)}*exposure*texelFetch(lightMap,ivec2(gl_FragCoord.xy),0).rgb;
    // Fixed exposure and filmic shoulder preserve sunlit white detail. Real-time
    // Visualization uses the same curve (daylight-grade.js, S9g).
    c=${FILMIC_CURVE_GLSL};
    result=vec4(mix(12.92*c,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c)),1.);
  }`;

function build() {
  if (!indexCount) { self.postMessage({ type: "empty" }); return; }
  const start = performance.now();
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  const matrix = new T.Matrix4(), point = new T.Vector3();
  let vertex = 0, index = 0, firstGlass = vertexCount;
  // A stable vertex boundary encodes the finish even after the BVH sorts triangles.
  parts.sort((a,b) => Number(a.glass) - Number(b.glass));
  for (const part of parts) {
    if (part.glass) firstGlass = Math.min(firstGlass, vertex);
    matrix.fromArray(part.matrix);
    const count = part.positions.length / 3;
    const length = part.indices?.length ?? count;
    for (let j = 0; j < length; j++) indices[index++] = vertex + (part.indices ? part.indices[j] : j);
    for (let j = 0; j < count; j++, vertex++) {
      point.fromArray(part.positions, j*3).applyMatrix4(matrix).toArray(positions, vertex*3);
    }
  }
  parts = [];
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position",new T.BufferAttribute(positions,3));
  geometry.setIndex(new T.BufferAttribute(indices,1));
  const bvh = new MeshBVH(geometry);
  const tree = new MeshBVHUniformStruct();
  tree.updateFrom(bvh);
  const canvas = new OffscreenCanvas(1,1);
  canvas.addEventListener("webglcontextlost", () => {
    clearTimeout(timer);
    fail(Error("Daylight GPU context lost"));
  });
  renderer = new T.WebGLRenderer({ canvas, antialias:false, depth:false, stencil:false });
  if (!renderer.extensions.has("EXT_color_buffer_float")) throw Error("Floating-point render targets unavailable");
  renderer.debug.onShaderError = (gl, program, vs, fs) => {
    throw Error(gl.getShaderInfoLog(fs) || gl.getShaderInfoLog(vs) || gl.getProgramInfoLog(program));
  };
  const bvhCommon = traceCommon.replace("/* BVH */", () => [
    BVHShaderGLSL.common_functions,BVHShaderGLSL.bvh_struct_definitions,BVHShaderGLSL.bvh_ray_functions,
  ].join("\n"));
  // Probe rays trace full paths; only camera paths may end in the cache.
  const common = bvhCommon.replace("/* CACHE */", "");
  const cachedCommon = bvhCommon.replace("/* CACHE */", () => [
    "#define PROBE_CACHE", "#define PI 3.141592653589793", "precision highp isampler3D;",
    "uniform bool probeCache;", "uniform int cacheDepth;", PROBE_SHADING_GLSL,
  ].join("\n"));
  const box = bvh.getBoundingBox(new T.Box3());
  sceneBounds = { min:box.min.toArray(), max:box.max.toArray() };
  // Equal thresholds stop at the first triangle within reach.
  const closest = {};
  nearGeometry = (point, reach) => bvh.closestPointToPoint(point, closest, reach, reach) !== null;
  const uniforms = { tree, firstGlass, cameraWorld:new T.Matrix4(), inverseProjection:new T.Matrix4(),
    size:new T.Vector2(), sun:new T.Vector3(), sunPower:1,
    skyZenith:new T.Vector3(.095,.16,.37), skyHorizon:new T.Vector3(.47,.58,.77), skyGround:new T.Vector3(.14,.16,.20),
    sunTint:new T.Vector3(1,1,1), previous:null, sampleIndex:0, diffuseLimit:4,
    planeCount:0, planes:Array.from({length:16}, () => new T.Vector4()), guide:false };
  function material(fragmentShader, values) {
    return new T.RawShaderMaterial({ glslVersion:T.GLSL3, vertexShader:"in vec3 position;\n"+vertexShader,
      fragmentShader, uniforms:Object.fromEntries(Object.entries(values).map(([k,value]) => [k,{value}])),
      depthTest:false, depthWrite:false });
  }
  pathMaterial = material(cachedCommon+"\n"+pathShader, uniforms);
  cacheProbes = createProbeTextures();
  // Tracer units: the probes hold irradiance / π as the paths do.
  cacheProbes.uniforms.probeScale.value = 1 / Math.PI;
  cacheKey = null;
  Object.assign(pathMaterial.uniforms, cacheProbes.uniforms,
    { probeCache:{ value:false }, cacheDepth:{ value:CACHE_DEPTH } });
  // Probe rays share the scene, sun and bounce uniforms with the path tracer.
  const rayMaterial = material([common,PROBE_GLSL,probeRayShader].join("\n"), { probeOrigins:null, firstProbe:0, rayCount:0 });
  for (const key of ["tree","firstGlass","sun","sunPower","skyZenith","skyHorizon","skyGround","sunTint","diffuseLimit","planeCount","planes"])
    rayMaterial.uniforms[key] = pathMaterial.uniforms[key];
  displayMaterial = material(displayShader, { lightMap:null, exposure:1 });
  quad = new T.Mesh(new T.PlaneGeometry(2,2), pathMaterial);
  quad.frustumCulled = false;
  denoiser = createDaylightDenoiser({ renderer, quad, camera, uniforms:pathMaterial.uniforms });
  probeGrids = new Map();
  probeGrid = name => {
    if (!probeGrids.has(name)) probeGrids.set(name, createDaylightProbes({ renderer, quad, camera, material, rayMaterial }));
    return probeGrids.get(name);
  };
  function target() {
    return new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType, depthBuffer:false, stencilBuffer:false});
  }
  targets = [target(),target()];
  guideTarget = target();
  const textureBytes = [tree.index,tree.position,tree.bvhBounds,tree.bvhContents]
    .reduce((sum,t) => sum+t.image.data.byteLength,0);
  self.postMessage({type:"ready", triangles:indexCount/3, glassVertices:vertexCount-firstGlass,
    buildMs:performance.now()-start, textureBytes});
}

// Size the buffers and load camera, sun and clipping for one view.
function applyView(view) {
  const {width,height} = view;
  renderer.setSize(width,height,false);
  for (const target of [...targets,guideTarget]) target.setSize(width,height);
  denoiser.setSize(width,height);
  const u = pathMaterial.uniforms;
  u.cameraWorld.value.fromArray(view.camera);
  u.inverseProjection.value.fromArray(view.projection);
  u.size.value.set(width,height);
  u.sun.value.fromArray(view.sun);
  u.sunPower.value = view.sunPower;
  applySky(u, view);
  u.diffuseLimit.value = view.diffuseLimit;
  u.planeCount.value = view.planes.length;
  view.planes.forEach((p,i) => u.planes.value[i].fromArray(p));
  // Cached paths only under the light the probes were baked with.
  u.probeCache.value = view.cache !== false && cacheKey !== null && view.probeKey === cacheKey;
  u.cacheDepth.value = view.cacheDepth ?? CACHE_DEPTH;
  activeGeneration = view.generation;
  return u;
}

// Chrome can buffer WebGL commands across processes. Wait for an actual GPU
// fence before continuing. Any new message can cancel between polls.
function afterGpu(callback) {
  const gl = renderer.getContext();
  fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw Error("Daylight GPU fence unavailable");
  gl.flush();
  function poll() {
    try {
      const state = gl.clientWaitSync(fence, 0, 0);
      if (state === gl.TIMEOUT_EXPIRED) { timer = setTimeout(poll, 2); return; }
      gl.deleteSync(fence);
      fence = null;
      if (state === gl.WAIT_FAILED) throw Error("Daylight GPU fence failed");
      callback();
    } catch (error) { fail(error); }
  }
  timer = setTimeout(poll, 1);
}

// Filter, tone map and send one image. `denoise: false` presents the raw mean;
// tests use it as an unfiltered reference. `before` runs just ahead of sending.
function present(view, accumulation, count, before) {
  const light = view.denoise === false ? accumulation.texture : denoiser.filter(accumulation.texture, guideTarget.texture, count);
  renderer.setRenderTarget(null);
  renderer.setScissorTest(false);
  quad.material = displayMaterial;
  displayMaterial.uniforms.lightMap.value = light;
  renderer.render(quad,camera);
  lastFinal = view.type === "view" && !view.block && count === view.samples ? {view,accumulation,count} : null;
  afterGpu(() => {
    const image = renderer.domElement.transferToImageBitmap();
    before?.();
    const live = view.type === "live";
    // Live frames report submit-to-fence time. The viewer sizes its blocks from it.
    self.postMessage({type:"image",generation:view.generation,count,live,image,cached:pathMaterial.uniforms.probeCache.value,
      block:view.block,gpuMs:live ? performance.now()-view.submitted : undefined},[image]);
  });
}

// One low-resolution frame while the camera moves. Guide and samples go out in
// one submission with one fence, and the viewer sends no acknowledgement.
function renderLive(view) {
  view.submitted = performance.now();
  const u = applyView(view);
  renderer.setScissorTest(false);
  let dest = guideTarget;
  for (let sample = -1; sample < view.samples; sample++) {
    dest = sample < 0 ? guideTarget : targets[sample % 2];
    renderer.setRenderTarget(dest);
    u.guide.value = sample < 0;
    u.sampleIndex.value = Math.max(0,sample);
    u.previous.value = targets[(Math.max(0,sample)+1)%2].texture;
    quad.material = pathMaterial;
    renderer.render(quad,camera);
  }
  present(view,dest,view.samples);
}

// Progressive full-resolution refinement at rest. Strips keep each GPU
// submission short, so a camera move interrupts within a few milliseconds.
function renderView(view) {
  const {width,height,samples} = view;
  const u = applyView(view);
  let sample = -1, row = 0;
  // Include the browser's timer granularity in the budget. Shrinking below
  // this strip size mostly adds fence round trips on older desktop drivers.
  const minRows = Math.max(1, Math.ceil(18000 / width));
  let tileHeight = minRows;
  function drawTile() {
    try {
      const dest = sample < 0 ? guideTarget : targets[sample % 2];
      renderer.setRenderTarget(dest);
      const rows = Math.min(tileHeight,height-row);
      renderer.setScissor(0,row,width,rows);
      renderer.setScissorTest(true);
      u.guide.value = sample < 0;
      u.sampleIndex.value = Math.max(0,sample);
      u.previous.value = targets[(Math.max(0,sample)+1)%2].texture;
      quad.material = pathMaterial;
      const start = performance.now();
      renderer.render(quad,camera);
      afterGpu(() => {
        row += rows;
        if (sample >= 0 && rows === tileHeight) {
          const ratio = Math.min(1.25, Math.max(.5, 28 / Math.max(1,performance.now()-start)));
          tileHeight = Math.max(minRows,Math.min(96,Math.round(rows*ratio)));
        }
        if (row >= height) {
          sample++;
          row = 0;
          if (sample > 0 && (sample===1 || sample===4 || sample%8===0 || sample===samples)) {
            const count = sample;
            present(view,dest,count,() => { resume = count < samples ? drawTile : null; });
            return;
          }
        }
        drawTile();
      });
    } catch (error) { fail(error); }
  }
  drawTile();
}
// Probe bake in batches of about 28 ms each. Rays honour `planes` (sections).
// Any other render message (view, live, pause) cancels the running batch;
// `probes-resume` continues after the last finished one. With `deliver`, the
// finished atlases go to the viewer; with `measure`, a summary for tests.
// `cascade` names the grid; `cap` limits its probe count. Replies echo the
// request `id` so the viewer can ignore an older bake round.
function bakeProbes(request) {
  const start = performance.now();
  applyBakeLight(request);
  const cascade = request.cascade ?? "probes";
  const probes = probeGrid(cascade);
  const grid = probes.plan(sceneBounds, request.spacing, request.eye, nearGeometry, request.cap);
  bake = { request, cascade, probes, grid, first:0, batch:32, batches:0, gpuMs:0, start };
  self.postMessage({type:"probes", stage:"planned", id:request.id, cascade, ...grid, bounds:sceneBounds, planMs:performance.now()-start});
  if (grid.baked) continueBake();
  else finishBake(bake);
}
// Sky and sun tint by sun altitude (S9f). Older messages keep the noon sky.
function applySky(u, light) {
  if (light.sky?.length === 9) {
    u.skyZenith.value.fromArray(light.sky, 0);
    u.skyHorizon.value.fromArray(light.sky, 3);
    u.skyGround.value.fromArray(light.sky, 6);
  }
  if (light.sunTint?.length === 3) u.sunTint.value.fromArray(light.sunTint);
}
// Views share the sun, bounce and section uniforms. Restore the bake's values.
function applyBakeLight(request) {
  const u = pathMaterial.uniforms;
  const planes = request.planes ?? [];
  u.sun.value.fromArray(request.sun);
  u.sunPower.value = request.sunPower;
  applySky(u, request);
  u.diffuseLimit.value = request.diffuseLimit ?? 4;
  u.planeCount.value = planes.length;
  planes.forEach((plane,i) => u.planes.value[i].fromArray(plane));
}
function continueBake() {
  if (!bake || bake.first >= bake.grid.baked) return;
  applyBakeLight(bake.request);
  const state = bake;
  function next() {
    try {
      const count = Math.min(state.batch, state.grid.baked-state.first);
      const submitted = performance.now();
      state.probes.drawBatch(state.first,count);
      afterGpu(() => {
        const ms = performance.now()-submitted;
        state.first += count;
        state.batches++;
        state.gpuMs += ms;
        if (count === state.batch) {
          const ratio = Math.min(1.5, Math.max(.5, 28 / Math.max(1,ms)));
          state.batch = Math.max(8,Math.min(512,Math.round(state.batch*ratio)));
        }
        if (state.first < state.grid.baked) {
          if (state.batches % 20 === 0) self.postMessage({type:"probes", stage:"progress", id:state.request.id, cascade:state.cascade, baked:state.first, ms:performance.now()-state.start});
          next();
          return;
        }
        finishBake(state);
      });
    } catch (error) { fail(error); }
  }
  next();
}
function finishBake(state) {
  const {request, grid, probes, cascade} = state;
  const done = {type:"probes", stage:"done", id:request.id, cascade, ...grid, batches:state.batches, lastBatch:state.batch,
    gpuMs:state.gpuMs, ms:performance.now()-state.start};
  if (request.measure) Object.assign(done, probes.summary());
  self.postMessage(done);
  if (!request.deliver) return;
  const exportStart = performance.now();
  const data = probes.exportData();
  self.postMessage({type:"probe-data", id:request.id, cascade, ...data, exportMs:performance.now()-exportStart},
    [data.irradiance.buffer, data.depth.buffer, data.index.buffer]);
}
// Copies of the BVH textures for the viewer's own context (real-time
// reflections). The worker keeps its textures; only the copies transfer.
function exportBvh() {
  const { tree, firstGlass } = pathMaterial.uniforms;
  const textures = {}, transfer = [];
  for (const field of ["index","position","bvhBounds","bvhContents"]) {
    const t = tree.value[field];
    const data = t.image.data.slice();
    textures[field] = { data, width:t.image.width, height:t.image.height, format:t.format, type:t.type, internalFormat:t.internalFormat };
    transfer.push(data.buffer);
  }
  self.postMessage({type:"bvh", textures, firstGlass:firstGlass.value, triangles:indexCount/3, bounds:sceneBounds}, transfer);
}
function fail(error) { self.postMessage({type:"failed", reason:String(error)}); }
self.onmessage = ({data}) => {
  try {
    if (data.type === "parts") {
      for (const part of data.parts) {
        vertexCount += part.positions.length/3;
        indexCount += part.indices?.length ?? part.positions.length/3;
        parts.push(part);
      }
    } else if (data.type === "build") build();
    else if (data.type === "export-bvh") exportBvh();
    else if (data.type === "probe-cache") {
      // Far first: a far cascade drops the near one (createProbeTextures).
      cacheProbes.clear();
      for (const cascade of data.cascades) cacheProbes.setData(cascade);
      cacheKey = data.cascades.length ? data.key : null;
    }
    else if (data.type === "inspect-probes") {
      self.postMessage({type:"probe-samples", samples:probeGrid(data.cascade ?? "probes").inspectPoints(data.points)});
    }
    else if (data.type === "exposure") {
      displayMaterial.uniforms.exposure.value = data.value;
      // Idle on a finished image: show it again with the new exposure.
      if (lastFinal && !fence && !resume) present(lastFinal.view,lastFinal.accumulation,lastFinal.count);
    }
    else if (data.type === "presented") {
      if (activeGeneration === data.generation && resume) {
        const next = resume;
        resume = null;
        next();
      }
    }
    else {
      clearTimeout(timer);
      if (fence) renderer.getContext().deleteSync(fence);
      fence = null;
      resume = null;
      lastFinal = null;
      if (data.type === "view") renderView(data);
      else if (data.type === "live") renderLive(data);
      else if (data.type === "probes") bakeProbes(data);
      else if (data.type === "probes-resume") continueBake();
    }
  } catch (error) { fail(error); }
};

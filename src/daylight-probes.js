import * as T from "three";

// Daylight probe bake. Owns the probe grid, its GPU atlases and the shaders
// that fill them. The worker traces probe rays with the shared path code and
// schedules batches. The viewer receives the finished atlases (exportData).
//
// Atlases hold 8 × 8 octahedral texels per probe, PROBE_COLUMNS probes per row:
// - irradiance: cosine-weighted mean radiance (irradiance / π), RGB.
// - depth: mean and mean squared distance to opaque surfaces, back-face fraction.

// Probes over all cascades. Each costs 1 KiB of atlas memory.
export const PROBE_CAP = 65536;
const PROBE_RAYS = 128;
const TILE = 8;
const PROBE_COLUMNS = 128;
const ORIGIN_WIDTH = 1024;
const MAX_BATCH = 512;
// A probe whose rays mostly see back faces sits inside a wall or slab.
const INSIDE_BACKFACES = .25;

// Ray directions and the octahedral map, shared by the ray and atlas shaders.
// A per-probe random rotation hides the fixed Fibonacci pattern between probes.
export const PROBE_GLSL = `
#define PROBE_ORIGIN_WIDTH ${ORIGIN_WIDTH}
uint probeHash(uint x) {
  x = x * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return (x >> 22u) ^ x;
}
mat3 probeRotation(int probe) {
  uint h = uint(probe) * 3u + 1u;
  float u1 = float(probeHash(h)) / 4294967296.0;
  float u2 = float(probeHash(h + 1u)) / 4294967296.0;
  float u3 = float(probeHash(h + 2u)) / 4294967296.0;
  vec4 q = vec4(sqrt(1.-u1)*sin(6.2831853*u2), sqrt(1.-u1)*cos(6.2831853*u2),
    sqrt(u1)*sin(6.2831853*u3), sqrt(u1)*cos(6.2831853*u3));
  return mat3(
    1.-2.*(q.y*q.y+q.z*q.z), 2.*(q.x*q.y+q.z*q.w), 2.*(q.x*q.z-q.y*q.w),
    2.*(q.x*q.y-q.z*q.w), 1.-2.*(q.x*q.x+q.z*q.z), 2.*(q.y*q.z+q.x*q.w),
    2.*(q.x*q.z+q.y*q.w), 2.*(q.y*q.z-q.x*q.w), 1.-2.*(q.x*q.x+q.y*q.y));
}
vec3 probeRayDirection(int probe, int ray, int count) {
  float k = float(ray) + .5, z = 1. - 2.*k/float(count);
  float r = sqrt(max(0., 1.-z*z)), phi = 2.39996323*k;
  return probeRotation(probe) * vec3(r*cos(phi), r*sin(phi), z);
}
vec2 signNotZero(vec2 v) { return vec2(v.x >= 0. ? 1. : -1., v.y >= 0. ? 1. : -1.); }
vec3 octDecode(vec2 e) {
  vec3 n = vec3(e, 1. - abs(e.x) - abs(e.y));
  if (n.z < 0.) n.xy = (1. - abs(n.yx)) * signNotZero(n.xy);
  return normalize(n);
}
`;

// Gather one batch of probe rays into the atlas texels of those probes.
const integrateShader = `
precision highp float;
precision highp int;
${PROBE_GLSL}
uniform sampler2D rays;
uniform int firstProbe, batchCount, rayCount;
uniform bool depthPass;
uniform float maxDistance;
out vec4 result;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  ivec2 tile = pixel / ${TILE};
  int probe = tile.y * ${PROBE_COLUMNS} + tile.x, row = probe - firstProbe;
  if (row < 0 || row >= batchCount) discard;
  vec3 n = octDecode((vec2(pixel % ${TILE}) + .5) / ${TILE}. * 2. - 1.);
  vec3 sum = vec3(0.);
  float weight = 0., back = 0.;
  for (int ray = 0; ray < rayCount; ray++) {
    vec4 r = texelFetch(rays, ivec2(ray, row), 0);
    float c = max(0., dot(n, probeRayDirection(probe, ray, rayCount)));
    if (depthPass) {
      // A sharp lobe keeps depth directional, as in DDGI visibility.
      float dist = min(abs(r.a), maxDistance), w = pow(c, 50.);
      sum += w * vec3(dist, dist*dist, 0.);
      weight += w;
      back += r.a < 0. ? 1. : 0.;
    } else {
      sum += c * r.rgb;
      weight += c;
    }
  }
  result = depthPass ? vec4(sum.xy / max(weight, 1e-4), back / float(rayCount), 1.)
    : vec4(sum / max(weight, 1e-4), 1.);
}`;

/**
 * @param renderer, quad, camera  the worker's GPU objects
 * @param material(shader, uniforms)  builds a full-screen RawShaderMaterial
 * @param rayMaterial  probe ray shader; shares scene uniforms with the path tracer
 */
export function createDaylightProbes({ renderer, quad, camera, material, rayMaterial }) {
  const halfTarget = () => new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType, depthBuffer:false, stencilBuffer:false});
  const floatTarget = () => new T.WebGLRenderTarget(1,1,{type:T.FloatType, depthBuffer:false, stencilBuffer:false});
  const irradiance = halfTarget(), depth = halfTarget(), rays = floatTarget();
  const integrate = material(integrateShader, { rays:rays.texture, firstProbe:0, batchCount:0, rayCount:PROBE_RAYS,
    depthPass:false, maxDistance:1 });
  // Half-float targets cannot be read back on every driver. Copy through a float target.
  const copy = material(`precision highp float; uniform sampler2D source; out vec4 result;
    void main() { result = texelFetch(source, ivec2(gl_FragCoord.xy), 0); }`, { source:null });
  let origins = null, grid = null;
  rays.setSize(PROBE_RAYS, MAX_BATCH);

  // Batches share atlas rows. Without autoClear off, each draw would first
  // clear its scissor rows and erase the probes of earlier batches.
  function draw(materialToUse, target, scissor) {
    quad.material = materialToUse;
    renderer.setRenderTarget(target);
    renderer.setScissor(...scissor);
    renderer.setScissorTest(true);
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(quad, camera);
    renderer.autoClear = autoClear;
  }

  // Lay a regular grid over `bounds`. Keep cells whose centre lies within
  // `reach` of geometry (`nearGeometry(point, reach)`); open air and deep
  // terrain get no probes. Of those, keep the `cap` nearest the camera,
  // ordered nearest first so partial bakes cover the view first.
  function plan(bounds, spacing, eye, nearGeometry, cap = PROBE_CAP) {
    const min = new T.Vector3().fromArray(bounds.min), size = new T.Vector3().fromArray(bounds.max).sub(min);
    const counts = size.toArray().map(v => Math.max(1, Math.ceil(v / spacing)));
    const total = counts[0] * counts[1] * counts[2];
    if (total > 64e6) throw Error(`Probe grid too large: ${total} probes`);
    const at = (i, out) => {
      const x = i % counts[0], y = Math.floor(i / counts[0]) % counts[1], z = Math.floor(i / (counts[0] * counts[1]));
      return out.set(min.x + (x + .5) * spacing, min.y + (y + .5) * spacing, min.z + (z + .5) * spacing);
    };
    const point = new T.Vector3(), camera = new T.Vector3().fromArray(eye);
    const reach = Math.max(2, spacing * 2);
    const candidates = [], distance = new Float32Array(total).fill(Infinity);
    for (let i = 0; i < total; i++) {
      if (!nearGeometry(at(i, point), reach)) continue;
      candidates.push(i);
      distance[i] = point.distanceToSquared(camera);
    }
    const near = candidates.length, baked = Math.max(0, Math.min(near, cap, PROBE_CAP));
    const chosen = candidates.sort((a, b) => distance[a] - distance[b]).slice(0, baked);
    const data = new Float32Array(ORIGIN_WIDTH * Math.ceil(baked / ORIGIN_WIDTH) * 4);
    chosen.forEach((cell, k) => at(cell, point).toArray(data, k * 4));
    origins?.dispose();
    origins = new T.DataTexture(data, ORIGIN_WIDTH, data.length / 4 / ORIGIN_WIDTH, T.RGBAFormat, T.FloatType);
    origins.needsUpdate = true;
    rayMaterial.uniforms.probeOrigins.value = origins;
    rayMaterial.uniforms.rayCount.value = PROBE_RAYS;
    const rows = Math.max(1, Math.ceil(baked / PROBE_COLUMNS)) * TILE;
    irradiance.setSize(PROBE_COLUMNS * TILE, rows);
    depth.setSize(PROBE_COLUMNS * TILE, rows);
    // Depth beyond a few cells carries no visibility information.
    integrate.uniforms.maxDistance.value = spacing * 3;
    // Cell → probe index, -1 where no probe was baked. The viewer samples through it.
    const index = new Int32Array(total).fill(-1);
    chosen.forEach((cell, k) => { index[cell] = k; });
    grid = { min, spacing, counts, total, baked, index };
    return { total, near, baked, counts, bytes: 2 * irradiance.width * rows * 8 };
  }

  // Trace and integrate probes first … first + count - 1.
  function drawBatch(first, count) {
    rayMaterial.uniforms.firstProbe.value = first;
    draw(rayMaterial, rays, [0, 0, PROBE_RAYS, count]);
    const u = integrate.uniforms;
    u.firstProbe.value = first;
    u.batchCount.value = count;
    const y0 = Math.floor(first / PROBE_COLUMNS) * TILE, y1 = Math.ceil((first + count) / PROBE_COLUMNS) * TILE;
    const scissor = [0, y0, PROBE_COLUMNS * TILE, y1 - y0];
    u.depthPass.value = false;
    draw(integrate, irradiance, scissor);
    u.depthPass.value = true;
    draw(integrate, depth, scissor);
  }

  // Read both atlases back to the CPU. Test and measurement use only.
  function readAtlases() {
    const { width, height } = depth;
    const read = source => {
      const target = floatTarget();
      target.setSize(width, height);
      copy.uniforms.source.value = source.texture;
      draw(copy, target, [0, 0, width, height]);
      const pixels = new Float32Array(width * height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      target.dispose();
      return pixels;
    };
    return { width, light: read(irradiance), visibility: read(depth) };
  }
  const texel = (probe, x, y, width) =>
    (((Math.floor(probe / PROBE_COLUMNS) * TILE + y) * width) + (probe % PROBE_COLUMNS) * TILE + x) * 4;

  // Probes inside geometry and the mean irradiance over all baked probes.
  function summary() {
    const { width, light, visibility } = readAtlases();
    let inside = 0;
    const mean = [0, 0, 0];
    for (let probe = 0; probe < grid.baked; probe++) {
      const i = texel(probe, 0, 0, width);
      if (visibility[i + 2] > INSIDE_BACKFACES) inside++;
      for (let k = 0; k < 3; k++) mean[k] += light[i + k] / grid.baked;
    }
    return { inside, meanIrradiance: mean };
  }

  // Nearest baked probe for each world point, or -1 when it was not baked.
  function nearestProbes(points) {
    return points.map(p => {
      const c = p.map((v, i) => Math.min(grid.counts[i] - 1, Math.max(0, Math.floor((v - grid.min.getComponent(i)) / grid.spacing))));
      return grid.index[c[0] + c[1] * grid.counts[0] + c[2] * grid.counts[0] * grid.counts[1]];
    });
  }

  // Everything the viewer needs to shade with the probes. Atlases become half
  // floats (Uint16Array) to halve the transfer; buffers are transferable.
  function exportData() {
    const { width, light, visibility } = readAtlases();
    const half = values => {
      const out = new Uint16Array(values.length);
      for (let i = 0; i < values.length; i++) out[i] = T.DataUtils.toHalfFloat(values[i]);
      return out;
    };
    return {
      min: grid.min.toArray(), spacing: grid.spacing, counts: grid.counts, index: grid.index.slice(),
      columns: PROBE_COLUMNS, tile: TILE, width, height: depth.height,
      irradiance: half(light), depth: half(visibility),
    };
  }

  // Test values for world points: probe position, mean and upward irradiance,
  // back-face fraction and mean depth over the probe's tile.
  // Up (0, 1, 0) encodes to octahedral (0, 1): the tile's top centre.
  function inspectPoints(points) {
    const { width, light, visibility } = readAtlases();
    const origins = origin => Array.from(rayMaterial.uniforms.probeOrigins.value.image.data.slice(origin * 4, origin * 4 + 3));
    return nearestProbes(points).map(probe => {
      if (probe < 0) return { probe };
      const mean = [0, 0, 0];
      let meanDepth = 0;
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
        const i = texel(probe, x, y, width);
        for (let k = 0; k < 3; k++) mean[k] += light[i + k] / (TILE * TILE);
        meanDepth += visibility[i] / (TILE * TILE);
      }
      const up = texel(probe, TILE / 2, TILE - 1, width);
      return { probe, position: origins(probe), mean, up: Array.from(light.slice(up, up + 3)),
        backFaces: visibility[texel(probe, 0, 0, width) + 2], meanDepth };
    });
  }

  return { plan, drawBatch, summary, inspectPoints, exportData, get baked() { return grid?.baked ?? 0; } };
}

import * as THREE from "three";
import { INDIRECT_SATURATION } from "./daylight-grade.js";

// Real-time Daylight probe shading. Patches the Daylight white material so its
// indirect light comes from the baked probe cascades instead of the hemisphere
// light. Direct sun and its shadow cascades stay unchanged.
//
// Per fragment and cascade: the 8 surrounding probes, trilinear weights, a soft
// normal weight, Chebyshev visibility from the depth moments (as in DDGI),
// probes inside walls skipped. The near (1 m) cascade blends over the far (2 m)
// one by its coverage: the trilinear share of usable near probes. Where neither
// cascade has a probe, the hemisphere light stays.
//
// Units: probes store mean radiance (irradiance / π) in path-tracer units.
// The tracer's sun term has no 1/π: its sun irradiance is π × 1.45 × intensity.
// The raster sun gives 1.35 × intensity during a Daylight frame. PROBE_SCALE
// converts tracer light to raster light so sun and bounce keep their ratio.

const PROBE_SCALE = 1.35 / (1.45 * Math.PI);
// A probe whose rays mostly see back faces sits inside a wall or slab.
const INSIDE_BACKFACES = 0.25;
const CASCADES = ["near", "far"];

// One set of uniforms per cascade: probeNearIrradiance, probeFarIrradiance, …
const cascadeUniforms = name => `
uniform bool probe${name}Ready;
uniform sampler2D probe${name}Irradiance, probe${name}Depth;
uniform highp isampler3D probe${name}Index;
uniform vec3 probe${name}Min;
uniform ivec3 probe${name}Counts;
uniform float probe${name}Spacing;
uniform vec2 probe${name}Atlas;`;
const title = name => name[0].toUpperCase() + name.slice(1);
const cascadeArgs = name => ["Irradiance", "Depth", "Index", "Min", "Counts", "Spacing", "Atlas"].map(k => `probe${title(name)}${k}`).join(", ");

const PARS = `
${CASCADES.map(name => cascadeUniforms(title(name))).join("\n")}
uniform float probeScale;
vec2 probeOctEncode(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  vec2 e = n.xy;
  if (n.z < 0.) e = (1. - abs(n.yx)) * vec2(n.x >= 0. ? 1. : -1., n.y >= 0. ? 1. : -1.);
  return e;
}
// Bilinear lookup inside one probe's 8 × 8 tile; clamped so it never reads a neighbour.
vec4 probeTexel(sampler2D atlas, vec2 atlasSize, int probe, vec3 dir) {
  vec2 tile = vec2(float(probe % PROBE_COLUMNS), float(probe / PROBE_COLUMNS)) * PROBE_TILE;
  vec2 inside = clamp((probeOctEncode(dir) * .5 + .5) * PROBE_TILE, vec2(.5), vec2(PROBE_TILE - .5));
  return textureLod(atlas, (tile + inside) / atlasSize, 0.); // no mipmaps; safe in loops
}
// Irradiance / π of one cascade at world point P with world normal N.
// Alpha: coverage, the trilinear share of usable probes (0 when none).
vec4 probeLight(sampler2D irradianceAtlas, sampler2D depthAtlas, highp isampler3D index, vec3 gridMin,
    ivec3 counts, float spacing, vec2 atlasSize, vec3 P, vec3 N, vec3 V) {
  vec3 biased = P + (N * .2 + V * .8) * (.225 * spacing);
  vec3 g = (biased - gridMin) / spacing - .5;
  ivec3 base = ivec3(floor(g));
  vec3 alpha = clamp(g - vec3(base), 0., 1.);
  vec3 sum = vec3(0.);
  float total = 0., coverage = 0.;
  for (int i = 0; i < 8; i++) {
    ivec3 offset = ivec3(i & 1, (i >> 1) & 1, (i >> 2) & 1);
    ivec3 cell = base + offset;
    if (any(lessThan(cell, ivec3(0))) || any(greaterThanEqual(cell, counts))) continue;
    int probe = texelFetch(index, cell, 0).r;
    if (probe < 0) continue;
    vec3 probePos = gridMin + (vec3(cell) + .5) * spacing;
    vec3 fromProbe = biased - probePos;
    float d = length(fromProbe);
    vec4 depth = probeTexel(depthAtlas, atlasSize, probe, fromProbe / max(d, 1e-4));
    if (depth.b > ${INSIDE_BACKFACES}) continue;
    vec3 trilinear = mix(1. - alpha, alpha, vec3(offset));
    float share = trilinear.x * trilinear.y * trilinear.z;
    coverage += share;
    float w = (dot(normalize(probePos - P), N) + 1.) * .5;
    w = w * w + .2;
    if (d > depth.r) {
      float variance = abs(depth.g - depth.r * depth.r);
      float t = d - depth.r;
      float chebyshev = variance / (variance + t * t);
      w *= max(chebyshev * chebyshev * chebyshev, 0.);
    }
    w = max(w, 1e-6) * share;
    sum += w * probeTexel(irradianceAtlas, atlasSize, probe, N).rgb;
    total += w;
  }
  return total > 1e-7 ? vec4(sum / total, coverage) : vec4(0.);
}
// Raster irradiance from both cascades at world point P: near blends over far
// by its coverage; "fallback" where neither has a probe. Alpha 1 when probes helped.
vec4 probeIrradiance(vec3 P, vec3 N, vec3 V, vec3 fallback) {
  vec4 far = probeFarReady ? probeLight( ${cascadeArgs("far")}, P, N, V ) : vec4(0.);
  vec4 near = probeNearReady ? probeLight( ${cascadeArgs("near")}, P, N, V ) : vec4(0.);
  vec3 base = far.a > 0. ? PI * probeScale * far.rgb : fallback;
  if (near.a > 0.) return vec4(mix(base, PI * probeScale * near.rgb, smoothstep(0., 1., near.a)), 1.);
  return vec4(base, far.a > 0. ? 1. : 0.);
}
`;

// Probe sampling for other Daylight shaders (reflections, path tracer). Needs
// the uniforms of createProbeTextures() and PI (three's <common> chunk).
export const PROBE_SHADING_GLSL = `#define PROBE_COLUMNS 128
#define PROBE_TILE 8.
${PARS}`;

// Replaces the indirect irradiance gathered so far (ambient + hemisphere).
const APPLY = `
#if defined( RE_IndirectDiffuse )
  if (probeNearReady || probeFarReady) {
    vec3 probeWorldPos = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
    vec3 probeWorldNormal = inverseTransformDirection( normal, viewMatrix );
    vec3 probeView = normalize( cameraPosition - probeWorldPos );
    irradiance = probeIrradiance( probeWorldPos, probeWorldNormal, probeView, irradiance ).rgb;
  }
  // White indirect light: keep the brightness, drop the sky colour.
  irradiance = mix( vec3( dot( irradiance, vec3( .2126, .7152, .0722 ) ) ), irradiance, ${INDIRECT_SATURATION.toFixed(2)} );
#endif
#include <lights_fragment_maps>`;

function integerTexture(texture) {
  texture.format = THREE.RedIntegerFormat;
  texture.type = THREE.IntType;
  texture.internalFormat = "R32I";
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}
const placeholderIndex = () => integerTexture(new THREE.Data3DTexture(new Int32Array([-1]), 1, 1, 1));
function atlasTexture(data, width, height) {
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Probe textures and uniforms for PROBE_SHADING_GLSL, without a material.
 * setData(data) takes one cascade from the worker's `probe-data` message
 * (data.cascade "near" or "far"). A far cascade starts a bake round, so it
 * also drops the previous near cascade: old near light never mixes with new
 * far light. clear() returns to the placeholders (no probes); dispose() frees
 * the textures. Used by the raster material here and by the path tracer worker.
 */
export function createProbeTextures() {
  const emptyAtlas = atlasTexture(new Uint16Array(4), 1, 1);
  const uniforms = { probeScale: { value: PROBE_SCALE } };
  const owned = new Map();
  for (const name of CASCADES) {
    const p = `probe${title(name)}`;
    Object.assign(uniforms, {
      [`${p}Ready`]: { value: false },
      [`${p}Irradiance`]: { value: emptyAtlas },
      [`${p}Depth`]: { value: emptyAtlas },
      [`${p}Index`]: { value: placeholderIndex() },
      [`${p}Min`]: { value: new THREE.Vector3() },
      [`${p}Counts`]: { value: [1, 1, 1] },
      [`${p}Spacing`]: { value: 1 },
      [`${p}Atlas`]: { value: new THREE.Vector2(1, 1) },
    });
  }

  // Return one cascade to its placeholders and free its textures.
  function clearCascade(name) {
    const p = `probe${title(name)}`;
    uniforms[`${p}Ready`].value = false;
    uniforms[`${p}Irradiance`].value = uniforms[`${p}Depth`].value = emptyAtlas;
    uniforms[`${p}Index`].value.dispose();
    uniforms[`${p}Index`].value = placeholderIndex();
    for (const texture of owned.get(name) ?? []) texture.dispose();
    owned.delete(name);
  }
  function clear() { for (const name of CASCADES) clearCascade(name); }
  function setData(data) {
    if (!CASCADES.includes(data.cascade)) throw Error(`Unknown probe cascade ${data.cascade}`);
    if (data.columns !== 128 || data.tile !== 8) throw Error("Unexpected probe atlas layout");
    clearCascade(data.cascade);
    if (data.cascade === "far") clearCascade("near");
    const p = `probe${title(data.cascade)}`;
    const [x, y, z] = data.counts;
    const irradiance = atlasTexture(data.irradiance, data.width, data.height);
    const depth = atlasTexture(data.depth, data.width, data.height);
    uniforms[`${p}Index`].value.dispose();
    uniforms[`${p}Index`].value = integerTexture(new THREE.Data3DTexture(data.index, x, y, z));
    uniforms[`${p}Irradiance`].value = irradiance;
    uniforms[`${p}Depth`].value = depth;
    uniforms[`${p}Min`].value.fromArray(data.min);
    uniforms[`${p}Counts`].value = data.counts;
    uniforms[`${p}Spacing`].value = data.spacing;
    uniforms[`${p}Atlas`].value.set(data.width, data.height);
    uniforms[`${p}Ready`].value = true;
    owned.set(data.cascade, [irradiance, depth]);
  }
  function dispose() {
    clear();
    for (const name of CASCADES) uniforms[`probe${title(name)}Index`].value.dispose();
    emptyAtlas.dispose();
  }
  // `version` changes whenever the probe light changes.
  let version = 0;
  return {
    setData(data) { setData(data); version++; },
    clear() { clear(); version++; },
    dispose, uniforms,
    get version() { return version; },
  };
}

/**
 * Patch `material` (a MeshStandardMaterial) for probe lighting. The material is
 * compiled once: data changes only update uniforms and textures. Returns the
 * createProbeTextures() object; its `uniforms` let other Daylight shaders
 * sample the same probes (PROBE_SHADING_GLSL).
 */
export function createProbeShading(material) {
  const probes = createProbeTextures();
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, probes.uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <lights_pars_begin>", `#include <lights_pars_begin>
${PROBE_SHADING_GLSL}`)
      .replace("#include <lights_fragment_maps>", APPLY);
  };
  material.customProgramCacheKey = () => "daylight-probes";
  material.needsUpdate = true;
  return probes;
}

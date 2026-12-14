// One tone curve and sky for real-time and path-traced Visualization (S9g).
// The trace worker builds its display shader from these constants; the viewer
// installs the same curve as three's CustomToneMapping while Visualization is on.
// Post-processing only: no extra passes or samples.

/** Path-traced display exposure (radiance → curve input). */
export const TRACED_EXPOSURE = 0.72;

/** Filmic shoulder (Narkowicz ACES fit) on `c`, GLSL expression. Keeps sunlit white detail. */
export const FILMIC_CURVE_GLSL = "clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.,1.)";

// Raster to tracer radiance. Tracer: albedo 0.73 × sunPower (intensity × 1.45),
// no 1/π. Raster: white 0xf0efe9 (0.871 linear) × intensity × 1.35 / π.
const RASTER_TO_TRACED = (0.73 * 1.45) / (0.871 * 1.35 / Math.PI);

/** Real-time exposure that puts raster light on the tracer's scale. */
export const REAL_TIME_EXPOSURE = TRACED_EXPOSURE * RASTER_TO_TRACED;

const CUSTOM_STUB = "vec3 CustomToneMapping( vec3 color ) { return color; }";

/**
 * Replace three's pass-through CustomToneMapping with the tracer curve.
 * Mutates `shaderChunk.tonemapping_pars_fragment` once. Returns false when the
 * stub is missing (three.js changed): callers keep the preset tone mapping.
 */
export function installTracedToneMapping(shaderChunk) {
  const chunk = shaderChunk.tonemapping_pars_fragment;
  if (chunk.includes("/* traced-tone-curve */")) return true;
  if (!chunk.includes(CUSTOM_STUB)) return false;
  shaderChunk.tonemapping_pars_fragment = chunk.replace(CUSTOM_STUB,
    `/* traced-tone-curve */ vec3 CustomToneMapping( vec3 color ) { vec3 c = toneMappingExposure * color; return ${FILMIC_CURVE_GLSL}; }`);
  return true;
}

// AO darkens toward a grey instead of black: occluded corners in the path
// tracer keep some of the sky light that still reaches them. Neutral grey, not
// sky blue: the user wants white real-time light (2026-12-10).
const AO_BLEND_TINTED = `
  uniform float intensity;
  uniform vec3 aoTint;
  uniform sampler2D tDiffuse;
  varying vec2 vUv;
  void main() {
    vec4 texel = texture2D( tDiffuse, vUv );
    vec3 occlusion = mix( aoTint, vec3( 1. ), texel.rgb );
    gl_FragColor = vec4( mix( vec3( 1. ), occlusion, intensity ), texel.a );
  }`;
const aoOriginals = new WeakMap();

/** Sky fill (hemisphere) scale on the tracer curve, measured on Duplex (S9g). */
export const FILL_SCALE = 0.5;

/** Linear grey that fully occluded pixels fade to, instead of black. Same
 * brightness as the former sky blue [0.5, 0.6, 0.8]. */
export const AO_SKY_TINT = [0.59, 0.59, 0.59];

/** Colour kept in real-time indirect light (probes and hemisphere): 0 is
 * white light of the same brightness, 1 the sky colour. Direct sun keeps its
 * morning and evening tint. */
export const INDIRECT_SATURATION = 0;

/**
 * Tint the AO blend of a three GTAOPass (`aoPass.blendMaterial`), or restore
 * the original shader with `tint = null`. `tint` is linear RGB in 0..1.
 */
export function setAoTint(aoPass, tint) {
  const material = aoPass?.blendMaterial;
  if (!material?.uniforms) return;
  if (!aoOriginals.has(material)) aoOriginals.set(material, material.fragmentShader);
  const fragmentShader = tint ? AO_BLEND_TINTED : aoOriginals.get(material);
  if (tint) {
    material.uniforms.aoTint ??= { value: [0, 0, 0] };
    material.uniforms.aoTint.value = tint;
  }
  if (material.fragmentShader !== fragmentShader) {
    material.fragmentShader = fragmentShader;
    material.needsUpdate = true;
  }
}

// Auto exposure and the exposure slider (S9h). Post-processing only: the
// viewer meters its finished frame and scales the tone-curve exposure; the
// path tracer's display takes the same factor.

/** Mid grey the metered frame is pulled toward; gain limits; easing time (s). */
export const AUTO_EXPOSURE = { target: 0.18, min: 1, max: 4, tau: 0.35 };

const srgbToLinear = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const SRGB_TABLE = Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

/**
 * Centre-weighted log-average luminance (linear) of an RGBA8 sRGB image.
 * The log average keeps a bright sky or window from dominating a dark room.
 */
export function meteredLuminance(rgba, width, height) {
  let sum = 0, weights = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dx = (x + 0.5) / width - 0.5, dy = (y + 0.5) / height - 0.5;
      const w = 1 - 1.2 * (dx * dx + dy * dy);
      const lum = 0.2126 * SRGB_TABLE[rgba[i]] + 0.7152 * SRGB_TABLE[rgba[i + 1]] + 0.0722 * SRGB_TABLE[rgba[i + 2]];
      sum += w * Math.log(lum + 1e-4);
      weights += w;
    }
  }
  return weights > 0 ? Math.exp(sum / weights) : AUTO_EXPOSURE.target;
}

/** Gain that would bring `luminance` (metered at `gain`) to the target, clamped. */
export function autoGainTarget(gain, luminance) {
  const { target, min, max } = AUTO_EXPOSURE;
  const wanted = gain * target / Math.max(luminance, 1e-4);
  return Math.min(max, Math.max(min, wanted));
}

/** One easing step in log space over `seconds`. */
export function easeGain(gain, target, seconds) {
  const k = 1 - Math.exp(-Math.max(0, seconds) / AUTO_EXPOSURE.tau);
  return Math.exp(Math.log(gain) + (Math.log(target) - Math.log(gain)) * k);
}

/** Exposure factor on top of the Visualization exposure: auto gain × 2^EV. */
export function exposureFactor(autoGain, auto, ev) {
  return (auto ? autoGain : 1) * Math.pow(2, Number(ev) || 0);
}

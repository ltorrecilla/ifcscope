// Ghost look without blending (ghost dither plan, S1 + S3, 2026-12-10).
//
// The ghost look (clash review, compare Overlap) used to be a blended 5%
// white. Blending every hidden layer cost 3.4x to 4.2x an opaque frame on
// big models. Ghost materials are now drawn opaque in one of three modes:
//
// - "coverage": alpha-to-coverage. With MSAA the GPU keeps a quarter of the
//   samples of each pixel and averages them: a smooth 25% veil, no sorting,
//   no blending. Needs a multisampled target (the plain canvas).
// - "dither": the same share of pixels kept by an interleaved-gradient-noise
//   threshold. For targets without MSAA (edges / AO postproduction).
// - "blend": the original blended look. The "Classic" setting (S6, also
//   Auto on Low quality), and the fallback when the shader anchors for
//   "dither" are missing after a three.js upgrade.
//
// Every ghost keeps the same samples or pixels, so stacked ghosts never add
// up: elements behind stay visible through any number of layers.
//
// Ownership: main.js creates one look (createGhostLook), adopts materials in
// the fragments material hook and sets the mode from pickGhostMode() (the
// setting, the postproduction state and the render quality). Callers keep using ghostMaterial(); they never import this module.

import { ShaderLib } from "three";

// Fragments drops custom fields such as customId on its worker round trip,
// so a ghost is recognised by the flags only ghostMaterial() combines:
// blended, depth-tested, not depth-writing and nearly invisible. Selection
// and BCF highlights also skip depth writes, but at 0.8 opacity or more.
export const GHOST_OPACITY_MAX = 0.1;

// Share of a pixel a ghost covers. 4x MSAA only offers steps of 25%; less
// rounds to nothing.
export const GHOST_COVERAGE = 0.25;

export const GHOST_MODES = ["coverage", "dither", "blend"];

// User setting (S6). "fast" draws without blending; "classic" is the
// blended look; "auto" is fast except on Low render quality, where the
// coarse coverage pattern reads worse than the blend.
export const GHOST_LOOKS = ["auto", "fast", "classic"];

/**
 * Mode for the current viewer state.
 * look: GHOST_LOOKS entry; postproduction: edges or AO on (no MSAA there);
 * lowQuality: Render quality is Low.
 */
export function pickGhostMode({ look = "auto", postproduction = false, lowQuality = false } = {}) {
  if (!GHOST_LOOKS.includes(look)) throw new Error(`Unknown ghost look: ${look}`);
  if (look === "classic" || (look === "auto" && lowQuality)) return "blend";
  return postproduction ? "dither" : "coverage";
}

const PARS_ANCHOR = "#include <clipping_planes_pars_fragment>";
const MAIN_ANCHOR = "#include <clipping_planes_fragment>";

// Interleaved gradient noise (Jimenez 2014): a per-pixel threshold in [0, 1)
// without the visible grid of a Bayer matrix. Mirrors ghostNoise() in GLSL.
export function ghostNoise(x, y) {
  const fract = (v) => v - Math.floor(v);
  return fract(52.9829189 * fract(Math.floor(x) * 0.06711056 + Math.floor(y) * 0.00583715));
}

const DITHER_PARS = `${PARS_ANCHOR}
// Per-pixel threshold, see ghostNoise() in src/ghost-dither.js.
float ghostNoise( vec2 fragCoord ) {
	return fract( 52.9829189 * fract( dot( floor( fragCoord ), vec2( 0.06711056, 0.00583715 ) ) ) );
}`;

// `opacity` is the material uniform: the ghost's coverage.
const DITHER_MAIN = `${MAIN_ANCHOR}
	if ( ghostNoise( gl_FragCoord.xy ) >= opacity ) discard;`;

/**
 * Adds the dither to a Lambert fragment shader. Returns null when an anchor
 * is missing (a three.js upgrade moved it).
 */
export function patchFragmentShader(source) {
  if (!source.includes(PARS_ANCHOR) || !source.includes(MAIN_ANCHOR)) return null;
  return source.replace(PARS_ANCHOR, DITHER_PARS).replace(MAIN_ANCHOR, DITHER_MAIN);
}

/** True for a fragments shell material built from ghostMaterial(). */
export function isGhostMaterial(material) {
  return !!material
    && material.isMeshLambertMaterial === true
    && !material.isLodMaterial
    && material.transparent === true
    && material.depthTest !== false
    && material.depthWrite === false
    && material.opacity <= GHOST_OPACITY_MAX;
}

/**
 * One ghost look for the viewer. adopt() takes over ghost materials as
 * fragments creates them; setMode() switches every adopted ghost.
 * opts.mode: initial mode (default "coverage").
 * opts.fragmentShader: Lambert source to check the dither anchors (tests).
 */
export function createGhostLook({ mode = "coverage", fragmentShader = ShaderLib.lambert.fragmentShader } = {}) {
  const canDither = patchFragmentShader(fragmentShader) !== null;
  const materials = new Set();
  let current = null;

  // "dither" without its anchors falls back to the blended look.
  const resolve = (wanted) => (wanted === "dither" && !canDither ? "blend" : wanted);

  function apply(material) {
    const blend = current === "blend";
    material.transparent = blend;
    material.depthWrite = !blend;
    material.alphaToCoverage = current === "coverage";
    material.opacity = blend ? material.userData.ghostOpacity : GHOST_COVERAGE;
    material.needsUpdate = true;
  }

  function setMode(wanted) {
    if (!GHOST_MODES.includes(wanted)) throw new Error(`Unknown ghost mode: ${wanted}`);
    const next = resolve(wanted);
    if (next === current) return current;
    if (wanted === "dither" && next === "blend") console.warn("[ghost] shader anchors missing, ghost stays blended");
    current = next;
    for (const material of materials) apply(material);
    return current;
  }

  /** Takes over a ghost material in place. Other materials: false, untouched. */
  function adopt(material) {
    if (!isGhostMaterial(material) || materials.has(material)) return false;
    material.userData.ghostOpacity = material.opacity;
    // The program depends on the mode: one cached program per mode.
    material.onBeforeCompile = (shader) => {
      if (current !== "dither") return;
      shader.fragmentShader = patchFragmentShader(shader.fragmentShader) ?? shader.fragmentShader;
    };
    material.customProgramCacheKey = () => `ghost-${current}`;
    material.addEventListener("dispose", () => materials.delete(material));
    materials.add(material);
    apply(material);
    return true;
  }

  setMode(mode);
  return {
    adopt,
    setMode,
    /** Current mode after fallbacks. */
    get mode() { return current; },
    /** Number of live ghost materials (checks and tests). */
    get size() { return materials.size; },
  };
}

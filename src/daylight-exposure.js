// Auto exposure meter for Visualization (S9h). After a viewer frame, the
// drawing buffer is copied, shrunk to 32 × 32 and read back without stalling
// (fence + async read). One read in flight at most, at most every 100 ms.
// The gain eases toward the metered target and asks for redraws until it settles.
import * as THREE from "three";
import { autoGainTarget, easeGain, meteredLuminance } from "./daylight-grade.js";

const SIZE = 32;
const INTERVAL_MS = 100;
const TAPS = 4; // 4 × 4 taps per output pixel: 128 × 128 samples of the frame.

const shrinkShader = {
  uniforms: { frame: { value: null } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }",
  fragmentShader: `
    uniform sampler2D frame;
    varying vec2 vUv;
    void main() {
      vec2 cell = 1. / vec2(${SIZE}.);
      vec3 sum = vec3(0.);
      for (int y = 0; y < ${TAPS}; y++) for (int x = 0; x < ${TAPS}; x++)
        sum += texture2D(frame, vUv + (vec2(x, y) + .5 - ${TAPS / 2}.) * cell / ${TAPS}.).rgb;
      gl_FragColor = vec4(sum / ${TAPS * TAPS}., 1.);
    }`,
};

/**
 * createExposureMeter(renderer, redraw) → { gain, meter(), reset(), dispose() }.
 * `meter()` runs right after a viewer frame (same task, drawing buffer intact).
 * `gain` is the eased auto gain, 1 until the first reading.
 */
export function createExposureMeter(renderer, redraw) {
  const size = new THREE.Vector2();
  let copy = null;
  const target = new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false });
  const material = new THREE.ShaderMaterial({ ...shrinkShader, uniforms: THREE.UniformsUtils.clone(shrinkShader.uniforms),
    depthTest: false, depthWrite: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const camera = new THREE.Camera();
  const pixels = new Uint8Array(SIZE * SIZE * 4);
  let gain = 1, wanted = 1, reading = false, lastRead = -Infinity, lastStep = performance.now(), disposed = false;

  function step(now) {
    gain = easeGain(gain, wanted, (now - lastStep) / 1000);
    lastStep = now;
    if (Math.abs(Math.log(gain / wanted)) > 0.01) redraw();
    else gain = wanted;
  }

  function meter() {
    const now = performance.now();
    step(now);
    if (reading || now - lastRead < INTERVAL_MS) return;
    renderer.getDrawingBufferSize(size);
    if (!size.x || !size.y) return;
    if (!copy || copy.image.width !== size.x || copy.image.height !== size.y) {
      copy?.dispose();
      copy = new THREE.FramebufferTexture(size.x, size.y);
      copy.minFilter = copy.magFilter = THREE.LinearFilter;
    }
    const previousTarget = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    try {
      renderer.setRenderTarget(null);
      renderer.copyFramebufferToTexture(copy);
      material.uniforms.frame.value = copy;
      renderer.setRenderTarget(target);
      renderer.autoClear = false;
      renderer.render(quad, camera);
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(previousTarget);
    }
    reading = true;
    lastRead = now;
    const gainAtRead = gain;
    renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE, pixels).then(() => {
      if (disposed) return;
      const next = autoGainTarget(gainAtRead, meteredLuminance(pixels, SIZE, SIZE));
      if (Math.abs(Math.log(next / wanted)) > 0.03) {
        wanted = next;
        lastStep = performance.now();
        redraw();
      }
    }).catch(error => console.warn("[Daylight] exposure meter", error))
      .finally(() => { reading = false; });
  }

  return {
    get gain() { return gain; },
    meter,
    /** Back to gain 1 (auto turned off, or Visualization left). */
    reset() { gain = wanted = 1; },
    dispose() {
      disposed = true;
      copy?.dispose();
      target.dispose();
      material.dispose();
      quad.geometry.dispose();
    },
  };
}


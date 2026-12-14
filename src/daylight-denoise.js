import * as T from "three";

// Edge-avoiding à-trous wavelet filter, after the spatial stage of SVGF.
// Runs inside the Daylight trace worker on its WebGL context. It reads the raw
// accumulation and never writes to it, so progressive samples stay unbiased.

const PASSES = 5;            // Steps 1, 2, 4, 8 and 16 pixels.
const LUMINANCE_SIGMA = 4;   // Edge stop in standard deviations of the mean.
const NORMAL_POWER = 64;
const PLANE_TOLERANCE = 1.5; // In pixel footprints per pixel of offset.

const common = `
  precision highp float;
  uniform sampler2D color, guides;
  uniform mat4 cameraWorld, inverseProjection;
  uniform vec2 size;
  out vec4 result;
  float luminance(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  // Rebuild the guide hit along the primary ray. Glass pixels store the distance
  // along their dominant path, so they reconstruct a consistent virtual surface.
  vec3 hitPoint(ivec2 px, float dist) {
    vec2 ndc = 2. * (vec2(px) + .5) / size - 1.;
    vec4 a = inverseProjection * vec4(ndc, -1., 1.);
    vec4 b = inverseProjection * vec4(ndc, 1., 1.);
    vec3 origin = (cameraWorld * vec4(a.xyz / a.w, 1.)).xyz;
    vec3 direction = normalize(mat3(cameraWorld) * (b.xyz / b.w - a.xyz / a.w));
    return origin + direction * dist;
  }
  // Geometric similarity: matching normals and a neighbour on the centre's plane.
  float geometryWeight(vec4 g, vec3 p, float footprint, ivec2 q, vec4 gq, float offset) {
    if (gq.a <= 0.) return 0.;
    float facing = pow(max(0., dot(g.rgb, gq.rgb)), ${NORMAL_POWER}.);
    float plane = abs(dot(g.rgb, hitPoint(q, gq.a) - p));
    return facing * exp(-plane / (${PLANE_TOLERANCE} * footprint * (1. + offset)));
  }
  // World size of one pixel at the centre hit. Works for both camera projections.
  float pixelFootprint(ivec2 px, float dist, vec3 p) {
    return max(1e-5, length(hitPoint(px + ivec2(1, 0), dist) - p));
  }`;

// Alpha in: luminance second moment. Alpha out: variance of the mean.
// Few samples give unreliable moments, so borrow them from similar neighbours.
const varianceShader = `${common}
  uniform float samples;
  void main() {
    ivec2 px = ivec2(gl_FragCoord.xy), hi = textureSize(color, 0) - 1;
    vec4 c = texelFetch(color, px, 0), g = texelFetch(guides, px, 0);
    float mean = luminance(c.rgb), moment = c.a;
    if (g.a > 0. && samples < 4.) {
      vec3 p = hitPoint(px, g.a);
      float footprint = pixelFootprint(px, g.a, p), total = 0.;
      mean = 0.; moment = 0.;
      for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
        ivec2 q = clamp(px + ivec2(x, y), ivec2(0), hi);
        float w = geometryWeight(g, p, footprint, q, texelFetch(guides, q, 0), length(vec2(x, y)));
        vec4 cq = texelFetch(color, q, 0);
        mean += w * luminance(cq.rgb);
        moment += w * cq.a;
        total += w;
      }
      mean /= total; moment /= total;
    }
    result = vec4(c.rgb, max(0., moment - mean * mean) / samples);
  }`;

const atrousShader = `${common}
  uniform int stepSize;
  void main() {
    ivec2 px = ivec2(gl_FragCoord.xy), hi = textureSize(color, 0) - 1;
    vec4 c = texelFetch(color, px, 0), g = texelFetch(guides, px, 0);
    if (g.a <= 0.) { result = c; return; } // Sky has no surface to filter along.
    // Blur the variance slightly before using it as the luminance edge stop.
    float variance = 0.;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      float k = (x == 0 ? .5 : .25) * (y == 0 ? .5 : .25);
      variance += k * texelFetch(color, clamp(px + ivec2(x, y), ivec2(0), hi), 0).a;
    }
    float sigma = ${LUMINANCE_SIGMA}. * sqrt(variance) + 1e-6;
    vec3 p = hitPoint(px, g.a);
    float footprint = pixelFootprint(px, g.a, p), centre = luminance(c.rgb);
    const float kernel[5] = float[5](.0625, .25, .375, .25, .0625);
    vec3 sum = vec3(0.);
    float total = 0., spread = 0.;
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      ivec2 q = px + ivec2(x, y) * stepSize;
      if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, hi))) continue;
      vec4 cq = texelFetch(color, q, 0);
      float w = kernel[x + 2] * kernel[y + 2] *
        geometryWeight(g, p, footprint, q, texelFetch(guides, q, 0), length(vec2(x, y)) * float(stepSize)) *
        exp(-abs(luminance(cq.rgb) - centre) / sigma);
      sum += w * cq.rgb;
      spread += w * w * cq.a;
      total += w;
    }
    result = vec4(sum / total, spread / (total * total));
  }`;

/** Owns two float targets and two filter materials. The caller owns the
 * renderer, quad and camera. `uniforms` are the path material's uniform
 * entries; sharing them keeps the camera and image size in step.
 * Worker termination releases everything with the GL context. */
export function createDaylightDenoiser({ renderer, quad, camera, uniforms }) {
  const shared = { cameraWorld: uniforms.cameraWorld, inverseProjection: uniforms.inverseProjection, size: uniforms.size };
  const material = (fragmentShader, values) => new T.RawShaderMaterial({
    glslVersion: T.GLSL3, depthTest: false, depthWrite: false,
    vertexShader: "in vec3 position;\nvoid main(){gl_Position=vec4(position.xy,0.,1.);}",
    fragmentShader,
    uniforms: { color: { value: null }, guides: { value: null }, ...shared, ...values },
  });
  const variance = material(varianceShader, { samples: { value: 1 } });
  const atrous = material(atrousShader, { stepSize: { value: 1 } });
  const target = () => new T.WebGLRenderTarget(1, 1, { type: T.FloatType, depthBuffer: false, stencilBuffer: false });
  const targets = [target(), target()];

  function draw(pass, input, output) {
    pass.uniforms.color.value = input;
    quad.material = pass;
    renderer.setRenderTarget(output);
    renderer.render(quad, camera);
  }

  return {
    setSize(width, height) { for (const t of targets) t.setSize(width, height); },
    /** Returns the filtered texture. Valid until the next call. */
    filter(accumulation, guides, samples) {
      renderer.setScissorTest(false);
      variance.uniforms.guides.value = atrous.uniforms.guides.value = guides;
      variance.uniforms.samples.value = samples;
      draw(variance, accumulation, targets[0]);
      let read = 0;
      for (let i = 0; i < PASSES; i++) {
        atrous.uniforms.stepSize.value = 1 << i;
        draw(atrous, targets[read].texture, targets[1 - read]);
        read = 1 - read;
      }
      return targets[read].texture;
    },
  };
}

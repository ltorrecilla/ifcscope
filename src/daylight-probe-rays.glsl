// Probe bake rays. The worker prepends daylight-trace-common.glsl and the
// probe direction functions. One row per probe in the batch, one column per ray.
uniform sampler2D probeOrigins;
uniform int firstProbe, rayCount;
out vec4 result;

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  int probe = firstProbe + pixel.y;
  seed = (uint(probe)*9277u + uint(pixel.x)*1973u + 7u) | 1u;
  vec3 o = texelFetch(probeOrigins,ivec2(probe % PROBE_ORIGIN_WIDTH,probe / PROBE_ORIGIN_WIDTH),0).xyz;
  vec3 d = probeRayDirection(probe,pixel.x,rayCount);
  vec4 surface;
  float side;
  vec3 radiance = tracePath(o,d,false,surface,side);
  // Alpha: distance to the first opaque surface, negative for a back face.
  float dist = surface.a > 0. ? surface.a : 1e4;
  result = vec4(radiance, surface.a > 0. && side < 0. ? -dist : dist);
}

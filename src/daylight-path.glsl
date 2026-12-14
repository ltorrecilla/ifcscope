// Camera path tracer. The worker prepends daylight-trace-common.glsl.
uniform mat4 inverseProjection, cameraWorld;
uniform vec2 size;
uniform int sampleIndex;
uniform sampler2D previous;
uniform bool guide;
out vec4 result;

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  seed = (uint(pixel.x)*1973u + uint(pixel.y)*9277u + uint(sampleIndex+1)*26699u) | 1u;
  vec2 jitter = guide ? vec2(0.) : vec2(randomValue(),randomValue())-.5;
  vec2 ndc = 2.*(gl_FragCoord.xy+jitter)/size-1.;
  vec4 nearPoint = inverseProjection*vec4(ndc,-1.,1.);
  vec4 farPoint = inverseProjection*vec4(ndc,1.,1.);
  vec3 o = (cameraWorld*vec4(nearPoint.xyz/nearPoint.w,1.)).xyz;
  vec3 d = normalize(mat3(cameraWorld)*(farPoint.xyz/farPoint.w-nearPoint.xyz/nearPoint.w));
  vec4 surface;
  float side;
  vec3 radiance = tracePath(o,d,guide,surface,side);
  // The guide pass stores the first surface for the denoiser. A pane seen
  // against the sky stands in for it, so the filter still works across glass.
  if (guide) { result = surface; return; }
  // Alpha accumulates the luminance second moment. The denoiser derives variance from it.
  float luminance = dot(radiance,vec3(.2126,.7152,.0722));
  vec4 current = vec4(radiance,luminance*luminance);
  result = sampleIndex == 0 ? current :
    mix(texelFetch(previous,pixel,0),current,1./float(sampleIndex+1));
}

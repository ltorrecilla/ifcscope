precision highp float;
precision highp int;
precision highp usampler2D;
precision highp isampler2D;
// Shared by the camera path tracer and the probe bake. Materials and bounce
// rules live here only. The worker inserts the three-mesh-bvh traversal below.
/* BVH */
uniform BVH tree;
uniform uint firstGlass;
uniform vec3 sun;
uniform float sunPower;
// Sky and sun tint by sun altitude (S9f, daylight-sky.js).
uniform vec3 skyZenith, skyHorizon, skyGround, sunTint;
uniform int diffuseLimit, planeCount;
uniform vec4 planes[16];

uint seed;
float randomValue() {
  seed = seed * 747796405u + 2891336453u;
  uint word = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
  return float((word >> 22u) ^ word) / 4294967296.0;
}
vec3 sky(vec3 d) {
  if (d.y < 0.) return mix(skyHorizon, skyGround, -d.y);
  return mix(skyHorizon, skyZenith, 1.-exp(-6.*d.y));
}
// Restrict every ray to the visible half-spaces, including secondary rays.
bool hit(vec3 o, vec3 d, out vec3 p, out vec3 n, out bool glass, out float side) {
  float lo = 0., hi = 1e19;
  for (int i = 0; i < planeCount; i++) {
    float h = dot(planes[i],vec4(o,1.)), v = dot(planes[i].xyz,d);
    if (abs(v) < 1e-8) { if (h < 0.) return false; }
    else if (v > 0.) lo = max(lo,-h/v);
    else hi = min(hi,-h/v);
  }
  if (hi <= lo) return false;
  uvec4 face = uvec4(0);
  vec3 bary = vec3(0.);
  float dist = 0.;
  if (!bvhIntersectFirstHit(tree, o + d*lo, d, face, n, bary, side, dist)) return false;
  if (lo + dist > hi) return false;
  p = o + d * (lo + dist);
  glass = face.x >= firstGlass;
  return true;
}
float sunlight(vec3 p, vec3 d) {
  float transmission = 1.;
  for (int i=0; i<12; i++) {
    vec3 q, n; bool glass; float side;
    if (!hit(p,d,q,n,glass,side)) return transmission;
    if (!glass) return 0.;
    transmission *= .95;
    p = q + d*.0008;
  }
  return 0.;
}
vec3 cosineDirection(vec3 n) {
  float phi = 6.2831853*randomValue(), r = sqrt(randomValue());
  vec3 t = normalize(cross(n,abs(n.y) < .9 ? vec3(0,1,0) : vec3(1,0,0)));
  return normalize(r*cos(phi)*t + r*sin(phi)*cross(n,t) + sqrt(max(0.,1.-r*r))*n);
}

// Radiance cache (S9). Only the camera path material fills this placeholder:
// probe lookup, `probeCache`, `cacheDepth`, and the PROBE_CACHE define.
/* CACHE */

// Follow one light path from `o` along `d` and return the radiance arriving at `o`.
// `surface` receives the first opaque surface: its normal and distance from `o`,
// or the first pane when the path escapes through glass, or zero for open sky.
// `side` is negative when that surface was hit from behind.
// Guide mode makes glass choices deterministic and stops at that surface,
// so the denoiser gets stable normals and depths.
vec3 tracePath(vec3 o, vec3 d, bool guide, out vec4 surface, out float surfaceSide) {
  vec3 origin = o, radiance = vec3(0.), throughput = vec3(1.);
  int diffuseHits = 0;
  vec4 pane = vec4(0.);
  float paneSide = 1.;
  surface = vec4(0.);
  surfaceSide = 1.;
  for (int i=0; i<18; i++) {
    vec3 p, n; bool glass; float side;
    if (!hit(o,d,p,n,glass,side)) {
      if (diffuseHits == 0) { surface = pane; surfaceSide = paneSide; }
      if (guide) return radiance;
      radiance += throughput*sky(d);
      break;
    }
    if (diffuseHits == 0 && !glass) {
      surface = vec4(n,length(p-origin));
      surfaceSide = side;
      if (guide) return radiance;
    }
    if (glass) {
      if (diffuseHits == 0 && pane.a == 0.) { pane = vec4(n,length(p-origin)); paneSide = side; }
      float eta = side > 0. ? 1./1.5 : 1.5;
      vec3 transmitted = refract(d,n,eta);
      float fresnel = .04+.96*pow(1.-clamp(-dot(d,n),0.,1.),5.);
      // Guide the spatial filter along the dominant glass path. Mullions and
      // details visible behind the pane retain their own depth discontinuities.
      float choice = guide ? .5 : randomValue();
      if (dot(transmitted,transmitted)<.01 || choice<fresnel) d = reflect(d,n);
      else { d = transmitted; throughput *= vec3(.978,.989,.996); }
      o = p + n*(dot(d,n)>0. ? .0008 : -.0008);
    } else {
      if (diffuseHits >= diffuseLimit) break;
      diffuseHits++;
      throughput *= vec3(.73,.725,.71);
      o = p+n*.0008;
      vec3 lightDir = normalize(sun + .00465*cosineDirection(sun));
      float incidence = max(dot(n,lightDir),0.);
      if (incidence > 0.) radiance += throughput * vec3(1.,.965,.90) * sunTint *
        sunPower * incidence * sunlight(o,lightDir);
#ifdef PROBE_CACHE
      // From diffuse hit `cacheDepth` on, the probes give the remaining
      // indirect light (irradiance / π, so × albedo is already in throughput).
      // Where no probe covers the point, the path continues.
      if (probeCache && diffuseHits >= cacheDepth) {
        vec4 cached = probeIrradiance(p, n, -d, vec3(0.));
        if (cached.a > 0.) { radiance += throughput * cached.rgb; break; }
      }
#endif
      d = cosineDirection(n);
    }
  }
  return radiance;
}

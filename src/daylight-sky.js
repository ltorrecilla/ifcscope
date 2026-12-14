// Sky colours by sun altitude (S9f). One palette feeds the traced sky, the
// painted real-time sky (same radiance, S9g), the hemisphere light and the
// sun tint, so they always match. Above NOON_ALTITUDE the palette is the fixed
// blue used before S9f. The whole sky, below the horizon too, turns to
// morning or evening colours between NOON_ALTITUDE and LOW_ALTITUDE.

const NOON_ALTITUDE = 20;
const LOW_ALTITUDE = 3;

const hex = value => [(value >> 16 & 255) / 255, (value >> 8 & 255) / 255, (value & 255) / 255];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// Traced sky, linear radiance.
// The low-sun zenith turns violet: the whole visible sky warms (S9g).
const ZENITH = [0.095, 0.16, 0.37], ZENITH_LOW = [0.11, 0.11, 0.30];
const HORIZON = [0.47, 0.58, 0.77], HORIZON_LOW = [0.95, 0.62, 0.38];
const GROUND = [0.14, 0.16, 0.20], GROUND_LOW = [0.20, 0.15, 0.14];
const HEMI_SKY = 0xdceaff, HEMI_SKY_LOW = 0xf6dcc4, HEMI_GROUND = 0xa8b9d2, HEMI_GROUND_LOW = 0xc8b4aa;
const SUN_TINT_LOW = [1, 0.80, 0.58];

/** 0 at and above 20° altitude, 1 at and below 3°, smooth between. */
export function skyWarmth(altitudeDeg) {
  const t = Math.min(1, Math.max(0, (NOON_ALTITUDE - altitudeDeg) / (NOON_ALTITUDE - LOW_ALTITUDE)));
  return t * t * (3 - 2 * t);
}

/** Altitude in degrees of a unit direction towards the sun (y up). */
export function sunAltitude(directionY) {
  return Math.asin(Math.min(1, Math.max(-1, directionY))) * 180 / Math.PI;
}

/**
 * Palette for one sun altitude. `hemiSky`/`hemiGround` are sRGB 0..1;
 * `zenith`, `horizon`, `ground` and `sunTint` are linear.
 */
export function skyPalette(altitudeDeg) {
  const w = skyWarmth(altitudeDeg);
  return {
    warmth: w,
    zenith: mix(ZENITH, ZENITH_LOW, w * 0.4),
    horizon: mix(HORIZON, HORIZON_LOW, w * 0.9),
    ground: mix(GROUND, GROUND_LOW, w * 0.5),
    hemiSky: mix(hex(HEMI_SKY), hex(HEMI_SKY_LOW), w * 0.6),
    hemiGround: mix(hex(HEMI_GROUND), hex(HEMI_GROUND_LOW), w * 0.5),
    sunTint: mix([1, 1, 1], SUN_TINT_LOW, w * 0.85),
  };
}

/**
 * Linear sky radiance towards a direction with height `y` (-1..1). Mirrors
 * `sky()` in daylight-trace-common.glsl; keep both in step.
 */
export function skyRadiance(y, palette) {
  if (y < 0) return mix(palette.horizon, palette.ground, -y);
  return mix(palette.horizon, palette.zenith, 1 - Math.exp(-6 * y));
}

/** Linear 0..1 to sRGB 0..1. */
export function linearToSrgb(rgb) {
  return rgb.map(c => {
    const v = Math.min(1, Math.max(0, c));
    return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  });
}

/** CSS colour for sRGB 0..1. */
export function cssColor(rgb) {
  return "#" + rgb.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
}

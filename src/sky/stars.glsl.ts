/** Cubed-sphere star cells for the analytic stars. No poles, no pinching. */
export const STARS_GLSL = /* glsl */ `
const float QUARTER_PI = 0.785398163;
const float PEAK_MAX = 40.0;   // times the sky gain of 1.5 this stays under the bloom input clamp of 64

void cubeCell(vec3 d, out int face, out vec2 uv) {
  vec3 a = abs(d);
  if (a.x >= a.y && a.x >= a.z) { face = d.x > 0.0 ? 0 : 1; uv = d.yz / a.x; }
  else if (a.y >= a.z) { face = d.y > 0.0 ? 2 : 3; uv = d.zx / a.y; }
  else { face = d.z > 0.0 ? 4 : 5; uv = d.xy / a.z; }
  uv = atan(uv) / QUARTER_PI;
}
vec3 cubeDirection(int face, vec2 uv) {
  vec2 t = tan(uv * QUARTER_PI);
  float s = (face & 1) == 0 ? 1.0 : -1.0;
  if (face < 2) return normalize(vec3(s, t));
  if (face < 4) return normalize(vec3(t.y, s, t.x));
  return normalize(vec3(t, s));
}

/** Blackbody classes: 7% O/B, 35% A/F, 45% G/K, 5% M, the rest neutral. Linear RGB. */
vec3 starColor(float h) {
  if (h < 0.07) return mix(vec3(0.337, 0.521, 1.0), vec3(0.521, 0.672, 1.0), h / 0.07);
  if (h < 0.42) return mix(vec3(0.855, 0.896, 1.0), vec3(1.0, 0.956, 0.871), (h - 0.07) / 0.35);
  if (h < 0.87) return mix(vec3(1.0, 0.865, 0.690), vec3(1.0, 0.660, 0.360), pow((h - 0.42) / 0.45, 2.4));
  if (h < 0.92) return vec3(1.0, 0.420, 0.220);
  return vec3(0.95, 0.96, 1.0);
}

/**
 * One tier of stars. The profile is a Gaussian widened by the exact pixel footprint (cov = footprint
 * covariance in the T,B tangent plane), with energy conserved. A star therefore never flickers while the
 * view pans, and it stretches into a correct arc where a wavelet bends the reflection.
 */
vec3 starTier(vec3 S, vec3 T, vec3 B, vec3 cov, float cells, int seed, float radius,
              float fill, float dimmest, float brightest, float density) {
  float r2 = radius * radius;
  float cell = 1.570796 / cells;
  // Beyond this footprint single stars cannot be resolved: hand over to their mean radiance.
  float resolved = 1.0 - smoothstep(0.075, 0.15, sqrt(max(cov.x, cov.z) + r2) / cell);
  const float A = 1.35;
  float k = pow(dimmest / brightest, A);
  // The mean of the same stars: limited brightness range, only the share that shows, real cell area.
  float truncated = (1.0 - pow(dimmest / brightest, A - 1.0)) / (1.0 - k);
  float shown = clamp((density - 0.02) / 0.85, 0.0, 1.0);
  float mean = fill * dimmest * (A / (A - 1.0)) * truncated * shown * 6.2832 * r2 / (0.849 * cell * cell);
  vec3 blurred = vec3(1.0, 0.88, 0.74) * mean;
  if (resolved <= 0.0) return blurred;

  int face; vec2 uv;
  cubeCell(S, face, uv);
  vec2 g = (uv * 0.5 + 0.5) * cells;
  vec2 c = min(floor(g), cells - 1.0);
  ivec3 id = ivec3(ivec2(c), face + seed * 8);
  vec3 h = hash33(id);
  vec3 star = vec3(0.0);
  if (h.z < fill) {
    vec3 h2 = hash33(id + ivec3(4099, 7919, 64));
    vec2 at = (c + 0.2 + 0.6 * h.xy) / cells * 2.0 - 1.0;
    vec3 d = S - cubeDirection(face, at);
    vec2 q = vec2(dot(d, T), dot(d, B));
    float peak = dimmest * pow(1.0 - h2.x * (1.0 - k), -1.0 / A);
    // The few stars above PEAK_MAX grow wider instead of hotter. Their total light does not change.
    float spread = r2 * max(peak / PEAK_MAX, 1.0);
    float xx = cov.x + spread, yy = cov.z + spread, xy = cov.y;
    float det = max(xx * yy - xy * xy, 1e-18);
    float e = (yy * q.x * q.x - 2.0 * xy * q.x * q.y + xx * q.y * q.y) / det;
    float seen = smoothstep(h2.z * 0.85 - 0.06, h2.z * 0.85 + 0.10, density);
    star = starColor(h2.y) * (peak * seen * r2 / sqrt(det) * exp(-0.5 * min(e, 60.0)));
  }
  return mix(blurred, star, resolved);
}
`;

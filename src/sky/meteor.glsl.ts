/** One meteor at a time, part of cosmicSky(), so the dome and the water draw the same streak. */
export const METEOR_GLSL = /* glsl */ `
uniform vec3 uMeteorFrom;    // unit direction where the path starts (world frame, above the horizon)
uniform vec3 uMeteorAlong;   // unit tangent there, in the direction of travel
uniform vec4 uMeteor;        // seconds since the start, angular speed (rad/s), path length (rad), brightness (0 = none)

/** Slow kindling, brightest near 0.7 of the path, quick death. */
float meteorBurn(float u) { return pow(u, 0.6) * (1.0 - pow(u, 7.0)) * 1.35; }

/** Head, hot wake and fading 557.7 nm oxygen train on one great circle. D must already be folded above the horizon. */
vec3 meteor(vec3 D, vec3 Dx, vec3 Dy, float lobe2) {
  if (uMeteor.w <= 0.0) return vec3(0.0);
  const float W2 = 3.0e-7;                                    // (0.00055 rad)^2
  vec3 pole = cross(uMeteorFrom, uMeteorAlong);
  float off = dot(D, pole);
  // Same pixel filter as the stars, with energy conserved: no flicker in a pan, and wavelets stretch it correctly.
  float px = dot(Dx, pole), py = dot(Dy, pole);
  float across = W2 + lobe2 + 0.3844 * (px * px + py * py);
  if (off * off > 24.0 * across) return vec3(0.0);
  float phi = atan(dot(D, uMeteorAlong), dot(D, uMeteorFrom));
  vec3 ahead = cross(pole, D);
  float ax = dot(Dx, ahead), ay = dot(Dy, ahead);
  float smear = uMeteor.y * 0.008;                            // half a 60 Hz frame of travel
  float along = sqrt(W2 + lobe2 + smear * smear + 0.3844 * (ax * ax + ay * ay));

  float head = min(uMeteor.x * uMeteor.y, uMeteor.z);
  float u = clamp(phi / uMeteor.z, 0.0, 1.0);
  float burn = meteorBurn(u);
  float age = max(uMeteor.x - max(phi, 0.0) / uMeteor.y, 0.0); // seconds since the head passed this point
  float passed = smoothstep(-along, along, head - phi) * smoothstep(-along, along, phi);
  float alight = 1.0 - smoothstep(0.0, 0.05, uMeteor.x - uMeteor.z / uMeteor.y);
  float behind = (phi - head) / along;

  // Warm white head, ivory wake, then the green oxygen line. That glows on the high, early part of the path only.
  vec3 light = vec3(1.0, 0.84, 0.62) * 30.0 * meteorBurn(head / uMeteor.z) * alight * exp(-0.5 * behind * behind) * 1.6 * sqrt(W2) / along;
  light += vec3(1.0, 0.77, 0.52) * 8.75 * burn * exp(-age / 0.09) * passed;
  light += vec3(0.34, 1.0, 0.64) * 0.52 * burn * (1.0 - 0.75 * u) * exp(-age / 0.45) * passed;
  return light * uMeteor.w * sqrt(W2 / across) * exp(-0.5 * off * off / across);
}
`;

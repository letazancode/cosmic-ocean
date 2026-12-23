import { NOISE_GLSL } from '../core/noise.glsl';
import { ZONES_GLSL } from './zones.glsl';

/**
 * The sea floor. `bathymetry.ts` holds the same function for the CPU: change both together.
 * Returns depth (m), pale mineral weight, sand weight, tone (0 = rock crack, 1 = salt rim).
 */
export const BATHYMETRY_GLSL = /* glsl */ `
${NOISE_GLSL}
const mat2 TURN = mat2(0.8, 0.6, -0.6, 0.8);
${ZONES_GLSL}
/** Distance to the nearest border between random polygons, in cell units: dried salt plates. */
float plates(vec2 p) {
  vec2 i = floor(p), f = p - i;
  float a = 9.0, b = 9.0;
  for (int k = 0; k < 9; k++) {
    vec2 o = vec2(float(k % 3 - 1), float(k / 3 - 1));
    vec2 d = o + 0.12 + 0.76 * hash22(ivec2(i + o) + 911) - f;
    float l = length(d);
    if (l < a) { b = a; a = l; } else b = min(b, l);
  }
  return b - a;
}

vec4 seabed(vec2 p, float texel) {
  vec2 warp = vec2(sn2(p * 0.043 + vec2(17.3, -4.1)), sn2(p * 0.043 + vec2(-8.7, 31.9)));
  vec2 q = p + warp * 3.1;

  vec2 u = q * 0.047;
  float n = 0.50 * sn2(u);
  u = TURN * u * 2.13 + 3.7;  n += 0.27 * sn2(u);
  u = TURN * u * 2.2113 + 9.1; n += 0.15 * sn2(u);
  u = TURN * u * 2.1890 + 1.3; float detail = sn2(u); n += 0.08 * detail;

  // Regions a few hundred metres wide: some lean to sand, some are long, dark and quiet.
  float region = 0.34 * sn2(p * 0.0043 + vec2(2.7, -6.2));
  float shelf = smoothstep(0.10, 0.52, region + sn2(q * 0.031 + vec2(5.2, 1.7)) + 0.35 * sn2(TURN * q * 0.097));

  // Sand ripples. The crests drift, swap between two directions, and fade in patches, so they never line up.
  float drift = 7.5 * sn2(p * 0.052 + 7.1) + 3.2 * sn2(p * 0.17 + 19.0) + 1.1 * sn2(TURN * p * 0.53 + 2.0);
  float swap = smoothstep(-0.3, 0.3, sn2(p * 0.083 + 41.0));
  float crest = 0.5 + 0.5 * mix(
    sin(dot(p, vec2(0.86, 0.51)) * 13.1 + drift), sin(dot(p, vec2(0.52, 0.854)) * 17.3 - 0.8 * drift + 1.9), swap);
  float patches = smoothstep(0.02, 0.55, sn2(q * 0.16 + vec2(3.1, 8.4)) + 0.45 * sn2(TURN * q * 0.41));
  float keep = 1.0 - smoothstep(0.10, 0.20, texel);
  float ridge = 0.018 * pow(max(crest, 0.0), 1.5) * (0.45 + 0.55 * patches) * (0.62 + 0.38 * sn2(p * 0.33 + 14.0)) * keep;

  float vein = 0.6 * (1.0 - smoothstep(0.012, 0.050, abs(sn2(q * 0.0185 + vec2(-3.3, 9.1)))));
  Bed b = Bed(mix(0.165 + 0.034 * n, 0.108 - ridge, shelf), vein, shelf * (1.0 - vein), 0.0, 0.0);
  b.h = mix(b.h, 0.126 + 0.012 * n, 0.85 * vein);
  zones(p, n, ridge, b);

  // Fine relief, all under 1 cm: raised salt ridges and veinlets on pale crust, dark cracks in bare rock.
  float chip = sn2(TURN * p * 5.1 + 12.0), micro = sn2(p * 6.71 + 4.0);
  float ragged = sn2(p * 2.3 + 30.0) * 0.6 + chip * 0.4;
  float mid = 1.0 - smoothstep(0.05, 0.12, texel), fine = 1.0 - smoothstep(0.025, 0.06, texel);
  float pale = clamp(b.pale + b.pale * (1.0 - b.pale) * 1.7 * ragged, 0.0, 1.0);
  float glass = smoothstep(0.19, 0.25, b.h);   // only deep pools are bare volcanic glass

  // Broad bends carry the plate borders off their straight lines. Small ones fray them.
  vec2 bent = p + 0.14 * vec2(sn2(p * 1.4 + 50.0), sn2(p * 1.4 + 70.0)) + vec2(0.04 * chip, 0.03 * micro);
  float rim = plates(bent * 1.6);

  // Salt growth: 1 where pressure piles it up, 0 where water dissolves it. Only crust near the surface dissolves,
  // down to wet basalt, so the deeper pale path stays whole.
  float grow = clamp(0.5 + 0.55 * sn2(TURN * p * 0.83 + 27.0) + 0.28 * ragged + 0.12 * micro, 0.0, 1.0);
  // The salt lips of the shoal's steps never dissolve.
  float cut = b.shoal * (1.0 - b.sand), lip = cut * smoothstep(0.90, 0.99, b.pale);
  float eroded = (1.0 - smoothstep(0.20, 0.60, grow)) * (1.0 - smoothstep(0.092, 0.112, b.h)) * (1.0 - lip);
  float reach = mix(0.08, 0.28, grow), salt = smoothstep(0.35, 0.8, pale);
  float crust = (1.0 - smoothstep(0.2 * reach, reach, rim)) * salt * (1.0 - eroded) * mid;
  float basin = eroded * smoothstep(0.16, 0.46, rim) * keep;
  float veinlet = (1.0 - smoothstep(0.0, 0.18, abs(sn2(TURN * bent * 3.4 + 8.0)))) * smoothstep(0.45, 0.75, grow)
    * smoothstep(0.10, 0.24, rim) * salt * (1.0 - crust) * fine;
  float crack = (1.0 - smoothstep(0.0, 0.055, rim)) * (1.0 - smoothstep(0.05, 0.3, pale + b.sand)) * mid
    * (1.0 - b.dark * mix(0.5, 1.0, glass));

  // Ridges and cracks replace the swell under them, so the sum stays within -0.008 and +0.006 m.
  float swell = 0.0034 * sn2(p * 2.93 + 1.0) + 0.0016 * micro * keep;
  float h = b.h + swell * (1.0 - 0.8 * (crust + crack)) - 0.007 * crust - 0.001 * veinlet + 0.005 * crack;

  float tone = mix(0.48 + 0.26 * detail + 0.20 * ragged, 0.38 + 10.0 * ridge + 0.16 * detail + 0.14 * ragged, b.sand);
  tone = mix(tone, mix(0.36 + 0.20 * detail + 0.22 * ragged, 0.20 + 0.03 * detail, glass), b.dark);
  tone = clamp(tone - 0.14 * basin, 0.18, 0.74);
  // The shoal has three clear tones: weathered plates, wet black basalt in its pools, joints and risers, and bright lips.
  tone = mix(tone, clamp(0.55 + 0.10 * detail + 0.12 * ragged, 0.45, 0.65), cut);
  tone = mix(tone, clamp(0.17 + 0.04 * detail + 0.05 * ragged, 0.12, 0.22), cut * max(b.dark, basin));
  tone = mix(mix(tone, 0.86, 0.7 * veinlet), clamp(0.96 + 0.05 * ragged + 0.03 * micro, 0.92, 1.0), lip);
  tone = mix(mix(tone, clamp(0.96 + 0.10 * ragged + 0.10 * micro, 0.80, 1.0), crust), 0.0, crack);
  pale *= 1.0 - mix(0.6, 0.9, cut) * basin;
  return vec4(clamp(h, 0.06, 0.28), pale, clamp(b.sand, 0.0, 1.0), tone);
}
`;

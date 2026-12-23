import { CHASM_GLSL } from '../world/zones.glsl';

/** Footstep pulses alive at once: one lives 1.4 s, and a full-pace step takes about half a second. */
export const PULSES = 4;
export const PULSE_LIFE = 1.4;
/** The ring of light of a pulse on the floor: radius at birth (m), speed (m/s), half-width (m). */
export const PULSE_RING = { start: 0.8, speed: 6.4, width: 0.85 } as const;

/**
 * The noise of the water and the gaps in its curl along the stone. The water, the rock under it and the stone in `world/Monoliths.ts` all
 * use this one text, so the two halves of the curl break at the same places in the world. Needs uNoise.
 */
export const CLOUD_GLSL = /* glsl */ `
/** Smooth value noise in one fetch, -1..1. */
float deepCloud(vec2 p) {
  vec2 i = floor(p), u = p - i;
  u = u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
  return textureLod(uNoise, (i + u + 0.5) / 256.0, 0.0).r * 2.0 - 1.0;
}
/** How strong the curl of the water is along the stone, 0.35..1. 'p' is the place in the world (x, z). */
float meniscusBreak(vec2 p) { return 0.35 + 0.65 * smoothstep(-0.3, 0.5, deepCloud(p * 4.5 + 11.0)); }
`;

/**
 * The light of the open water in the chasm. Rock, crystals, stars and creature are real geometry (`UnderwaterPass`), and this is only the
 * glow of the water between them. Needs NOISE_GLSL, uNoise, uWorldCamera and uDeepTime. Still water stays still: only the
 * clouds and shafts in the glow and the marine snow move, all slowly.
 */
export const DEEP_GLSL = /* glsl */ `
${CHASM_GLSL}
${CLOUD_GLSL}
/** The clear water, at 5 m depth: a trench that runs obliquely along the bank of the creature. Its middle, its half-axes (m), and its way. */
const vec4 CLEAR = vec4(-16.0, -54.5, 15.5, 9.8);
const vec2 CLEAR_WAY = vec2(0.78282, -0.62224);

/**
 * The light of the great galaxy as the water bends it: its level way, and the way across it. Its shafts go down at 45.7 degrees. 'lightPlane' gives
 * the place of a point in the plane that the shafts stand on, so a whole shaft is one place there.
 */
const vec2 KEY_WAY = vec2(-0.05234, -0.99863), KEY_ACROSS = vec2(0.99863, -0.05234);
vec2 lightPlane(vec2 p, float depth) { return vec2(dot(p, KEY_ACROSS), 0.7161 * dot(p, KEY_WAY) + 0.6980 * depth); }
/** The shafts at one distance from the eye: 'at' is where the look crosses them, and 'depth' how far down that is (m). */
float shaftLayer(vec2 at, float depth, float scale, float seed) {
  float n = 0.62 * deepCloud(at * scale + seed + uDeepTime * vec2(0.011, 0.004)) + 0.38 * deepCloud(at * scale * 2.3 + seed - uDeepTime * vec2(0.013, 0.002));
  return smoothstep(-0.08, 0.58, n) * smoothstep(0.0, 1.6, depth) * exp(-0.13 * depth);
}
/**
 * One sheet of drifting marine snow: 'q' is where the look crosses it (m), one grain for each cell of 'cell' metres. A grain is never drawn
 * narrower than the pixel ('pixel', m). It then gives the same light over more room, so nothing flickers.
 */
float snowSheet(vec2 q, vec2 slant, float cell, float pixel, float seed) {
  vec2 g = q / cell + seed + uDeepTime * vec2(0.010, -0.007), i = floor(g);
  vec4 dice = texelFetch(uNoise, ivec2(i) & 255, 0);
  vec2 o = (g - i - 0.25 - 0.5 * dice.zw - 0.06 * sin(uDeepTime * 0.23 + 6.2832 * dice.yx)) * cell;
  float away = dot(o, slant), d2 = dot(o, o) - away * away / (1.0 + dot(slant, slant));   // from the line of the look, so grains are round
  float size = 0.008 + 0.012 * dice.z * dice.z, wide = max(size, 1.25 * pixel);
  return step(0.52, dice.x) * (0.45 + 0.55 * dice.y) * (0.78 + 0.22 * sin(uDeepTime * 0.5 + 40.0 * dice.w)) * exp(-min(d2 / (wide * wide), 30.0)) * size * size / (wide * wide);
}

/** 0 at the overlook, 18.03 m from the middle of the opening, and 1 from 24.5 m: on the approach the opening is only a few rows high. */
float approaching() { return smoothstep(18.5, 24.5, length(uWorldCamera - CLEAR.xy)); }
/**
 * How much glowing water hangs in front of a thing 'depth' metres down and 'gaze' metres away. A body that swims high above the glow stays dark.
 * From the overlook the far wall stands 29 to 37 m away, behind the creature (25 m at most, but for the tip of its tail). Its depth at a pixel
 * follows the row alone, so depth by itself would start the glow along one level line. There the haze of the long way through the water counts
 * instead, and pelagicScatter shapes where it ends.
 */
float openWater(float depth, float gaze) {
  return mix(smoothstep(3.0, 8.2, depth), 1.0, 0.85 * smoothstep(25.0, 33.0, gaze) * (1.0 - approaching()));
}

/**
 * The glow of bottomless clear water where the look meets the surface at 'p' (world x, z). 'look' is the sine of the look-down angle,
 * 'horizDist' the way there along the water (m), and 'footprint' the width of the pixel there (m). The caller decides from the real depth how
 * much of it hangs in front of a thing. It dies out toward the outer rim and under the horizon, each at another angle in every
 * direction, so the far side never ends in a bright edge. Exactly 0 where look <= 0.016, so the last water is pure mirror.
 */
vec3 pelagicScatter(vec2 p, float look, float horizDist, float footprint) {
  if (look <= 0.016 || abs(p.x - ABYSS.x) >= 34.0 || p.y <= -92.0 || p.y >= -12.0) return vec3(0.0);
  float edge = abyssEdge(p), soft = min(0.5 * footprint, 7.0);
  // Seen low, the outer rim melts into the dark ocean over about 9 m. A steep look shows it as a wall.
  float basin = 1.0 - smoothstep(mix(-8.0, -2.0, smoothstep(0.15, 0.45, look)) - soft, 1.5 + soft, edge);
  if (basin <= 0.0) return vec3(0.0);

  // Two octaves bend every outline of the open water, so none of them is a circle or a level line under the horizon.
  vec2 bent = p + 4.2 * vec2(deepCloud(p * 0.045 + 23.0), deepCloud(p * 0.045 + 57.0)) + 1.6 * vec2(deepCloud(p * 0.11 + 3.0), deepCloud(p * 0.11 + 87.0));
  // From afar the walls are too flat to read. A breath of midnight blue along the trench hints at the depth instead.
  vec2 h = bent - CLEAR.xy;
  h = vec2(dot(h, CLEAR_WAY), dot(h, vec2(-CLEAR_WAY.y, CLEAR_WAY.x))) / vec2(17.0, 9.0);
  float approach = approaching();
  vec3 distant = vec3(0.012, 0.075, 0.175) * (exp(-dot(h, h)) * smoothstep(0.016, 0.075, look) * (1.0 - smoothstep(0.060, 0.150, look)));
  // At the overlook the haze on the far wall gives that hint, and this one would draw a level band above it.
  distant *= mix(0.08, 0.45, approach);

  // The ray through still water: its way along the water per metre of depth.
  vec2 heading = (p - uWorldCamera) / max(horizDist, 1e-4);
  float level2 = max(1.0 - look * look, 0.0), down = sqrt(1.0 - 0.56279 * level2);
  vec2 slant = heading * (0.75019 * sqrt(level2) / down);
  // Capes of dark far water: in each direction the light starts at another angle under the horizon, and lowest on both sides of
  // the trench. So the dark never ends along one row. A level edge there would draw a curved turquoise cap.
  vec2 c = bent + slant * 5.0 - CLEAR.xy;
  c = vec2(dot(c, CLEAR_WAY), dot(c, vec2(-CLEAR_WAY.y, CLEAR_WAY.x))) / CLEAR.zw;
  float clear = exp(-1.10 * dot(c, c));
  // The two offsets put the darkest capes on both sides of the bank of the creature, and keep the light behind it.
  float turn = 0.024 * deepCloud(heading * 2.6 + 106.0) + 0.026 * deepCloud(heading * 8.5 + 51.0), cape = turn + 0.030 - 0.040 * clear;
  // The wide ramp spreads the first light over about 150 rows of a 1440 px frame.
  float ramp = pow(max(smoothstep(0.016 + max(cape, 0.0), 0.160 + cape, look), 0.0), 1.35);
  // A low look sees the outer rim edge on, so there the light keeps well away from it. A steep look shows the walls.
  float core = pow(max(1.0 - smoothstep(-14.0, -1.0, edge), 0.0), 1.6);
  core = mix(core, 1.0 - smoothstep(-2.5, 0.5, edge), smoothstep(0.15, 0.45, look));

  // The clear opening: brightest in the middle, then a long soft fall. There the light keeps on toward the far rim, or the far
  // bank of the creature would lie in the dark. Under the horizon it is midnight again.
  // To someone still on the approach the whole opening would be a bright line, so its low band wakes as they come near.
  float farFade = pow(max(smoothstep(0.052 + cape, 0.135 + cape, look), 0.0), 1.40) * (1.0 - 0.85 * approach * (1.0 - smoothstep(0.10, 0.20, look)));
  core = mix(core, 1.0 - smoothstep(-6.0, 0.5, edge), clear);
  ramp = mix(ramp, farFade, clear);
  // From the overlook the light sinks into the dark over about 200 rows of a 1440 px frame. The eye reads the logarithm of light, so an even
  // fade is an exponential of the angle. Broad drifts in the water move its start up and down by 90 rows, so it never runs along one row.
  if (approach < 1.0) {
    float drift = 0.062 * deepCloud(p * 0.15 + 61.0) + 0.030 * deepCloud(p * 0.36 + 17.0);
    float under = max(0.275 + turn + drift * smoothstep(0.05, 0.15, look) - look, 0.0);
    ramp = mix(exp(-under * under / ((under + 0.04) * 0.082)) * smoothstep(0.016, 0.070, look), ramp, approach);
  }

  // Water glow about 8 m down: indigo along the walls, sapphire in the middle, and marine teal in the opening only. The
  // mirror takes most of it at the angle of the far bank, so the teal is strongest there. Past 12 m the open water takes it
  // back with distance, red first and blue last, so the far side sinks through sapphire into the dark.
  vec2 m = p + slant * 8.0, r = (m - ABYSS.xy) / vec2(15.0, 11.0);
  vec3 teal = exp(-vec3(0.090, 0.045, 0.030) * max(horizDist - 12.0, 0.0))
    * (clear * (1.36 + 0.75 * (1.0 - smoothstep(0.09, 0.17, look))));
  float cloud = 1.0 + 0.32 * deepCloud(m * 0.11 + uDeepTime * vec2(0.006, 0.004)) + 0.16 * deepCloud(m * 0.29 + 9.0);
  vec3 glow = (vec3(0.005, 0.014, 0.066) + vec3(0.003, 0.028, 0.090) * exp(-dot(r, r)) + vec3(0.012, 0.205, 0.315) * teal) * cloud;

  // Shafts of galaxy light hang in the glow, and grains of marine snow drift through it. Both belong to a look down into the water: under
  // the horizon they would only be a bright edge. The three layers stand at 5, 9 and 15 m from the eye, so they slide over each other.
  float into = smoothstep(0.13, 0.27, look) * core;
  vec3 snow = vec3(0.0);
  if (into > 0.0) {
    vec2 eye = lightPlane(uWorldCamera, -2.2), way = lightPlane(p + slant * 6.0, 6.0) - eye;
    float reach = max(length(way), 1e-3), rise = 8.2 / reach;
    way /= reach;
    float shafts = 0.75 * shaftLayer(eye + way * 5.0, 5.0 * rise - 2.2, 1.05, 13.0) + 1.00 * shaftLayer(eye + way * 9.0, 9.0 * rise - 2.2, 0.72, 47.0)
      + 0.85 * shaftLayer(eye + way * 15.0, 15.0 * rise - 2.2, 0.50, 91.0);
    shafts *= smoothstep(2.0, 6.0, reach);
    glow = glow * (1.0 + into * (1.30 * shafts - 0.09)) + vec3(0.001, 0.020, 0.046) * (into * shafts);
    float pixel = footprint * look;
    snow = vec3(0.16, 0.72, 0.84) * into * (0.9 * snowSheet(p + slant * 2.2, slant, 0.62, pixel, 7.0) + 0.8 * snowSheet(p + slant * 4.4, slant, 0.90, 1.3 * pixel, 71.0)
      + 0.7 * snowSheet(p + slant * 7.5, slant, 1.30, 1.7 * pixel, 133.0));
  }

  // A steep look crosses less glowing water than a low one, and it must not burn: the surface passes 0.15 of the light at 52 m, but 0.93
  // at 3 m. The soft limit narrows that range.
  float through = 0.97963 * (1.0 - pow(1.0 - min(look, 1.0), 5.0));
  return (distant + (glow + snow) * (core * ramp * pow(0.667 / max(down, 0.667), 1.2))) * (basin / (1.0 + 1.8 * through));
}
`;

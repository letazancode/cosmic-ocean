import { MONOLITHS } from '../core/cosmicState';
import { DEEP_GLSL, PULSE_LIFE, PULSES } from './deep.glsl';
import { WAVE_CELLS, WAVE_SIZE } from './WaveField';

const f = (n: number) => n.toFixed(5);

/**
 * The reef that the sea sees: the anchors of `MONOLITHS` and their companions, melted into one smooth outline. It never reads the mesh, so
 * the stone may take any shape. It only says how far the lapping water is from the reef, and which way is out: the curl of the
 * water finds the real stone itself. 0.70 of the base radius is the mean outline of the stone at y = 0.
 */
const REEF_SHARE = 0.70, REEF_BLEND = 0.28, REEF_WARP = 0.045;
const REEF = MONOLITHS.flatMap(({ x, z, baseRadius, companion }) => {
  const main = [x, z, REEF_SHARE * baseRadius];
  return companion ? [main, [x + companion[0], z + companion[1], main[2] * companion[2]]] : [main];
});

/** The circle round the middle of the reef that holds its outline and SHORE_WIDTH of water beside it: x, z, radius. */
const SHORE_WIDTH = 0.72;
const SHORE = (() => {
  const [xs, zs] = [REEF.map(([x]) => x), REEF.map(([, z]) => z)];
  const x = (Math.min(...xs) + Math.max(...xs)) / 2, z = (Math.min(...zs) + Math.max(...zs)) / 2;
  // The blend and the warp push the outline out by this much at most.
  const swell = 0.5 * REEF_BLEND + REEF_WARP;
  return [x, z, Math.max(...REEF.map(([u, v, r]) => Math.hypot(u - x, v - z) + r)) + swell + SHORE_WIDTH];
})();
/** One line of shader for each anchor, so no array is ever indexed. */
const reef = REEF.map(([x, z, r]) => `  reefBlock(p - vec2(${f(x)}, ${f(z)}), ${f(r)}, field);`).join('\n');

/** Noise repeats per metre of the three layers of fine ripples: one grain is 14.3, 6.7 and 3.2 cm. Whole numbers of 1/256 keep `uGrainOffset` exact. */
export const RIPPLE_SCALES = [7 / 256, 15 / 256, 31 / 256] as const;
const eachPulse = (call: string) => Array.from({ length: PULSES }, (_, i) => `${call}(p, uPulses[${i}], footprint)`).join(' + ');

/** Needs VIEW_RAY_GLSL and SKY_GLSL. */
export const WATER_GLSL = /* glsl */ `
uniform float uEyeHeight;
uniform sampler2D uSlope;       // slope xy, curvature, squared slope
uniform vec2 uSlopeOffset;      // camera position inside the wave window (m)
uniform vec2 uGrainOffset;      // camera position modulo the grain period
uniform sampler2D uNoise;
uniform vec2 uRippleDrift[3];   // travel of the three layers of fine ripples, in noise repeats
uniform vec3 uSkyLight;
uniform vec3 uKeyDirection;      // toward the great galaxy, the key light of the night
uniform vec3 uKeyLight;
uniform vec2 uWorldCamera;      // camera position in the world (m)
uniform float uDeepTime;
uniform vec3 uPulses[${PULSES}];         // world x, z, seconds since that footstep
uniform float uRoll;            // slope of the long swell over the creature, 0 when it is far
uniform sampler2D uUnderColor;  // the real world under the water, before the way up to the eye. a: 0 where there is none
uniform sampler2D uUnderDepth;
uniform vec2 uUnderRange;       // near and far plane of that picture (m)
uniform sampler2D uPlanarRefl;  // the outcrop in the mirror, alpha 0 around it
uniform mat4 uReflMatrix;       // world place -> texture of that mirror
${DEEP_GLSL}
const float F0 = 0.02037;
/** The outcrop with the water that it stirs: x, z, radius (m). */
const vec3 SHORE = vec3(${SHORE.map(f).join(', ')});
const float CELLS = ${WAVE_CELLS.toFixed(1)};
const float WINDOW = ${WAVE_SIZE.toFixed(1)};
/** A person who wades makes low, sharp ripples. No slope passes 0.125 (7.1 degrees), or the mirrored galaxies would melt into ovals. */
const float SLOPE_GAIN = 0.82;
const float SLOPE_LIMIT = 0.125;
/**
 * The swell, times the eye height over the squared sine of the look-down angle, where far ripples are held. At about 0.016 a crest tilts just
 * as fast as the gaze climbs: whole rows then mirror one line of the sky, and its stars and arms stand there as a row of upright bars. Half of that
 * leaves no such row.
 */
const float MIRROR_HOLD = 0.008;
/** Between 3.5 and 6 m ahead this much more of the swell may pass. It ends before 3 m, where the gaze meets the wake and a row would stand still. */
const float NEAR_HOLD = 1.45;
/** The near wake, 1.5 to 3 m ahead, is this much steeper. There the mirror has more room, and a level gaze meets the wake there. */
const float WAKE_LIFT = 0.30;
/**
 * Between 3.5 and 7 m ahead the slope across the gaze is this much steeper. Only the slope along the gaze can stand the mirror still (see
 * MIRROR_HOLD), so this one bends a mirrored line clearly and never makes a bar.
 */
const float SIDE_LIFT = 1.00;
/** Share of the swell that fine crossing ripples add: a trace of glint. More of this noise turns the mirrored galaxies into marble. */
const float CROSSING = 0.07;
/** Share of uRoll that tilts the surface: 0.0025 of slope at most. */
const float HEAVE = 0.36;
/** Light lost per metre on the way up to the eye: in the top 0.35 m, and in the clear water under it. */
const vec3 SHALLOW_UP = vec3(1.6, 0.75, 0.55), DEEP_UP = vec3(0.32, 0.11, 0.055);
/** Depth that stands for water without a floor (m). Under LENS metres a wave bends the picture no further, so the creature stays whole. */
const float BOTTOMLESS = 18.0, LENS = 4.0;
/** Water bends blue about 1.5 percent further than green, and red as much less. */
const float PRISM = 0.015;
/** Slope of the smallest wavelets on a crest, and the width of one glint in slope. */
const float GLINT_ROUGH = 0.16, GLINT_WIDTH = 0.018;
/** Under this depth (m) the caustics have lost their focus. */
const float CAUSTIC_DEPTH = 0.65;

/** Metres along the gaze to what the picture under the water shows at 'uv'. */
float underDistance(vec2 uv, out bool empty) {
  float raw = textureLod(uUnderDepth, uv, 0.0).r;
  empty = raw >= 0.99999;
  return uUnderRange.x / ((1.0 - raw) + raw * uUnderRange.x / uUnderRange.y);
}
/** The gaze through 'uv', 1 m along the axis of the camera, and back again. */
vec3 screenRay(vec2 uv) { return uRayForward + (uv.x * 2.0 - 1.0) * uRayRight + (uv.y * 2.0 - 1.0) * uRayUp; }

/** Smooth B-spline lookup in four taps. Bilinear slopes would facet the reflected stars. */
vec4 smoothWaves(vec2 uv) {
  vec2 st = uv * CELLS - 0.5;
  vec2 i = floor(st), f = st - i, f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 a = (i - 0.5 + w1 / g0) / CELLS, b = (i + 1.5 + w3 / g1) / CELLS;
  return g0.y * (g0.x * textureLod(uSlope, vec2(a.x, a.y), 0.0) + g1.x * textureLod(uSlope, vec2(b.x, a.y), 0.0))
       + g1.y * (g0.x * textureLod(uSlope, vec2(a.x, b.y), 0.0) + g1.x * textureLod(uSlope, vec2(b.x, b.y), 0.0));
}

/** One layer of fine ripples. The mip chain fades it out before it is finer than a pixel. */
vec2 rippleLayer(vec2 g, float s, vec2 drift, vec2 dx, vec2 dy) { return textureGrad(uNoise, g * s + drift, dx * s, dy * s).ba - 0.5; }
/** Capillary ripples 14, 6.5 and 3.2 cm long that run through each other. Callers scale them by the live waves, so calm water has none. */
vec2 capillaries(vec2 rel, vec2 dx, vec2 dy) {
  vec2 g = rel + uGrainOffset;
  // The long layer alone looks like marble, so the two short ones lead.
  return 0.55 * rippleLayer(g, ${RIPPLE_SCALES[0]}, uRippleDrift[0], dx, dy)
    + 0.80 * rippleLayer(g.yx, ${RIPPLE_SCALES[1]}, uRippleDrift[1], dx.yx, dy.yx)
    + 0.70 * rippleLayer(g, ${RIPPLE_SCALES[2]}, uRippleDrift[2], dx, dy);
}

/**
 * Keeps far ripples gentle enough to bend the mirror without standing it still (see MIRROR_HOLD). Only the slope along the gaze ('ahead') is
 * held, by the smooth 'swell' and not by the wave itself, so every ripple keeps its shape. 'look' is the sine of the look-down angle: the hold
 * fades out between 34 and 44 degrees (2.4 to 1.7 m ahead), so near rings do not fold the mirror. The near wake rises from 30 degrees on. At
 * the feet both are gone. Still water stays exactly 0.
 */
vec2 holdMirror(vec2 wave, float swell, vec2 ahead, float look) {
  float over = swell * uEyeHeight / (look * look * MIRROR_HOLD * mix(1.0, NEAR_HOLD, smoothstep(0.20, 0.28, look) * (1.0 - smoothstep(0.33, 0.41, look))));
  float hold = mix(inversesqrt(1.0 + over * over), 1.0, smoothstep(0.56, 0.70, look));
  float lift = WAKE_LIFT * smoothstep(0.50, 0.60, look) * (1.0 - smoothstep(0.70, 0.85, look));
  float along = dot(wave, ahead), side = SIDE_LIFT * smoothstep(0.20, 0.28, look) * (1.0 - smoothstep(0.38, 0.50, look));
  return (ahead * (along * hold) + (wave - ahead * along) * (1.0 + side)) * (1.0 + lift);
}

/** Mean squared slope of the waves over about 30 cm. */
float swellAt(vec2 uv) { return textureLod(uSlope, uv, 3.0).a; }

/**
 * Slope of the fine rings that run out from one footstep: one soft group of crests round the exact place of the foot. Short ripples lead,
 * so the crests stand 3.9 cm apart at the front and 5.2 cm at the back. The group moves out at 0.32 m/s and spreads. Its slope is 0.012
 * at most and falls with the root of the radius from 0.25 m on, as on real water. Exactly 0 when the step is ${PULSE_LIFE} s old, so rest has none.
 */
vec2 pulseRing(vec2 p, vec3 pulse, float footprint) {
  float age = pulse.z;
  if (age >= ${f(PULSE_LIFE)}) return vec2(0.0);
  vec2 o = p - pulse.xy;
  float r = length(o), wide = 0.14 + 0.18 * age, s = (r - 0.09 - 0.32 * age) / wide;
  if (abs(s) > 3.0) return vec2(0.0);
  // The crests fall back slowly through the group: they run at 0.28 m/s, the group at 0.32.
  float phase = wide * s * (142.0 + 7.0 * s) + 5.7 * age;
  float steep = 0.012 * exp(-s * s) * inversesqrt(max(r, 0.25) / 0.25) * smoothstep(0.0, 0.10, age) * (1.0 - smoothstep(0.50, ${f(PULSE_LIFE)}, age));
  // The group reaches the middle, where a slope has no direction, so it fades in over the width of the ankle.
  steep *= smoothstep(0.0, 0.08, r) * (1.0 - smoothstep(0.008, 0.022, footprint));
  return o * (cos(phase) * steep / max(r, 1e-4));
}
vec2 pulseRings(vec2 p, float footprint) { return ${eachPulse('pulseRing')}; }

/** deepCloud twice, each on its own turned grid, so that no edge of a patch runs along x or z. */
float tornCloud(vec2 p) {
  return 0.62 * deepCloud(vec2(0.857 * p.x - 0.515 * p.y, 0.515 * p.x + 0.857 * p.y)) + 0.38 * deepCloud(vec2(0.454 * p.x + 0.891 * p.y, 0.454 * p.y - 0.891 * p.x) * 1.9 + 7.0);
}
/**
 * Sparse single bubbles 3 to 6 mm wide, soft at the rim, 0..1. Each cell holds one at most, well inside its walls, so no two ever join into a
 * net. A bubble widens with the pixel and keeps its light, so it never sparkles.
 */
float bubbleSpecks(vec2 p, float footprint) {
  vec2 g = 62.0 * p, i = floor(g);
  vec4 dice = texelFetch(uNoise, ivec2(i) & 255, 0);
  vec2 o = g - i - 0.32 - 0.36 * dice.ba;
  float d2 = dot(o, o), size = 0.09 + 0.09 * dice.g, wide = max(size, 55.8 * footprint);   // 0.9 of a pixel, in cells
  return smoothstep(0.50, 0.75, dice.r) * exp(-d2 / (wide * wide)) * (1.0 - smoothstep(0.03, 0.10, d2)) * size * size / (wide * wide);
}
/** Mean of the wisps and the specks of foamLace, measured over 9 square metres. */
const float FOAM_MEAN = 0.18;
/**
 * A thin mist of bubbles in the water, 0..1. The veil rises from nothing over many centimetres, so a patch has no edge. Broken wisps and a few
 * single bubbles only tint it. They melt into their own mean before a pixel is too wide to hold them. Every read has an explicit level.
 */
float foamLace(vec2 p, float footprint) {
  vec2 q = p + 0.04 * vec2(tornCloud(p * 5.0 + 17.0), tornCloud(p * 5.0 + 53.0));
  float veil = smoothstep(-0.08, 0.85, tornCloud(q * 3.2 + 5.0));
  vec2 w = q + 0.012 * vec2(tornCloud(q * 24.0 + 81.0), tornCloud(q * 24.0 + 97.0));
  float wisp = smoothstep(-0.35, 0.60, tornCloud(vec2(0.80 * w.x + 0.60 * w.y, 0.80 * w.y - 0.60 * w.x) * vec2(19.0, 47.0) + 31.0));
  float fine = mix(FOAM_MEAN, 0.45 * wisp + 0.55 * bubbleSpecks(w, footprint), 1.0 - smoothstep(0.0015, 0.007, footprint));
  return veil * veil * (0.55 + 0.45 * fine);
}
/**
 * The air that the front crests of one fresh footstep ring (see pulseRing) carry, from 0.03 to 0.65 s of its age only. The front is wide and
 * frayed, and fades to nothing on both sides, so it reads as drifting mist and never as a drawn circle.
 */
float pulseFoam(vec2 p, vec3 pulse, float footprint) {
  float age = pulse.z;
  if (age <= 0.03 || age >= 0.65) return 0.0;
  float r = length(p - pulse.xy), wide = 0.14 + 0.18 * age, s = (r - 0.09 - 0.32 * age) / wide;
  if (abs(s) >= 2.0) return 0.0;
  float fray = tornCloud(p * 4.0 + 29.0), phase = wide * s * (142.0 + 7.0 * s) + 5.7 * age, front = (s - 0.20 + 0.35 * fray) / 0.80;
  return (0.93 + 0.07 * sin(phase + 2.4 * fray)) * exp(-front * front) * (1.0 - smoothstep(1.0, 2.0, abs(s))) * smoothstep(0.03, 0.12, age)
    * (1.0 - smoothstep(0.22, 0.65, age)) * smoothstep(0.0, 0.12, r);
}
float pulseFoams(vec2 p, float footprint) { return ${eachPulse('pulseFoam')}; }

/**
 * Starlight that the smallest wavelets on a crest throw to the eye. 'need' is the slope that mirrors the great galaxy, so the glints stand in a
 * loose path under it and nowhere else. Each colour needs a slope a little different (PRISM), which gives a glint its thin warm and cool edge.
 */
vec3 crestGlint(vec3 I, vec2 slope, vec2 fine, float crest) {
  vec3 h = uKeyDirection - I;
  vec2 need = -h.xz / h.y, miss = need - slope - fine * GLINT_ROUGH, edge = need * PRISM;
  vec3 d2 = vec3(dot(miss - edge, miss - edge), dot(miss, miss), dot(miss + edge, miss + edge));
  return uKeyLight * exp(-min(d2 / (GLINT_WIDTH * GLINT_WIDTH), 40.0)) * crest;
}

/** What the curl of the water mirrors: the low sky. 'way' is the level direction of the mirrored ray. */
vec3 meniscusFilm(vec2 way) {
  vec3 low = normalize(vec3(way.x, 0.06 * length(way) + 1e-4, way.y));
  return airglow(low, low.y) + 0.031831 * uSkyLight + vec3(0.0015, 0.0045, 0.0042);
}
const float MENISCUS = 0.012;   // how far the water's curl reaches out from the stone (m)
/** Light that the steep face of the curl returns. It is its own constant: a division by the Fresnel term of the level water would undo that term. */
const float CURL_LIGHT = 0.32;
/** Light of a thin mist of bubbles under the night sky: dim silver with a breath of cyan. Even at its thickest most of the water shows through. */
const vec3 FOAM = vec3(0.19, 0.22, 0.21);
const float FOAM_COVER = 0.18;
/** Strength of a crest glint, before the surface takes its share. */
const float GLINT = 3.0;
/** Melts one block into the reef. x: metres from its outline, negative inside. yz: the way out. */
void reefBlock(vec2 o, float radius, inout vec3 field) {
  float l = max(length(o), 1e-4), d = l - radius, k = clamp(0.5 + 0.5 * (d - field.x) / ${f(REEF_BLEND)}, 0.0, 1.0);
  field = mix(vec3(d, o / l), field, k) - vec3(${f(REEF_BLEND)} * k * (1.0 - k), 0.0, 0.0);
}
/** Metres along the gaze from the surface to what lies under it at this pixel. 0 where the water touches stone. */
float underGap(vec3 I) {
  vec2 uv = gl_FragCoord.xy * uInvResolution;
  bool empty;
  float far = underDistance(uv, empty);
  return empty ? BOTTOMLESS : max(far - dot(I, uRayForward) * (uEyeHeight / -I.y), 0.0) * length(screenRay(uv));
}
/**
 * Where the water meets the outcrop. xy: the slope of small rings that lap from the reef and die out within ${SHORE_WIDTH} m, at most 0.008.
 * They need the live waves ('swell'), so calm water mirrors the stone without a bend. z: 0..1, the faint curl of the water, 1.2 cm wide,
 * broken into separate wet glints. It lies where the picture under the water shows stone right at the surface, so it always touches the
 * real mesh. Both are exactly 0 where a pixel is too wide to hold them, so the view from the spawn point has neither. w: 0..1, the thin
 * wash of bubbles that live waves leave on the stone. It comes and goes with the lapping rings, and calm water has none.
 */
vec4 shoreline(vec2 p, vec3 I, float swell, float footprint) {
  vec2 o = p - SHORE.xy;
  if (dot(o, o) > SHORE.z * SHORE.z || footprint >= 0.20) return vec4(0.0);
  vec3 field = vec3(1e3, 0.0, 0.0);
${reef}
  float d = field.x + ${f(REEF_WARP)} * deepCloud(p * 3.5);
  if (d >= ${SHORE_WIDTH.toFixed(2)}) return vec4(0.0);
  float gap = underGap(I), curl = max(MENISCUS, 1.2 * footprint), away = gap / curl;
  float hug = exp(-min(away * away, 60.0)) * (MENISCUS / curl) * (1.0 - smoothstep(0.08, 0.20, footprint));
  hug *= meniscusBreak(p) * smoothstep(-0.35, 0.35, deepCloud(p * 2.3 + 71.0));
  float ring = min(0.4 * swell, 0.008) * smoothstep(0.0, 0.04, d) * (1.0 - smoothstep(0.08, ${SHORE_WIDTH.toFixed(2)}, d)) * (1.0 - smoothstep(0.04, 0.14, footprint));
  // Live waves wash up and down the stone. The bubbles that they leave follow the real waterline, which may lie inside the smooth outline.
  float wash = 0.0;
  if (swell > 0.0 && footprint < 0.024) {
    float reach = max(0.055 + 0.030 * sin(1.3 * uDeepTime + 5.0 * tornCloud(p * 1.7 + 63.0)) + 0.030 * tornCloud(p * 9.0 + 21.0), 0.015);
    wash = smoothstep(0.001, 0.012, swell) * exp(-min(gap * gap / (reach * reach), 60.0)) * (1.0 - smoothstep(0.006, 0.024, footprint));
  }
  if (ring <= 0.0) return vec4(0.0, 0.0, hug, wash);
  ring *= sin(44.88 * d - 1.3 * uDeepTime) * (0.70 + 0.30 * deepCloud(p * 3.1 + 27.0));   // 14 cm from crest to crest
  return vec4(field.yz / max(length(field.yz), 1e-3) * ring, hug, wash);
}

/** The outcrop over the mirrored sky. 'surf' is the place on the water. A wave turns R, and with it the stone. */
vec3 reflectOutcrop(vec2 surf, vec3 I, vec3 R, bool rippled, vec3 mirror) {
  vec4 q = uReflMatrix * vec4(surf.x, 0.0, surf.y, 1.0);
  if (q.w <= 0.0) return mirror;
  vec2 rUv = q.xy / q.w;
  // Still water reads exactly the place that uReflMatrix gives: one pixel of the scene is one pixel of the mirror.
  if (rippled) {
    // How far the wave moves the stone in the mirror: the ray through still water and the real one, both as far as the outcrop.
    vec3 from = vec3(surf.x, 0.0, surf.y);
    float run = length(SHORE.xy - surf) / max(length(I.xz), 0.2);
    vec4 still = uReflMatrix * vec4(from + run * vec3(I.x, -I.y, I.z), 1.0), bent = uReflMatrix * vec4(from + run * vec3(R.x, abs(R.y), R.z), 1.0);
    if (still.w > 0.0 && bent.w > 0.0) rUv += clamp(bent.xy / bent.w - still.xy / still.w, -0.08, 0.08);
  }
  if (any(lessThan(rUv, vec2(0.001))) || any(greaterThan(rUv, vec2(0.999)))) return mirror;
  // Half-covered texels already hold only their share of the stone.
  vec4 stone = textureLod(uPlanarRefl, rUv, 0.0);
  return mirror * (1.0 - stone.a) + stone.rgb;
}

vec2 screenAt(vec3 v) {
  return 0.5 + 0.5 * vec2(dot(v, uRayRight) / dot(uRayRight, uRayRight), dot(v, uRayUp) / dot(uRayUp, uRayUp)) / max(dot(v, uRayForward), 1e-3);
}

/**
 * One bubble of the light net and what came before. xy: the two nearest edges, nearest first, in cells. Each bubble has its own size, so the
 * thread between two of them is a curve and not a straight line. Each middle runs slowly round its own place.
 */
vec2 lightCell(vec2 g, vec2 cell, vec2 best) {
  vec4 dice = texelFetch(uNoise, ivec2(cell) & 255, 0);
  float d = length(cell + 0.5 + 0.34 * sin(uDeepTime * (0.5 + 0.6 * dice.xy) + 6.2832 * dice.zw) - g) - 0.30 * dice.x;
  return d < best.x ? vec2(d, best.x) : vec2(best.x, min(best.y, d));
}
/**
 * How much the live waves gather the light on the stone at 'bed' (relative to the camera, m), about 1.2 on the mean. The light comes down along
 * the bent way from the galaxy, so the net lies beside the wave that throws it. The net is a web of round cells about 22 cm wide. A slow flow
 * in two sizes and the slope of the real waves bend every thread, and the curvature of the real waves gathers or spreads its light. Crossing
 * plane waves must not draw it: their folds are long straight strokes, like scratches of chalk. The threads vary in width, glow softly at
 * the sides, and are brightest where they meet. They widen with the pixel and keep their light, and the whole net melts into 1 before a thread
 * is finer than a pixel. 'live' is 0 on calm water, and the result is then exactly 1.
 */
float caustics(vec2 bed, float depth, float live, float footprint) {
  float deep = smoothstep(0.02, 0.08, depth) * (1.0 - smoothstep(0.35, CAUSTIC_DEPTH, depth)) * (1.0 - smoothstep(0.010, 0.036, footprint));
  if (deep <= 0.0) return 1.0;
  vec2 way = uKeyDirection.xz * 0.75019, entry = bed + way * (depth / sqrt(1.0 - dot(way, way)));
  vec4 w = textureLod(uSlope, (entry + uSlopeOffset) / WINDOW, 0.0);
  vec2 at = entry + uWorldCamera, q = at + w.xy * (1.5 * depth), drift = 0.04 * uDeepTime * vec2(1.0, -1.0);
  q += 0.100 * vec2(deepCloud(q * 4.7 + 5.0 + drift), deepCloud(q * 4.7 + 37.0 - drift))
     + 0.034 * vec2(deepCloud(q * 11.0 + 61.0 - drift), deepCloud(q * 11.0 + 93.0 + drift));
  vec2 g = q * 4.6, i = floor(g), near = vec2(0.80);   // no bubble outside the nine cells is nearer than 0.80, so no edge of a cell shows
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) near = lightCell(g, i + vec2(float(x), float(y)), near);
  float gap = near.y - near.x, vary = 0.5 + 0.5 * deepCloud(at * 3.1 + 13.0), fine = 0.080 + 0.110 * vary, wide = fine + 2.76 * footprint;
  float thread = fine * wide / (wide * wide + gap * gap) * (1.0 + smoothstep(0.15, 0.60, near.x));
  float light = 0.30 + (0.60 + 1.70 * vary) * thread + 0.0675 / (0.15 + gap * gap);
  return mix(1.0, light / (1.0 + clamp(0.25 * depth * w.z, -0.5, 0.5)), live * deep);
}

/**
 * Everything seen through the surface, before the surface takes its share. The picture under the water is bent by the wave, dimmed on its
 * way up, and veiled by the glow of the open water. That glow comes from far below, so a body that swims high above it stays dark.
 */
vec3 underwater(vec2 rel, vec3 I, vec3 T, bool rippled, float footprint, float live, float steep) {
  float surface = dot(I, uRayForward) * (uEyeHeight / -I.y);   // metres along the gaze to the water
  vec2 uv = gl_FragCoord.xy * uInvResolution;
  bool empty;
  float far = underDistance(uv, empty);
  vec3 ray = screenRay(uv);
  if (rippled && !empty) {
    vec3 still = refract(I, vec3(0.0, 1.0, 0.0), 0.75019);
    vec2 lens = (T.xz / max(-T.y, 0.18) - still.xz / max(-still.y, 0.18)) * clamp(-ray.y * far - uEyeHeight, 0.0, LENS);
    // At the waterline the lens has no depth, so nothing is torn off a shore.
    vec2 bent = screenAt(ray * far + vec3(lens.x, 0.0, lens.y)), edge = 1.5 * uInvResolution;
    bent = clamp(mix(uv, bent, smoothstep(0.0, 0.35, far - surface)), edge, 1.0 - edge);
    bool none;
    float beyond = underDistance(bent, none);
    // What stands before the water at this pixel cannot be seen through it.
    if (beyond > surface + 0.002) {
      uv = bent;
      far = beyond;
      empty = none;
      ray = screenRay(uv);
    }
  }
  float depth = empty ? BOTTOMLESS : max(-ray.y * far - uEyeHeight, 0.0);
  // The mineral-laden layer of 0.35 m over the clear water. Each metre adds its own loss, so deeper is always darker: a loss mixed by
  // depth and then multiplied by the whole way would leave a dark band at 0.5 to 0.8 m.
  vec3 tau = (SHALLOW_UP * min(depth, 0.35) + DEEP_UP * max(depth - 0.35, 0.0)) / max(-T.y, 0.18);
  vec3 seen = textureLod(uUnderColor, uv, 0.0).rgb;
  if (live > 0.0 && !empty && depth > 0.0) {
    vec2 path = T.xz * (min(depth, LENS) / max(-T.y, 0.18));
    // A wave spreads the colours of what lies under it by a hair. The spread grows with the slope, so level water shows none.
    float prism = PRISM * steep * (1.0 - smoothstep(0.004, 0.016, footprint));
    if (prism > 0.0) {
      vec2 hair = clamp(screenAt(ray * far + vec3(path.x, 0.0, path.y) * prism) - uv, -4.0 * uInvResolution, 4.0 * uInvResolution);
      seen.r = textureLod(uUnderColor, uv - hair, 0.0).r;
      seen.b = textureLod(uUnderColor, uv + hair, 0.0).b;
    }
    if (depth < CAUSTIC_DEPTH) seen *= mix(caustics(rel + path, depth, live, footprint), 1.0, smoothstep(0.15, 0.60, max(seen.g, seen.b)));
  }
  vec3 light = seen * exp(-tau);

  vec3 pelagic = pelagicScatter(rel + uWorldCamera, -I.y, length(rel), footprint);
  float deepGlow = openWater(depth, (depth + uEyeHeight) / -I.y), veil = 0.22 * (1.0 - exp(-0.18 * depth));
  return light + pelagic * (0.78 * deepGlow + veil);
}

vec3 oceanSurface(vec3 I) {
  I.y = min(I.y, -1e-6);
  vec2 rel = I.xz * (uEyeHeight / -I.y);
  vec2 dx = dFdx(rel), dy = dFdy(rel);
  float footprint = max(length(dx), length(dy));

  vec2 uv = (rel + uSlopeOffset) / WINDOW, world = rel + uWorldCamera;
  vec3 N = vec3(0.0, 1.0, 0.0);
  float level = max(length(I.xz), 1e-4);
  vec2 slope = vec2(0.0), ahead = I.xz / level;
  float lobe2 = 0.0, swell = 0.0, crest = 0.0;
  vec2 fine = vec2(0.0);
  if (uRoll > 0.0) {
    // The creature's passing heaves the surface in two slow swells about 9 and 6 m long, bent so that no two crests run parallel. A
    // low look crosses many metres in one row of pixels, so far swells would stretch the mirrored stars into a comb. They die out before that.
    const vec2 A = vec2(0.80, 0.60), B = vec2(-0.35, 0.937);
    float bend = 1.1 * deepCloud(world * 0.11 + 41.0);
    slope = uRoll * HEAVE * exp(-dot(rel, rel) / 150.0)
      * (A * cos(dot(world, A) * 0.72 + bend - uDeepTime * 1.1) + 0.6 * B * cos(dot(world, B) * 1.05 - bend - uDeepTime * 0.9 + 1.7));
  }
  if (all(greaterThan(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)))) {
    float far = smoothstep(0.35, 1.0, footprint * CELLS / WINDOW);
    vec4 w = vec4(0.0);
    if (far < 1.0) w += smoothWaves(uv) * (1.0 - far);
    if (far > 0.0) w += textureGrad(uSlope, uv, dx / WINDOW, dy / WINDOW) * far;
    vec2 wave = w.xy * SLOPE_GAIN;
    // A turn sends long crests across the view, and each would smear the sky into one level bar. Fine ripples
    // that ride on them cut the bars into crossing facets.
    swell = sqrt(swellAt(uv)) * SLOPE_GAIN;
    if (swell > 0.0) {
      fine = capillaries(rel, dx, dy);
      wave += fine * (min(swell, 0.12) * CROSSING);
      // The round tops of live waves, where they are near enough to see one.
      crest = smoothstep(0.4, 3.0, -w.z) * smoothstep(0.004, 0.030, swell) * (1.0 - smoothstep(0.005, 0.016, footprint));
    }
    slope += holdMirror(wave, swell, ahead, -I.y);
    // Slope detail lost to filtering becomes a wider mirror lobe, so distant wavelets glow instead of sparkle.
    // Within about 8 m the anisotropic lookup still resolves the wavelets, and they must cut starlight sharply.
    lobe2 = 2.0 * max(w.a - dot(w.xy, w.xy), 0.0) * smoothstep(1.5, 5.0, footprint * CELLS / WINDOW);
  }
  slope += pulseRings(world, footprint);
  vec4 shore = shoreline(world, I, swell, footprint);
  slope += shore.xy;
  bool rippled = dot(slope, slope) > 0.0;
  if (rippled) {
    slope /= sqrt(1.0 + dot(slope, slope) / (SLOPE_LIMIT * SLOPE_LIMIT));
    // At low angles the far side of a wave hides behind its crest. Ease that slope toward three quarters of the
    // look-down angle, instead of a hard stop that turns whole crests into flat bright bars. Side slopes stay whole.
    float hidden = min(dot(slope, ahead), 0.0), limit = 0.75 * -I.y / level;
    slope += ahead * hidden * (inversesqrt(1.0 + hidden * hidden / (limit * limit)) - 1.0);
    N = normalize(vec3(-slope.x, 1.0, -slope.y));
  }
  float facing = max(dot(-I, N), 1e-6);

  vec3 R = reflect(I, N);
  vec3 Rx = dFdx(R), Ry = dFdy(R);
  float fresnel = F0 + (1.0 - F0) * pow(clamp(1.0 - facing, 0.0, 1.0), 5.0);
  vec3 mirror = cosmicSky(R, Rx, Ry, lobe2, 1.0 + min(sqrt(lobe2) * 20.0, 3.0));
  mirror = reflectOutcrop(world, I, R, rippled, mirror);

  if (crest > 0.0) mirror += crestGlint(I, slope, fine, crest) * GLINT;
  float live = smoothstep(0.002, 0.030, swell), steep = min(length(slope) / SLOPE_LIMIT, 1.0);
  vec3 light = mirror * fresnel + underwater(rel, I, refract(I, N, 0.75019), rippled, footprint, live, steep) * (1.0 - fresnel);
  float air = shore.w + pulseFoams(world, footprint) * (1.0 - smoothstep(0.003, 0.010, footprint));
  if (air > 0.0) light = mix(light, FOAM * uSkyLight, min(air * foamLace(world, footprint), 1.0) * FOAM_COVER);
  // The curl stands steep against the stone, so it mirrors a little of the low sky at every angle.
  if (shore.z > 0.0) light += meniscusFilm(I.xz) * (CURL_LIGHT * shore.z);
  return light;
}
`;

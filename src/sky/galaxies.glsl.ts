import { NOISE3_GLSL, NOISE_GLSL } from '../core/noise.glsl';

/** A spiral galaxy. Angles in degrees. cosmicSky draws its finest dust in the same disk frame, so both read this one table. */
export interface Disk {
  azimuth: number; elevation: number;
  angle: number;      // tilt of the long axis from the horizon
  radius: number;     // angular radius
  cosTilt: number;    // 1 face-on, 0 edge-on
  nearness: number;   // mild perspective between the near and far side
  winding: number;    // 1 / tan(pitch angle), signed
  spin: number;       // rad/s
  phase: number;
}
export const GREAT_DISK: Disk = { azimuth: -3, elevation: 21.5, angle: 26, radius: 32, cosTilt: 0.44, nearness: 0.1, winding: 4, spin: 0.0028, phase: 2.1 };
export const PAIR_DISK: Disk = { azimuth: -126, elevation: 24, angle: 24, radius: 19, cosTilt: 0.86, nearness: 0.04, winding: 3.2, spin: 0.0022, phase: 1.85 };
export const SOMBRERO = { azimuth: 36, elevation: 14.5 };
/** Beyond this distance from its center (in disk radii) a galaxy is exactly dark. */
export const DISK_END = 1.6;

const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const spiralOf = (g: Disk, bulge: number, light: number, seed: number) =>
  `Spiral(aim(${f(g.azimuth)}, ${f(g.elevation)}), radians(${f(g.angle)}), tan(radians(${f(g.radius)})), ${f(g.cosTilt)}, ${f(g.nearness)}, `
  + `2.0, ${f(g.winding)}, ${f(g.spin)}, ${f(g.phase)}, ${f(bulge)}, ${f(light)}, ${f(seed)})`;

/** Procedural deep sky, baked one cube face at a time. World axes at time zero: -Z ahead, +X right, +Y up. */
export const GALAXIES_FRAGMENT = /* glsl */ `
out vec4 outColor;
uniform vec3 uFaceRight;
uniform vec3 uFaceUp;
uniform vec3 uFaceForward;
uniform float uInvSize;
uniform float uTime;
${NOISE_GLSL}
${NOISE3_GLSL}

// AgX pulls blue toward steel grey and red toward beige. These tints are deeper than the colour seen on screen.
// Rough screen colour at a light of 0.25 to 0.6: sapphire #3f6a9a to #6a93c2, rose #a34854 to #cc727d.
const vec3 VOID = vec3(0.00070, 0.00125, 0.00340);
const vec3 IVORY = vec3(1.0, 0.896, 0.701);    // #fff3da
const vec3 AMBER = vec3(1.0, 0.500, 0.175);    // #ffbe78
const vec3 GOLD = vec3(1.0, 0.600, 0.280);
const vec3 SAPPHIRE = vec3(0.090, 0.270, 1.050);
const vec3 AZURE = vec3(0.270, 0.550, 1.250);
const vec3 INDIGO = vec3(0.110, 0.130, 0.560);
const vec3 TEAL = vec3(0.070, 0.480, 0.640);
const vec3 ROSE = vec3(1.0, 0.135, 0.245);
const vec3 CRIMSON = vec3(1.0, 0.062, 0.135);  // the cooler rim of a rose cloud
const vec3 VIOLET = vec3(0.290, 0.150, 0.820);
const float DISK_END = ${f(DISK_END)};

vec3 aim(float azimuthDeg, float elevationDeg) {
  float a = radians(azimuthDeg), e = radians(elevationDeg);
  return vec3(sin(a) * cos(e), sin(e), -cos(a) * cos(e));
}
float sq(float x) { return x * x; }

/** Tangent plane at center: x along the long axis, y across it, z the cosine of the distance to the center. */
vec3 skyPlane(vec3 D, vec3 center, float positionAngle) {
  float cz = dot(D, center);
  vec3 east = normalize(cross(center, vec3(0.0, 1.0, 0.0)));
  vec3 north = cross(east, center);
  float ca = cos(positionAngle), sa = sin(positionAngle);
  return vec3(vec2(dot(D, east * ca + north * sa), dot(D, north * ca - east * sa)) / max(cz, 0.1), cz);
}

struct Spiral {
  vec3 center;
  float positionAngle;  // tilt of the long axis from the horizon, radians
  float size;           // tangent of the angular disk radius
  float cosTilt;        // 1 face-on, 0 edge-on
  float nearness;       // mild perspective between the near and far side
  float arms;
  float winding;        // 1 / tan(pitch angle), signed
  float spin;           // rad/s
  float phase;
  float bulge;
  float light;
  float seed;
};

/** Sky to the co-rotating frame of the disk. In that frame the arms never wind up. */
mat2 diskTurn(Spiral g) {
  float spin = g.phase + uTime * g.spin;
  float cs = cos(spin), ss = sin(spin);
  return mat2(cs, -ss, ss, cs);
}

/**
 * One star cloud resolved into points. The grid turns with the disk, but each point stays round in the sky and
 * wider than a texel, so it neither stretches with the tilt nor crawls. Returns light (x) and light * hue (y).
 */
vec2 speckle(vec2 p, mat2 back, float squash, float cells, float sigma, int seed, float fill) {
  vec2 grid = p * cells;
  ivec2 c = ivec2(floor(grid - 0.5));
  vec2 sum = vec2(0.0);
  for (int i = 0; i < 4; i++) {
    ivec2 id = c + ivec2(i & 1, i >> 1);
    vec3 h = hash33(ivec3(id, seed));
    vec2 off = grid - vec2(id) - 0.5;
    vec2 d = back * (off - 0.6 * (h.xy - 0.5)) / cells;
    d.y *= squash;
    vec2 window = max(1.0 - off * off, 0.0);             // 0 where the lookup ends, so a dense tier shows no cut points
    float u = h.z / fill;
    float light = h.z < fill ? (0.06 + u * u * u * u) * exp(-0.5 * dot(d, d) / (sigma * sigma)) : 0.0;
    sum += light * window.x * window.y * vec2(1.0, fract(h.x * 61.0));
  }
  return sum;
}

/**
 * Star nurseries: each cell holds a cloud of gas (x) with a knot of newborn stars (y) in its middle. 'rip' tears the cloud,
 * and the knot stays round.
 */
vec2 nursery(vec2 p, vec2 rip, mat2 back, float squash, float cells, float wide, float tight, int seed, float fill) {
  vec2 grid = p * cells;
  ivec2 c = ivec2(floor(grid - 0.5));
  vec2 sum = vec2(0.0);
  for (int i = 0; i < 4; i++) {
    ivec2 id = c + ivec2(i & 1, i >> 1);
    vec3 h = hash33(ivec3(id, seed));
    vec2 off = grid - vec2(id) - 0.5;
    vec2 at = (off - 0.6 * (h.xy - 0.5)) / cells;
    vec2 knot = back * at, gas = back * (at + rip);
    knot.y *= squash;
    gas.y *= squash;
    vec2 window = max(1.0 - off * off, 0.0);
    float u = h.z / fill;
    float light = h.z < fill ? (0.06 + u * u * u * u) * window.x * window.y : 0.0;
    sum += light * exp(-0.5 * vec2(dot(gas, gas), dot(knot, knot)) / vec2(wide * wide, tight * tight));
  }
  return sum;
}

/** Thin bright lines along the zero level of a noise field: dust filaments and ionization fronts. */
float ridge(float n, float sharpness) { return pow(clamp(1.0 - abs(n), 0.0, 1.0), sharpness); }

/**
 * A tilted disk of starlight. Two grand-design arms carry the light. Steeper 4-arm and 6-arm spurs branch off them,
 * and sheared cloud noise breaks all of them into flocculent feathers. Dust is an optical depth of ridged filaments.
 * Call it from one place only: the compiler copies this whole body into every call.
 */
void spiral(vec3 D, Spiral g, inout vec3 color, inout float density) {
  vec3 plane = skyPlane(D, g.center, g.positionAngle);
  vec2 q = plane.xy / g.size;
  float squash = max(g.cosTilt + g.nearness * q.y, 0.08);
  mat2 turn = diskTurn(g);
  vec2 p = turn * vec2(q.x, q.y / squash);
  float reach = length(p);
  if (plane.z < 0.2 || dot(q, q) > 2.6 || reach >= DISK_END) return;

  vec3 at = vec3(p, g.seed);
  vec2 sway = vec2(fbm3_3(at * 1.9), fbm3_3(at * 1.9 + 19.0));
  vec2 w = p + 0.10 * sway;
  float r = length(w);
  float lr = log(max(r, 0.02));
  float theta = atan(w.y, w.x);
  float psi = theta - lr * g.winding;                    // constant along an arm

  // Noise turned by a part of the winding: its clouds stretch into feathers that open more steeply than the arms. A full
  // turn would draw them out 18 to 1, which is what looks like brush strokes. The turn has no seam, unlike an angle.
  float twist = 0.17 * lr * g.winding;
  float ct = cos(twist), st = sin(twist);
  vec2 s = vec2(ct * w.x + st * w.y, ct * w.y - st * w.x);
  float shear1 = fbm3_3(vec3(s * 6.3, g.seed + 7.0));
  float feather = fbm3_3(vec3(s * 16.0 + 0.9 * shear1, g.seed + 90.0));
  float texel = 2.0 * uInvSize / g.size;                 // one cube texel in disk units
  float fine = smoothstep(1.6, 3.0, 1.0 / (70.0 * texel) * min(squash, 1.0));
  float microCloud = fbm3_2(vec3(w * 41.0 + 1.6 * feather, g.seed + 21.0)) * (0.45 + 0.55 * fine);
  float cloud = smoothstep(-0.40, 0.44, shear1 + 0.35 * feather);

  // The disk has no rim. Its light falls off along a torn line that the arms and the clouds push in and out, and the last
  // factor only makes sure that it is dark where the lookup ends.
  float close = 1.0 - smoothstep(1.10, DISK_END, reach);
  float torn = reach + 0.26 * sway.x + 0.17 * shear1 + 0.10 * feather;
  float edge = (1.0 - smoothstep(0.38, 1.46, torn)) * close;

  float phase = g.arms * psi + 0.8 * sway.x + 0.85 * shear1 + 0.45 * feather;
  float rooted = smoothstep(0.06, 0.26, r);
  float mainArm = exp(2.5 * (cos(phase) - 1.0)) * rooted;
  float spur1 = exp(3.2 * (cos(2.0 * g.arms * (theta - 0.66 * lr * g.winding) + 2.1 + 2.4 * sway.y + 1.1 * shear1) - 1.0)) * rooted;
  float spur2 = exp(3.6 * (cos(3.0 * g.arms * (theta - 0.48 * lr * g.winding) + 0.7 + 2.0 * sway.x + 1.5 * feather) - 1.0)) * rooted;
  float arm = mainArm + 0.42 * spur1 + 0.24 * spur2;
  float young = arm * (0.16 + 1.02 * cloud) * max(1.0 + 1.9 * feather, 0.08) * max(1.0 + 1.5 * microCloud, 0.12);

  // Dust: three octaves of warped ridges. They crowd along the shock front on the concave side of each arm (a negative
  // offset is the smaller radius), and thin tendrils of them cross the bright crest.
  vec3 murkAt = vec3(s * 5.2 + 0.55 * sway + 0.40 * feather, g.seed + 70.0);
  float ridgeBroad = ridge(2.3 * fbm3_2(murkAt), 2.6);
  float ridgeMid = ridge(2.9 * fbm3_2(vec3(s * 14.5 + 1.5 * shear1 + 0.7 * feather, g.seed + 110.0)), 3.0);
  float ridgeFine = ridge(2.3 * fbm3_2(vec3(s * 37.0 + 2.2 * feather, g.seed + 130.0)), 3.2) * fine;
  // Bok globules: small, dense, almost black beads of dust. They sit in the lanes only.
  float globule = smoothstep(0.26, 0.54, gn3(vec3(s * 47.0 + 1.7 * feather, g.seed + 190.0)) + 0.35 * microCloud) * fine;
  float shock = exp(mix(1.8, 3.4, smoothstep(0.10, 0.45, r)) * (cos(phase - 0.95) - 1.0)) * smoothstep(0.04, 0.30, r);
  float depth = ridgeBroad * (0.14 + 1.75 * shock) + ridgeMid * (0.20 + 1.35 * shock + 0.46 * mainArm)
    + ridgeFine * (0.16 + 0.95 * shock + 0.44 * mainArm) + 0.30 * shock * (1.0 - cloud) + globule * (1.50 * shock + 0.22 * mainArm);
  depth *= 1.75 * smoothstep(0.04, 0.17, r) * (1.0 - smoothstep(0.66, 1.24, r));
  depth *= inversesqrt(max(squash, 0.2) / 0.7);          // longer path through a tilted disk
  // Near the core the dust is lit from behind: amber at its thin rims, obsidian in the middle. In the blue outer disk it turns
  // deep indigo.
  vec3 absorb = mix(vec3(0.56, 1.0, 1.55), vec3(1.16, 1.0, 0.72), smoothstep(0.22, 0.58, r));
  // Some stars always lie in front of the dust.
  vec3 clear = mix(vec3(1.0), exp(-depth * absorb), 0.94);

  float fade = edge * edge;
  float grain = max(1.0 + 0.55 * microCloud, 0.2);
  float old = exp(-6.2 * r) * (0.86 + 0.28 * cloud);
  float thin = exp(-1.60 * r) * fade;
  float outer = smoothstep(0.15, 0.33, r);

  // Hydrogen: beads of glowing gas on the crest side of the dust lane. Each bead is a round cloud in the sky, torn to feathers
  // by the cloud noise and laced with threads, with its newborn stars in the middle.
  mat2 back = transpose(turn);
  int seed = int(g.seed);
  vec2 rip = 0.034 * vec2(feather, shear1) + 0.020 * vec2(microCloud, -feather);
  float h2Site = exp(2.6 * (cos(phase - 0.42) - 1.0)) * (0.70 + 0.30 * ridgeBroad) * outer;
  float lace = ridge(2.5 * fbm3_2(vec3(w * 52.0 + 1.5 * feather, g.seed + 150.0)), 2.0);
  vec2 large = nursery(p, rip, back, squash, 11.0, 0.0175, 0.90 * texel, 511 + seed, 0.70);
  vec2 small = nursery(p, 0.6 * rip, back, squash, 25.0, 0.0078, 0.70 * texel, 611 + seed, 0.60);
  float beads = 5.0 * large.x + 4.2 * small.x;
  float hot = large.y + 0.8 * small.y;
  float veil = sq(smoothstep(-0.10, 0.85, fbm3_2(vec3(w * 12.0 + 0.8 * vec2(feather, shear1), g.seed + 170.0)) + 0.5 * microCloud));
  float h2Halo = (1.0 - exp(-beads * (0.18 + 1.45 * lace))) * h2Site + 0.62 * veil * (0.20 + lace) * h2Site;
  float h2Core = (1.0 - exp(-0.7 * beads * beads)) * (0.45 + 0.75 * lace) * h2Site;

  // Gold and blue meet over a short distance. A long blend between them is what looks beige.
  float blue = smoothstep(0.11, 0.27, r + 0.06 * shear1);
  vec3 armTint = mix(SAPPHIRE, AZURE, clamp(arm * (0.25 + 0.75 * cloud), 0.0, 1.0));
  vec3 disk = mix(GOLD * 0.11, SAPPHIRE * (0.09 + 0.15 * cloud), blue);
  disk += mix(mix(GOLD, armTint, 0.55), armTint, blue) * 0.95 * young * (1.0 - 0.55 * h2Halo);
  vec3 light = (GOLD * old * 1.10 * fade + disk * thin) * grain;
  // The stellar halo: a faint exponential glow far past the last arm, drawn out into feathers. It carries the disk into the dark.
  float plume = max(0.45 + 0.55 * cloud + 0.70 * spur1 + 0.60 * feather, 0.0);
  light += mix(INDIGO, SAPPHIRE, cloud) * plume * exp(-2.1 * r) * close * close * blue * 0.085;

  // Three tiers of resolved clusters: hot blue supergiants on the young arms, associations, and fine stellar dust.
  float maxCells = floor(1.0 / (3.2 * texel));
  float c1 = floor(min(60.0, maxCells * 0.25)), c2 = floor(min(140.0, maxCells * 0.55)), c3 = min(300.0, maxCells);
  vec2 giants = speckle(p, back, squash, c1, 1.15 * texel, 211 + seed, 0.60);
  vec2 groups = speckle(p, back, squash, c2, 0.85 * texel, 11 + seed, 0.85);
  vec2 dust = speckle(p, back, squash, c3, 0.68 * texel, 411 + seed, 0.90);
  vec3 groupTint = mix(vec3(1.0, 0.82, 0.58), vec3(0.46, 0.68, 1.10), smoothstep(0.15, 0.6, groups.y / max(groups.x, 1e-4) + 0.5 * mainArm - 0.1));
  light += vec3(0.40, 0.64, 1.20) * giants.x * young * outer * fade * 2.6;
  light += groupTint * groups.x * thin * (0.16 + 1.15 * young) * 1.30;
  light += mix(vec3(1.0, 0.74, 0.46), vec3(0.50, 0.70, 1.10), blue) * dust.x * thin * fine * (0.12 + 0.95 * young) * 0.95;
  light *= 1.40 * clear;
  // The gas stands mostly in front of its dust ridge, so the ridge does not swallow its light. Deep crimson at the feathered
  // rim, rose-magenta inside, and a sapphire-white knot of new O and B stars at the heart.
  vec3 gas = mix(mix(CRIMSON, VIOLET, 0.16), vec3(1.0, 0.17, 0.36), h2Core) * (0.54 * h2Core + 0.68 * h2Halo);
  light += gas * thin * 1.55 * mix(clear, vec3(1.0), 0.62);
  light += vec3(0.62, 0.80, 1.20) * hot * h2Site * thin * 12.0;

  // Depth: dust faces turned to the core catch its light, and thick outer dust keeps a faint indigo glow.
  float inward = ridge(2.3 * fbm3_2(murkAt - vec3(0.15 * w / max(r, 0.05), 0.0)), 2.2);
  float facing = smoothstep(0.05, 0.55, ridgeBroad - inward) * min(depth, 1.0);
  light += AMBER * facing * 0.40 * exp(-3.0 * r) * (1.0 - smoothstep(0.24, 0.52, r)) * fade;
  light += INDIGO * (1.0 - clear.g) * blue * thin * 0.11;

  // The bulge is a rounder body than the disk. Dust on the near side crosses in front of it.
  float rb = length(vec2(q.x, q.y / mix(g.cosTilt, 1.0, 0.50)));
  float glow = 2.7 * exp(-pow(rb / (0.030 * g.bulge), 0.66)) + 0.34 * exp(-rb / (0.105 * g.bulge));
  float front = 1.0 - smoothstep(-0.05, 0.05, q.y);
  vec3 bulge = mix(AMBER, IVORY, exp(-rb * 11.0 / g.bulge)) * glow * close * mix(vec3(1.0), clear, 0.22 + 0.74 * front);
  // The inner halo: core light scattered toward us by the dust in front, so no lane there goes fully black.
  bulge += AMBER * 0.13 * exp(-rb / (0.17 * g.bulge)) * close * (1.0 + 0.5 * min(depth, 1.0));

  color = color * mix(vec3(1.0), clear, fade) + (light + bulge) * g.light;
  density = mix(density, clamp(0.26 + 0.80 * young, 0.0, 1.0), clamp(thin * 1.6, 0.0, 0.85)) * mix(1.0, dot(clear, vec3(0.333)), fade);
}

/** The stretched outer arm of the interacting pair: a log spiral that lifts off the disk toward the companion. */
float bridgeRadius(float angle, float winding) { return exp(angle / winding) + 0.05 * sq(max(angle + 0.6, 0.0)); }

/**
 * A small galaxy at the end of one outer arm, with the bridge of stars that joins them and a faint tail behind.
 * It lives in the co-rotating frame of its host, so the pair turns as one body and the bridge never breaks.
 */
void tidalCompanion(vec3 D, Spiral g, inout vec3 color, inout float density) {
  const float AT = 0.35;   // angle of the companion in the host frame
  vec3 plane = skyPlane(D, g.center, g.positionAngle);
  vec2 q = plane.xy / g.size;
  mat2 turn = diskTurn(g);
  vec2 p = turn * vec2(q.x, q.y / max(g.cosTilt + g.nearness * q.y, 0.08));
  float angle = atan(p.y, p.x);
  if (plane.z < 0.2 || dot(q, q) > 4.0) return;
  if (length(p) < 0.5 || angle < -1.5 || angle > 1.9) return;   // both the bridge and the companion are dark there

  float wobble = fbm3_4(vec3(p * 3.1, g.seed + 130.0));
  float cloud = fbm3_4(vec3(p * 9.0 + 0.6 * wobble, g.seed + 150.0));
  float beyond = smoothstep(AT, 1.3, angle);
  float width = mix(0.085, 0.050, smoothstep(-1.2, AT, angle)) + 0.11 * beyond;
  float across = (length(p) - bridgeRadius(angle, g.winding) + 0.05 * wobble) / width;
  float stream = exp(-across * across) * smoothstep(-1.5, -0.3, angle) * (1.0 - beyond) * (1.0 - 0.6 * smoothstep(AT, 0.7, angle));
  stream *= max(0.62 + 1.1 * cloud, 0.05);
  // Old golden stars keep to the inner side, young blue ones to the outer side.
  color += mix(GOLD, AZURE, smoothstep(-0.7, 0.8, across + 1.2 * wobble)) * stream * 0.42 * g.light;

  // The same point back in the sky: undo the turn, then the tilt.
  vec2 u = transpose(turn) * (bridgeRadius(AT, g.winding) * vec2(cos(AT), sin(AT)));
  vec2 home = vec2(u.x, u.y * g.cosTilt / (1.0 - g.nearness * u.y));
  vec2 e = q - home;
  float rb = length(e * vec2(1.0, 1.22));
  float glow = 2.3 * exp(-pow(rb / 0.030, 0.70)) + 0.40 * exp(-rb / 0.080);
  // Dust from the host arm crosses the near side of the companion.
  float toward = dot(e, -normalize(home));
  float dust = exp(-sq((toward - 0.050 - 0.05 * wobble) / 0.036)) * exp(-sq(rb / 0.20)) * max(0.65 + 1.3 * cloud, 0.0);
  vec3 clear = exp(-1.9 * dust * vec3(0.62, 1.0, 1.42));
  float shell = exp(-sq((rb - 0.17 - 0.06 * wobble) / 0.055)) * max(0.35 + 1.3 * cloud, 0.0);
  color = color * clear + (mix(AMBER, IVORY, exp(-rb * 13.0)) * glow * clear + SAPPHIRE * shell * 0.16) * g.light;
  density = mix(density, 0.85, clamp(stream * 0.7 + 0.8 * exp(-rb / 0.10), 0.0, 1.0));
}

/**
 * The companion, a sombrero like M104: a great smooth golden bulge in a thin brim of stars, seen 3 degrees above its plane.
 * A thick ring of clumped dust runs along the brim. Its near side crosses in front of the core, its far side passes behind it.
 */
void edgeOn(vec3 D, vec3 center, float positionAngle, float size, inout vec3 color, inout float density) {
  vec3 plane = skyPlane(D, center, positionAngle);
  if (plane.z < 0.5) return;
  vec2 q = plane.xy / size;
  if (abs(q.x) > 1.6 || abs(q.y) > 0.8) return;
  const float BRIM = 0.052;                              // height of the brim over its width
  float ax = abs(q.x);
  float n = fbm3_3(vec3(q * vec2(6.0, 17.0), 41.0));     // clouds of dust, 0.1 to 0.02 of the galaxy wide
  float grit = fbm3_2(vec3(q * vec2(27.0, 62.0), 57.0)); // knots of dust and star clouds, a few texels wide
  float y = q.y + 0.010 * sin(q.x * 2.7 + 0.4);
  float window = 1.0 - smoothstep(0.45, 0.80, length(q * vec2(0.5, 1.0)));

  // The dust ring is a torus: each side is a soft band round its own arc, and the noise frays both fringes of it. The two bands
  // melt into one toward the ends, so the ring has no drawn outline there, and thin out into the halo.
  float arc = BRIM * sqrt(max(0.62 - ax * ax, 0.0) + 0.012), fray = 0.013 * n + 0.006 * grit;
  float thick = 0.0215 + 0.012 * n;
  float clump = max(1.00 + 0.80 * n + 0.75 * grit, 0.42) * (1.0 - smoothstep(0.62, 1.02, ax + 0.16 * n));
  float front = clump * exp(-pow(abs(y + arc + fray) / thick, 1.7)), rear = clump * exp(-pow(abs(y - arc + fray) / thick, 1.7));
  vec3 clear = exp(-2.5 * front * vec3(0.66, 1.0, 1.36));
  vec3 behind = exp(-0.75 * rear * vec3(0.66, 1.0, 1.36));

  float reach = 1.0 - smoothstep(0.42, 1.22, ax + 0.14 * n);
  float r = length(vec2(q.x, y / BRIM)) + 0.10 * n + 0.06 * grit;   // radius in the plane of the brim, torn by the clouds
  float blade = exp(-pow(abs(y) / (0.030 + 0.020 * (1.0 - min(ax, 1.0))), 1.2)) * exp(-2.0 * ax) * reach;
  float brim = exp(-1.7 * r) * (1.0 - smoothstep(0.35, 1.45, r)) * (1.0 + 0.7 * grit);
  float mantle = exp(-pow(abs(y) / 0.085, 1.3)) * exp(-1.6 * ax) * reach * smoothstep(0.12, 0.50, ax);
  vec3 tint = mix(GOLD, mix(GOLD, AZURE, 0.80), smoothstep(0.16, 0.62, ax));

  float rb = length(q * vec2(1.0, 1.22));
  float bulge = 1.9 * exp(-pow(rb / 0.036, 0.72)) + 0.44 * exp(-rb / 0.088) + 0.045 * exp(-rb / 0.24) * window;
  vec3 light = (tint * (0.62 * blade * (1.0 + 0.8 * n) + 0.30 * brim)) * behind;
  light += mix(AMBER, IVORY, exp(-rb * 8.5)) * bulge;
  // The core shines through the thin fringes of the ring from behind, so they glow amber.
  vec3 rim = AMBER * (front * exp(-1.6 * front) * (0.10 * exp(-rb / 0.16) + 0.012 * reach));
  color = color * mix(vec3(1.0), clear * behind, reach) + light * clear + rim + SAPPHIRE * mantle * 0.085;
  density = mix(density, 0.8, clamp(blade * 2.0, 0.0, 1.0)) * mix(1.0, clear.g, reach);
}

/**
 * A Magellanic star cloud: an old golden bar in a ragged blue body, wrapped in teal and rose gas, with faint indigo
 * tidal streamers around it. The filaments are soft level lines of cloud noise, each inside a wider glow. Its single
 * stars come from the density, like all field stars.
 */
void starCloud(vec3 D, vec3 center, float positionAngle, float size, inout vec3 color, inout float density) {
  vec3 plane = skyPlane(D, center, positionAngle);
  if (plane.z < 0.5) return;
  vec2 q = plane.xy / size;
  float tide = (1.0 - smoothstep(0.75, 1.65, length(q))) * smoothstep(0.05, 0.17, D.y);   // dark before the horizon
  if (dot(q, q) > 2.9) return;
  vec2 sway = vec2(fbm3_3(vec3(q * 1.7, 211.0)), fbm3_3(vec3(q * 1.7, 230.0)));
  float body = 1.0 - smoothstep(0.10, 1.30, length(q * vec2(1.0, 1.35)) + 0.55 * sway.x);
  if (max(body, tide) <= 0.0) return;
  vec2 w = q + 0.22 * sway;
  float gas = fbm3_4(vec3(w * 3.0, 250.0));
  float curl = fbm3_4(vec3(w * 3.6 + 0.8 * gas, 270.0 + 0.6 * gas));
  float clump = fbm3_3(vec3(w * 12.0 + 0.8 * curl, 290.0));
  float cloud = smoothstep(-0.42, 0.50, gas);
  // Shock threads: two finer nets of filaments that follow the folds of the large ones.
  float net = fbm3_2(vec3(w * 13.0 + 1.5 * vec2(curl, gas), 310.0));
  float mesh = fbm3_2(vec3(w * 31.0 + 2.2 * vec2(net, clump), 330.0));
  float threads = (0.75 * exp(-sq(net / 0.050)) + 0.55 * exp(-sq(mesh / 0.075))) * (0.25 + 0.95 * cloud);
  float strands = exp(-sq(curl / 0.070)) * (0.45 + 0.9 * cloud) + 0.55 * exp(-sq((gas - 0.14) / 0.050)) + 0.50 * threads;
  strands += 0.30 * exp(-sq(curl / 0.23)) * cloud;       // the glow around each filament
  strands *= max(1.0 + 1.2 * clump, 0.1) * body;

  // One great nursery, as in the Large Magellanic Cloud: a cyan heart in a rose shell, and a torn crimson shell far
  // out. The gas noise bends the radius, so no shell closes into a drawn ring.
  float rn = length(w - vec2(0.40, 0.17)) + 0.16 * curl + 0.07 * clump;
  float heart = exp(-sq(rn / 0.092)), rind = exp(-sq((rn - 0.15) / 0.080));
  float outer = exp(-sq((rn - 0.33) / 0.085)) * smoothstep(-0.10, 0.30, gas + 0.5 * clump) * body;
  float rosy = clamp(smoothstep(-0.02, 0.24, sway.y + 0.35 * clump) + rind, 0.0, 1.0);

  float bar = exp(-sq((w.y + 0.10 * w.x) / 0.135) - sq((w.x + 0.08) / 0.50)) * max(0.75 + 0.9 * gas + 0.5 * clump, 0.0) * body;
  vec3 light = SAPPHIRE * body * body * (0.05 + 0.27 * cloud * max(1.0 + clump, 0.0));
  light += mix(INDIGO, SAPPHIRE, 0.75 * cloud) * exp(-sq((gas + 0.06) / 0.13)) * tide * (1.0 - 0.7 * body) * 0.15;
  light += mix(GOLD, IVORY, 0.25 * bar) * bar * 0.49;
  light += mix(mix(SAPPHIRE, TEAL, 0.65), mix(ROSE, CRIMSON, 0.35), rosy) * strands * 0.39;
  vec3 nurseryGlow = mix(ROSE, CRIMSON, smoothstep(0.13, 0.27, rn)) * (rind * 0.80 + outer * 0.34);
  nurseryGlow += mix(TEAL, AZURE, 0.42) * heart * 1.40;
  light += nurseryGlow * (0.45 + 0.70 * cloud) * max(1.0 + 1.3 * clump, 0.1) * (0.72 + 0.75 * threads);

  float texel = 2.0 * uInvSize / size;
  vec2 lights = speckle(q, mat2(1.0), 1.0, floor(1.0 / (15.0 * texel)), 1.15 * texel, 611, 0.45);
  light += vec3(0.40, 0.64, 1.20) * lights.x * body * smoothstep(0.02, 0.30, clump + 0.3 * gas + 0.4 * heart) * 1.7;

  // Dark rifts with torn rims, and thin dust veins across the bright gas.
  float depth = (2.3 * smoothstep(0.02, 0.42, -gas - 0.25 * clump - 0.20 * net) + 0.75 * ridge(3.2 * net + 0.8 * mesh, 3.0) * smoothstep(-0.05, 0.30, -curl)) * body;
  vec3 clear = exp(-depth * vec3(0.80, 1.0, 1.10));
  color = color * mix(vec3(1.0), clear, body) + light * clear;
  density = mix(density, clamp(0.55 + 0.5 * cloud, 0.0, 1.0) * clear.g, body);
}

/**
 * A thin veil between the edge-on galaxy and the star cloud (azimuth 51 to 108, highest near 26 degrees). Sapphire
 * and violet dust runs along one arc, with a few rose and teal filaments. It ends before the blade of the edge-on
 * galaxy and is dark near the horizon, so the water below it stays calm.
 */
void eastVeil(vec3 D, inout vec3 color, inout float density) {
  vec3 plane = skyPlane(D, aim(77.0, 23.0), 0.0);
  if (plane.z < 0.7 || D.y < 0.05) return;
  vec2 q = plane.xy / 0.488;                             // tan(26 degrees)
  q.y -= 0.11 + 0.16 * q.x - 0.31 * q.x * q.x;           // the arc, from one neighbour to the other
  float along = smoothstep(-1.0, -0.42, q.x) * (1.0 - smoothstep(0.65, 1.15, q.x)) * smoothstep(0.05, 0.17, D.y);
  if (along <= 0.0 || abs(q.y) > 0.95) return;

  // Slow noise along the arc and faster noise across it: the wisps sweep instead of clumping.
  vec2 flow = q * vec2(1.7, 3.1);
  float sway = fbm3_3(vec3(flow * 0.8, 331.0));
  float gas = fbm3_4(vec3(flow + 0.9 * sway, 350.0 + 0.5 * sway));
  float curl = fbm3_3(vec3(flow * 1.5 + 0.8 * gas, 370.0 + 0.6 * gas));
  float body = along * exp(-sq((q.y + 0.34 * sway) / 0.36)) * (1.0 - smoothstep(0.70, 0.95, abs(q.y)));
  float cloud = smoothstep(-0.32, 0.42, gas);
  float comb = fbm3_2(vec3(flow * vec2(3.6, 7.4) + 1.9 * curl, 390.0));   // fine fibres along the arc
  float strands = (exp(-sq(curl / 0.065)) + 0.40 * exp(-sq(curl / 0.24))) * max(1.0 + 1.7 * comb, 0.1) * cloud * body;

  vec3 light = mix(VIOLET, SAPPHIRE, smoothstep(-0.22, 0.20, sway + 0.5 * curl)) * body * (0.025 + 0.155 * cloud * cloud * max(1.0 + 1.0 * comb, 0.1));
  light += mix(mix(TEAL, AZURE, 0.25), ROSE, smoothstep(-0.10, 0.12, sway - 0.4 * gas)) * strands * 0.135;
  vec3 clear = exp(-1.1 * smoothstep(0.05, 0.42, -gas) * body * vec3(0.80, 1.0, 1.15));
  color = (color + light) * clear;
  density = clamp(density + 0.16 * body * cloud, 0.0, 1.0) * clear.g;
}

/**
 * The Milky Way. It leaves the horizon left of the great galaxy (azimuth -65), arches 50 degrees high behind the
 * player and sets beside the star cloud (azimuth 115). This keeps it clear of the hero and fills the views away
 * from it: golden star clouds in the core belt, a wide sapphire veil, bright nebulae and the dark Great Rift.
 * The rich look fades out (lift = 0) toward the horizon. The whole band fades out (calm = 0) in the sector azimuth
 * -78 to -22, elevation 5 to 32. The deep opening in the water mirrors that sector, and the Leviathan passes under
 * it, so keep it dark.
 */
void stellarRiver(vec3 D, inout vec3 color, inout float density) {
  float lat = asin(clamp(dot(D, aim(25.0, 40.0)), -1.0, 1.0));   // the pole of the band
  float near = 1.0 - smoothstep(0.62, 0.82, abs(lat));
  if (near <= 0.0) return;
  // An oblique, warped domain. On the plain axes the noise lattice would show as straight cuts.
  const mat3 OBLIQUE = mat3(0.36, 0.48, -0.80, -0.80, 0.60, 0.0, 0.48, 0.64, 0.60);
  vec3 q = OBLIQUE * D;
  float dustGrain = gn3(q * 91.0);                       // before the warp, which would stretch it
  float w0 = fbm3_3(q * 2.9 + 5.0), w1 = fbm3_3(q * 2.9 + 33.0);
  q += 0.11 * vec3(w0, w1, w0 - w1);
  lat += 0.11 * fbm3_3(q * 2.3 + 5.0);

  // Full calm within about 24 degrees of the sector center, none beyond 36. The cloud noise bends the border, so it
  // reads as the ragged end of the river and not as a drawn circle.
  float calm = 1.0 - smoothstep(0.809, 0.9135, dot(D, aim(-50.0, 18.0)) + 0.05 * w1);
  near *= calm;
  float lift = calm * smoothstep(0.05, 0.17, D.y);

  // Two places on the band: the swollen golden heart, and an emission complex beside the interacting pair. The
  // complex sits on the middle line of the band (lat = 0), well clear of the calm sector.
  float heart = exp((dot(D, aim(152.0, 35.6)) - 1.0) / 0.075);
  float forge = 1.7 * exp((dot(D, aim(-102.0, 35.65)) - 1.0) / 0.050);
  float veil = exp(-sq(lat / 0.30)) * near;
  float band = exp(-sq(lat / 0.21)) * near;
  float inner = exp(-sq(lat / (0.095 + 0.085 * heart))) * near;

  float billow = fbm3_4(q * 5.1 + 17.0);
  float cloud = smoothstep(-0.42, 0.50, billow);
  float murk = fbm3_4(q * 3.7 + 29.0 + 0.5 * w0);
  float ember = fbm3_4(q * 8.3 + 61.0 + 0.7 * billow);
  float lace = lift * fbm3_3(q * 17.0 + 83.0 + 0.9 * ember);   // fine folds in the dust and the gas
  // Dust cloudlets with torn edges. A second, coarser noise breaks them up, so they never close into drawn outlines.
  float shred = fbm3_3(q * 23.0 + 47.0 + 1.1 * ember);
  float veins = smoothstep(-0.02, 0.42, shred + 0.30 * murk) * (0.55 + 0.45 * smoothstep(-0.2, 0.4, lace));
  float mottle = 1.0 + 0.16 * dustGrain + 0.80 * shred;

  // The Great Rift: a chain of soft dark clouds along the middle of the band, with thinner side clouds.
  float spine = exp(-sq((lat - 0.02 - 0.05 * w1) / 0.105));
  // Its ramps are long and its depth is low where the look is rich, so no cloud before it ends in a cut edge.
  float rift = smoothstep(-0.34, 0.66, murk + 0.22 * ember + 0.16 * lace) * spine + 0.30 * smoothstep(-0.10, 0.65, murk - 0.4 * billow) * band;
  // The ionization front: a soft glow on the folds of the gas. Dim filaments cross it as silhouettes.
  float rim = lift * exp(-sq(lace / 0.17)) * (0.5 + 0.3 * gn3(q * 38.0));
  rift += lift * 0.30 * exp(-sq((ember + 0.4 * lace) / 0.15)) * band * smoothstep(-0.40, 0.40, murk);
  rift += lift * veins * band * (0.14 + 0.50 * smoothstep(-0.30, 0.45, murk));
  vec3 clear = exp(-(3.5 - 0.6 * lift) * rift * vec3(0.70, 1.0, 1.30));

  // Star clouds: bright condensations with deep gaps between them, amber at the rim and ivory in the middle.
  float cumulus = cloud * cloud * (0.45 + 1.1 * smoothstep(-0.30, 0.45, ember + 0.5 * billow + 0.4 * lace));
  vec3 light = mix(INDIGO, SAPPHIRE, cloud) * veil * (0.022 + 0.062 * cloud);
  light += mix(AMBER, IVORY, clamp(0.55 * cumulus * inner, 0.0, 0.6) * (1.0 - 0.35 * lift)) * inner * cumulus
    * (0.22 + 0.42 * heart + lift * (0.07 + 0.22 * heart + 0.14 * forge));
  light += AMBER * heart * band * (0.055 + 0.030 * lift);

  // Hydrogen glows rose where stars form, crimson at the rim. Dust beside it reflects their light as teal and blue.
  float gas = band * (0.16 + 0.24 * inner + 1.10 * forge);
  float threads = 1.0 + lift * (0.40 * exp(-sq(lace / 0.16)) - 0.20);
  float rose = sq(smoothstep(-0.16, 0.60, ember + 0.30 * lace));
  float teal = sq(smoothstep(-0.16, 0.60, 0.30 * lace - ember));
  vec3 glow = mix(ROSE, CRIMSON, 0.65 * lift * (1.0 - rose)) * rose * smoothstep(-0.18, 0.38, w1 + 0.30 * forge) * (0.14 + 0.26 * rim);
  glow += mix(TEAL, mix(SAPPHIRE, AZURE, lift), 0.40) * teal * smoothstep(-0.20, 0.34, w0 + 0.30 * forge) * (0.36 - 0.18 * lift + 0.40 * rim);
  glow *= gas * threads;
  // Around the forge: a wide teal veil, and crimson rims where its light meets the dust.
  glow += lift * band * (mix(TEAL, AZURE, 0.35) * forge * cloud * 0.060 + CRIMSON * rim * smoothstep(-0.05, 0.60, rift) * (0.03 + 0.10 * forge));

  // A part of the gas lies in front of the rift, so the dust does not swallow all of its light.
  color = color * mix(vec3(1.0), clear, band) + (light * clear + glow * mix(clear, vec3(1.0), 0.22 * lift)) * mottle;
  density = clamp(density + 0.52 * band * cloud + 0.20 * inner, 0.0, 1.0) * mix(1.0, clear.g, band);
}

void main() {
  vec2 st = gl_FragCoord.xy * uInvSize * 2.0 - 1.0;
  vec3 ray = uFaceForward + st.x * uFaceRight + st.y * uFaceUp;
  vec3 D = normalize(ray);

  // The void is never flat black: thin sapphire, indigo and teal cirrus drifts between the great objects.
  float mist = fbm3_4(D * 1.7 + 2.0);
  float wisp = fbm3_4(D.zxy * 3.1 + 47.0 + 0.7 * mist);
  vec3 color = VOID * (1.0 + 0.55 * mist);
  color += mix(INDIGO, mix(SAPPHIRE, TEAL, 0.35), smoothstep(-0.25, 0.30, wisp)) * 0.022 * smoothstep(-0.20, 0.55, mist + 0.55 * wisp);
  float density = clamp(0.22 + 0.22 * mist, 0.05, 0.6);
  stellarRiver(D, color, density);

  // No single field stars here: a cube texel is wider than a 4K pixel. cosmicSky draws them all, from this density.
  eastVeil(D, color, density);
  starCloud(D, aim(118.0, 18.0), radians(20.0), tan(radians(14.0)), color, density);
  edgeOn(D, aim(${f(SOMBRERO.azimuth)}, ${f(SOMBRERO.elevation)}), radians(-11.0), tan(radians(11.5)), color, density);

  Spiral pair = ${spiralOf(PAIR_DISK, 0.8, 1.05, 91)};
  Spiral nearest = ${spiralOf(GREAT_DISK, 1.15, 1, 17)};
  // The centers are 108 degrees apart. The disks end 45 (great galaxy) and 29 (pair) degrees from their centers, so
  // only the nearer one can light a texel. If you move or enlarge one, keep both ends below half the distance.
  if (dot(D, pair.center) > dot(D, nearest.center)) nearest = pair;
  spiral(D, nearest, color, density);
  tidalCompanion(D, pair, color, density);

  outColor = vec4(min(color, vec3(60.0)), density);
}
`;

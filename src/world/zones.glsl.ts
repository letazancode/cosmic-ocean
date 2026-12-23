import { ABYSS, SHOAL } from '../core/cosmicState';
import { APRON, CRESCENT, KEEP_CLEAR, PEDESTALS, RIFT, RIFT_JOIN, RING, SPUR, STARFALL, WELL } from './zones';

const f = (n: number) => n.toFixed(5);
const v = (p: { x: number; z: number; radius: number }) => `vec3(${f(p.x)}, ${f(p.z)}, ${f(p.radius)})`;
const rift = (i: number) => `vec3(${RIFT[i].map(f).join(', ')})`;

/**
 * Outlines of the shoal, its side cleft, the outcrop and the abyss, shared by the floor bake and the water optics, so the glow always starts
 * where the floor ends. GPU twin of `sideCleftWall`, `riftBank`, `shoalInside` and `abyssEdge` in `zones.ts`: change both together. Needs NOISE_GLSL.
 */
export const CHASM_GLSL = /* glsl */ `
const vec3 ABYSS = vec3(${f(ABYSS.x)}, ${f(ABYSS.z)}, ${f(ABYSS.radius)});
/** 0 at the overlook, 1 from 1.5 m away: no fracture may cut the place where the walk ends. */
float shoalKeep(vec2 p) { return smoothstep(0.5, 1.5, length(p - vec2(${f(SHOAL.overlookX)}, ${f(SHOAL.overlookZ)}))); }
/** 0 along the joints that split the shoal. */
float shoalJoint(vec2 p) { return abs(sn2(p * 0.62 + 9.0)); }
/** Smooth minimum: two outlines meet in a round corner about k wide. */
float chasmMin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - 0.25 * h * h * k;
}
/** Metres outside one leg of the rift. a, b: x, z and half-width at its ends. */
float riftLeg(vec2 p, vec3 a, vec3 b) {
  vec2 rel = p - a.xy, run = b.xy - a.xy;
  float t = clamp(dot(rel, run) / dot(run, run), 0.0, 1.0);
  return length(rel - run * t) - mix(a.z, b.z, smoothstep(0.0, 1.0, t));
}
/** The winding side cleft: metres outside its broken wall, negative inside. It keeps 0.3 m clear of the straight walk. */
float sideCleftWall(vec2 p) {
  const vec3 A = ${rift(0)}, B = ${rift(1)}, C = ${rift(2)}, D = ${rift(3)};
  float wall = chasmMin(chasmMin(riftLeg(p, A, B), riftLeg(p, B, C), ${f(RIFT_JOIN)}), riftLeg(p, C, D), ${f(RIFT_JOIN)});
  float walk = 0.3 + p.x - 0.052 * p.y;
  if (wall >= 1.6) return -chasmMin(-wall, -walk, 0.2);
  float warp = 0.11 * sn2(p * 0.8 + 83.0) - 0.05 + 0.16 * abs(sn2(p * 1.9 + 29.0));
  return -chasmMin(-wall - (1.0 - smoothstep(0.8, 1.6, wall)) * warp, -walk, 0.2);
}
/** The blocks of the outcrop at the waterline: x, z, mean radius. */
const vec3 PEDESTALS[${PEDESTALS.length}] = vec3[](${PEDESTALS.map(v).join(', ')});
/** How far the apron reaches out from the blocks (m), before the fray. */
const float APRON = ${f(APRON)};
/** Metres outside the fused blocks of the outcrop at the waterline, negative inside. */
float outcropOut(vec2 p) {
  float outside = 999.0;
  for (int i = 0; i < ${PEDESTALS.length}; i++) outside = chasmMin(outside, length(p - PEDESTALS[i].xy) - PEDESTALS[i].z, 0.5);
  return outside;
}
float footFray(vec2 p) { return 0.22 * sn2(p * 0.9 + 53.0) + 0.20 * abs(sn2(p * 1.7 + 67.0)) - 0.10; }
/** 0 along the joints that split the apron into blocks. */
float reefJoint(vec2 p) { return smoothstep(0.03, 0.13, abs(sn2(p * 2.1 + 43.0))); }
/** 0 where a block of the outer shelf of the apron is gone, so the open floor shows there. */
float reefBlocks(vec2 p) { return smoothstep(-0.55, -0.25, sn2(p * 0.9 + 73.0)); }
/** The shoal before the cleft cuts it. */
float shoalOutline(vec2 p) {
  float d = -p.y;
  float cx = 1.1 - 0.1435 * (d - 21.0) - 0.45 * sin(0.36 * (d - 26.0)) * (1.0 - smoothstep(33.0, 38.0, d));
  float w = mix(2.6, 1.8, smoothstep(22.0, 42.0, d));
  float ragged = 0.20 * sn2(p * 0.55 + 71.0) + 0.07 * sn2(p * 1.7 + 23.0);
  float headland = 0.26 * sin(0.83 * d + 1.9 * sin(0.31 * d) + 1.6 * (p.x - cx));
  float notch = 0.26 * max(1.0 - 3.0 * shoalJoint(p), 0.0);
  return w + ragged + shoalKeep(p) * (headland - notch) - length(vec2(p.x - cx, max(d - 42.0, 0.0) * w * 0.5));
}
/** Broken basalt along both walls of the side cleft where it bends: metres inside it. */
float riftBank(vec2 p, float wall) {
  float d = -p.y;
  return 0.55 - abs(wall - 0.50) + 0.22 * sn2(p * 0.9 + 17.0)
    - 1.4 * (1.0 - smoothstep(27.0, 29.5, d)) - 1.4 * smoothstep(36.0, 38.5, d);
}
/** The rock as the water sees it, with the banks and the apron. The floor of the side cleft is open water, from 0.36 m inside its wall. */
float shoalInside(vec2 p) {
  float outside = outcropOut(p) - APRON;
  if (outside < 1.0) outside += (1.0 - smoothstep(0.6, 1.0, outside)) * footFray(p);
  float wall = sideCleftWall(p), rock = max(min(shoalOutline(p), wall + 0.36), -outside);
  return p.y < -26.5 && p.y > -39.0 && p.x > -12.5 ? max(rock, riftBank(p, wall)) : rock;
}
float abyssEdge(vec2 p) {
  float basin = length(p - ABYSS.xy) - ABYSS.z;
  float bay = (length((p + vec2(0.9, 37.5)) / vec2(8.5, 12.5)) - 1.0) * 8.5;
  float k = max(3.0 - abs(basin - bay), 0.0) / 3.0;
  return min(basin, bay) - 0.75 * k * k + 1.1 * sn2(p * 0.11 + 14.0) + 0.45 * sn2(p * 0.31 + 47.0);
}
`;

/** GPU twin of `zones.ts`: change both together. Needs NOISE_GLSL. */
export const ZONES_GLSL = /* glsl */ `
${CHASM_GLSL}
struct Bed { float h, pale, sand, dark, shoal; };
const vec3 CRESCENT = ${v(CRESCENT)}, RING = ${v(RING)}, WELL = ${v(WELL)}, STARFALL = ${v(STARFALL)};
const vec2 KEEP_CLEAR[${KEEP_CLEAR.length}] = vec2[](${KEEP_CLEAR.map((c) => `vec2(${f(c.x)}, ${f(c.z)})`).join(', ')});
const vec2 SPUR_A = vec2(${f(SPUR.ax)}, ${f(SPUR.az)}), SPUR_B = vec2(${f(SPUR.bx)}, ${f(SPUR.bz)});
const float CELL = 52.0, PI = 3.14159265;

float sq(float x) { return x * x; }
float window4(float d, float a, float b, float c, float e) { return smoothstep(a, b, d) * (1.0 - smoothstep(c, e, d)); }
/** 1 on the line, 0 beyond 1.45 half-widths. */
float band(float x, float w) { return 1.0 - smoothstep(w * 0.55, w * 1.45, abs(x)); }

vec2 spine(float d) {
  float e = exp(-sq(d / 16.0));
  float s = 2.6 * sin(d * 0.093) + 3.4 * sin(d * 0.041 + 0.35);
  float t = 0.2418 * cos(d * 0.093) + 0.1394 * cos(d * 0.041 + 0.35);
  return vec2(-0.0524 * d + (1.0 - e) * s, -0.0524 + (1.0 - e) * t + e * (d / 128.0) * s);
}

float channel(vec2 p) {
  float d = -p.y;
  if (d < -4.0 || d > 112.0) return 0.0;
  vec2 s = spine(d);
  float stray = 0.42 * sn2(p * 0.37 + 5.0) * smoothstep(6.0, 15.0, d);
  float x = (p.x - s.x + stray) / length(vec2(1.0, s.y));
  float gap = 1.0 - smoothstep(9.5, 14.0, d);
  float w = mix(0.17 + 0.05 * sn2(p * 0.7 + 33.0), 0.56 + 0.2 * sn2(p * 0.13 + 21.0), smoothstep(8.5, 14.0, d));
  float left = x + gap * (0.8 + 0.16 * sn2(p * 0.9 + 11.0));
  float right = x - gap * (0.8 + 0.16 * sn2(p * 0.9 + 57.0));
  float c = max(band(left, w), band(right, w)) * mix(1.0, 0.78 + 0.22 * sn2(p * 0.55 + 90.0), gap)
    * window4(d, -3.4, -1.2, 98.0, 110.0);
  float east = 5.2 * sq(sin(PI * clamp((d - 62.0) / 26.0, 0.0, 1.0)));
  float west = -3.8 * sq(sin(PI * clamp((d - 67.0) / 16.0, 0.0, 1.0)));
  c = max(c, band(x - east, 0.42) * window4(d, 62.0, 64.0, 86.0, 88.0));
  c = max(c, band(x - west, 0.36) * window4(d, 67.0, 68.5, 81.5, 83.0));
  vec2 rel = p - SPUR_A;
  float len = length(SPUR_B - SPUR_A);
  vec2 u = (SPUR_B - SPUR_A) / len;
  float run = dot(rel, u), t = clamp(run / len, 0.0, 1.0);
  float off = length(vec2(rel.x * u.y - rel.y * u.x + 0.9 * sin(PI * t), run - t * len)) + 0.15 * abs(stray);
  return max(c, 0.9 * band(off, mix(0.40, 0.26, t)));
}

void ringPool(inout Bed b, float r, float radius, float n, float lane) {
  float inside = 1.0 - smoothstep(0.0, 0.16, (r - 1.0) * radius);
  float rim = exp(-sq(((r - 1.0) * radius - 0.42) / 0.30)) * (1.0 - 0.9 * lane);
  b.h = mix(mix(b.h, 0.262 + 0.010 * n, inside), 0.070, rim * (1.0 - inside));
  b.pale = max(b.pale * (1.0 - inside), 0.95 * rim * (1.0 - inside));
  b.sand *= (1.0 - inside) * (1.0 - rim);
  b.dark = max(b.dark, inside);
}

void crescent(inout Bed b, float r, float away, float ridge) {
  float bar = exp(-sq((r - 1.0) / 0.24)) * smoothstep(-0.35, 0.45, away);
  float lagoon = 1.0 - smoothstep(0.55, 0.95, r);
  float m = smoothstep(0.08, 0.62, bar);
  b.sand = mix(b.sand * (1.0 - lagoon), 1.0, m);
  b.dark = max(b.dark, 0.6 * lagoon);
  b.h = mix(mix(b.h, 0.182, lagoon), 0.088 - ridge, m);
  b.pale = max(b.pale * (1.0 - 0.65 * m) * (1.0 - 0.45 * lagoon), 0.55 * smoothstep(0.80, 1.0, bar));
  b.dark *= 1.0 - m * b.shoal;
  b.shoal *= (1.0 - m) * (1.0 - lagoon);
}

void eyes(inout Bed b, vec2 p, float r) {
  float m = 1.0 - smoothstep(0.62, 1.0, r);
  if (m <= 0.0) return;
  vec2 g = p / 2.1, i = floor(g);
  float near = 9.0;
  for (int k = 0; k < 9; k++) {
    vec2 c = i + vec2(float(k % 3 - 1), float(k / 3 - 1));
    vec2 a = hash22(ivec2(c) + 21001), s = hash22(ivec2(c) + 33013);
    if (s.x > 0.72) continue;
    near = min(near, length(g - c - 0.25 - 0.5 * a) * 2.1 - (0.18 + 0.44 * sq(s.y)));
  }
  float eye = 1.0 - smoothstep(-0.05, 0.11, near);
  float lip = exp(-sq((near - 0.17) / 0.09));
  b.h = mix(b.h, mix(0.094 - 0.018 * lip, 0.245, eye), m);
  b.sand *= 1.0 - m;
  b.pale = mix(b.pale, (0.50 + 0.45 * lip) * (1.0 - eye), m);
  b.dark = mix(b.dark, eye, m);
}

void terraces(inout Bed b, vec2 p, float n, float inside, float shoal) {
  float keep = shoalKeep(p), chips = sn2(p * 4.1 + 19.0), pocket = sn2(p * 0.9 + 37.0);
  float shift = keep * (0.20 * abs(sn2(p * 1.35 + 61.0)) - 0.07 + 0.05 * chips);
  float s1 = inside + shift, s2 = inside - 0.6 * shift;
  float upper = smoothstep(0.72, 0.78, s1), mid = smoothstep(0.22, 0.27, s2);

  float wet = keep * max((1.0 - smoothstep(0.03, 0.12, shoalJoint(p))) * smoothstep(-0.1, 0.3, pocket),
    smoothstep(0.45, 0.62, pocket) * upper);
  float growth = (0.6 + 0.4 * smoothstep(-0.4, 0.2, chips)) * (1.0 - wet);
  float lip1 = growth * exp(-sq((s1 - 0.84) / 0.05));
  float lip2 = 0.95 * growth * exp(-sq((s2 - 0.32) / 0.045)) * (1.0 - upper);
  float lip = max(lip1, lip2), bare = max(max(wet, 3.4 * upper * (1.0 - upper)), 1.0 - mid);

  float brink = 0.186 + 0.008 * n + 0.012 * (1.0 - smoothstep(0.04, 0.22, inside));
  float ledge = 0.125 + 0.005 * (n + wet - lip2);
  float top = 0.079 + 0.003 * n + 0.007 * wet - 0.006 * keep * lip1;
  b.h = mix(b.h, mix(mix(brink, ledge, mid), top, upper), shoal);
  b.pale = mix(b.pale, mix(mix(0.50, 0.80, upper) * (1.0 - 0.95 * bare), 1.0, lip), shoal);
  b.dark = mix(b.dark, bare * (1.0 - lip), shoal);
  b.sand *= 1.0 - shoal;
  b.shoal = shoal;
}

void sideCleft(inout Bed b, vec2 p, float n) {
  float d = -p.y;
  if (d < 21.0 || d > 43.0 || p.x < -12.5 || p.x > 0.5) return;
  float wall = sideCleftWall(p);
  if (wall >= 0.9) return;
  float cut = 1.0 - smoothstep(-0.08, 0.0, wall), pit = 1.0 - smoothstep(-0.36, -0.28, wall);
  float growth = smoothstep(-0.15, 0.45, sn2(p * 4.1 + 19.0)) * (1.0 - smoothstep(0.20, 0.24, b.h));
  float rim = 0.7 * growth * (1.0 - 0.75 * b.dark) * exp(-sq((wall - 0.35) / 0.16)) * (1.0 - cut);
  b.h = mix(mix(b.h, max(b.h, 0.150 + 0.006 * n), cut), 0.266 + 0.008 * n, pit);
  b.pale = mix(b.pale, 0.60, rim) * (1.0 - 0.65 * cut) * (1.0 - pit);
  b.sand *= (1.0 - rim) * (1.0 - cut);
  b.dark = max(max(b.dark * (1.0 - rim), 0.55 * cut), max(3.4 * cut * (1.0 - cut), pit));
  b.shoal *= 1.0 - pit;
}

void abyss(inout Bed b, vec2 p, float n, float lane) {
  float d = -p.y;
  if (d < 18.0 || d > 84.0 || abs(p.x - ABYSS.x) > 29.0) return;
  float edge = abyssEdge(p), inside = shoalOutline(p);
  float open = (1.0 - smoothstep(-0.7, 0.0, edge)) * (1.0 - lane * smoothstep(56.0, 62.0, d));
  float apron = 1.0 - smoothstep(0.0, 2.4, edge);
  b.h = mix(b.h, 0.266 + 0.008 * n, open);
  b.pale = max(b.pale * (1.0 - apron), 0.92 * lane) * (1.0 - open);
  b.sand *= (1.0 - apron) * (1.0 - open);
  b.dark = max(b.dark, open);

  float shoal = smoothstep(-0.22, 0.04, inside) * smoothstep(18.5, 23.0, d);
  if (shoal > 0.0) terraces(b, p, n, inside, shoal);
}

void reefApron(inout Bed b, vec2 p) {
  if (p.x < -12.0 || p.x > -4.0 || p.y < -27.0 || p.y > -18.5) return;
  float away = outcropOut(p), outside = away - APRON + footFray(p);
  if (outside >= 0.0) return;
  float chips = sn2(p * 4.1 + 19.0);
  float joint = reefJoint(p);
  float blocks = joint * reefBlocks(p);
  float shift = 0.22 * abs(sn2(p * 1.35 + 61.0)) - 0.08 + 0.04 * chips;
  float s0 = away + 0.5 * shift - 0.24, s1 = away + shift - 0.50, s2 = away - 0.6 * shift - 0.95;
  float inner = 1.0 - smoothstep(-0.04, 0.04, s0), collar = 1.0 - smoothstep(-0.04, 0.04, s1), bench = 1.0 - smoothstep(-0.04, 0.04, s2);
  float top = mix(0.081, 0.068, inner), mid = 0.108 + 0.009 * smoothstep(0.50, 0.95, away);
  float shelf = 0.141 + 0.014 * smoothstep(0.95, 1.7, away);
  float h = mix(mix(shelf, mid, bench), top, collar) + 0.003 * chips + 0.014 * (1.0 - joint) * (1.0 - 0.7 * collar);
  float ledges = max(exp(-sq((s0 + 0.06) / 0.05)), exp(-sq((s1 + 0.06) / 0.05)));
  float brink = max(0.36 * ledges, 0.26 * exp(-sq((s2 + 0.06) / 0.05)) * (1.0 - collar));
  float rock = (1.0 - smoothstep(-0.09, 0.0, outside)) * mix(blocks, 1.0, bench);
  b.h = mix(b.h, min(b.h, h), rock);
  b.pale = mix(b.pale, brink * joint * smoothstep(0.1, 0.5, sn2(p * 2.6 + 31.0)), rock);
  b.sand *= 1.0 - rock;
  b.dark = mix(b.dark, 0.48 + 0.37 * (1.0 - joint), rock);
  b.shoal = max(b.shoal, rock);
}

void flankRelief(inout Bed b, vec2 p) {
  float d = -p.y, side = p.x + 0.052 * d, u = abs(side);
  bool left = side < 0.0;
  if (d <= 4.0 || d >= (left ? 23.5 : 21.5) || u <= 1.1 || u >= 4.8) return;
  float bite = abs(sn2(p * 1.3 + 11.0));
  float field = (left ? window4(d, 4.0, 5.2, 21.7, 23.5) : window4(d, 4.0, 5.2, 19.8, 21.5)) * smoothstep(1.1, 1.4, u - 0.3 * bite) * (1.0 - smoothstep(4.2, 4.8, u + 0.4 * bite))
    * (1.0 - smoothstep(0.0, 0.25, b.sand)) * (1.0 - smoothstep(0.0, 0.05, b.shoal)) * (1.0 - smoothstep(0.02, 0.25, b.pale));
  if (field > 0.0 && left && d > 19.8) field *= smoothstep(0.9, 1.4, sideCleftWall(p));
  if (field <= 0.0) return;
  vec2 q = p + 0.40 * vec2(sn2(p * 0.55 + 87.0), sn2(p * 0.55 + 103.0));
  float mass = sn2(q * 0.60 + 41.0) + 0.30 * abs(sn2(q * 1.6 + 7.0));
  float rock = field * smoothstep(-0.10, 0.04, mass);
  if (rock <= 0.0) return;
  float joint = smoothstep(0.03, 0.13, abs(sn2(q * 1.5 + 43.0)));
  float upper = smoothstep(0.38, 0.46, mass);
  b.h -= rock * (mix(0.026, 0.043, upper) + 0.004 * sn2(p * 4.1 + 19.0)) * mix(0.3, 1.0, joint);
  b.pale *= 1.0 - rock;
  b.dark = mix(b.dark, max(b.dark, 0.85), rock);
  b.shoal = max(b.shoal, rock);
}

void zones(vec2 p, float n, float ridge, inout Bed b) {
  float d = -p.y, wob = sn2(p * 0.41 + 3.0);
  float calm = 1.0 - smoothstep(8.0, 14.0, length(p + vec2(0.0, 3.0)));
  b.h = mix(b.h, 0.172 + 0.006 * n, calm);
  b.sand *= 1.0 - calm; b.pale *= 1.0 - calm; b.dark = max(b.dark, calm);

  float cause = window4(d, 57.0, 65.0, 86.0, 95.0) * (1.0 - smoothstep(8.0, 12.5, abs(p.x - spine(d).x + 1.5 * wob)));
  if (cause > 0.0) {
    float t = clamp(0.5 + 0.62 * sn2(p * 0.085 + 40.0) + 0.10 * wob, 0.0, 0.999) * 4.0;
    b.h = mix(b.h, 0.206 - 0.028 * (floor(t) + smoothstep(0.0, 0.16, fract(t))), cause);
    b.sand *= 1.0 - cause; b.dark = max(b.dark, 0.45 * cause);
  }
  float lane = channel(p);
  b.h = mix(b.h, 0.122 + 0.010 * n, 0.85 * lane);
  b.sand *= 1.0 - lane;
  b.pale = max(b.pale, 0.92 * lane);

  float rr = length(p - RING.xy) / RING.z;
  if (rr < 1.8) ringPool(b, rr + 0.012 * wob, RING.z, n, lane);
  abyss(b, p, n, lane);

  float cr = length(p - CRESCENT.xy), er = length(p - STARFALL.xy) / STARFALL.z;
  if (cr < 1.8 * CRESCENT.z) crescent(b, cr / CRESCENT.z + 0.05 * wob, (CRESCENT.y - p.y) / max(cr, 1e-3), ridge);
  float wr = length(p - WELL.xy) / WELL.z;
  if (wr < 1.8) ringPool(b, wr + 0.012 * wob, WELL.z, n, lane);
  if (er < 1.6) eyes(b, p, er + 0.10 * wob + 0.34 * sn2(p * 0.075 + 60.0));

  sideCleft(b, p, n);
  flankRelief(b, p);
  reefApron(b, p);

  // Without end: at most one place per cell.
  vec2 cell = floor(p / CELL);
  for (int k = 0; k < 9; k++) {
    vec2 c = cell + vec2(float(k % 3 - 1), float(k / 3 - 1));
    vec2 a = hash22(ivec2(c) + 7001), s = hash22(ivec2(c) + 40503);
    vec2 at = (c + 0.2 + 0.6 * a) * CELL;
    float l = length(p - at);
    if (s.x < 0.36 || l > 10.0) continue;
    bool clash = false;
    for (int i = 0; i < ${KEEP_CLEAR.length}; i++) clash = clash || length(at - KEEP_CLEAR[i]) < 34.0;
    if (clash) continue;
    float radius = 3.0 + 2.4 * s.y, turn = 6.2832 * fract(s.x * 9.0 + s.y);
    float away = dot(p - at, vec2(cos(turn), sin(turn))) / max(l, 1e-3);
    if (s.x < 0.62) ringPool(b, l / radius + 0.030 * wob, radius, n, smoothstep(0.86, 0.97, away));
    else if (s.x < 0.84) crescent(b, l / radius + 0.05 * wob, away, ridge);
    else eyes(b, p, l / (radius * 1.6) + 0.10 * wob + 0.16 * sn2(p * 0.13 + 60.0) + 0.5 * smoothstep(8.0, 10.0, l));
  }
}
`;

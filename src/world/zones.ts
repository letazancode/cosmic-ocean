/**
 * Authored places and the endless places after them. CPU twin of `zones.glsl.ts`: change both together.
 * Axes: the walk leads along -Z. `d` is metres along it (d = -z). Every blend is a smooth field: no walls, no triggers.
 */
import { ABYSS, MONOLITHS, RIFT_POINTS, SHOAL } from '../core/cosmicState';
import { clamp, fract, hash22, mix, smoothstep, sn2 } from './noise';

/**
 * Depth (m) and surface weights: pale mineral, sand, dark obsidian. `shoal` is 1 on the fractured terraces. There,
 * a `pale` of 1 is a salt lip, and `dark` is wet black basalt.
 */
export interface Bed { h: number; pale: number; sand: number; dark: number; shoal: number }

const sq = (x: number) => x * x;
const window4 = (d: number, a: number, b: number, c: number, e: number) => smoothstep(a, b, d) * (1 - smoothstep(c, e, d));
/** 1 on the line, 0 beyond 1.45 half-widths. */
const band = (x: number, w: number) => 1 - smoothstep(w * 0.55, w * 1.45, Math.abs(x));

/**
 * Centre line of the walk, `d` metres ahead: lateral position and slope. It leaves the spawn point along
 * azimuth -3 degrees, under the great galaxy, then starts to wander.
 */
export function spine(d: number): [x: number, slope: number] {
  const e = Math.exp(-sq(d / 16));
  const s = 2.6 * Math.sin(d * 0.093) + 3.4 * Math.sin(d * 0.041 + 0.35);
  const t = 0.2418 * Math.cos(d * 0.093) + 0.1394 * Math.cos(d * 0.041 + 0.35);
  return [-0.0524 * d + (1 - e) * s, -0.0524 + (1 - e) * t + e * (d / 128) * s];
}
const place = (d: number, side: number, radius: number) => ({ x: spine(d)[0] + side, z: -d, radius });

export const CRESCENT = place(16.5, 0.6, 6.4);
export const RING = place(48, 0, 6.2);
export const WELL = place(80, -13.5, 2.3);
export const STARFALL = place(116, 0, 15);
/** Endless places keep 34 m away from these. */
export const KEEP_CLEAR = [{ x: 0, z: 0 }, CRESCENT, RING, place(72, 0, 0), WELL, place(94, 0, 0), STARFALL] as const;
const CELL = 52;

/** Retired: the isolated spurs beside the walk gave way to `flankRelief`. Kept, and empty, for callers that still read the list. */
export const PILLAR_POCKETS: readonly { x: number; z: number; radius: number }[] = [];

/** The blocks of the volcanic outcrop where they meet the water: each main block, then its companion. `radius` is a mean one: no block is round. */
export const PEDESTALS = MONOLITHS.flatMap(({ x, z, baseRadius, companion }) => {
  const main = { x, z, radius: 0.9 * baseRadius };
  return companion ? [main, { x: x + companion[0], z: z + companion[1], radius: main.radius * companion[2] }] : [main];
});
/** How far the apron of the outcrop reaches out from its blocks (m). `footFray` moves its edge by 0.32 m at most, so 1.2 to 1.8 m. */
export const APRON = 1.5;

/** The spur is a thin vein from the west loop of the causeway to the rim of the well. */
export const SPUR = { ax: spine(75)[0] - 3.8, az: -75, bx: WELL.x + 2.5, bz: WELL.z } as const;

/** Pale mineral channel: twin rails at the start, one line, a braid at the causeway, and the spur to the well. */
function channel(px: number, pz: number): number {
  const d = -pz;
  if (d < -4 || d > 112) return 0;
  const [sx, slope] = spine(d);
  const stray = 0.42 * sn2(px * 0.37 + 5, pz * 0.37 + 5) * smoothstep(6, 15, d);
  const x = (px - sx + stray) / Math.hypot(1, slope);
  // The galaxy core reflects about 4 m ahead of the eye. The rails stay open to 9.5 m to keep it in the dark slot.
  const gap = 1 - smoothstep(9.5, 14, d);
  const w = mix(0.17 + 0.05 * sn2(px * 0.7 + 33, pz * 0.7 + 33), 0.56 + 0.2 * sn2(px * 0.13 + 21, pz * 0.13 + 21),
    smoothstep(8.5, 14, d));
  const left = x + gap * (0.8 + 0.16 * sn2(px * 0.9 + 11, pz * 0.9 + 11));
  const right = x - gap * (0.8 + 0.16 * sn2(px * 0.9 + 57, pz * 0.9 + 57));
  let c = Math.max(band(left, w), band(right, w)) * mix(1, 0.78 + 0.22 * sn2(px * 0.55 + 90, pz * 0.55 + 90), gap)
    * window4(d, -3.4, -1.2, 98, 110);
  const east = 5.2 * sq(Math.sin(Math.PI * clamp((d - 62) / 26, 0, 1)));
  const west = -3.8 * sq(Math.sin(Math.PI * clamp((d - 67) / 16, 0, 1)));
  c = Math.max(c, band(x - east, 0.42) * window4(d, 62, 64, 86, 88));
  c = Math.max(c, band(x - west, 0.36) * window4(d, 67, 68.5, 81.5, 83));
  const { ax, az, bx, bz } = SPUR;
  const len = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / len, uz = (bz - az) / len;
  const run = (px - ax) * ux + (pz - az) * uz, t = clamp(run / len, 0, 1);
  const off = Math.hypot((px - ax) * uz - (pz - az) * ux + 0.9 * Math.sin(Math.PI * t), run - t * len) + 0.15 * Math.abs(stray);
  return Math.max(c, 0.9 * band(off, mix(0.40, 0.26, t)));
}

/** Round pool with a sharp ledge (it returns ripples) and a thin salt rim, open where a channel crosses it. */
function ringPool(b: Bed, r: number, radius: number, n: number, lane: number): void {
  const inside = 1 - smoothstep(0, 0.16, (r - 1) * radius);
  const rim = Math.exp(-sq(((r - 1) * radius - 0.42) / 0.30)) * (1 - 0.9 * lane);
  b.h = mix(mix(b.h, 0.262 + 0.010 * n, inside), 0.070, rim * (1 - inside));
  b.pale = Math.max(b.pale * (1 - inside), 0.95 * rim * (1 - inside));
  b.sand *= (1 - inside) * (1 - rim);
  b.dark = Math.max(b.dark, inside);
}

/** Sand bar bent round a still lagoon. `away` is 1 at the belly and -1 between the horns. */
function crescent(b: Bed, r: number, away: number, ridge: number): void {
  const bar = Math.exp(-sq((r - 1) / 0.24)) * smoothstep(-0.35, 0.45, away);
  const lagoon = 1 - smoothstep(0.55, 0.95, r);
  const m = smoothstep(0.08, 0.62, bar);
  b.sand = mix(b.sand * (1 - lagoon), 1, m);
  b.dark = Math.max(b.dark, 0.6 * lagoon);
  b.h = mix(mix(b.h, 0.182, lagoon), 0.088 - ridge, m);
  b.pale = Math.max(b.pale * (1 - 0.65 * m) * (1 - 0.45 * lagoon), 0.55 * smoothstep(0.80, 1, bar));
  b.dark *= 1 - m * b.shoal;   // the sand bar covers the wet basalt of the shoal
  b.shoal *= (1 - m) * (1 - lagoon);
}

/** Pale shoal pierced by round dark eyes, like the brine wells in the Uyuni crust. Each eye holds clean stars. */
function eyes(b: Bed, px: number, pz: number, r: number): void {
  const m = 1 - smoothstep(0.62, 1.0, r);
  if (m <= 0) return;
  const gx = px / 2.1, gz = pz / 2.1, ix = Math.floor(gx), iz = Math.floor(gz);
  let near = 9;
  for (let k = 0; k < 9; k++) {
    const cx = ix + (k % 3) - 1, cz = iz + Math.floor(k / 3) - 1;
    const a = hash22(cx + 21001, cz + 21001), s = hash22(cx + 33013, cz + 33013);
    if (s[0] > 0.72) continue;
    const l = Math.hypot(gx - cx - 0.25 - 0.5 * a[0], gz - cz - 0.25 - 0.5 * a[1]) * 2.1;
    near = Math.min(near, l - (0.18 + 0.44 * sq(s[1])));
  }
  const eye = 1 - smoothstep(-0.05, 0.11, near);
  const lip = Math.exp(-sq((near - 0.17) / 0.09));
  b.h = mix(b.h, mix(0.094 - 0.018 * lip, 0.245, eye), m);
  b.sand *= 1 - m;
  b.pale = mix(b.pale, (0.50 + 0.45 * lip) * (1 - eye), m);
  b.dark = mix(b.dark, eye, m);
}

/** 0 at the overlook, 1 from 1.5 m away: no fracture may cut the place where the walk ends. */
const shoalKeep = (px: number, pz: number) => smoothstep(0.5, 1.5, Math.hypot(px - SHOAL.overlookX, pz - SHOAL.overlookZ));
/** 0 along the joints that split the shoal. They notch its edge and run on inward as wet crevices. */
const shoalJoint = (px: number, pz: number) => Math.abs(sn2(px * 0.62 + 9, pz * 0.62 + 9));

/** Smooth minimum: two outlines meet in a round corner about k wide. */
function chasmMin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - 0.25 * h * h * k;
}
/** How wide the legs of the rift melt together where they meet (m). */
export const RIFT_JOIN = 0.5;
/** The legs of the rift. The join adds a quarter of its width at a bend, so there each leg is that much narrower. */
export const RIFT = RIFT_POINTS.map(([x, z, half], i) =>
  [x, z, half - (i > 0 && i < RIFT_POINTS.length - 1 ? 0.25 * RIFT_JOIN : 0)] as const);

/** Metres outside one leg of the rift, whose half-width runs smoothly from one end to the other. */
function riftLeg(px: number, pz: number, i: number): number {
  const [ax, az, wa] = RIFT[i], [bx, bz, wb] = RIFT[i + 1], rx = bx - ax, rz = bz - az;
  const t = clamp(((px - ax) * rx + (pz - az) * rz) / (rx * rx + rz * rz), 0, 1);
  return Math.hypot(px - ax - rx * t, pz - az - rz * t) - mix(wa, wb, smoothstep(0, 1, t));
}

/**
 * The side cleft is a tectonic rift that winds along `RIFT_POINTS`: metres outside its broken wall, negative inside. It keeps
 * 0.3 m clear of the straight walk (x = -0.052 d), so its narrow head never deepens the way ahead.
 */
export function sideCleftWall(px: number, pz: number): number {
  const wall = chasmMin(chasmMin(riftLeg(px, pz, 0), riftLeg(px, pz, 1), RIFT_JOIN), riftLeg(px, pz, 2), RIFT_JOIN);
  const walk = 0.3 + px - 0.052 * pz;
  if (wall >= 1.6) return -chasmMin(-wall, -walk, 0.2);
  // The folded noise breaks the wall at angles. The warp stays within -0.16 and +0.22 m and is gone at 1.6 m.
  const warp = 0.11 * sn2(px * 0.8 + 83, pz * 0.8 + 83) - 0.05 + 0.16 * Math.abs(sn2(px * 1.9 + 29, pz * 1.9 + 29));
  return -chasmMin(-wall - (1 - smoothstep(0.8, 1.6, wall)) * warp, -walk, 0.2);
}

/** Metres outside the fused blocks of the outcrop at the waterline, negative inside. */
function outcropOut(px: number, pz: number): number {
  let out = 999;
  for (const c of PEDESTALS) out = chasmMin(out, Math.hypot(px - c.x, pz - c.z) - c.radius, 0.5);
  return out;
}
/** Breaks the outline of the apron into bays and corners, -0.32 to +0.32 m. */
const footFray = (px: number, pz: number) =>
  0.22 * sn2(px * 0.9 + 53, pz * 0.9 + 53) + 0.20 * Math.abs(sn2(px * 1.7 + 67, pz * 1.7 + 67)) - 0.10;
/** 0 along the joints that split the apron into blocks. */
const reefJoint = (px: number, pz: number) => smoothstep(0.03, 0.13, Math.abs(sn2(px * 2.1 + 43, pz * 2.1 + 43)));
/** 0 where a block of the outer shelf of the apron is gone, so the open floor shows there. */
const reefBlocks = (px: number, pz: number) => smoothstep(-0.55, -0.25, sn2(px * 0.9 + 73, pz * 0.9 + 73));

/**
 * The crystalline shoal before the side cleft cuts it: metres inside its edge, negative outside. It carries the submerged constellation from
 * d = 20 m to a broken nose near 44 m. Headlands add at most 0.26 m and small breaks 0.27 m, so its foot ends before
 * 44.9 m: the measured walk must stand in deep water at 45.5 m. The centre line stays 1 m inside up to d = 42.
 */
function shoalOutline(px: number, pz: number): number {
  const d = -pz;
  const cx = 1.1 - 0.1435 * (d - 21) - 0.45 * Math.sin(0.36 * (d - 26)) * (1 - smoothstep(33, 38, d));
  const w = mix(2.6, 1.8, smoothstep(22, 42, d));
  const ragged = 0.20 * sn2(px * 0.55 + 71, pz * 0.55 + 71) + 0.07 * sn2(px * 1.7 + 23, pz * 1.7 + 23);
  const headland = 0.26 * Math.sin(0.83 * d + 1.9 * Math.sin(0.31 * d) + 1.6 * (px - cx));
  const notch = 0.26 * Math.max(1 - 3 * shoalJoint(px, pz), 0);
  return w + ragged + shoalKeep(px, pz) * (headland - notch) - Math.hypot(px - cx, Math.max(d - 42, 0) * w * 0.5);
}

/**
 * Broken basalt along both walls of the side cleft where it bends, d = 27 to 38.5 m: metres inside it. Without it the bay of the
 * abyss takes the floor beside the rift, and the bends read as a ribbon of light. `wall` is `sideCleftWall` at the same place.
 */
function riftBank(px: number, pz: number, wall: number): number {
  const d = -pz;
  return 0.55 - Math.abs(wall - 0.50) + 0.22 * sn2(px * 0.9 + 17, pz * 0.9 + 17)
    - 1.4 * (1 - smoothstep(27, 29.5, d)) - 1.4 * smoothstep(36, 38.5, d);
}

/**
 * Metres inside the rock as the water sees it: the shoal, the banks of the rift, and the apron of the outcrop, which stands
 * where the abyss can open as well. The floor of the side cleft is open water, from 0.36 m inside its wall.
 */
export function shoalInside(px: number, pz: number): number {
  let out = outcropOut(px, pz) - APRON;
  if (out < 1) out += (1 - smoothstep(0.6, 1, out)) * footFray(px, pz);
  const wall = sideCleftWall(px, pz), rock = Math.max(Math.min(shoalOutline(px, pz), wall + 0.36), -out);
  return pz < -26.5 && pz > -39 && px > -12.5 ? Math.max(rock, riftBank(px, pz, wall)) : rock;
}

/** The Luminous Abyss: metres outside its warped edge, negative inside. A bay of it reaches back along both sides of the shoal. */
export function abyssEdge(px: number, pz: number): number {
  const basin = Math.hypot(px - ABYSS.x, pz - ABYSS.z) - ABYSS.radius;
  const bay = (Math.hypot((px + 0.9) / 8.5, (pz + 37.5) / 12.5) - 1) * 8.5;
  const k = Math.max(3 - Math.abs(basin - bay), 0) / 3;
  return Math.min(basin, bay) - 0.75 * k * k
    + 1.1 * sn2(px * 0.11 + 14, pz * 0.11 + 14) + 0.45 * sn2(px * 0.31 + 47, pz * 0.31 + 47);
}

/**
 * Three broken shelves, about 0.08, 0.125 and 0.19 m deep: a weathered salt spine, a fractured ledge, and a wet basalt
 * brink. The two steps shift in opposite directions, so the ledge between them pinches and widens.
 */
function terraces(b: Bed, px: number, pz: number, n: number, inside: number, shoal: number): void {
  const keep = shoalKeep(px, pz), chips = sn2(px * 4.1 + 19, pz * 4.1 + 19), pocket = sn2(px * 0.9 + 37, pz * 0.9 + 37);
  // A folded noise has sharp creases, so the steps break at angles and not in curves.
  const shift = keep * (0.20 * Math.abs(sn2(px * 1.35 + 61, pz * 1.35 + 61)) - 0.07 + 0.05 * chips);
  const s1 = inside + shift, s2 = inside - 0.6 * shift;
  const upper = smoothstep(0.72, 0.78, s1), mid = smoothstep(0.22, 0.27, s2);

  // Joints open into wet crevices where the rock is weak. The weakest rock holds small tide pools.
  const wet = keep * Math.max((1 - smoothstep(0.03, 0.12, shoalJoint(px, pz))) * smoothstep(-0.1, 0.3, pocket),
    smoothstep(0.45, 0.62, pocket) * upper);
  // Salt grows on the brink of each step, in broken lengths. The riser below it is bare basalt.
  const growth = (0.6 + 0.4 * smoothstep(-0.4, 0.2, chips)) * (1 - wet);
  const lip1 = growth * Math.exp(-sq((s1 - 0.84) / 0.05));
  const lip2 = 0.95 * growth * Math.exp(-sq((s2 - 0.32) / 0.045)) * (1 - upper);
  const lip = Math.max(lip1, lip2), bare = Math.max(wet, 3.4 * upper * (1 - upper), 1 - mid);

  const brink = 0.186 + 0.008 * n + 0.012 * (1 - smoothstep(0.04, 0.22, inside));
  const ledge = 0.125 + 0.005 * (n + wet - lip2);
  const top = 0.079 + 0.003 * n + 0.007 * wet - 0.006 * keep * lip1;
  b.h = mix(b.h, mix(mix(brink, ledge, mid), top, upper), shoal);
  b.pale = mix(b.pale, mix(mix(0.50, 0.80, upper) * (1 - 0.95 * bare), 1, lip), shoal);
  b.dark = mix(b.dark, bare * (1 - lip), shoal);
  b.sand *= 1 - shoal;
  b.shoal = shoal;
}

/**
 * The rift in the west flank of the shoal: a fractured ledge 0.15 m deep, then a dark volcanic floor under the spires. Its rim
 * is a dull mineral crust in broken lengths. It grows only where there is rock to carry it, not over the open abyss.
 */
function sideCleft(b: Bed, px: number, pz: number, n: number): void {
  const d = -pz;
  if (d < 21 || d > 43 || px < -12.5 || px > 0.5) return;
  const wall = sideCleftWall(px, pz);
  if (wall >= 0.9) return;
  const cut = 1 - smoothstep(-0.08, 0, wall), pit = 1 - smoothstep(-0.36, -0.28, wall);
  const growth = smoothstep(-0.15, 0.45, sn2(px * 4.1 + 19, pz * 4.1 + 19)) * (1 - smoothstep(0.20, 0.24, b.h));
  const rim = 0.7 * growth * (1 - 0.75 * b.dark) * Math.exp(-sq((wall - 0.35) / 0.16)) * (1 - cut);
  b.h = mix(mix(b.h, Math.max(b.h, 0.150 + 0.006 * n), cut), 0.266 + 0.008 * n, pit);
  b.pale = mix(b.pale, 0.60, rim) * (1 - 0.65 * cut) * (1 - pit);
  b.sand *= (1 - rim) * (1 - cut);
  b.dark = Math.max(b.dark * (1 - rim), 0.55 * cut, 3.4 * cut * (1 - cut), pit);
  b.shoal *= 1 - pit;
}

/**
 * The feet stay ankle-deep on glassy water over the abyss. Its 4-28 m are optical and live in `water.glsl.ts`.
 * Past 56 m the causeway's mineral strands cross it.
 */
function abyss(b: Bed, px: number, pz: number, n: number, lane: number): void {
  const d = -pz;
  if (d < 18 || d > 84 || Math.abs(px - ABYSS.x) > 29) return;
  const edge = abyssEdge(px, pz), inside = shoalOutline(px, pz);
  const open = (1 - smoothstep(-0.7, 0, edge)) * (1 - lane * smoothstep(56, 62, d));
  // No rim here: sand and crust fade to dark rock before the edge, so no pale line shows where the glow melts away.
  // Only the walk's strands cross it. 2.4 m is the most that fits inside the bounds above.
  const apron = 1 - smoothstep(0, 2.4, edge);
  b.h = mix(b.h, 0.266 + 0.008 * n, open);
  b.pale = Math.max(b.pale * (1 - apron), 0.92 * lane) * (1 - open);
  b.sand *= (1 - apron) * (1 - open);
  b.dark = Math.max(b.dark, open);

  const shoal = smoothstep(-0.22, 0.04, inside) * smoothstep(18.5, 23, d);
  if (shoal > 0) terraces(b, px, pz, n, inside, shoal);
}

/**
 * The apron of the outcrop: a weathered reef that steps down from two broken ledges 0.064 to 0.088 m deep at the blocks, over a
 * bench 0.105 to 0.120 m deep, to a broken shelf 0.138 to 0.158 m deep that runs out into the sea floor. Outside the ledges its
 * joints are up to 0.014 m deeper. It only ever raises the floor. `bathymetry` holds the final depth at 0.06 m or more, so a higher
 * ledge would lose its steps to that limit. The brinks carry a `pale` of 0.26 on the bench and 0.36 on the ledges, before the fray.
 */
function reefApron(b: Bed, px: number, pz: number): void {
  if (px < -12 || px > -4 || pz < -27 || pz > -18.5) return;
  const away = outcropOut(px, pz), out = away - APRON + footFray(px, pz);
  if (out >= 0) return;
  const chips = sn2(px * 4.1 + 19, pz * 4.1 + 19);
  // The joints split the rock into blocks, and on the outer shelf some blocks are gone.
  const joint = reefJoint(px, pz);
  const blocks = joint * reefBlocks(px, pz);
  // The ledges shift against the edge of the bench, so the bench pinches and widens.
  const shift = 0.22 * Math.abs(sn2(px * 1.35 + 61, pz * 1.35 + 61)) - 0.08 + 0.04 * chips;
  const s0 = away + 0.5 * shift - 0.24, s1 = away + shift - 0.50, s2 = away - 0.6 * shift - 0.95;
  const inner = 1 - smoothstep(-0.04, 0.04, s0), collar = 1 - smoothstep(-0.04, 0.04, s1), bench = 1 - smoothstep(-0.04, 0.04, s2);
  const top = mix(0.081, 0.068, inner), mid = 0.108 + 0.009 * smoothstep(0.50, 0.95, away);
  const shelf = 0.141 + 0.014 * smoothstep(0.95, 1.7, away);
  const h = mix(mix(shelf, mid, bench), top, collar) + 0.003 * chips + 0.014 * (1 - joint) * (1 - 0.7 * collar);
  const ledges = Math.max(Math.exp(-sq((s0 + 0.06) / 0.05)), Math.exp(-sq((s1 + 0.06) / 0.05)));
  const brink = Math.max(0.36 * ledges, 0.26 * Math.exp(-sq((s2 + 0.06) / 0.05)) * (1 - collar));
  const rock = (1 - smoothstep(-0.09, 0, out)) * mix(blocks, 1, bench);
  b.h = mix(b.h, Math.min(b.h, h), rock);
  b.pale = mix(b.pale, brink * joint * smoothstep(0.1, 0.5, sn2(px * 2.6 + 31, pz * 2.6 + 31)), rock);
  b.sand *= 1 - rock;
  b.dark = mix(b.dark, 0.48 + 0.37 * (1 - joint), rock);
  b.shoal = Math.max(b.shoal, rock);   // the material of the terraces, where `dark` is wet black basalt
}

/**
 * Low broken basalt on both flanks of the first 21 m of the walk, 0.02 to 0.05 m high: real floor for the waves to bend, under the
 * mineral that `water/deep.glsl.ts` wakes. It adds no pale. It is exactly 0 before d = 4 and within 1.1 m of the straight walk
 * (x = -0.052 d). It ends at d = 21.5 on the right. On the left it runs on to d = 23.5, beside the head of the rift, and stops
 * 0.9 m outside the wall, where `sideCleft` starts. Sand, salt and the terraces of the shoal lie over it.
 */
function flankRelief(b: Bed, px: number, pz: number): void {
  const d = -pz, side = px + 0.052 * d, u = Math.abs(side), left = side < 0;
  if (d <= 4 || d >= (left ? 23.5 : 21.5) || u <= 1.1 || u >= 4.8) return;
  // The folded noise only takes rock away, so the limits above hold and no edge runs straight.
  const bite = Math.abs(sn2(px * 1.3 + 11, pz * 1.3 + 11));
  let field = (left ? window4(d, 4, 5.2, 21.7, 23.5) : window4(d, 4, 5.2, 19.8, 21.5)) * smoothstep(1.1, 1.4, u - 0.3 * bite) * (1 - smoothstep(4.2, 4.8, u + 0.4 * bite))
    * (1 - smoothstep(0, 0.25, b.sand)) * (1 - smoothstep(0, 0.05, b.shoal)) * (1 - smoothstep(0.02, 0.25, b.pale));
  // Before d = 19.8 the wall is more than 1.4 m away, so this term starts at 1.
  if (field > 0 && left && d > 19.8) field *= smoothstep(0.9, 1.4, sideCleftWall(px, pz));
  if (field <= 0) return;
  const qx = px + 0.40 * sn2(px * 0.55 + 87, pz * 0.55 + 87), qz = pz + 0.40 * sn2(px * 0.55 + 103, pz * 0.55 + 103);
  const mass = sn2(qx * 0.60 + 41, qz * 0.60 + 41) + 0.30 * Math.abs(sn2(qx * 1.6 + 7, qz * 1.6 + 7));
  const rock = field * smoothstep(-0.10, 0.04, mass);
  if (rock <= 0) return;
  const joint = smoothstep(0.03, 0.13, Math.abs(sn2(qx * 1.5 + 43, qz * 1.5 + 43)));
  const upper = smoothstep(0.38, 0.46, mass);
  b.h -= rock * (mix(0.026, 0.043, upper) + 0.004 * sn2(px * 4.1 + 19, pz * 4.1 + 19)) * mix(0.3, 1, joint);
  b.pale *= 1 - rock;
  b.dark = mix(b.dark, Math.max(b.dark, 0.85), rock);
  b.shoal = Math.max(b.shoal, rock);
}

/** `n`: broad relief noise, about -1..1. `ridge`: sand ripple height in metres. */
export function zones(px: number, pz: number, n: number, ridge: number, b: Bed): void {
  const d = -pz, wob = sn2(px * 0.41 + 3, pz * 0.41 + 3);
  // Mirror Threshold: quiet dark rock, so the first reflection is the only event.
  const calm = 1 - smoothstep(8, 14, Math.hypot(px, pz + 3));
  b.h = mix(b.h, 0.172 + 0.006 * n, calm);
  b.sand *= 1 - calm; b.pale *= 1 - calm; b.dark = Math.max(b.dark, calm);

  // Causeway: basalt ledges, 28 mm apart, between the braided veins.
  const cause = window4(d, 57, 65, 86, 95) * (1 - smoothstep(8, 12.5, Math.abs(px - spine(d)[0] + 1.5 * wob)));
  if (cause > 0) {
    const t = clamp(0.5 + 0.62 * sn2(px * 0.085 + 40, pz * 0.085 + 40) + 0.10 * wob, 0, 0.999) * 4;
    b.h = mix(b.h, 0.206 - 0.028 * (Math.floor(t) + smoothstep(0, 0.16, fract(t))), cause);
    b.sand *= 1 - cause; b.dark = Math.max(b.dark, 0.45 * cause);
  }
  const lane = channel(px, pz);
  b.h = mix(b.h, 0.122 + 0.010 * n, 0.85 * lane);
  b.sand *= 1 - lane;
  b.pale = Math.max(b.pale, 0.92 * lane);

  const ring = Math.hypot(px - RING.x, pz - RING.z) / RING.radius;
  if (ring < 1.8) ringPool(b, ring + 0.012 * wob, RING.radius, n, lane);
  abyss(b, px, pz, n, lane);   // before the crescent, whose sand bar lies over the root of the shoal

  const cr = Math.hypot(px - CRESCENT.x, pz - CRESCENT.z);
  const er = Math.hypot(px - STARFALL.x, pz - STARFALL.z) / STARFALL.radius;
  if (cr < 1.8 * CRESCENT.radius) crescent(b, cr / CRESCENT.radius + 0.05 * wob, (CRESCENT.z - pz) / Math.max(cr, 1e-3), ridge);
  const well = Math.hypot(px - WELL.x, pz - WELL.z) / WELL.radius;
  if (well < 1.8) ringPool(b, well + 0.012 * wob, WELL.radius, n, lane);
  if (er < 1.6) eyes(b, px, pz, er + 0.10 * wob + 0.34 * sn2(px * 0.075 + 60, pz * 0.075 + 60));

  // After the crescent, whose sand would fill the head of the rift.
  sideCleft(b, px, pz, n);
  flankRelief(b, px, pz);
  reefApron(b, px, pz);

  // Without end: at most one place per 52 m cell. A place reaches 10 m, and centres stay 20.8 m apart, so none overlap.
  const cx = Math.floor(px / CELL), cz = Math.floor(pz / CELL);
  for (let k = 0; k < 9; k++) {
    const i = cx + (k % 3) - 1, j = cz + Math.floor(k / 3) - 1;
    const a = hash22(i + 7001, j + 7001), s = hash22(i + 40503, j + 40503);
    const x = (i + 0.2 + 0.6 * a[0]) * CELL, z = (j + 0.2 + 0.6 * a[1]) * CELL;
    const l = Math.hypot(px - x, pz - z);
    if (s[0] < 0.36 || l > 10) continue;   // 36% of cells stay empty on purpose
    if (KEEP_CLEAR.some((c) => Math.hypot(x - c.x, z - c.z) < 34)) continue;
    const radius = 3.0 + 2.4 * s[1], turn = 6.2832 * fract(s[0] * 9 + s[1]);
    const away = ((px - x) * Math.cos(turn) + (pz - z) * Math.sin(turn)) / Math.max(l, 1e-3);
    if (s[0] < 0.62) ringPool(b, l / radius + 0.030 * wob, radius, n, smoothstep(0.86, 0.97, away));
    else if (s[0] < 0.84) crescent(b, l / radius + 0.05 * wob, away, ridge);
    // The last term closes the ragged outline before the 10 m cut, so no edge can show.
    else eyes(b, px, pz, l / (radius * 1.6) + 0.10 * wob + 0.16 * sn2(px * 0.13 + 60, pz * 0.13 + 60) + 0.5 * smoothstep(8, 10, l));
  }
}

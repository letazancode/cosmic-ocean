import * as THREE from 'three';
import { PRECISION_GLSL } from '../core/noise.glsl';
import { noiseUniforms } from '../core/noiseTexture';
import { SKY_GLSL, skyUniforms } from '../sky/sky.glsl';
import { CLOUD_GLSL } from '../water/deep.glsl';
import { ROCK_GLSL } from './ChasmTerrain';
import { clamp, hash22, mix, smoothstep, sn2 } from './noise';

/** The light of the galaxy, shared by reference with the water, so stone and sea floor always agree. */
export interface KeyUniforms {
  uKeyDirection: THREE.IUniform<THREE.Vector3>;
  uKeyLight: THREE.IUniform<THREE.Color>;
  uSkyLight: THREE.IUniform<THREE.Color>;
  uDeepTime?: THREE.IUniform<number>;
}

/**
 * The sea stack is one mass of old lava, cut out of a solid like a sculpture. These buttresses only lay out its macro form: a torn crest in
 * the east half, a lower tower behind its shoulder, and a long broken tail to the west. They melt together before the sea cuts them, so
 * beds, gullies and ledges run on through the whole rock.
 * x, z: the middle (m). yaw: the way of its ridge. long, wide: half-lengths along and across it. height: of its crest. fall: how steep the
 * roof drops to the near and to the far side. tip: how much the crest sinks per metre along the ridge.
 * Limits: x -8.9..-6.7, z -23.3..-22.1, no point over 0.57 m, and 13.5 degrees or more left of the first view (yaw 0.052).
 */
interface Buttress { x: number; z: number; yaw: number; long: number; wide: number; height: number; fall: readonly [number, number]; tip: number }
const BUTTRESSES: readonly Buttress[] = [
  { x: -7.44, z: -22.86, yaw: 0.20, long: 0.22, wide: 0.19, height: 0.650, fall: [1.45, 1.95], tip: 0.75 },     // the crest
  { x: -7.62, z: -22.80, yaw: 0.02, long: 0.24, wide: 0.20, height: 0.400, fall: [1.00, 1.30], tip: 0.50 },     // the cliff under it
  { x: -7.97, z: -22.80, yaw: -0.12, long: 0.19, wide: 0.18, height: 0.490, fall: [1.25, 1.50], tip: -0.70 },   // the second needle
  { x: -8.22, z: -22.73, yaw: 0.14, long: 0.25, wide: 0.20, height: 0.255, fall: [0.55, 0.75], tip: -0.34 },    // the broken shoulder
  { x: -8.50, z: -22.65, yaw: -0.25, long: 0.17, wide: 0.14, height: 0.150, fall: [0.40, 0.45], tip: -0.30 },   // the tail
  { x: -7.14, z: -22.76, yaw: 0.45, long: 0.20, wide: 0.16, height: 0.265, fall: [0.80, 0.95], tip: 0.70 },     // the east spur
  { x: -7.62, z: -22.55, yaw: -0.08, long: 0.36, wide: 0.15, height: 0.165, fall: [0.40, 0.20], tip: 0.14 },    // the wave-cut bench at the near side
];
/** The highest point the crest may reach (m). */
const PEAK = 0.568;
/** How far the rock reaches down under the water (m): 0.12 m or more into the sea floor. Only `underwaterMesh` shows it. */
const FOOT = -0.24;
/** Width of a cell of the grid that the rock is cut from (m), and the low corner and the cells of that grid. */
const CELL = 0.0232, LOW = [-8.86, FOOT, -23.28] as const, CELLS = [90, 36, 49] as const;

/**
 * The old lava cooled into upright columns. They stand square on the tilted beds, so a place on a column keeps the same two numbers from its
 * foot to its top. The mesh and the shader find the columns from the same whole-number hash, so the joints that the shader draws are the
 * very edges that the mesh cuts. Each column also has its own pull on the joints round it: a strong one grew into a broad crag, and the weak
 * ones beside it were left as thin flakes.
 */
const COLUMN = 0.104, ROW = 0.8660254, LOOSE = 0.56;   // from middle to middle on the mean (m), from row to row, and how uneven the columns stand
const PULL = 0.62;   // how much the pull of two columns can differ, in squares of COLUMN
/** The pull of a column from its second random number: most are weak, and a few are strong. The factor is a power of two, so mesh and shader agree to the last bit. */
const pullOf = (h: number) => { const t = (h * 64) % 1; return PULL * t * t; };
const COLUMN_GLSL = /* glsl */ `
/** xy: the way to the nearest joint, across the columns. z: how far it is (m). w: a number of the column, 0..1. */
vec4 lavaColumn(vec3 P) {
  vec2 p = vec2(P.x + 0.085 * P.y, P.z - 0.060 * P.y) / ${COLUMN.toFixed(4)}, one = vec2(0.0), two = vec2(0.0);
  int row = int(floor(p.y / ${ROW} + 0.5));
  float d1 = 1e6, d2 = 1e6, own = 0.0, t;
  for (int j = -1; j <= 1; j++) {
    int r = row + j;
    float odd = 0.5 * float(r & 1);
    for (int i = -1; i <= 1; i++) {
      int c = int(floor(p.x - odd + 0.5)) + i;
      vec2 h = hash22(ivec2(c, r) + 4000), q = vec2(float(c) + odd, float(r) * ${ROW}) + ${LOOSE.toFixed(2)} * (h - 0.5);
      t = fract(64.0 * h.y);
      float d = dot(p - q, p - q) - ${PULL.toFixed(2)} * t * t;
      if (d < d1) { d2 = d1; two = one; d1 = d; one = q; own = h.x; }
      else if (d < d2) { d2 = d; two = q; }
    }
  }
  float apart = max(length(two - one), 1e-3);
  return vec4((two - one) / apart, 0.5 * (d2 - d1) / apart * ${COLUMN.toFixed(4)}, own);
}
`;

type Vec3 = [number, number, number];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** The cleaved planes of each buttress as [nx, ny, nz, d]: inside, dot(p, n) < d for all of them. Seven uneven cliffs and three roofs. */
const PLANES = BUTTRESSES.map(({ x, z, yaw, long, wide, height, fall, tip }, i) => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const plane = (u: number, y: number, v: number, reach: number) => {
    const n = unit([c * u - s * v, y, s * u + c * v]), l = Math.hypot(u, y, v);
    return [n[0], n[1], n[2], n[0] * x + n[2] * z + reach / l] as const;
  };
  const cliffs = Array.from({ length: 7 }, (_, k) => {
    const [r1, r2] = hash22(k, 7001 + 37 * i), a = (k + 0.55 * (r1 - 0.5)) * 2 * Math.PI / 7, u = Math.cos(a), v = Math.sin(a);
    return plane(u, mix(0.06, 0.30, hash22(k, 7919 + 37 * i)[0]), v, Math.hypot(long * u, wide * v) * mix(0.92, 1.12, r2));
  });
  // The roof breaks along one sharp ridge, and one end of the ridge fell away.
  const top = height - Math.abs(tip) * long;
  return [...cliffs, plane(tip, 1, fall[0], top), plane(tip, 1, -fall[1], top), plane(-Math.sign(tip) * 1.9, 1, 0.3, height + 0.7 * long)];
});

/** The melted buttresses before the sea cut them: metres outside the rock, negative inside. */
function mass(x: number, y: number, z: number): number {
  let out = 9;
  for (const planes of PLANES) {
    let d = -9;
    for (const [nx, ny, nz, at] of planes) d = Math.max(d, nx * x + ny * y + nz * z - at);
    const h = Math.max(0.07 - Math.abs(out - d), 0) / 0.07;
    out = Math.min(out, d) - 0.25 * h * h * 0.07;
  }
  return out;
}

export interface ObstaclePush { x: number; z: number; hit: boolean; nx: number; nz: number }
/** The height at which a walker meets the stack (m): solid stone just over the water. */
const SHIN = 0.08;
/** Keeps a walker of this radius out of the sea stack. Far from it nothing is worked out. `nx`, `nz`: the way out of the rock, 0 without a hit. */
export function pushOutOfSeaStack(x: number, z: number, radius: number): ObstaclePush {
  const push: ObstaclePush = { x, z, hit: false, nx: 0, nz: 0 };
  if (x < -9.7 || x > -6.1 || z < -24.1 || z > -21.7) return push;
  // The second round clears what the first one leaves where two cliffs meet.
  for (let round = 0; round < 2; round++) {
    const d = mass(push.x, SHIN, push.z), e = 0.04;
    if (d >= radius) break;
    let nx = mass(push.x + e, SHIN, push.z) - mass(push.x - e, SHIN, push.z);
    let nz = mass(push.x, SHIN, push.z + e) - mass(push.x, SHIN, push.z - e);
    // In the very middle the rock has no slope. The way out is then away from the middle, or toward the walk.
    if (Math.hypot(nx, nz) < 1e-6) { nx = push.x + 7.75; nz = push.z + 22.75; }
    if (Math.hypot(nx, nz) < 1e-6) { nx = 0; nz = 1; }
    const l = Math.hypot(nx, nz);
    push.hit = true;
    push.nx = nx / l;
    push.nz = nz / l;
    push.x += push.nx * (radius - d);
    push.z += push.nz * (radius - d);
  }
  return push;
}

/** A column: its middle, its pull (m2), and the two planes that its top broke along. Each plane is a height at the middle and its rise along u and v. */
interface Column { u: number; v: number; pull: number; tops: readonly (readonly [at: number, u: number, v: number])[] }
const known = new Map<number, Column>();
/** One column of the lava: its middle, and the height where it broke off. The columns climb like stairs up the melted mass. */
function columnAt(c: number, r: number): Column {
  const key = c * 4096 + r, found = known.get(key);
  if (found) return found;
  const [h1, h2] = hash22(c + 4000, r + 4000), [h3, h4] = hash22(c + 4000, r + 9300);
  const u = (c + 0.5 * (r & 1) + LOOSE * (h1 - 0.5)) * COLUMN, v = (r * ROW + LOOSE * (h2 - 0.5)) * COLUMN;
  let top = 0.66;
  while (top > FOOT - 0.1 && mass(u - 0.085 * top, top, v + 0.060 * top) > 0) top -= 0.01;
  // Gullies run down the whole cliff, and the sea took a few columns lower than their neighbours.
  const gully = 1 - smoothstep(0, 0.22, Math.abs(sn2(u * 2.15 + 14, v * 2.15 + 14)));
  // Near the crest the steps grow, so the stack ends in a ragged edge and not in a wall.
  const crest = smoothstep(0.12, 0.45, top), [h5, h6] = hash22(c + 9000, r + 4000), [h7, h8] = hash22(c + 9000, r + 9300);
  top += mix(0.060, 0.200, crest) * (h3 - 0.5) + 0.075 * crest - 0.10 * gully - (h4 > 0.84 ? 0.060 : 0);
  // No top is level. Most lean with the beds, away from the crest, and each one its own way too. A second, steep fracture took a corner off.
  const way = h5 * 2 * Math.PI, lean = mix(0.14, 0.62, h6 * h6) + 0.22 * crest, turn = way + Math.PI * mix(0.45, 1.55, h7), steep = mix(0.9, 2.6, h8);
  // The highest corner of a top stays under the limit of the crest, so nothing cuts it off level.
  top = Math.min(top, PEAK - 0.006 - 0.055 * lean);
  const tops = [
    [top, lean * Math.cos(way) - 0.10, lean * Math.sin(way) + 0.08],
    [top + steep * COLUMN * mix(-0.10, 0.42, h7), steep * Math.cos(turn), steep * Math.sin(turn)],
  ] as const;
  const column = { u, v, pull: pullOf(h2) * COLUMN * COLUMN, tops };
  known.set(key, column);
  return column;
}
/** Metres to the bundle of columns, negative inside: every column is a straight prism with a broken top. */
function bundle(x: number, y: number, z: number): number {
  const u = x + 0.085 * y, v = z - 0.060 * y, row = Math.round(v / COLUMN / ROW), near: Column[] = [];
  let own = near[0], best = 9;
  for (let r = row - 1; r <= row + 1; r++) {
    const c = Math.round(u / COLUMN - 0.5 * (r & 1));
    for (let i = c - 1; i <= c + 1; i++) {
      const column = columnAt(i, r), d = (u - column.u) ** 2 + (v - column.v) ** 2 - column.pull;
      near.push(column);
      if (d < best) { best = d; own = column; }
    }
  }
  /** Metres over the top of a column, across its nearer plane. */
  const over = (one: Column) => Math.max(...one.tops.map(([at, du, dv]) => (y - at - du * (u - one.u) - dv * (v - one.v)) / Math.hypot(1, du, dv)));
  const here = over(own), inside = here < 0;
  let skin = Math.abs(here);
  for (const other of near) {
    if (other === own || (over(other) < 0) === inside) continue;
    const du = other.u - own.u, dv = other.v - own.v, l = Math.hypot(du, dv);
    skin = Math.min(skin, Math.max(0.5 * (l + (own.pull - other.pull) / l) - ((u - own.u) * du + (v - own.v) * dv) / l, 0));
  }
  return inside ? -skin : skin;
}

/**
 * The finished rock: metres outside it, negative inside. Upright columns break off step by step from the crest down to the water, the tilted
 * lava beds mark them with thin ledges, and the waves cut a groove just over the water. Under the water they melt into one broad foot.
 */
function rock(x: number, y: number, z: number): number {
  const d = mass(x, y, z);
  if (d > 0.16 || d < -0.16) return d;
  const dry = smoothstep(-0.10, -0.015, y);
  const level = y - 0.085 * (x + 7.7) + 0.06 * (z + 22.7), beds = level / 0.098 + 0.50 * Math.sin(level * 17 + 0.8), bed = Math.floor(beds);
  // Each bed stands out at its foot and is worn back at its top.
  let cut = (0.004 + 0.010 * hash22(bed + 50, 8111)[0]) * (beds - bed - 0.42) * dry;
  // Spalls: the weather took shallow shells off the faces, larger ones and small ones, so no edge runs straight for long.
  cut -= 0.0050 * sn2(x * 8.7 + 5.1 * y, z * 8.7 - 6.3 * y);
  cut += 0.010 * smoothstep(0.10, 0.75, sn2(x * 5.3 - 4.1 * y + 31, z * 5.3 + 6.7 * y + 31)) * dry;
  const groove = (y - 0.062) / 0.034;
  cut += 0.012 * Math.exp(-groove * groove);
  // Under the water the talus spreads out over the reef.
  const body = dry > 0 ? mix(d, bundle(x, y, z), dry) : d;
  return Math.max(body + cut - 0.035 * smoothstep(0, 0.20, -y), y - PEAK);
}
/** The way out of the rock at a place on its skin. */
function outward([x, y, z]: Vec3): Vec3 {
  const e = 0.0045;
  return unit([rock(x + e, y, z) - rock(x - e, y, z), rock(x, y + e, z) - rock(x, y - e, z), rock(x, y, z + e) - rock(x, y, z - e)]);
}

/** The point of a cell that lies best on all the planes that cross it, so the ledges and the crest keep their sharp edges. */
function corner(points: readonly Vec3[], normals: readonly Vec3[], low: Vec3): Vec3 {
  const n = points.length, m: Vec3 = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) m[k] += p[k] / n;
  // Least squares, held to the middle of the crossings by a weak spring.
  const hold = 0.10 * n;
  let xx = hold, yy = hold, zz = hold, xy = 0, xz = 0, yz = 0;
  const r: Vec3 = [0, 0, 0];
  normals.forEach((v, i) => {
    const off = dot(v, sub(points[i], m));
    xx += v[0] * v[0]; yy += v[1] * v[1]; zz += v[2] * v[2]; xy += v[0] * v[1]; xz += v[0] * v[2]; yz += v[1] * v[2];
    for (let k = 0; k < 3; k++) r[k] += v[k] * off;
  });
  const cx: Vec3 = [xx, xy, xz], cy: Vec3 = [xy, yy, yz], cz: Vec3 = [xz, yz, zz], det = dot(cx, cross(cy, cz));
  const by: Vec3 = [dot(r, cross(cy, cz)) / det, dot(cx, cross(r, cz)) / det, dot(cx, cross(cy, r)) / det];
  return m.map((v, k) => clamp(v + by[k], low[k] + 0.04 * CELL, low[k] + 0.96 * CELL)) as Vec3;
}

/**
 * What the sea broke off and rolled round: worn boulders, and three low shelves of the old lava flow. They lie close against the stack.
 * x, z: the middle (m). yaw: the way it lies. long, wide: half-lengths at the water. height: over the water. worn: 1 for a boulder that the
 * waves made round, 0 for a shelf that kept its broken edges.
 */
interface Stone { x: number; z: number; yaw: number; long: number; wide: number; height: number; worn: number }
const STONES: readonly Stone[] = [
  { x: -7.880, z: -22.350, yaw: 0.25, long: 0.150, wide: 0.095, height: 0.047, worn: 0 },
  { x: -7.390, z: -22.310, yaw: -0.40, long: 0.102, wide: 0.078, height: 0.084, worn: 1 },
  { x: -7.225, z: -22.350, yaw: 0.70, long: 0.070, wide: 0.054, height: 0.050, worn: 1 },
  { x: -7.060, z: -22.440, yaw: 0.30, long: 0.115, wide: 0.086, height: 0.106, worn: 1 },
  { x: -6.915, z: -22.440, yaw: -0.60, long: 0.060, wide: 0.046, height: 0.040, worn: 1 },
  { x: -6.900, z: -22.700, yaw: 1.20, long: 0.125, wide: 0.075, height: 0.052, worn: 0 },
  { x: -7.590, z: -22.260, yaw: 0.50, long: 0.062, wide: 0.046, height: 0.038, worn: 1 },
  { x: -8.075, z: -22.420, yaw: -0.20, long: 0.092, wide: 0.070, height: 0.072, worn: 1 },
  { x: -8.240, z: -22.395, yaw: 0.90, long: 0.055, wide: 0.044, height: 0.036, worn: 1 },
  { x: -8.600, z: -22.430, yaw: 0.10, long: 0.115, wide: 0.062, height: 0.041, worn: 0 },
  { x: -8.735, z: -22.760, yaw: 1.10, long: 0.074, wide: 0.055, height: 0.056, worn: 1 },
  { x: -7.010, z: -23.020, yaw: -0.70, long: 0.088, wide: 0.068, height: 0.074, worn: 1 },
  { x: -7.480, z: -22.200, yaw: 0.10, long: 0.046, wide: 0.036, height: 0.033, worn: 1 },
];
/** The planes that shape each stone, from a point just under the water, how hard their edges are, and how far the top is drawn up. */
const HEART = -0.05;
const SHAPES = STONES.map(({ yaw, long, wide, height, worn }, i) => {
  const c = Math.cos(yaw), s = Math.sin(yaw), planes: [number, number, number, number][] = [];
  const plane = (u: number, y: number, v: number, reach: number) => { const l = Math.hypot(u, y, v); planes.push([(c * u - s * v) / l, y / l, (s * u + c * v) / l, l / reach]); };
  const sides = worn ? 5 : 6, top = height - HEART;
  for (let k = 0; k < sides; k++) {
    const [r1, r2] = hash22(k + 11, 9101 + 53 * i), [r3, r4] = hash22(k + 71, 9101 + 53 * i), a = (k + 0.6 * (r1 - 0.5)) * 2 * Math.PI / sides, u = Math.cos(a), v = Math.sin(a);
    const reach = Math.hypot(long * u, wide * v) * mix(0.90, 1.10, r2);
    plane(u, worn ? mix(0.10, 0.55, r3) : mix(0.03, 0.12, r3), v, reach);
    // A boulder lost its shoulders to the waves.
    if (worn && r4 > 0.35) plane(u + 0.4 * (r1 - 0.5), mix(0.8, 1.6, r4), v, (reach + top) * mix(0.66, 0.86, r1));
  }
  const [t1, t2] = hash22(5, 9203 + 53 * i);
  plane(0.7 * (t1 - 0.5), 1, 0.7 * (t2 - 0.5), 1.04 * top);
  plane(0, -1, 0, HEART - FOOT);
  return { planes, hard: worn ? 11 : 22, lift: 1 };
});
/** 1 on the skin of a stone, less inside it. x, y, z from its heart. */
function stoneAt(i: number, x: number, y: number, z: number): number {
  const { planes, hard, lift } = SHAPES[i];
  if (y > 0) y /= lift;
  const far = Math.hypot(x, y, z) || 1e-6;
  let sum = 0;
  for (const [nx, ny, nz, scale] of planes) sum += Math.max((nx * x + ny * y + nz * z) * scale / far, 0) ** hard;
  const lump = sn2((x + 0.7 * y) / far * 1.3 + 17 * i, (z - 0.6 * y) / far * 1.3 + 5);
  return sum ** (1 / hard) * far * (1 - 0.07 * lump);
}
const BALLS = STONES.map(({ worn }) => new THREE.IcosahedronGeometry(1, worn ? 4 : 5).getAttribute('position').array);
// The waves wear every top down a little, so each stone is drawn up to its own height again.
STONES.forEach(({ height }, i) => {
  let top = 0;
  for (let k = 0; k < BALLS[i].length; k += 3) top = Math.max(top, BALLS[i][k + 1] / stoneAt(i, BALLS[i][k], BALLS[i][k + 1], BALLS[i][k + 2]));
  SHAPES[i].lift = (height - HEART) / top;
});
/** Metres to the nearest stone, about, each one taken as a plain egg. `but` leaves one stone out. */
function toStones(x: number, y: number, z: number, but = -1): number {
  let out = 9;
  for (let i = 0; i < STONES.length; i++) {
    const s = STONES[i], dx = x - s.x, dz = z - s.z;
    if (i === but || dx * dx + dz * dz > 0.09) continue;
    const c = Math.cos(s.yaw), n = Math.sin(s.yaw), up = Math.max(y - HEART, 0) / (s.height - HEART);
    out = Math.min(out, (Math.hypot((c * dx + n * dz) / s.long, (c * dz - n * dx) / s.wide, up) - 1) * s.wide);
  }
  return out;
}

/** How much of the sky a point of the rock sees, 0.34..1. Looks along nine ways for rock that stands close to them. */
const LOOKS: readonly Vec3[] = [[0, 1, 0], ...Array.from({ length: 8 }, (_, k): Vec3 => [0.80 * Math.cos(k * Math.PI / 4), 0.60, 0.80 * Math.sin(k * Math.PI / 4)])];
function openSky(p: Vec3, n: Vec3, stone = -1): number {
  let open = 0, all = 0;
  for (const way of LOOKS) {
    const weight = way[1];
    let free = 1;
    for (const t of [0.035, 0.08, 0.16, 0.30]) {
      const x = p[0] + 0.012 * n[0] + way[0] * t, y = p[1] + 0.012 * n[1] + way[1] * t, z = p[2] + 0.012 * n[2] + way[2] * t;
      const clear = Math.min((t < 0.1 ? rock : mass)(x, y, z), y < 0.12 ? toStones(x, y, z, stone) : 9);
      free = Math.min(free, clamp(0.5 + 1.6 * clear / t, 0, 1));
    }
    open += weight * free;
    all += weight;
  }
  return clamp(0.34 + 0.72 * open / all, 0.34, 1);
}

interface Skin { position: Float32Array; normal: Float32Array; ao: Float32Array }

/** Cuts the rock out of its grid. Every place where the skin crosses an edge of the grid gives one quad, so the skin is closed down to the foot. */
function sculpt(): Skin {
  const [nx, ny, nz] = CELLS, at = (i: number, j: number, k: number) => (j * (nz + 1) + k) * (nx + 1) + i;
  const place = (i: number, j: number, k: number): Vec3 => [LOW[0] + i * CELL, LOW[1] + j * CELL, LOW[2] + k * CELL];
  const field = new Float32Array((nx + 1) * (ny + 1) * (nz + 1));
  for (let j = 0; j <= ny; j++) for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) field[at(i, j, k)] = rock(...place(i, j, k));

  // Where the skin crosses the edges of the grid, and its slope there.
  const STEP = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const, hits = new Map<number, { p: Vec3; n: Vec3 }>();
  const cells = new Map<number, number>(), points: Vec3[] = [], slope: Vec3[] = [], quads: number[][] = [];
  for (let j = 0; j <= ny; j++) for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) {
    STEP.forEach(([a, b, c], axis) => {
      if (i + a > nx || j + b > ny || k + c > nz) return;
      const from = field[at(i, j, k)], to = field[at(i + a, j + b, k + c)];
      if ((from < 0) === (to < 0)) return;
      const t = from / (from - to), p = place(i + a * t, j + b * t, k + c * t);
      hits.set(3 * at(i, j, k) + axis, { p, n: outward(p) });
    });
  }
  const pointOf = (i: number, j: number, k: number): number => {
    const key = at(i, j, k), known = cells.get(key);
    if (known !== undefined) return known;
    const ps: Vec3[] = [], ns: Vec3[] = [];
    STEP.forEach((_, axis) => {
      for (const u of [0, 1]) for (const v of [0, 1]) {
        const o = axis === 0 ? [0, u, v] : axis === 1 ? [u, 0, v] : [u, v, 0], hit = hits.get(3 * at(i + o[0], j + o[1], k + o[2]) + axis);
        if (hit) { ps.push(hit.p); ns.push(hit.n); }
      }
    });
    cells.set(key, points.length);
    points.push(corner(ps, ns, place(i, j, k)));
    slope.push(unit(ns.reduce((a, b): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]])));
    return points.length - 1;
  };
  for (let j = 0; j <= ny; j++) for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) {
    for (let axis = 0; axis < 3; axis++) {
      if (!hits.has(3 * at(i, j, k) + axis)) continue;
      const [u, v] = axis === 0 ? [[0, 1, 0], [0, 0, 1]] : axis === 1 ? [[0, 0, 1], [1, 0, 0]] : [[1, 0, 0], [0, 1, 0]];
      const ring = [[1, 1], [0, 1], [0, 0], [1, 0]].map(([a, b]) => [i - a * u[0] - b * v[0], j - a * u[1] - b * v[1], k - a * u[2] - b * v[2]]);
      if (ring.some(([a, b, c]) => a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz)) continue;
      const quad = ring.map(([a, b, c]) => pointOf(a, b, c));
      quads.push(field[at(i, j, k)] < 0 ? quad : quad.reverse());
    }
  }

  // Only the one great rock stays: no loose chip may hang beside it.
  const parent = points.map((_, i) => i), top = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (const q of quads) for (let k = 1; k < 4; k++) parent[top(q[k])] = top(q[0]);
  const count = new Map<number, number>();
  points.forEach((_, i) => count.set(top(i), (count.get(top(i)) ?? 0) + 1));
  const whole = [...count].reduce((a, b) => (b[1] > a[1] ? b : a))[0];

  // Each quad folds along the diagonal that turns its two halves least away from the real slope of the rock.
  const faces: { corners: [number, number, number]; flat: Vec3 }[] = [];
  const fold = (corners: [number, number, number]) => {
    const [a, b, c] = corners, n = cross(sub(points[b], points[a]), sub(points[c], points[a])), flat = unit(n);
    return { corners, flat, area: Math.hypot(...n), fit: Math.min(dot(flat, slope[a]), dot(flat, slope[b]), dot(flat, slope[c])) };
  };
  for (const [a, b, c, d] of quads) {
    if (top(a) !== whole) continue;
    const one = [fold([a, b, c]), fold([a, c, d])], two = [fold([a, b, d]), fold([b, c, d])];
    const best = Math.min(one[0].fit, one[1].fit) >= Math.min(two[0].fit, two[1].fit) ? one : two;
    faces.push(...best.filter(({ area }) => area > 1e-8));
  }

  // Worn faces run on smoothly, and every edge sharper than 40 degrees stays an edge.
  const around = points.map((): number[] => []);
  faces.forEach(({ corners }, i) => corners.forEach((p) => around[p].push(i)));
  const open = points.map((p, i) => (around[i].length ? openSky(p, slope[i]) : 1));
  const position = new Float32Array(9 * faces.length), normal = new Float32Array(9 * faces.length), ao = new Float32Array(3 * faces.length);
  faces.forEach(({ corners, flat }, i) => corners.forEach((p, k) => {
    const soft: Vec3 = [0, 0, 0];
    for (const other of around[p]) if (dot(faces[other].flat, flat) > 0.77) for (let m = 0; m < 3; m++) soft[m] += faces[other].flat[m];
    position.set(points[p], 9 * i + 3 * k);
    normal.set(unit(soft), 9 * i + 3 * k);
    ao[3 * i + k] = open[p];
  }));
  return { position, normal, ao };
}

/** The stones: each one a closed ball of triangles, pushed out to its own planes. */
function scatter(): Skin {
  const size = BALLS.reduce((a, b) => a + b.length, 0), position = new Float32Array(size), normal = new Float32Array(size), ao = new Float32Array(size / 3);
  let at = 0;
  BALLS.forEach((ball, i) => {
    const { x, z } = STONES[i], e = 0.002, known = new Map<string, { p: Vec3; n: Vec3; open: number }>();
    // Up to six triangles share a point, so each point is worked out once.
    const pointOf = (a: number, b: number, c: number) => {
      const key = `${Math.round(a * 1e4)},${Math.round(b * 1e4)},${Math.round(c * 1e4)}`;
      let point = known.get(key);
      if (!point) {
        const out = 1 / stoneAt(i, a, b, c), u = a * out, y = b * out, v = c * out, p: Vec3 = [x + u, HEART + y, z + v];
        const n = unit([stoneAt(i, u + e, y, v) - stoneAt(i, u - e, y, v), stoneAt(i, u, y + e, v) - stoneAt(i, u, y - e, v), stoneAt(i, u, y, v + e) - stoneAt(i, u, y, v - e)]);
        known.set(key, point = { p, n, open: openSky(p, n, i) });
      }
      return point;
    };
    for (let k = 0; k < ball.length; k += 9) {
      const three = [0, 3, 6].map((m) => pointOf(ball[k + m], ball[k + m + 1], ball[k + m + 2])), [a, b, c] = three;
      const flat = unit(cross(sub(b.p, a.p), sub(c.p, a.p)));
      for (const { p, n, open } of three) {
        // On a sharp edge the slope of a point can turn away from its triangle, and then the triangle wins.
        const lean = Math.max(0.5 - dot(n, flat), 0) * 1.5;
        position.set(p, at);
        normal.set(unit([n[0] + lean * flat[0], n[1] + lean * flat[1], n[2] + lean * flat[2]]), at);
        ao[at / 3] = open;
        at += 3;
      }
    }
  });
  return { position, normal, ao };
}

const join = (a: Float32Array, b: Float32Array): Float32Array => { const all = new Float32Array(a.length + b.length); all.set(a); all.set(b, a.length); return all; };
/** The stack and the stones round it, in one buffer and so in one draw call. `worn`: 1 where the sea made the stone round. */
const STACK = (() => {
  const stack = sculpt(), stones = scatter(), worn = new Float32Array(stack.ao.length + stones.ao.length);
  let at = stack.ao.length;
  for (const stone of STONES) { const n = 60 * (stone.worn ? 25 : 36); worn.fill(stone.worn, at, at + n); at += n; }
  return { position: join(stack.position, stones.position), normal: join(stack.normal, stones.normal), ao: join(stack.ao, stones.ao), worn };
})();

export function monolithGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(STACK.position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(STACK.normal, 3));
  geometry.setAttribute('aAo', new THREE.BufferAttribute(STACK.ao, 1));
  geometry.setAttribute('aWorn', new THREE.BufferAttribute(STACK.worn, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/** The waterline: every piece of the cut through the real mesh at y = 0, as [x, z, x, z] (m). Together they close round the stack and each stone. */
export function outcropFootprintSegments(): [ax: number, az: number, bx: number, bz: number][] {
  const p = STACK.position, segments: [number, number, number, number][] = [];
  for (let t = 0; t < p.length; t += 9) {
    const cut: number[] = [];
    for (let k = 0; k < 3; k++) {
      const a = t + 3 * k, b = t + 3 * ((k + 1) % 3), up = p[a + 1], down = p[b + 1];
      if ((up < 0) === (down < 0)) continue;
      const s = up / (up - down);
      cut.push(mix(p[a], p[b], s), mix(p[a + 2], p[b + 2], s));
    }
    if (cut.length === 4) segments.push([cut[0], cut[1], cut[2], cut[3]]);
  }
  return segments;
}

const VERTEX = /* glsl */ `${PRECISION_GLSL}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
in vec3 position;
in vec3 normal;
in float aAo;
in float aWorn;
out vec3 vWorldPos;
out vec3 vNormal;
out float vAo;
out float vWorn;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vNormal = normal;
  vAo = aAo;
  vWorn = aWorn;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

/** The slate on both sides of the waterline. Both shaders sample the same four sizes of weathering, so each patch runs on through the surface. */
const SLATE_GLSL = /* glsl */ `
const float WET_BUMP = 0.36;
float slateTone(vec2 weather, vec2 mottle, vec2 grain, vec2 pores) {
  return clamp(0.5 + 0.55 * weather.r + 0.60 * mottle.g + 0.45 * grain.r + 0.25 * pores.g, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `${PRECISION_GLSL}
out vec4 outColor;
in vec3 vWorldPos;
in vec3 vNormal;
in float vAo;
in float vWorn;
uniform vec3 cameraPosition;
uniform sampler2D uNoise;
uniform vec3 uKeyDirection;     // toward the great galaxy
uniform vec3 uKeyLight;
uniform vec3 uSkyLight;
${SKY_GLSL}
${CLOUD_GLSL}
${ROCK_GLSL}
${SLATE_GLSL}
${COLUMN_GLSL}
const vec2 STONE_ROUGH = vec2(0.68, 0.20), STONE_F0 = vec2(0.035, 0.050);   // dry, wet
const vec3 BEDS = vec3(-0.085, 1.0, 0.060);   // across the lava beds, as in sculpt()
const float WET_ALBEDO = 0.34;   // water in the pores drinks most of the light
const vec3 SLATE_DARK = vec3(0.0740, 0.0805, 0.0895), SLATE_PALE = vec3(0.1380, 0.1475, 0.1605), CRUST = vec3(0.2900, 0.2970, 0.3010), MINERAL = vec3(0.1560, 0.1720, 0.1840);
const float GLEAM_LIMIT = 0.010;   // luminance of the strongest highlight on the wet stone
const vec2 GLARE_KNEE = vec2(0.0165, 0.0058), GLARE_LIMIT = vec2(0.0340, 0.0112);   // luminance of the dry and of the wet stone
const float MENISCUS = 0.012, MENISCUS_ROUGH = 0.08;   // height of the water's curl against the stone (m), and its roughness

/** The baked sky as a rough stone mirrors it: galaxies and haze without single stars. 'spread' is the lobe in radians. */
vec3 roughSky(vec3 D, float spread) {
  float s = abs(D.y);
  vec3 S = uSkyRotation * vec3(D.x, s, D.z);
  float lod = log2(max(float(textureSize(uSkyCube, 0).x) * spread * 0.64, 1.0));
  vec3 baked = mix(textureLod(uSkyCube, S, lod).rgb, textureLod(uSkyCubeNext, S, lod).rgb, uSkyBlend);
  return baked * 1.75 * extinction(s) + airglow(D, s);
}
float fifth(float x) { float x2 = x * x; return x2 * x2 * x; }

void main() {
  vec3 P = vWorldPos, Px = dFdx(P), Py = dFdy(P);
  // UNDERWATER_FRAGMENT draws the rest, and the water shows it.
  if (P.y < -0.005) discard;
  float footprint = max(length(Px), length(Py));
  vec3 V = normalize(cameraPosition - P), N0 = normalize(vNormal), w = rockSides(N0);

  // Weathering at 32 and 8.5 cm, grain at 2.9 cm, and open gas pores at 0.9 cm.
  vec3 bump = vec3(0.0);
  vec2 weather = rockGrain(P, Px, Py, w, 0.0121, 0.06, bump);
  vec2 mottle = rockGrain(P, Px, Py, w, 0.0457, 0.22, bump);
  vec2 grain = rockGrain(P, Px, Py, w, 0.1328125, 0.34, bump);
  vec2 pores = rockGrain(P, Px, Py, w, 0.4140625, 0.26, bump);
  float pit = smoothstep(0.17, 0.33, pores.r + 0.45 * grain.g);

  // Splashes keep the lowest 0.15 m wet. The edge of the wet band is sharp but ragged, and a thin line of dried salt runs over it.
  float splash = P.y + 0.10 * weather.g + 0.06 * mottle.r + 0.03 * grain.r, wet = 1.0 - smoothstep(0.115, 0.160, splash);
  float tide = smoothstep(0.140, 0.165, splash) * (1.0 - smoothstep(0.165, 0.215, splash)) * smoothstep(-0.15, 0.25, mottle.g + 0.5 * grain.g);

  // Cleavage: two families of oblique sheets cut the whole rock where a noise crosses zero, so a vein runs on round a corner,
  // starts and ends freely, and never makes courses.
  vec2 s1 = vec2(dot(P, vec3(0.62, 0.70, 0.35)) * 3.3, dot(P, vec3(-0.58, 0.12, 0.80)) * 1.1);
  vec2 s2 = vec2(dot(P, vec3(-0.44, 0.61, 0.66)) * 2.6, dot(P, vec3(0.75, 0.05, 0.66)) * 0.9);
  float sheet1 = deepCloud(s1 + 0.35 * mottle + 21.0), sheet2 = deepCloud(s2 + 0.35 * mottle.yx + 67.0);
  float seam = 0.0016 + 9.0 * footprint * footprint, thin = sqrt(0.0016 / seam);
  vec2 veins = thin * exp(-min(vec2(sheet1 * sheet1, sheet2 * sheet2) / seam, vec2(60.0))) + 0.30 * exp(-vec2(sheet1 * sheet1, sheet2 * sheet2) / 0.030);
  veins *= smoothstep(-0.16, 0.14, vec2(weather.r, -weather.r) + 0.4 * mottle.g);
  veins *= 1.0 - 0.8 * vWorn;

  // The joints between the columns: a thin open line, and on both sides an edge that the weather rounded a little.
  vec4 post = lavaColumn(P);
  float gape = 0.0016 + 0.5 * footprint, cleft = post.z / gape, upright = (1.0 - vWorn) * smoothstep(0.0, 0.05, P.y);
  float joint = 0.85 * exp(-cleft * cleft) * min(0.0030 / gape, 1.0) * upright * smoothstep(-0.45, 0.05, weather.g + 0.5 * mottle.r);
  float arris = (1.0 - smoothstep(0.003, 0.011, post.z)) * upright * (1.0 - smoothstep(0.004, 0.012, footprint));
  vec3 toJoint = vec3(post.x, 0.0, post.y);
  bump += 0.60 * arris * (toJoint - N0 * dot(toJoint, N0));
  float crevice = clamp(max(0.35 * max(veins.x, veins.y), joint), 0.0, 1.0) * mix(1.0, 0.62, wet);

  // Water fills the pores, so the wet band is smoother than the dry stone.
  bump *= mix(1.0, WET_BUMP, wet);
  vec3 N = normalize(N0 + bump - N0 * dot(bump, N0));
  float facing = dot(N, V);
  // A bump must not turn a visible face away from the eye.
  if (facing < 0.03) N = normalize(N + V * (0.03 - facing));
  float nv = clamp(dot(N, V), 0.03, 1.0);

  // Charcoal slate. Over the splashes, spray leaves a pale salt crust on the broken ledges that look up.
  float tone = slateTone(weather, mottle, grain, pores);
  // The lava beds run through the whole rock in one tilted plane, as the ledges of the mesh do.
  float lava = deepCloud(vec2(dot(P, BEDS) * 19.0 + 0.5 * weather.r, dot(P.xz, vec2(0.96, 0.28)) * 1.3 + 5.0)) * (1.0 - w.y) * (1.0 - smoothstep(0.012, 0.045, footprint));
  tone = clamp(tone + 0.26 * lava + 0.34 * (post.w - 0.5) * upright, 0.0, 1.0);
  // Old tides left thin cool-grey lines of mineral over the splashes. They keep level, no two lie equally far apart, and they thin out upward.
  float level = P.y + 0.016 * weather.r + 0.007 * mottle.g, bands = 0.5 + 0.8 * deepCloud(vec2(level * 27.0, dot(P.xz, vec2(0.80, 0.60)) * 0.9 + 11.0));
  float mineral = smoothstep(0.55, 0.95, bands) * smoothstep(0.150, 0.185, level) * (1.0 - smoothstep(0.24, 0.36, level)) * smoothstep(-0.25, 0.20, mottle.r + 0.4 * grain.g) * (1.0 - smoothstep(0.004, 0.014, footprint));
  float crust = smoothstep(0.45, 0.70, N0.y + 0.18 * mottle.r) * smoothstep(-0.20, 0.22, weather.g + 0.6 * mottle.g + 0.35 * grain.g) * (1.0 - wet) * (1.0 - crevice);
  vec3 albedo = mix(mix(SLATE_DARK, SLATE_PALE, tone), CRUST, max(0.58 * crust, 0.45 * tide * (1.0 - crevice)));
  albedo = mix(albedo, MINERAL, 0.55 * mineral * (1.0 - crust)) * mix(1.0, WET_ALBEDO, wet);
  float ao = clamp(vAo, 0.34, 1.0), open = (1.0 - 0.86 * crevice) * (1.0 - 0.46 * pit * mix(1.0, 0.5, wet));

  // Light of the whole sky and of its mirror in the water. The faces toward the walker stand in the galaxy's shade, so
  // this fill alone shapes them. It is stronger from above, from the galaxy and from one side, so no two faces match. The galaxy is
  // wide, so its light wraps a little round each edge, and dry grains catch more of the sky where the eye grazes a face.
  vec3 L = uKeyDirection;
  float nl = max(dot(N, L), 0.0), wrapped = max((dot(N, L) + 0.22) / 1.22, 0.0), graze = (1.0 - nv) * (1.0 - nv) * (1.0 - nv) * (1.0 - wet);
  vec2 ahead = L.xz / max(length(L.xz), 1e-4);
  float ambient = 1.20 + 0.35 * N.y + dot(N.xz, 0.30 * ahead + 0.28 * vec2(-ahead.y, ahead.x));
  float lit = open * smoothstep(0.20, 0.70, ao);
  vec3 light = albedo * 0.318310 * (uKeyLight * (wrapped * lit) + uSkyLight * ((ambient + 0.7 * graze) * open * ao));
  // The brightest ledges lean against a limit, so no patch of the rock glares, and the wet collar stays darker than the dry stone.
  float glare = dot(light, vec3(0.2126, 0.7152, 0.0722)), knee = mix(GLARE_KNEE.x, GLARE_KNEE.y, wet), room = mix(GLARE_LIMIT.x, GLARE_LIMIT.y, wet) - knee;
  if (glare > knee) light *= (knee + room * (1.0 - exp((knee - glare) / room))) / glare;

  float rough = mix(mix(STONE_ROUGH.x, 0.80, crust), STONE_ROUGH.y, wet), f0 = mix(STONE_F0.x, STONE_F0.y, wet);
  // The galaxy is a wide lamp. A GGX lobe spreads its glint over the wet stone.
  vec3 H = normalize(L + V);
  float nh = max(dot(N, H), 0.0), vh = clamp(dot(V, H), 0.0, 1.0), a = rough * rough, a2 = a * a;
  float d = nh * nh * (a2 - 1.0) + 1.0, k = 0.5 * a;
  float lobe = a2 / (3.14159265 * d * d) * 0.25 / ((nl * (1.0 - k) + k) * (nv * (1.0 - k) + k));
  float glint = lobe * (f0 + (1.0 - f0) * fifth(1.0 - vh)) * nl * 0.5;
  vec3 gleam = uKeyLight * (glint / (1.0 + 12.0 * glint) * lit);
  // The film of water on a wet face is smoother than the stone under it, and it sets small hard points of galaxy light on the edges.
  float film2 = 0.0016 + 2.0 * footprint * footprint, spread = nh * nh * (film2 - 1.0) + 1.0, spark = film2 / (3.14159265 * spread * spread) * 0.02 * nl;
  gleam += uKeyLight * (0.20 * wet * spark / (1.0 + 5.0 * spark) * lit);

  // The sky in the stone. At low angles this is the airglow behind the column, and it draws the rim.
  vec3 R = reflect(-V, N);
  vec3 Rx = dFdx(R), Ry = dFdy(R);
  float fresnel = f0 + (max(1.0 - rough, f0) - f0) * fifth(1.0 - nv);
  // A ray that goes down meets the sea first, and the sea returns only its own share of the sky.
  float dip = clamp(-R.y, 0.0, 1.0), sea = 0.02037 + 0.97963 * fifth(1.0 - dip);
  vec3 mirror = roughSky(R, rough * rough * 1.2);
  // Only a wet face is smooth enough to show stars.
  if (wet > 0.0) mirror = mix(mirror, cosmicSky(R, Rx, Ry, 0.0016, 3.0), wet);
  // A thin mineral skin lends the wet mirror a faint cool sheen toward the edges.
  mirror *= mix(vec3(1.0), mix(vec3(0.90, 1.00, 1.08), vec3(0.80, 1.02, 1.16), 1.0 - nv), wet);
  gleam += mirror * (sea * fresnel * open * ao);
  // Wet basalt gleams softly: all of its highlights together lean against one limit, so the grazing edge of a boulder never burns out to a white rim.
  light += gleam * mix(1.0, GLEAM_LIMIT / (GLEAM_LIMIT + dot(gleam, vec3(0.2126, 0.7152, 0.0722))), wet);

  // The water curls up against the stone. Somewhere on that curl a smooth normal always mirrors the low sky, so a thin bright
  // line marks the contact on every face. Where a pixel is taller than the curl, the line widens and dims to keep its light.
  // It breaks at the same places as the half of the curl that shoreline in water/water.glsl.ts lays on the water.
  float curl = max(MENISCUS, 1.2 * (abs(Px.y) + abs(Py.y))), climb = max(P.y, 0.0) / curl;
  float meniscus = exp(-climb * climb) * (MENISCUS / curl);
  if (meniscus > 0.004) {
    vec3 low = normalize(vec3(R.x, 0.06 * length(R.xz) + 1e-4, R.z));
    vec3 film = roughSky(low, MENISCUS_ROUGH * MENISCUS_ROUGH * 1.2) + 0.031831 * uSkyLight + vec3(0.0015, 0.0045, 0.0042);
    light += film * (0.32 * meniscus * (0.60 + 0.40 * (1.0 - nv) * (1.0 - nv)) * (1.0 + 0.5 * grain.r) * meniscusBreak(P.xz));
  }

  outColor = vec4(light, 1.0);
}`;

/**
 * The foot of the stack, from the waterline down into the sea floor. Like the rock in ChasmTerrain it gives the light that leaves toward
 * the eye, before the way up through the water. The foot ends at 0.24 m, so all of it lies in the top layer of 0.35 m.
 */
const UNDERWATER_FRAGMENT = /* glsl */ `${PRECISION_GLSL}
out vec4 outColor;
in vec3 vWorldPos;
in vec3 vNormal;
in float vAo;
uniform sampler2D uNoise;
uniform vec3 uKeyDirection;     // toward the great galaxy
uniform vec3 uKeyLight;
uniform vec3 uSkyLight;
${ROCK_GLSL}
${SLATE_GLSL}
const vec3 SHALLOW_LOSS = vec3(1.6, 0.75, 0.55);                                             // per metre, as in ChasmTerrain
const vec3 FOOT_DARK = vec3(0.0850, 0.1040, 0.1280), FOOT_PALE = vec3(0.1950, 0.2230, 0.2520);   // slate under a clear film of water
const vec3 REEF_DARK = vec3(0.0560, 0.0650, 0.0780), REEF_PALE = vec3(0.1200, 0.1340, 0.1500);   // where it enters the reef

void main() {
  vec3 P = vWorldPos, Px = dFdx(P), Py = dFdy(P);
  if (vWorldPos.y > 0.005) discard;
  vec3 N0 = normalize(vNormal), w = rockSides(N0), bump = vec3(0.0);
  vec2 weather = rockGrain(P, Px, Py, w, 0.0121, 0.06, bump);
  vec2 mottle = rockGrain(P, Px, Py, w, 0.0457, 0.22, bump);
  vec2 grain = rockGrain(P, Px, Py, w, 0.1328125, 0.34, bump);
  vec2 pores = rockGrain(P, Px, Py, w, 0.4140625, 0.26, bump);
  bump *= WET_BUMP;
  vec3 N = normalize(N0 + bump - N0 * dot(bump, N0));

  // Clear slate just below the waterline, which turns into the basalt of the apron where the talus enters it.
  float depth = max(-P.y, 0.0), ao = clamp(vAo, 0.55, 1.0), tone = slateTone(weather, mottle, grain, pores);
  vec3 albedo = mix(mix(FOOT_DARK, FOOT_PALE, tone), mix(REEF_DARK, REEF_PALE, tone), smoothstep(0.06, 0.17, depth));

  vec3 L = -refract(-uKeyDirection, vec3(0.0, 1.0, 0.0), 0.75019);
  vec3 key = uKeyLight * (max((dot(N, L) + 0.20) / 1.20, 0.0) * smoothstep(0.20, 0.75, ao)) * exp(-SHALLOW_LOSS * depth / max(L.y, 0.2));
  vec3 sky = uSkyLight * ((1.05 + 0.35 * N.y) * ao) * exp(-1.25 * SHALLOW_LOSS * depth);
  vec3 light = albedo * (0.318310 * 0.5627) * (key + sky);
  // The lit side leans against a limit, so the foot goes on under the water as one dark rock.
  float glare = dot(light, vec3(0.2126, 0.7152, 0.0722));
  if (glare > 0.0058) light *= (0.0058 + 0.0034 * (1.0 - exp((0.0058 - glare) / 0.0034))) / glare;
  outColor = vec4(light, 1.0);
}`;

/**
 * The low sea stack that rises out of the water beside the walk. All of it is real geometry, so its crags pass each other as the person
 * walks, and the mirrored pass can draw the same mesh. `mesh` ends at the water, y = 0. `underwaterMesh` is the same geometry under it.
 */
export class Monoliths {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>;
  /** Belongs in the scene under the water, with the sea floor. */
  readonly underwaterMesh: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>;

  constructor({ uKeyDirection, uKeyLight, uSkyLight }: KeyUniforms) {
    this.mesh = new THREE.Mesh(monolithGeometry(), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...skyUniforms, ...noiseUniforms, uKeyDirection, uKeyLight, uSkyLight },
    }));
    // Before the water (0) and the sky (10), so the costly pixels behind the stones are never shaded.
    this.mesh.renderOrder = -1;
    this.underwaterMesh = new THREE.Mesh(this.mesh.geometry, new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: UNDERWATER_FRAGMENT,
      uniforms: { ...noiseUniforms, uKeyDirection, uKeyLight, uSkyLight },
    }));
    // Before the sea floor (0), which it hides.
    this.underwaterMesh.renderOrder = -1;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.underwaterMesh.material.dispose();
  }
}

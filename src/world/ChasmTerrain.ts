import * as THREE from 'three';
import { CLEAR_OPENING, CLEFT_SPIRES, CONSTELLATION_NODES, SHOAL } from '../core/cosmicState';
import { PRECISION_GLSL } from '../core/noise.glsl';
import { noiseUniforms } from '../core/noiseTexture';
import { CLOUD_GLSL, PULSE_LIFE, PULSE_RING, PULSES } from '../water/deep.glsl';
import { WAVE_SIZE } from '../water/WaveField';
import { type Bed, bedAt } from './bathymetry';
import { clamp, hash22, mix, smoothstep, sn2 } from './noise';
import { abyssEdge, RIFT, shoalInside, sideCleftWall } from './zones';

/** The state of the water, shared by reference with everything that lies under it. */
export interface SharedUnderwaterUniforms {
  uKeyDirection: { value: THREE.Vector3 };
  uKeyLight: { value: THREE.Color };
  uSkyLight: { value: THREE.Color };
  uWorldCamera: { value: THREE.Vector2 };
  uDeepTime: { value: number };
  uSlope: { value: THREE.Texture | null };
  uSlopeOffset: { value: THREE.Vector2 };
  uPulses: { value: THREE.Vector3[] };
  uNodeGlow: { value: Float32Array };
  uSpireGlow: { value: Float32Array };
  uFlankWake: { value: number };
  uFlankReach: { value: number };
}

/** The floor of the chasm, and the deepest point of the side rift (m). */
export const CHASM_DEPTH = 11.5, RIFT_DEPTH = 3.8;
/**
 * The cooling beds tilt one way through the whole rock (m of depth per m along x and z). The ledges and the strata in the shader both
 * follow this plane, so a bed that leaves one cliff goes on in the opposite one.
 */
const TILT = [0.030, -0.022] as const;
const tiltAt = (x: number, z: number) => TILT[0] * (x - CLEAR_OPENING.x) + TILT[1] * (z - CLEAR_OPENING.z);

type Stair = readonly (readonly [from: number, to: number, depth: number])[];
/**
 * Risers from the brink down: where each one starts and ends (m out from the brink), and the depth of the ledge at its foot (m). Below the
 * overlook lie three broad benches: the first 1.7 m wide at 0.60 m, the second 3.1 m wide at 1.60 m, the third 2.3 m wide at 2.90 m. Someone
 * on the shoal looks over the brink and down on them.
 */
const BENCHES: Stair = [
  [0.00, 0.18, 0.60], [1.88, 2.08, 1.60], [5.18, 5.44, 2.90], [7.70, 8.05, 4.60], [8.45, 8.80, 6.30], [9.30, 9.70, 8.40], [10.60, 11.50, 11.15],
];
/** West of the overlook, beside the way of the creature, the benches are narrower and end sooner. */
const WEST_BENCHES: Stair = [
  [0.00, 0.18, 0.55], [1.78, 1.98, 1.40], [5.18, 5.44, 2.90], [5.85, 6.15, 4.60], [6.60, 6.95, 6.30], [7.60, 8.00, 8.40], [9.00, 9.90, 11.15],
];
/** The same risers on the far walls, one for one. */
const LEDGES: Stair = [
  [0.00, 0.16, 0.46], [0.74, 0.90, 0.92], [1.66, 1.84, 1.62], [2.70, 2.90, 2.90], [3.40, 3.70, 5.20], [4.40, 4.90, 7.60], [6.20, 7.20, 11.15],
];
const blend = (a: Stair, b: Stair, t: number): Stair => (t <= 0 ? a : t >= 1 ? b : a.map(([from, to, depth], i) =>
  [mix(from, b[i][0], t), mix(to, b[i][1], t), mix(depth, b[i][2], t)] as const));
/** The stairs of the chasm at one place: `far` is 0 at the overlook and 1 on the far walls, and between them each riser runs from one to the other. */
const ledgesAt = (far: number, x: number): Stair => (far >= 1 ? LEDGES : blend(blend(WEST_BENCHES, BENCHES, smoothstep(-3, 0, x)), LEDGES, far));
/**
 * Where the creature swims, the rock falls sheer instead: past the shoal, and round the oval that its wings and tail sweep on all sides.
 * `leviathanPose` sets the oval: its middle, its half-axes (m), and the way of the long one. No part of the body may come within 0.5 m of rock.
 */
const PLUNGE = [[0.00, 0.10, 6.10], [0.60, 1.00, 7.90], [2.00, 2.60, 9.20], [4.00, 5.20, 11.15]] as const;
const SWEEP = { x: -16.0, z: -53.2, along: 19.0, across: 13.2, ux: -0.98481, uz: 0.17365 } as const;
/**
 * East of the oval no wing ever passes. There an arm of the reef runs out from the benches, and its west side goes down into the chasm in the same
 * three great steps, 0.6, 1.6 and 2.9 m deep. Steps that lead straight away from the eye hide their own faces. These run past it, so someone on the
 * shoal sees each tread, its broken brow and the face under it. The crest as x, z and half-width (m); its east side is `STEEP` times as steep.
 */
const ARM = [[4.4, -42.6, 0.9], [7.7, -48.4, 1.15], [8.5, -53.6, 0.95], [7.6, -57.8, 0.35]] as const, STEEP = 1.9;
/** The risers of the arm, out from the edge of its crest. */
const FLIGHT: Stair = [[-0.90, -0.72, 0.60], [0.00, 0.20, 1.60], [1.95, 2.20, 2.90], [4.15, 4.45, 4.70], [4.95, 5.35, 7.20], [6.10, 7.00, 11.15]];
/**
 * Beside the mouth of the rift the second bench ended in a sharp corner at (-8.5, -42.0), 1.4 m deep and 6 m west of the overlook. It stood in the
 * lower left of the view on the creature. A round bay (middle and radius, m) takes the corner away, so the rift opens straight into the chasm.
 */
const BAY = { x: -9.0, z: -44.6, radius: 3.4 } as const;
/** The last star of the constellation keeps its ledge as a small tongue of rock. */
const LAST_STAR = CONSTELLATION_NODES[CONSTELLATION_NODES.length - 1];
/** The same for the rift, as shares of its half-width and of its depth. */
const RIFT_LEDGES = [[0.03, 0.17, 0.22], [0.28, 0.42, 0.50], [0.54, 0.68, 0.76], [0.80, 0.94, 1.00]] as const;

function stair(steps: Stair, m: number): number {
  let depth = 0, before = 0;
  for (const [from, to, at] of steps) {
    if (m <= from) break;
    depth += (at - before) * smoothstep(from, to, m);
    before = at;
  }
  return depth;
}

/** Folded noise, -1..1. Its creases stand out as sharp prows, so an edge that follows it breaks at angles and never runs in a curve. */
const crag = (x: number, z: number, size: number) => 1 - 2.2 * Math.abs(sn2(x / size + 61.3, z / size + 17.9));

/** The level of the broken block at a place, -1..1. Two families of joints part the blocks, and a broad warp bends both, so none runs straight. */
function blockLevel(px: number, pz: number, size: number): number {
  const x = px + 1.0 * sn2(px * 0.24 + 7, pz * 0.24 + 7) + 0.34 * sn2(pz * 0.8 + 21, px * 0.8 + 21), z = pz + 1.0 * sn2(px * 0.24 + 57, pz * 0.24 + 57) + 0.34 * sn2(pz * 0.8 + 83, px * 0.8 + 83);
  const a = (0.83 * x + 0.55 * z) / size, b = (-0.42 * x + 0.90 * z) / (0.78 * size);
  return hash22(Math.floor(a + 0.6 * sn2(b * 0.3 + 7, a * 0.3)) + 6101, Math.floor(b + 0.6 * sn2(a * 0.3, b * 0.3 + 23)) + 6421)[0] * 2 - 1;
}

/** Metres out over open water from the nearest rock of the chasm, negative on the rock. `shoal` is `shoalInside` at the same place. */
function chasmOut(x: number, z: number, shoal: number): number {
  const ox = x - CLEAR_OPENING.x, oz = z - CLEAR_OPENING.z, r = Math.max(Math.hypot(ox, oz), 1e-3), ux = ox / r, uz = oz / r;
  // On the far side, ragged capes of basalt stand out into the opening.
  const beyond = smoothstep(-0.2, 0.7, -0.55 * ux - 0.835 * uz);
  const cape = beyond * (1.4 + 3.4 * sn2(ux * 1.9 + 41, uz * 1.9 + 41)) + 0.9 * sn2(x * 0.17 + 5, z * 0.17 + 5) + 0.4 * sn2(x * 0.46 + 27, z * 0.46 + 27);
  return -Math.max(shoal, Math.min(1.3 * abyssEdge(x, z), r - CLEAR_OPENING.radius - 6.5 + cape));
}

/** 0 on the shoal at the overlook, 1 on the far walls. Those are seen from 20 m or more, so there the ledges are wider and the blocks broader. */
const farFrom = (x: number, z: number) => smoothstep(5, 16, Math.hypot(x - SHOAL.overlookX, z - SHOAL.overlookZ));

/** Metres past the brink of the sheer cliffs round the creature. The first ledge beside the shoal, the rift and the last star stay as they are. */
function plungeOut(x: number, z: number, shoal: number, far: number): number {
  const ox = x - SWEEP.x, oz = z - SWEEP.z, r = Math.hypot(ox, oz);
  const share = Math.hypot((ox * SWEEP.ux + oz * SWEEP.uz) / SWEEP.along, (oz * SWEEP.ux - ox * SWEEP.uz) / SWEEP.across);
  // Broken bays reach outward only, so the wall never follows the oval and never comes nearer to the wings. Beside the overlook they are small.
  const bays = 1.5 * Math.abs(sn2(x * 0.19 + 61, z * 0.19 + 61)) + 0.4 * Math.abs(sn2(x * 0.7 + 33, z * 0.7 + 33));
  const room = r / Math.max(share, 1e-3) - r + 1.7 + mix(0.25, 1, far) * bays;
  const bay = Math.min(BAY.radius + 0.22 * sn2(x * 0.9 + 13, z * 0.9 + 13) - Math.hypot(x - BAY.x, z - BAY.z), -shoal - 0.12);
  if (room <= 0) return Math.max(bay, 0);
  // The last star lies on the tip of a narrow tongue of rock. The wing passes 0.6 m from the star itself, so the rock ends right there.
  const tongue = Math.max(Math.abs(x - LAST_STAR[0] - 0.10) - 0.10, LAST_STAR[1] + 0.02 - z);
  const out = Math.min(room, -shoal - 0.12, tongue);
  return Math.max(out > 0 && z > -43 ? Math.min(out, sideCleftWall(x, z) - 0.3) : out, bay);
}

/** Metres out from the edge of the crest of the arm, negative on the crest. Its outline breaks at angles, in blocks of two sizes. */
function armOut(x: number, z: number): number {
  if (x < -3 || x > 17 || z > -38 || z < -68) return 99;
  let out = 99;
  for (let i = 0; i + 1 < ARM.length; i++) {
    const [ax, az, wa] = ARM[i], [bx, bz, wb] = ARM[i + 1], rx = bx - ax, rz = bz - az;
    const t = clamp(((x - ax) * rx + (z - az) * rz) / (rx * rx + rz * rz), 0, 1), dx = x - ax - rx * t, dz = z - az - rz * t;
    // The crest runs north, so what lies to the right of it is the east side.
    const east = smoothstep(-0.3, 0.3, (dz * rx - dx * rz) / Math.hypot(rx, rz));
    out = Math.min(out, Math.hypot(dx, dz) * mix(1, STEEP, east) - mix(wa, wb, t));
  }
  return out + 0.34 * crag(x, z, 2.3) + 0.12 * crag(x + 31, z, 0.9);
}

/** How far down the stairs of the chasm a place lies (m): along the ledges, along the sheer cliffs, and down the arm. Null outside the chasm. */
function chasmAt(x: number, z: number): { m: number; sheer: number; far: number; arm: number } | null {
  if (z > -14 || z < -92 || x < -48 || x > 34) return null;
  const shoal = shoalInside(x, z), out = chasmOut(x, z, shoal);
  if (out < -1) return null;
  const far = farFrom(x, z), free = plungeOut(x, z, shoal, far);
  const broken = mix(0.17, 0.44, far) * crag(x, z, mix(1.7, 3.4, far)) + 0.05 * crag(x, z, 0.95);
  return { m: out / mix(1, 1.35, far) + broken * smoothstep(0.05, 0.7, out), sheer: free + 0.5 * far * broken * smoothstep(0.1, 0.9, free), far, arm: armOut(x, z) };
}

function chasmDepth(x: number, z: number): number {
  const at = chasmAt(x, z);
  if (!at || (at.m <= 0 && at.sheer <= 0)) return 0;
  // The arm only raises the rock, and only where the creature leaves it room.
  const deep = Math.max(Math.min(stair(ledgesAt(at.far, x), at.m), stair(FLIGHT, at.arm)), stair(PLUNGE, at.sheer)), sunk = smoothstep(0.6, 4, deep);
  // Each block of a ledge broke off at its own height.
  const level = blockLevel(x, z, mix(0.95, 2.1, at.far)) * smoothstep(0.30, 0.46, deep);
  return Math.min(deep + 0.05 * level + sunk * (tiltAt(x, z) + 0.08 * level + 0.16 * sn2(x * 0.21 + 3, z * 0.21 + 3)), CHASM_DEPTH);
}

/** The place in the rift: how far in from the wall, as a share of the half-width there, and how far along it. Null outside. */
function riftAt(x: number, z: number): { share: number; along: number; half: number } | null {
  if (z > -21 || z < -43 || x < -12.5 || x > 0.5) return null;
  const wall = sideCleftWall(x, z);
  if (wall >= 0) return null;
  // The nearest leg gives the half-width here, and how far along the rift this is.
  let near = 99, half = 1, along = 0;
  for (let i = 0; i + 1 < RIFT.length; i++) {
    const [ax, az, wa] = RIFT[i], [bx, bz, wb] = RIFT[i + 1], rx = bx - ax, rz = bz - az;
    const t = clamp(((x - ax) * rx + (z - az) * rz) / (rx * rx + rz * rz), 0, 1), l = Math.hypot(x - ax - rx * t, z - az - rz * t);
    if (l < near) { near = l; half = mix(wa, wb, smoothstep(0, 1, t)); along = (i + t) / (RIFT.length - 1); }
  }
  // Broken prows stand out of the ledges on the walls, not out of the floor.
  const inward = -wall / half, broken = 0.08 * crag(x, z, 1.1) + 0.04 * crag(x, z, 0.45);
  return { share: inward + broken * smoothstep(0, 0.3, -wall) * (1 - smoothstep(0.6, 0.9, inward)), along, half };
}

function riftDepth(x: number, z: number): number {
  const at = riftAt(x, z);
  return at ? mix(2.7, RIFT_DEPTH, smoothstep(0, 0.45, at.along)) * stair(RIFT_LEDGES, at.share) : 0;
}

/**
 * Moves a point of the grid on to the nearest edge of a ledge, by at most `reach` metres. So each step has a sharp brink and a sharp foot
 * that run through the points, and the edges of the grid cut no saw teeth into them.
 */
function onEdge(x: number, z: number, reach: number): [number, number] {
  const E = 0.04;
  const chasm = chasmAt(x, z), rift = chasm && chasm.m > 0 ? null : riftAt(x, z);
  let steps: Stair, value: (u: number, w: number) => number | undefined, here: number;
  if (rift) {
    [steps, value, here] = [RIFT_LEDGES, (u, w) => riftAt(u, w)?.share, rift.share];
  } else if (chasm) {
    const ledges = ledgesAt(chasm.far, x), bench = stair(ledges, chasm.m), arm = stair(FLIGHT, chasm.arm);
    [steps, value, here] = stair(PLUNGE, chasm.sheer) > Math.min(bench, arm) ? [PLUNGE, (u, w) => chasmAt(u, w)?.sheer, chasm.sheer]
      : arm < bench ? [FLIGHT, armOut, chasm.arm] : [ledges, (u, w) => chasmAt(u, w)?.m, chasm.m];
  } else return [x, z];
  const gx = ((value(x + E, z) ?? here) - here) / E, gz = ((value(x, z + E) ?? here) - here) / E, g2 = gx * gx + gz * gz;
  if (g2 < 0.04) return [x, z];
  let by = 99;
  for (const [from, to] of steps) for (const edge of [from, to]) if (Math.abs(edge - here) < Math.abs(by)) by = edge - here;
  const dx = gx * by / g2, dz = gz * by / g2;
  return Math.hypot(dx, dz) <= reach ? [x + dx, z + dz] : [x, z];
}

/** Past 120 m from the start the ground sinks, so the end of the mesh lies far under any line of sight. */
const skirt = (x: number, z: number) => 14 * smoothstep(120, 160, Math.hypot(x, z));

const depthOver = (bed: Bed, x: number, z: number) => Math.max(bed.h, chasmDepth(x, z), riftDepth(x, z)) + skirt(x, z);

/** Height of the rock at world (x, z), always below 0. On the walk, the reef and the terraces of the shoal it is exactly `-bedAt(x, z).h`. */
export const terrainY = (x: number, z: number): number => -depthOver(bedAt(x, z), x, z);

/** `count` steps from `from` to `to`. The first is `first` m long, and each next one grows by the same share. */
function steps(from: number, to: number, first: number, count: number): number[] {
  const span = Math.abs(to - from), sum = (g: number) => { let s = 0, step = first; for (let i = 0; i < count; i++) { s += step; step *= g; } return s; };
  let low = 0.5, high = 4;
  for (let i = 0; i < 60; i++) { const g = (low + high) / 2; if (sum(g) < span) low = g; else high = g; }
  const line: number[] = [];
  for (let i = 0, at = 0, step = first; i < count; i++) { at += step; step *= low; line.push(from + Math.sign(to - from) * at * (span / sum(low))); }
  return line;
}
const even = (from: number, to: number, count: number) => Array.from({ length: count + 1 }, (_, i) => mix(from, to, i / count));

const EDGE = 160;
/** Steps 0.2 m wide over the rift and the terraces of the brink. */
const FINE = 0.2;
/**
 * The lines of the grid: 0.32 m apart over the walk, 0.2 m over the rift and the brink, 0.4 to 1.5 m over the rest of the opening, and wide
 * in the outer sea. They run straight, because a grid that bends between the two would smear the cliffs into long streaks.
 */
const COLUMNS = [
  ...[...steps(-10.2, -34, 0.34, 28), ...steps(-34, -EDGE, 2.2, 7)].reverse(), ...even(-10.2, 3.4, 68),
  ...even(3.4, 9.4, 25).slice(1), ...steps(9.4, 16, 0.40, 9), ...steps(16, EDGE, 2.2, 6),
];
const ROWS = [
  ...steps(2, EDGE, 0.40, 11).reverse(), ...even(2, -22.6, 77), ...even(-22.6, -47, 122).slice(1), ...even(-47, -58.4, 46).slice(1),
  ...steps(-58.4, -78, 0.50, 16), ...steps(-78, -EDGE, 1.7, 6),
];

/** One warped height field: about 80,000 triangles, close over the walk, the rift and the brink, and wide in the outer sea. */
export function chasmGeometry(): THREE.BufferGeometry {
  const wide = COLUMNS.length, tall = ROWS.length, count = wide * tall;
  const position = new Float32Array(count * 3), normal = new Float32Array(count * 3), ao = new Float32Array(count), brow = new Float32Array(count);
  const raw = new Float32Array(count * 4), bed = new Float32Array(count * 4);
  for (let r = 0; r < tall; r++) {
    for (let c = 0; c < wide; c++) {
      // Only the fine part of the grid lies close enough to the eye to show the edge of a step.
      const fine = ROWS[r] < -22.6 && ROWS[r] > -58.4 && COLUMNS[c] > -10.2 && COLUMNS[c] < 9.4;
      const [x, z] = fine ? onEdge(COLUMNS[c], ROWS[r], 0.43 * FINE) : [COLUMNS[c], ROWS[r]];
      const i = r * wide + c, b = bedAt(x, z);
      position.set([x, -depthOver(b, x, z), z], 3 * i);
      raw.set([b.pale, b.sand, b.dark, b.shoal], 4 * i);
    }
  }

  const at = (r: number, c: number) => clamp(r, 0, tall - 1) * wide + clamp(c, 0, wide - 1);
  // One lone point far over or under all its neighbours makes a tooth or a pit of steep triangles that no light reaches: a black hole in a
  // ledge. Each point under the brink stays between the second lowest and the second highest of its eight neighbours. Real edges do not move.
  const AROUND = [[0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1]] as const;
  for (let pass = 0; pass < 2; pass++) {
    const before = position.slice();
    for (let r = 1; r + 1 < tall; r++) {
      for (let c = 1; c + 1 < wide; c++) {
        const y = 3 * at(r, c) + 1;
        if (before[y] > -0.30) continue;
        const near = AROUND.map(([dr, dc]) => before[3 * at(r + dr, c + dc) + 1]).sort((a, b) => a - b);
        position[y] = clamp(before[y], near[1], Math.min(near[6], -0.24));
      }
    }
  }

  const REACH = [1, 2, 3, 5, 8];
  for (let r = 0; r < tall; r++) {
    for (let c = 0; c < wide; c++) {
      const i = at(r, c), o = 3 * i;
      // The slope over the neighbours on both sides.
      const e = 3 * at(r, c + 1), w = 3 * at(r, c - 1), n = 3 * at(r + 1, c), s = 3 * at(r - 1, c);
      const ax = position[e] - position[w], ay = position[e + 1] - position[w + 1], az = position[e + 2] - position[w + 2];
      const bx = position[n] - position[s], by = position[n + 1] - position[s + 1], bz = position[n + 2] - position[s + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, l = Math.hypot(nx, ny, nz);
      normal.set([nx / l, ny / l, nz / l], o);

      // How much of the sky the rock around hides: the height of the horizon in eight directions.
      let hidden = 0;
      for (const [dr, dc] of AROUND) {
        let rise = 0;
        for (const k of REACH) {
          const q = 3 * at(r + dr * k, c + dc * k), run = Math.hypot(position[q] - position[o], position[q + 2] - position[o + 2]);
          if (run > 1e-3 && run < 9) rise = Math.max(rise, (position[q + 1] - position[o + 1]) / run * (1 - run / 9));
        }
        hidden += rise / Math.sqrt(1 + rise * rise);
      }
      ao[i] = clamp(1 - 1.05 * hidden / 8, 0.34, 1);

      // How far the point stands over (+) or under (-) the rock within two steps of the grid: 1 on the brow of a riser, -1 at its foot.
      let level = 0;
      for (const [dr, dc] of AROUND) level += position[3 * at(r + 2 * dr, c + 2 * dc) + 1] / 8;
      brow[i] = clamp((position[o + 1] - level) / 0.30, -1, 1);

      // The salt lips are thinner than a step of the grid. This filter spreads them, or they would turn into loose dots.
      for (let k = 0; k < 4; k++) {
        const q = (dr: number, dc: number) => raw[4 * at(r + dr, c + dc) + k];
        bed[4 * i + k] = 0.25 * q(0, 0) + 0.125 * (q(0, 1) + q(0, -1) + q(1, 0) + q(-1, 0)) + 0.0625 * (q(1, 1) + q(1, -1) + q(-1, 1) + q(-1, -1));
      }
    }
  }

  // Each cell is cut along its more level diagonal, so a brink that runs obliquely over the grid has no saw teeth.
  const index = new Uint32Array((wide - 1) * (tall - 1) * 6);
  for (let r = 0, k = 0; r + 1 < tall; r++) {
    for (let c = 0; c + 1 < wide; c++, k += 6) {
      const a = at(r, c), b = at(r, c + 1), d = at(r + 1, c), e = at(r + 1, c + 1), y = (i: number) => position[3 * i + 1];
      index.set(Math.abs(y(a) - y(e)) < Math.abs(y(b) - y(d)) ? [a, b, e, a, e, d] : [a, b, d, b, e, d], k);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute('aAo', new THREE.BufferAttribute(ao, 1));
  geometry.setAttribute('aBrow', new THREE.BufferAttribute(brow, 1));
  geometry.setAttribute('aBed', new THREE.BufferAttribute(bed, 4));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

const f = (n: number) => n.toFixed(5);
const AQUA = [0.22, 0.98, 0.92], CYAN = [0.30, 0.92, 1.12], ICE = [0.46, 0.80, 1.20];
/** Crystal fissures in the chasm floor: world x, z (m), radius (m), direction (radians), colour. The same twelve as in `water/deep.glsl.ts`. */
export const CHASM_VENTS = [
  [-20.5, -62.0, 0.86, 1.20, AQUA], [-15.5, -61.5, 0.80, 2.60, ICE],
  [-22.6, -57.4, 0.80, 0.35, CYAN], [-18.2, -58.6, 0.72, 2.20, AQUA], [-13.0, -59.8, 0.66, 1.05, ICE], [-10.5, -58.0, 0.56, 2.75, CYAN],
  [-9.5, -54.5, 0.62, 0.70, AQUA], [-11.2, -51.5, 0.50, 1.75, ICE], [-14.2, -50.4, 0.72, 2.45, AQUA], [-17.5, -50.2, 0.60, 0.15, CYAN],
  [-20.5, -51.5, 0.54, 1.30, ICE], [-15.5, -55.5, 0.84, 2.95, AQUA],
] as const;
const vents = CHASM_VENTS.map(([x, z, r, turn, tint]) => `vent(q, vec2(${f(x)}, ${f(z)}), `
  + `vec2(${f(Math.cos(turn))}, ${f(Math.sin(turn))}), ${f(r * r)}, blur2, rent, vec3(${tint.map(f).join(', ')}))`).join('\n      + ');

/** x, height on the rock, z, and radius (m) of each sunken star. */
const nodes = () => CONSTELLATION_NODES.map(([x, z], i) => `vec4(${[x, terrainY(x, z), z, mix(0.032, 0.052, hash22(i, 77)[0])].map(f).join(', ')})`).join(', ');
/** The top of the lit part of each crystal, and how pale its light is. */
const spires = CLEFT_SPIRES.map(([x, z, tip], i) => `vec4(${[x, -tip - 0.2, z, hash22(i, 911)[1]].map(f).join(', ')})`).join(', ');

/**
 * Rock seen from three sides, so no wall stretches its texture. Needs uNoise. 'w' is the share of the x, y and z side, 'px' and 'py' are
 * the screen derivatives of 'p', and 's' is noise repeats per metre: one grain is 1 / (256 s) m wide. All values lie in -0.5..0.5.
 */
export const ROCK_GLSL = /* glsl */ `
vec3 rockSides(vec3 N) {
  vec3 w = N * N;
  w *= w;
  return w / max(w.x + w.y + w.z, 1e-4);
}
vec4 rockSide(vec2 uv, vec2 dx, vec2 dy, float s) { return textureGrad(uNoise, uv * s, dx * s, dy * s) - 0.5; }
/** Two tones. The other two channels tilt 'bump', along the rock only. */
vec2 rockGrain(vec3 p, vec3 px, vec3 py, vec3 w, float s, float amount, inout vec3 bump) {
  vec4 a = rockSide(p.zy + 3.1, px.zy, py.zy, s), b = rockSide(p.xz, px.xz, py.xz, s), c = rockSide(p.xy + 7.7, px.xy, py.xy, s);
  bump += amount * vec3(w.y * b.b + w.z * c.b, w.x * a.a + w.z * c.a, w.x * a.b + w.y * b.a);
  return w.x * a.rg + w.y * b.rg + w.z * c.rg;
}
/** How dark a crack is 'd' metres from its middle. It fades before it is thinner than a pixel. */
float rockCrack(float d, float width, float footprint) {
  float wide = max(width, 1.2 * footprint);
  return (1.0 - smoothstep(0.30 * wide, wide, d)) * (width / wide);
}
`;

const VERTEX = /* glsl */ `${PRECISION_GLSL}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
in vec3 position;
in vec3 normal;
in float aAo;
in float aBrow;
in vec4 aBed;
out vec3 vWorldPos;
out vec3 vNormal;
out float vAo;
out float vBrow;
out vec4 vBed;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vNormal = normal;
  vAo = aAo;
  vBrow = aBrow;
  vBed = aBed;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const fragment = () => /* glsl */ `${PRECISION_GLSL}
out vec4 outColor;
in vec3 vWorldPos;
in vec3 vNormal;
in float vAo;
in float vBrow;                 // 1 on the brow of a riser, -1 at its foot
in vec4 vBed;                   // pale mineral, sand, dark basalt, terraces of the shoal
uniform vec3 cameraPosition;
uniform sampler2D uNoise;
uniform vec3 uKeyDirection;     // toward the great galaxy
uniform vec3 uKeyLight;
uniform vec3 uSkyLight;
uniform vec2 uWorldCamera;
uniform float uDeepTime;
uniform sampler2D uSlope;       // slope xy, curvature, squared slope
uniform vec2 uSlopeOffset;      // camera position inside the wave window (m)
uniform vec3 uPulses[${PULSES}];         // world x, z, seconds since that footstep
uniform float uNodeGlow[${CONSTELLATION_NODES.length}];
uniform float uSpireGlow[${CLEFT_SPIRES.length}];
uniform float uFlankWake;       // exactly 0 until the walk begins
uniform float uFlankReach;      // how far along the walk the mineral plates are awake (m)
${CLOUD_GLSL}
${ROCK_GLSL}
const vec4 NODES[${CONSTELLATION_NODES.length}] = vec4[](${nodes()});
const vec4 SPIRE_LIGHTS[${CLEFT_SPIRES.length}] = vec4[](${spires});
/** Light lost per metre: in the top 0.35 m as water.glsl.ts has it, and in the open water below it. */
const vec3 SHALLOW_LOSS = vec3(1.6, 0.75, 0.55), DEEP_LOSS = vec3(0.32, 0.11, 0.055);
/** Light that the glowing open water gives to the rock around it. */
const vec3 PELAGIC = vec3(1.05, 2.20, 3.20);
/** Across the cooling beds, which tilt through the whole rock. */
const vec3 BEDDING = vec3(${f(TILT[0])}, 1.0, ${f(TILT[1])});
/** Cold slate: a dark wet face, a paler one, and the silver mineral on its broken edges. Blue enough to stay cool under the warm key light. */
const vec3 SLATE_DARK = vec3(0.0136, 0.0180, 0.0250), SLATE_PALE = vec3(0.0500, 0.0625, 0.0810), SILVER = vec3(0.1100, 0.1320, 0.1540);

/** How strongly the rings of recent footsteps pass over a place. Exactly 0 when nobody walks. */
float pulseRing(vec2 p) {
  float ring = 0.0;
  for (int i = 0; i < ${PULSES}; i++) {
    float age = uPulses[i].z;
    float r = (length(p - uPulses[i].xy) - ${f(PULSE_RING.start)} - ${f(PULSE_RING.speed)} * age) / ${f(PULSE_RING.width)};
    ring += exp(-min(r * r, 60.0)) * smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.45, ${f(PULSE_LIFE)}, age));
  }
  return min(ring, 1.0);
}

/**
 * Bends the plan of every fracture by up to 1.5 m, in three octaves that are turned against each other. So no joint, no plate and no edge
 * of a tone runs straight or along the axes of the world.
 */
vec2 bentGround(vec2 p) {
  vec2 a = vec2(0.80 * p.x - 0.60 * p.y, 0.60 * p.x + 0.80 * p.y), b = vec2(0.28 * p.x + 0.96 * p.y, 0.28 * p.y - 0.96 * p.x);
  return p + 1.05 * vec2(deepCloud(a * 0.36 + 3.7), deepCloud(a * 0.36 + 44.1)) + 0.34 * vec2(deepCloud(b * 1.15 + 9.3), deepCloud(b * 1.15 + 71.9))
    + 0.10 * vec2(deepCloud(a * 3.9 + 15.3), deepCloud(a * 3.9 + 97.7));
}

/**
 * Cleaved volcanic slate on the steep walls: long shards that dip about 40 degrees and taper to acute ends. Nothing in it is level, upright or
 * square, because two families of breaks that cross at right angles read as laid stone. More than half of the breaks healed, so the shards join
 * into pieces of very different size. 'side' says which way the wall looks, 'ground' is the bent plan there. x: how dark a fracture is,
 * yz: how the shard leans, along and across the dip, -0.5..0.5, w: its own tone, -0.5..0.5. 'grain' is the fine score of the cleavage.
 */
vec4 slateWall(vec3 p, vec2 ground, vec3 side, float footprint, out float grain) {
  // The two charts dip at different angles, and they part along a ragged line, which looks like one more break.
  bool east = abs(side.x) + 0.22 * deepCloud(p.xz * 1.3 + p.y) > abs(side.z);
  float u = east ? ground.y : ground.x + 31.0;
  vec2 dip = east ? vec2(0.6018, 0.7986) : vec2(-0.5299, 0.8480), at = vec2(u * dip.x + p.y * dip.y, u * dip.y - p.y * dip.x);
  // Folded noise breaks every line at angles, and a broad one makes the shards thin in one place and thick in the next.
  at += vec2(0.22, 0.42) * vec2(deepCloud(at * vec2(1.1, 0.6) + 7.0), deepCloud(at * vec2(1.1, 0.6) + 53.0));
  at += vec2(0.050, 0.16) * vec2(abs(deepCloud(at.yx * vec2(2.6, 3.4) + 17.0)), abs(deepCloud(at.yx * 2.9 + 71.0)));
  // The shear cuts the ends off at an acute angle.
  at.y += 0.9 * at.x;
  const vec2 SIZE = vec2(0.27, 1.30), LONG = vec2(1.0, 0.26);
  vec2 q = at / SIZE + (east ? 0.0 : 40.0), i = floor(q), f = q - i, own = vec2(0.0), other = vec2(9.0);
  float one = 99.0, two = 99.0, healed = 0.0;
  vec4 shard = vec4(0.5);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 cell = vec2(float(x), float(y));
      vec4 r = textureLod(uNoise, (i + cell + 0.5) / 256.0, 0.0);
      vec2 to = (cell + r.ba - f) * SIZE;
    float l = dot(to * LONG, to * LONG);
      if (l < one) { two = one; other = own; healed = shard.r; one = l; own = to; shard = r; }
      else if (l < two) { two = l; other = to; healed = r.r; }
    }
  }
  vec2 gap = (other - own) * LONG * LONG;
  float edge = 0.5 * (two - one) * inversesqrt(max(dot(gap, gap), 1e-5));
  // Each fracture gapes in one place, is a hair in the next, and heals.
  float gape = deepCloud(at * vec2(1.3, 0.6) + 43.0) + 0.7 * (fract(shard.r + healed) - 0.5);
  float dark = max(rockCrack(edge, 0.006 + 0.026 * smoothstep(0.1, 0.8, gape), footprint), 0.35 * rockCrack(edge, 0.075, footprint)) * smoothstep(-0.05, 0.30, gape);
  grain = deepCloud(vec2(at.x * 19.0, at.y * 2.1)) * (1.0 - smoothstep(0.018, 0.060, footprint)) + 0.7 * deepCloud(vec2(at.x * 6.7 + 23.0, at.y * 0.9)) * (1.0 - smoothstep(0.05, 0.18, footprint));
  return vec4(dark, shard.g - 0.5, shard.b - 0.5, fract(shard.a * 7.0) - 0.5);
}

/**
 * Broken volcanic crust: the distance to the nearest open fracture, in plates of size 1. Three sizes of warp bend the fractures, and four
 * in ten of them healed, so the plates join into pieces of very different size and shape.
 */
float brokenPlates(vec2 p) {
  p += 0.46 * vec2(deepCloud(p * 0.7 + 3.0), deepCloud(p * 0.7 + 51.0));
  p += 0.17 * vec2(deepCloud(p.yx * 2.1 + 29.0), deepCloud(p.yx * 2.1 + 83.0)) + 0.055 * vec2(deepCloud(p * 6.7 + 11.0), deepCloud(p * 6.7 + 67.0));
  vec2 i = floor(p), u = p - i, own = vec2(0.0);
  float best = 9.0, mark = 0.0, side = 1.0;
  for (int z = -1; z <= 1; z++) {
    for (int x = -1; x <= 1; x++) {
      vec2 cell = vec2(float(x), float(z));
      vec4 r = textureLod(uNoise, (i + cell + 0.5) / 256.0, 0.0);
      vec2 to = cell + 0.06 + 0.88 * r.ba - u;
      if (dot(to, to) < best) { best = dot(to, to); own = to; mark = r.r; }
    }
  }
  for (int z = -1; z <= 1; z++) {
    for (int x = -1; x <= 1; x++) {
      vec2 cell = vec2(float(x), float(z));
      vec4 r = textureLod(uNoise, (i + cell + 0.5) / 256.0, 0.0);
      vec2 to = cell + 0.06 + 0.88 * r.ba - u, gap = to - own;
      float g = dot(gap, gap);
      if (g > 1e-4 && fract(mark + r.r) < 0.58) side = min(side, 0.5 * dot(to + own, gap) * inversesqrt(g));
    }
  }
  return max(side, 0.0);
}

/**
 * Loose stones that the sea wore down and silt half buried, one at most in each cell of 'size' metres, so a layer costs two fetches. 'share' is how
 * many cells hold one, and 'east' is the way that the layer lies on the floor. Each layer lies over the 'top' of the finer one. top.xy: how the skin leans, z: how much of the pixel is stone, w: its own
 * tone, all three times z. A stone has no dark rim: its skin stays shallow up to the edge, its tone is one, and on one side the silt runs up over
 * it. 'shade' is the soft shadow that it throws on the sand, on the side away from the light only. A layer melts away before its stones are finer
 * than a few pixels.
 */
void pebbles(vec2 at, vec2 east, float size, float share, vec2 toKey, float footprint, inout vec4 top, inout float shade) {
  float fade = 1.0 - smoothstep(0.10, 0.30, footprint / size);
  if (fade <= 0.0) return;
  // Each layer lies turned its own way, and its light and its slopes are turned with it.
  vec2 north = vec2(-east.y, east.x), g = vec2(dot(at, east), dot(at, north)) / size, i = floor(g);
  vec4 r = textureLod(uNoise, (i + 0.5) / 256.0, 0.0), more = fract(r * 13.0), odd = fract(r * 71.0);
  if (r.a > share) return;
  // Most stones are small and a few are large. Where a drift of stones thins out, its last ones are the smallest.
  float big = mix(0.115, 0.31, more.x * sqrt(more.x)) * mix(0.70, 1.0, smoothstep(0.0, 0.5, 1.0 - r.a / share));
  // The stone and its shadow stay inside their own cell, so no edge of a cell can cut one.
  vec2 way = normalize(r.rg - 0.5 + 1e-3), d = g - i - 0.5 - (more.yz - 0.5) * (1.0 - 3.1 * big);
  if (dot(d, d) > 2.6 * big * big) return;
  vec2 q = vec2(dot(d, way), dot(d, vec2(-way.y, way.x)) * mix(1.08, 2.05, more.w)) / big;
  // A lopsided outline: blunt at one end, flat on one side, and frayed by a finer noise. No two are alike, and none has four corners.
  float l = length(q);
  vec2 u = q / max(l, 1e-3), fray = textureLod(uNoise, (i * 3.7 + 1.35 * q + 0.5) / 256.0, 0.0).rg - 0.5;
  l *= 1.0 + 0.20 * (odd.x - 0.5) * u.x + 0.30 * (odd.y - 0.5) * u.y + 0.22 * (odd.z - 0.5) * u.x * (4.0 * u.x * u.x - 3.0) + 0.20 * fray.x * min(l, 1.0);
  // The current laid silt against one side. There the stone sinks into the sand by degrees, and on the other side its edge stands free.
  float buried = smoothstep(0.05, 0.95, dot(u, normalize(more.zw - 0.5 + 1e-3)) + 0.8 * fray.y) * smoothstep(0.25, 0.8, l);
  float soft = clamp(1.6 * footprint / (size * big), 0.12, 0.8), firm = 1.0 - smoothstep(0.12, 0.45, soft);
  float cover = (1.0 - smoothstep(1.0 - max(soft, 0.55 * buried), 1.0 + 0.3 * soft, l)) * fade;
  vec2 key = vec2(dot(toKey, east), dot(toKey, north)), c = d + 0.24 * big * key, away = -key / max(length(key), 1e-3);
  float under = length(vec2(dot(c, way), dot(c, vec2(-way.y, way.x)) * mix(1.08, 2.05, more.w))) / big;
  float thrown = (1.0 - smoothstep(0.60, 1.20, under)) * smoothstep(0.0, 0.75, dot(d, away) / max(length(d), 1e-4)) * fade;
  // Gravel of a few pixels keeps its tone only: a shadow and a lean would turn it into black specks.
  shade = max(shade, thrown * (1.0 - buried) * firm) * (1.0 - cover);
  // A low dome on a top that broke off a little askew.
  vec2 lean = (way * q.x + vec2(-way.y, way.x) * q.y) * (0.14 + 0.26 * min(l * l, 1.0)) + 0.30 * (odd.xz - 0.5) + 0.24 * fray;
  lean *= 0.35 + 0.65 * firm;
  top = top * (1.0 - cover) + vec4(east * lean.x + north * lean.y, 1.0, r.b) * cover;
}

/**
 * Starlight gathered by the live waves, 1 under calm water. The ray is followed back to where it came through the surface, 'h' m up.
 */
float waveCaustic(vec2 at, float h, vec2 toKey, vec2 dx, vec2 dy) {
  vec2 uv = (at + toKey * h - uWorldCamera + uSlopeOffset) / ${f(WAVE_SIZE)}, m = abs(uv - 0.5);
  float inside = 1.0 - smoothstep(0.46, 0.50, max(m.x, m.y));
  if (inside <= 0.0 || textureLod(uSlope, uv, 3.0).a <= 0.0) return 1.0;
  float reach = 2.8 * min(h, 0.9);
  vec2 gx = dx / ${f(WAVE_SIZE)}, gy = dy / ${f(WAVE_SIZE)}, bend = textureGrad(uSlope, uv, gx, gy).xy;
  float focus = -reach * textureGrad(uSlope, uv - reach * bend / ${f(WAVE_SIZE)}, gx, gy).b;
  float light = focus > 0.0 ? 2.0 - exp(-focus) : 0.66 + 0.34 * exp(focus / 0.34);
  return 1.0 + (light - 1.0) * inside * exp(-0.35 * h);
}

/** A round Gaussian widened by the pixel. It gives up only the square root of the light that a true point would lose. */
float starSpot(vec2 q, float r2, vec3 cov) {
  float xx = cov.x + r2, yy = cov.z + r2, det = max(xx * yy - cov.y * cov.y, 1e-6 * xx * yy);
  float e = (yy * q.x * q.x - 2.0 * cov.y * q.x * q.y + xx * q.y * q.y) / det;
  return sqrt(r2 / sqrt(det)) * exp(-0.5 * clamp(e, 0.0, 60.0));
}
/** The sunken constellation: eleven small crystals in the wet rock, each with a faint cool glow, and nothing between them. */
vec3 constellation(vec3 p, vec2 dx, vec2 dy, float footprint, float relief) {
  float margin = 2.0 + 2.0 * footprint;
  if (abs(p.x + 0.45) > 3.4 + margin || p.z > -2.3 + margin || p.z < -46.4 - margin) return vec3(0.0);
  vec3 cov = 0.3844 * vec3(dx.x * dx.x + dy.x * dy.x, dx.x * dx.y + dy.x * dy.y, dx.y * dx.y + dy.y * dy.y);
  vec3 light = vec3(0.0);
  for (int i = 0; i < ${CONSTELLATION_NODES.length}; i++) {
    vec4 node = NODES[i];
    // A low look meets the dark mirror of the water, and the mirror takes the star. Under 11 degrees nothing of it is left, so no far star
    // is drawn out into a bright dash.
    vec3 gaze = cameraPosition - node.xyz;
    float open = smoothstep(0.19, 0.36, gaze.y * inversesqrt(max(dot(gaze, gaze), 1e-6)));
    if (open <= 0.0) continue;
    vec2 q = p.xz - node.xz;
    float r2 = 0.30 * node.w * node.w, drop = p.y - node.y, seen = r2 / (r2 + cov.x + cov.z);
    // Four short points, which turn round again where a pixel can no longer resolve them.
    vec2 cut = q * sqrt(1.0 + 2.6 * seen * abs(2.0 * q.x * q.y) / max(dot(q, q), 1e-8));
    // The rock lies over the glow, so its grain and its crevices show in it.
    vec3 star = vec3(0.86, 1.04, 1.16) * (mix(1.8, 1.0, seen) * starSpot(cut, r2, cov))
      + relief * (vec3(0.034, 0.050, 0.062) * starSpot(q, 0.005, cov) + vec3(0.010, 0.030, 0.055) * starSpot(q, 0.030, cov));
    // On a wall the star is as low as it is wide, so it never runs down the rock as a streak.
    light += open * uNodeGlow[i] * exp(-min(drop * drop / 0.02, 60.0)) * star;
  }
  return light;
}

/**
 * Broken mineral plates on the floor beside the walk. On the left they run on to d = 25.6 m, the mouth of the rift, and on the right to
 * 21.5 m. Dark wet crevices part the plates, and dark brine parts the islands, so they never join into a net or a rail. They wake
 * ahead of the walker and sleep before they come level with them. Exactly 0 before the first step. 'plate' is brokenPlates at p.
 */
vec3 flankPlates(vec2 p, float footprint, float plate) {
  if (uFlankWake <= 0.0) return vec3(0.0);
  float d = -p.y, beside = abs(p.x + 0.052 * d);
  if (d < 3.2 || d > 25.6 || beside < 0.95 || beside > 4.90) return vec3(0.0);
  vec2 rel = p - uWorldCamera;
  float awake = uFlankWake * (1.0 - smoothstep(uFlankReach - 3.5, uFlankReach, d)) * (1.0 - smoothstep(11.0, 16.5, length(rel)))
    * (1.0 - smoothstep(-2.4, -1.2, rel.y));
  if (awake <= 0.0) return vec3(0.0);

  // Two turned octaves bend the ground, so no island and no plate ends along a straight line.
  vec2 a = vec2(0.80 * p.x - 0.60 * p.y, 0.60 * p.x + 0.80 * p.y), b = vec2(0.28 * p.x + 0.96 * p.y, 0.28 * p.y - 0.96 * p.x);
  float small = deepCloud(b * 1.3 + 5.0);
  vec2 bent = p + 0.60 * vec2(deepCloud(a * 0.55 + 17.0), deepCloud(a * 0.55 + 63.0)) + 0.26 * vec2(small, deepCloud(b * 1.3 + 77.0));
  float across = bent.x - 0.052 * bent.y, lane = abs(across), ahead = -bent.y;   // across: below 0 on the left
  float island = deepCloud(bent * 0.58 + vec2(87.94, 149.50)) + 0.22 * small - 1.1 * (1.0 - smoothstep(1.0, 1.8, lane) + smoothstep(4.0, 4.9, lane));
  // A lift lets more islands rise on the left, and stepping plates lead from the last island to the mouth of the rift.
  float along = (ahead - 22.6) / 3.0, west = (1.0 - smoothstep(-2.2, -1.2, across)) * smoothstep(-4.7, -3.8, across);
  float early = smoothstep(2.6, 4.0, ahead) * (1.0 - smoothstep(17.0, 19.0, ahead)) * west, late = smoothstep(21.0, 23.0, ahead) * west;
  float brine = deepCloud(bent * 0.90 + 23.0);
  island += 0.56 * exp(-along * along) * west + early * (0.78 - 1.8 * exp(-brine * brine / 0.016)) + 0.18 * late;
  float crust = smoothstep(0.10 - 0.5 * footprint, 0.32 + 0.5 * footprint, island) * smoothstep(3.2, 4.0, d)
    * (1.0 - (across < 0.0 ? smoothstep(23.8, 25.6, d) : smoothstep(19.0, 21.5, d)))
    * smoothstep(0.95, 1.20, beside) * (1.0 - smoothstep(4.60, 4.90, beside));
  if (crust <= 0.0) return vec3(0.0);

  float mottle = deepCloud(b * 4.3 + 3.0), close = 1.0 - smoothstep(0.02, 0.07, footprint);
  float grit = (deepCloud(a * 11.0 + 3.0) + 0.6 * deepCloud(b * 31.0 + 8.0)) * close;
  float joint = (1.0 - smoothstep(0.025, 0.10 + 0.6 * footprint, plate + 0.03 * mottle)) * (1.0 - smoothstep(0.06, 0.20, footprint));
  float body = smoothstep(0.08, 0.80, 0.44 + 0.36 * deepCloud(a * 1.7 + 29.0) + 0.36 * mottle + 0.22 * grit);
  // Salt grows inside the plates only: it is gone before a fracture begins.
  float salt = smoothstep(0.05, 0.55, deepCloud(a * 5.3 + 57.0) + 0.35 * mottle + 0.20 * grit) * smoothstep(0.09, 0.20, plate);
  float fray = smoothstep(0.08, 0.58, crust + 0.28 * mottle);
  // Kept low: at three times this light the crust reads as a bright wash beside the walk.
  float light = min((0.0019 + 0.0066 * body + 0.0030 * salt) * (1.0 - 0.86 * joint) * fray, 0.013) * (1.0 + 0.85 * early + 0.50 * late);
  vec3 tint = mix(vec3(0.56, 0.72, 0.70), vec3(0.96, 0.90, 0.78), smoothstep(-0.35, 0.45, small + 0.4 * mottle));
  return tint * (light * crust * awake * (1.0 + 0.5 * pulseRing(p)));
}

/** A crack where a noise crosses zero: 'n' is the noise, and 'wide2' the square of the width. A wide pixel spreads the light and dims it. */
float rentAt(float n, float wide2, float blur2) { return sqrt(wide2 / (wide2 + blur2)) * exp(-min(0.5 * n * n / (wide2 + blur2), 60.0)); }
/**
 * One group of glowing rents in the floor: a ragged main rent along 'dir', smaller ones that leave it on both sides, and their faint light
 * on the rock. 'rent' holds the strength of the small rents, how open the main one is, and the relief of the rock.
 */
vec3 vent(vec2 q, vec2 at, vec2 dir, float r2, float blur2, vec3 rent, vec3 tint) {
  vec2 d = q - at;
  d = vec2(dot(d, dir), dot(d, vec2(-dir.y, dir.x)));
  d *= d;
  vec2 size = r2 * vec2(0.95, 0.010), core = size + blur2, halo = r2 * vec2(3.0, 1.2) + blur2;
  float bright = sqrt(size.x * size.y / (core.x * core.y)) * exp(-min(0.5 * (d.x / core.x + d.y / core.y), 60.0));
  float around = exp(-min(0.5 * (d.x / (1.5 * r2 + blur2) + d.y / (0.75 * r2 + blur2)), 60.0));
  return tint * (2.3 * rent.y * bright + 1.25 * rent.x * around + rent.z * vec3(0.040, 0.125, 0.180) * exp(-min(0.5 * (d.x / halo.x + d.y / halo.y), 60.0)));
}

/**
 * Light that leaves the rock toward the eye, as it is above the surface. The light has already lost its way DOWN through the water. The
 * way back UP to the eye, the glow of the water between, and the share that the surface mirrors belong to the water that shows this.
 */
void main() {
  vec3 P = vWorldPos, Px = dFdx(P), Py = dFdy(P);
  if (P.y > 0.005) discard;
  float footprint = max(length(Px), length(Py)), depth = max(-P.y, 0.0);
  // The rock of the chasm broke into flat faces, so there most of the light follows the real face and not the smooth slope.
  vec3 N0 = normalize(vNormal), face = cross(Px, Py);
  face *= (dot(face, N0) < 0.0 ? -1.0 : 1.0) * inversesqrt(max(dot(face, face), 1e-20));
  N0 = normalize(mix(N0, face, 0.62 * smoothstep(0.24, 0.50, depth)));
  vec3 w = rockSides(N0);
  float wall = 1.0 - w.y, deep = smoothstep(0.26, 0.60, depth), ao = clamp(vAo, 0.34, 1.0);

  // Weathering at 32 cm, grain at 3.4 and 1.3 cm, and the fine open pores of the lava at 5 mm.
  vec3 bump = vec3(0.0);
  vec2 weather = rockGrain(P, Px, Py, w, 0.0121, 0.10, bump);
  vec2 coarse = rockGrain(P, Px, Py, w, 0.11328125, 0.26, bump);
  vec2 tight = rockGrain(P, Px, Py, w, 0.30078125, 0.26, bump);
  vec2 pores = rockGrain(P, Px, Py, w, 0.78125, 0.14, bump);
  float grain = 0.8 * coarse.r + tight.r + 0.5 * pores.r, tone = clamp(0.5 + 0.60 * weather.r + 0.45 * coarse.g + 0.20 * tight.g, 0.0, 1.0);
  float pit = smoothstep(0.22, 0.40, pores.g + 0.5 * tight.g);

  // Before the walk, and round the start, the floor is still dark glass: no fracture, no salt, and hardly any grain.
  float slate = clamp(vBed.w, 0.0, 1.0), basalt = max(wall, deep);
  // The reef round the outcrop frays out into the floor in tongues and bays, so it never lies there as a pad.
  float reef = length(P.xz - vec2(-7.72, -22.72)) + 0.55 * deepCloud(P.xz * 0.8 + 33.0) + 0.30 * deepCloud(P.zx * 2.3 + 61.0);
  slate *= max(1.0 - smoothstep(1.10, 2.40, reef), smoothstep(-6.4, -5.4, P.x + 0.5 * deepCloud(P.xz * 0.7 + 19.0)));
  float stirred = uFlankWake * smoothstep(3.5, 9.0, length(P.xz)), calm = (1.0 - stirred) * (1.0 - basalt) * (1.0 - slate);
  bump *= 1.0 - 0.75 * calm;
  grain *= 1.0 - 0.75 * calm;
  pit *= 1.0 - calm;

  // On the walls the slate split along its oblique cleavage, and the beds show as faint tones. The beds follow one tilted plane, so they match on both
  // sides of a canyon. Level rock broke into the plates further down. In the abyss rents wander through the whole floor instead.
  float abyss = smoothstep(6.0, 8.0, depth) * w.y, steep = basalt * (1.0 - smoothstep(0.40, 0.78, w.y));
  vec2 stray = vec2(deepCloud(P.xz * 0.9 + 13.0), deepCloud(P.xz * 0.9 + 47.0));
  vec4 slab = vec4(0.0);
  float score = 0.0;
  if (steep > 0.0) slab = slateWall(P, P.xz + 0.55 * stray, vNormal, footprint, score);
  slab *= vec4(1.0, vec3(1.0 - smoothstep(0.15, 0.50, footprint))) * steep;
  score *= steep;
  float crevice = slab.x * (1.0 - 0.9 * abyss);
  float bed = dot(P, BEDDING) + 0.10 * stray.x, run = dot(P.xz, vec2(0.62, 0.78));
  float thick = deepCloud(vec2(bed * 2.7, run * 0.10 + 13.0)) * (1.0 - smoothstep(0.15, 0.50, footprint));
  float thin = deepCloud(vec2(bed * 10.5, run * 0.42 + 71.0)) * (1.0 - smoothstep(0.035, 0.12, footprint));
  // Each shard leans its own way out of the wall, and the grain of the cleavage scores it.
  bump += vec3(0.52 * slab.z, 0.80 * slab.y + 0.13 * score, -0.52 * slab.z) + vec3(0.10 * stray.x, 0.0, 0.10 * stray.y) * (wall * steep);
  bump.y += 0.07 * thin * wall;

  // Rents of the abyss. Folded noise bends them at sharp angles, and a second noise closes them here and there.
  vec2 q = P.xz;
  vec3 rent = vec3(0.0);
  float blur2 = 0.15 * footprint * footprint;
  if (abyss > 0.0) {
    q += 0.46 * vec2(deepCloud(q * 0.8 + 5.0), deepCloud(q * 0.8 + 31.0));
    q += 0.20 * vec2(abs(deepCloud(q.yx * 2.3 + 17.0)), abs(deepCloud(q.yx * 2.3 + 59.0))) + 0.10 * vec2(abs(deepCloud(q * 6.3 + 41.0)), abs(deepCloud(q * 6.3 + 73.0)));
    float one = deepCloud(q * 1.25 + 9.0) + 0.30 * deepCloud(q.yx * 3.1 + 23.0), two = deepCloud(vec2(0.8 * q.x - 0.6 * q.y, 0.6 * q.x + 0.8 * q.y) * 1.9 + 37.0);
    float shut = deepCloud(q * 1.7 + 101.0);
    rent.x = max(rentAt(one, 0.0030, 14.0 * blur2) * smoothstep(-0.45, 0.25, shut), 0.8 * rentAt(two, 0.0040, 28.0 * blur2) * smoothstep(-0.35, 0.35, -shut));
    rent.y = 0.30 + 1.10 * smoothstep(-0.55, 0.30, deepCloud(q * 2.6 + 61.0));
    crevice = max(crevice, 0.85 * rent.x * abyss);
  }

  // On the shelves and the benches the crust broke into plates: dark wet channels in bare rock, and raised salt along the rims of the pale ones.
  float plate = 1.0, shelf = stirred * (1.0 - smoothstep(4.0, 6.0, depth)) * (1.0 - smoothstep(0.20, 0.60, footprint)) * w.y;
  if (shelf > 0.0) plate = brokenPlates(bentGround(P.xz) * 1.15 + 19.0);
  shelf *= (1.0 - steep) * smoothstep(-0.45, 0.15, stray.x + 0.5 * weather.g);
  float pale = clamp(vBed.x + 1.5 * vBed.x * (1.0 - vBed.x) * (0.9 * weather.g + 0.8 * coarse.r), 0.0, 1.0), sand = clamp(vBed.y, 0.0, 1.0);
  float salt = smoothstep(0.30, 0.80, pale), rim = (1.0 - smoothstep(0.02, 0.10 + 0.6 * footprint, plate)) * shelf;
  // The channels are as wide as a hand in one place and as thin as a hair in the next.
  float channel = 0.022 + 0.045 * smoothstep(-0.2, 0.6, stray.y);
  crevice = max(crevice, (1.0 - smoothstep(0.3 * channel, channel + 0.7 * footprint, plate)) * shelf * (1.0 - salt) * (1.0 - sand));

  vec3 L = -refract(-uKeyDirection, vec3(0.0, 1.0, 0.0), 0.75019);
  float rise = max(L.y, 0.2);
  vec2 toKey = L.xz / rise;

  // The awake tidal flat: drifts of black sand that the tide rippled lie in the hollows, and cobbles, pebbles and gravel gather between them. All of it sleeps
  // with the plates, so the start stays dark glass. Far out it melts back into the dark rock, so a level gaze meets no pale floor.
  float flat_ = stirred * (1.0 - basalt) * smoothstep(0.80, 0.95, w.y), near = 1.0 - smoothstep(0.018, 0.075, footprint), drift = 0.0, ripple = 0.0, shade = 0.0;
  vec4 stoneTop = vec4(0.0);
  // Sand has no pores: only the bare lava keeps them.
  pit *= 1.0 - 0.70 * flat_;
  if (flat_ > 0.0) {
    vec2 g = vec2(0.86 * P.x + 0.51 * P.z, 0.86 * P.z - 0.51 * P.x);
    float broad = deepCloud(g * 0.78 + 5.0) + 0.60 * deepCloud(g.yx * 1.9 + 41.0) + 0.24 * weather.g + 0.30 * coarse.r;
    drift = smoothstep(-0.10, 0.46, broad) * (1.0 - 0.70 * slate) * flat_;
    // The crests bend, part and join. Each one is steep on one side.
    float phase = 74.0 * g.x + 7.5 * deepCloud(g * 0.9 + 13.0) + 3.2 * deepCloud(g * 2.3 + 29.0) + 1.1 * deepCloud(g * 6.1 + 77.0);
    ripple = (sin(phase) + 0.30 * sin(2.0 * phase + 0.9)) * (1.0 - smoothstep(0.012, 0.030, footprint)) * smoothstep(-0.55, 0.15, deepCloud(g * 1.1 + 91.0));
    bump.xz += vec2(0.86, 0.51) * (0.30 * cos(phase) * drift * (1.0 - smoothstep(0.012, 0.030, footprint)));
    // The tide swept the stones into loose drifts, in the hollows and along the open cracks. Between the drifts the sand lies nearly bare.
    float hollow = -broad + 0.75 * deepCloud(g * 0.55 + 67.0) + 0.45 * deepCloud(g.yx * 2.7 + 11.0) + 0.55 * shelf * (1.0 - smoothstep(0.05, 0.30, plate));
    float lag = mix(0.07, 1.0, smoothstep(-0.25, 0.70, hollow)) * flat_ * (1.0 - 0.45 * slate);
    pebbles(P.xz + 3.1, vec2(0.924, -0.382), 0.050, 0.95 * lag, toKey, footprint, stoneTop, shade);
    pebbles(P.xz + 0.02 * stray + 7.3, vec2(-0.510, 0.860), 0.120, 0.90 * lag, toKey, footprint, stoneTop, shade);
    pebbles(P.xz + 0.03 * stray, vec2(0.860, 0.510), 0.33, 0.62 * lag, toKey, footprint, stoneTop, shade);
    bump = bump * (1.0 - 0.45 * stoneTop.z) + vec3(stoneTop.x, 0.0, stoneTop.y);
  }

  vec3 N = N0 + bump - N0 * dot(bump, N0);
  N = normalize(N);

  // Wet basalt, sand and mineral as on the baked floor of the walk.
  vec3 stone = mix(vec3(0.0200, 0.0216, 0.0244), vec3(0.0520, 0.0545, 0.0570), tone);
  vec3 grit = mix(vec3(0.0300, 0.0315, 0.0325), vec3(0.0600, 0.0595, 0.0570), smoothstep(0.24, 0.70, tone));
  vec3 mineral = mix(vec3(0.0860, 0.0905, 0.0915), vec3(0.1380, 0.1405, 0.1390), tone);
  vec3 ground = mix(mix(stone, grit, sand), mineral, clamp(pale * (0.72 + 0.45 * rim * salt), 0.0, 1.0));
  ground = mix(ground, vec3(0.0085, 0.0115, 0.0165) * (0.85 + 0.30 * tone), 0.92 * calm);
  // The shoal, the rift and the chasm are cold slate. Each sheet has its own tone, and thin silver lies along the broken edges.
  float layer = clamp(0.42 + 0.36 * slab.w + 0.17 * score + 0.16 * stray.y + 0.14 * thick * wall + 0.08 * thin * wall + 0.55 * weather.r + 0.25 * coarse.g, 0.0, 1.0);
  vec3 cliff = mix(SLATE_DARK, SLATE_PALE, layer);
  float brink = normalize(vNormal).y, ragged = smoothstep(-0.10, 0.28, weather.g + 0.7 * coarse.r + 0.4 * slab.w);
  float lip = smoothstep(0.66, 0.80, brink) * (1.0 - smoothstep(0.86, 0.96, brink)) * smoothstep(0.62, 0.92, ao) * smoothstep(0.24, 0.34, depth);
  cliff = mix(cliff, SILVER, max(0.75 * lip * ragged, 0.30 * salt * slate * ragged * (1.0 - deep)));
  // A riser is a fresh wet break, darker than the ledge above it and the one below. So each step reads from the shoal as a hard edge.
  cliff *= 1.0 - 0.30 * smoothstep(0.35, 0.75, wall) * smoothstep(0.10, 0.30, depth) * (1.0 - smoothstep(3.0, 6.0, depth));
  // The great steps beside and beyond the overlook. Pale sand came to rest on the treads, the sea swept each brow bare, and silver mineral grew on it.
  float flight = (1.0 - smoothstep(-42.0, -39.5, P.z)) * smoothstep(-1.5, 1.0, P.x) * smoothstep(0.36, 0.56, depth) * (1.0 - smoothstep(4.0, 6.5, depth));
  // Only someone near the brink sees into them. From afar they would lie under the horizon as a pale patch.
  flight *= (1.0 - smoothstep(10.0, 14.0, P.x)) * (1.0 - smoothstep(17.0, 25.0, length(cameraPosition - P)));
  float brow = smoothstep(0.30, 0.95, vBrow) * flight, tread = smoothstep(0.80, 0.94, N0.y) * flight;
  cliff = mix(cliff, vec3(0.0560, 0.0660, 0.0740) * (0.55 + 0.90 * tone), 0.80 * tread * (1.0 - 0.6 * brow) * smoothstep(-0.75, 0.45, stray.x + 0.8 * weather.r));
  cliff = mix(cliff, 1.10 * SILVER, 0.85 * brow * smoothstep(-0.50, 0.55, weather.g + 0.9 * coarse.r + 0.5 * tight.r));
  ao *= 1.0 - 0.50 * smoothstep(0.20, 0.80, -vBrow) * flight;
  vec3 albedo = mix(ground, cliff, max(basalt, slate)) * max(1.0 + mix(0.55, 0.34, steep) * grain, 0.45) * (1.0 - 0.40 * pit) * (1.0 - 0.80 * crevice);

  // Wet basalt, its sand and its stones. Salt crystals line the open joints of the crust in broken lengths.
  if (flat_ > 0.0) {
    float bare = (1.0 - pale) * (1.0 - 0.6 * sand);
    vec3 dune = mix(vec3(0.0470, 0.0515, 0.0555), vec3(0.0980, 0.1030, 0.1045), clamp(tone + 0.20 * ripple, 0.0, 1.0)) * (1.0 + 0.45 * grain);
    albedo = mix(albedo, dune, drift * bare * mix(0.22, 1.0, near) * (1.0 - 0.8 * crevice));
    float line = smoothstep(channel, channel + 0.012, plate) * (1.0 - smoothstep(channel + 0.012, channel + 0.040 + 0.4 * footprint, plate));
    float crystal = line * shelf * near * smoothstep(0.10, 0.42, 0.55 * deepCloud(P.xz * 2.7 + 7.0) + 0.9 * coarse.r + 0.8 * tight.g);
    albedo = mix(albedo, vec3(0.1750, 0.1840, 0.1880) * (0.75 + 0.5 * tone), 0.46 * crystal);
    albedo *= 1.0 - 0.60 * shade;
    float own = stoneTop.w / max(stoneTop.z, 1e-3);
    vec3 rolled = mix(vec3(0.0285, 0.0325, 0.0380), vec3(0.1020, 0.1080, 0.1120), own * sqrt(own)) * max(1.0 + 0.85 * grain, 0.45);
    albedo = mix(albedo, rolled, stoneTop.z);
  }

  // The key light bends at the surface, and the waves over the rock gather it.
  float upper = min(depth, 0.35), lower = max(depth - 0.35, 0.0);
  float caustic = waveCaustic(P.xz, depth, toKey, Px.xz, Py.xz);
  // The slow light of the open water on the ledges. None before 16 m of walk, and none in the ankle-deep water: there still water stays still.
  float shimmer = smoothstep(16.0, 21.0, -P.z) * smoothstep(0.28, 0.70, depth) * (1.0 - smoothstep(4.0, 6.0, depth)) * smoothstep(0.35, 0.80, N0.y);
  if (shimmer > 0.0) {
    vec2 drift = P.xz + toKey * depth;
    float weave = deepCloud(drift * 1.25 + vec2(0.055, 0.031) * uDeepTime) + 0.8 * deepCloud(drift.yx * 1.9 + vec2(-0.043, 0.049) * uDeepTime + 31.0);
    shimmer *= exp(-4.5 * weave * weave) - 0.38;
  }
  vec3 fall = exp(-DEEP_LOSS * lower);
  vec3 key = uKeyLight * (max(dot(N, L), 0.0) * caustic * smoothstep(0.20, 0.75, ao)) * exp(-SHALLOW_LOSS * upper / rise) * fall;
  vec3 sky = uSkyLight * ((0.62 + 0.38 * N.y) * mix(1.0, caustic, 0.35) * ao) * exp(-1.25 * SHALLOW_LOSS * upper) * fall;
  // The open water glows from every side. A riser that turns its back on the galaxy lives on that glow alone, so round the benches it gets
  // more of it than the level rock, and no face there falls to black.
  float shallows = 1.0 - smoothstep(3.0, 5.5, depth), around = mix(0.40 + 0.34 * N.y, (1.14 - 0.58 * N.y) * mix(0.92, 1.32, smoothstep(0.7, 1.3, depth)), shallows);
  vec3 water = PELAGIC * (mix(deep, smoothstep(0.08, 0.40, depth), wall) * mix(0.30 + 0.25 * shallows, 1.0, ao) * around * (1.0 + 0.45 * shimmer) * (1.0 + flight * (0.34 + 0.95 * brow))) * fall;

  // The awake crystals of the rift wash its walls with the colour of a glacier. A sleeping crystal gives nothing.
  vec3 bounce = vec3(0.0);
  if (P.z < -21.0 && P.z > -43.0 && P.x < 1.5 && P.x > -13.0) {
    for (int i = 0; i < ${CLEFT_SPIRES.length}; i++) {
      vec4 spire = SPIRE_LIGHTS[i];
      // The whole crystal shines, so each place takes its light from the nearest part.
      vec3 to = vec3(spire.x, clamp(P.y + 0.15, -2.6, spire.y), spire.z) - P;
      float l2 = dot(to, to), facing = 0.25 + 0.75 * max(dot(N, to) * inversesqrt(max(l2, 1e-4)), 0.0);
      bounce += mix(vec3(0.16, 1.05, 1.35), vec3(0.55, 1.15, 1.25), spire.w)
        * (3.0 * max(uSpireGlow[i] - 0.03, 0.0) * facing * (1.0 - smoothstep(2.0, 12.0, l2)) / (0.30 + l2));
    }
    // The same gate as in CrystalSpires: before the crystals show, their light does not either.
    bounce *= smoothstep(0.12, 0.35, depth) * smoothstep(33.5, 36.5, uFlankReach) * smoothstep(21.0, 23.6, -cameraPosition.z);
  }
  vec3 light = albedo * (0.318310 * 0.5627) * (key + sky + water + bounce);

  // Wet slate catches the galaxy on its facets, in the cold silver of its mineral. Past a few metres a pixel holds too many facets for a glint.
  // A loose stone keeps a faint, broken one: a full highlight in its middle makes it look like a drop of water with a dark rim.
  vec3 V = normalize(cameraPosition - P);
  float glint = max(dot(N, normalize(L + V)), 0.0);
  glint *= glint; glint *= glint; glint *= glint; glint *= glint; glint *= glint; glint *= glint;   // to the power 64
  light += vec3(0.020, 0.025, 0.031) * (max(slate * (1.0 - stoneTop.z), 0.35 * stoneTop.z * smoothstep(-0.1, 0.5, grain)) * (1.0 - deep) * glint * (0.35 + 0.65 * tone) * (1.0 - smoothstep(0.02, 0.10, footprint)));

  light += flankPlates(P.xz, footprint, plate) * (1.0 - deep);
  float relief = max(1.0 + 0.9 * grain, 0.2) * (1.0 - 0.8 * crevice);
  light += constellation(P, Px.xz, Py.xz, footprint, relief);
  if (abyss > 0.0 && P.y < -7.5) {
    rent.z = relief;
    vec3 lit = ${vents};
    light += lit * smoothstep(7.5, 8.5, depth);
  }
  outColor = vec4(light, 1.0);
}`;

/** The real rock under the water: the floor of the walk, the terraces of the shoal, the winding rift and the stepped chasm, in one draw call. */
export class ChasmTerrain {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>;

  constructor(shared: SharedUnderwaterUniforms) {
    const { uKeyDirection, uKeyLight, uSkyLight, uWorldCamera, uDeepTime, uSlope, uSlopeOffset, uPulses, uNodeGlow, uSpireGlow, uFlankWake, uFlankReach } = shared;
    this.mesh = new THREE.Mesh(chasmGeometry(), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: fragment(),
      uniforms: {
        ...noiseUniforms, uKeyDirection, uKeyLight, uSkyLight, uWorldCamera, uDeepTime, uSlope, uSlopeOffset, uPulses, uNodeGlow, uSpireGlow, uFlankWake, uFlankReach,
      },
    }));
    this.mesh.frustumCulled = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

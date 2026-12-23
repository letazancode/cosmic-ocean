import * as THREE from 'three';
import { CLEFT_SPIRES } from '../core/cosmicState';
import { NOISE3_GLSL, PRECISION_GLSL } from '../core/noise.glsl';
import { noiseUniforms } from '../core/noiseTexture';
import type { SharedUnderwaterUniforms } from './Leviathan3D';
import { terrainY } from './ChasmTerrain';
import { hash22, mix } from './noise';

/** The great crystal of each site goes down to here (m), into the wall of the cleft. */
const FOOT_Y = -4.5;
/** No point of any crystal comes nearer to the surface than this (m), so mirror and horizon stay whole. */
const SHALLOWEST = 0.28;
/** Shards from this number on are broken rock and not crystal. */
const COLLAR = 40;
/** Width of the worn bevel inside each face (m), and how far it leans out of that face toward its edge. */
const EDGE = 0.009, EDGE_LEAN = 0.42;

/**
 * One cluster. radius: of the great crystal (m). lean: how far it leans, metres in x and z per metre down.
 * splay: its companions, which lean out over open water: the way they lean (degrees, 0 is +x and 90 is +z), how far (degrees), how
 * far their tip stands from the great one (m), how much deeper it lies (m), and their radius (m).
 * wall: the way to the rock (degrees). teeth: how many small broken crystals sit at the root on that side.
 * lead: the first companion leads the cluster, so it stands in rock of its own, and the point of the great crystal lies this much deeper (m).
 */
interface Cluster {
  radius: number; lean: readonly [number, number];
  splay: readonly (readonly [way: number, tilt: number, off: number, deeper: number, radius: number])[];
  wall: number; teeth: number; lead?: number;
}
const CLUSTERS: readonly Cluster[] = [
  { radius: 0.165, lean: [0.07, 0.03], wall: 15, teeth: 4,
    splay: [[170, 19, 0.30, 0.19, 0.082], [235, 31, 0.40, 0.46, 0.060], [100, 13, 0.21, 0.60, 0.052]] },
  { radius: 0.200, lean: [-0.04, 0.08], wall: 35, teeth: 3,
    splay: [[205, 16, 0.31, 0.28, 0.098], [128, 29, 0.38, 0.55, 0.064]] },
  { radius: 0.235, lean: [-0.08, 0.02], wall: 190, teeth: 5,
    splay: [[12, 15, 0.33, 0.17, 0.104], [62, 27, 0.43, 0.44, 0.076], [318, 34, 0.46, 0.70, 0.058], [120, 11, 0.24, 0.88, 0.054]] },
  // The near bank hides much of these two from the walk, so one companion of each leads out to the west. From there only its upper part shows. The
  // other points stay under the bank: a row of small loose tips over the mirrored galaxy would read as floating chips.
  { radius: 0.185, lean: [0.08, -0.02], wall: 5, teeth: 4, lead: 0.24,
    splay: [[178, 17, 0.38, 0.01, 0.136], [212, 31, 0.44, 0.42, 0.076], [140, 25, 0.37, 0.56, 0.060]] },
  { radius: 0.175, lean: [0.06, 0.06], wall: 350, teeth: 4, lead: 0.18,
    splay: [[186, 15, 0.29, -0.07, 0.136], [150, 29, 0.43, 0.40, 0.080], [226, 34, 0.41, 0.76, 0.058]] },
  { radius: 0.210, lean: [-0.07, -0.05], wall: 200, teeth: 3,
    splay: [[25, 15, 0.31, 0.24, 0.094], [335, 28, 0.42, 0.52, 0.066]] },
  { radius: 0.230, lean: [-0.09, 0.03], wall: 215, teeth: 5,
    splay: [[38, 17, 0.33, 0.15, 0.106], [350, 26, 0.43, 0.38, 0.080], [85, 32, 0.41, 0.62, 0.062], [300, 13, 0.26, 0.82, 0.054]] },
];

type Vec3 = [number, number, number];
const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: Vec3, b: Vec3): Vec3 => add(a, b, -1);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const l = Math.sqrt(dot(a, a)); return [a[0] / l, a[1] / l, a[2] / l]; };
const radians = THREE.MathUtils.degToRad;

/** One cut of the stone. Everything with dot(p, n) > d is gone. */
interface Plane { n: Vec3; d: number; bevel: boolean; foot?: boolean }
interface Shard {
  tip: Vec3; axis: Vec3; radius: number;
  /** Height (m) at which the great crystal of the cluster leaves the rock. */
  root: number;
  /** How far down it goes: along its axis (m), and the lowest y. */
  length: number; foot: number;
  /** Growth of the radius per metre down the axis. */
  taper: number;
  /** Distance fallen per metre outward is 1 / slope. Below 1 draws the point out. */
  point: number;
  seed: number; site: number; id: number;
  /** Bevels inside each face. The small teeth have none: they are too small to show them. */
  fine: boolean;
}

/** The part of a convex polygon that a cut leaves. */
function clip(points: Vec3[], { n, d }: Plane): Vec3[] {
  const kept: Vec3[] = [];
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length], da = dot(a, n) - d, db = dot(b, n) - d;
    if (da <= 0) kept.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) kept.push(add(a, sub(b, a), da / (da - db)));
  });
  return kept;
}

/** Without points that lie on top of each other, or on a straight line between their neighbours. */
function tidy(points: Vec3[]): Vec3[] {
  const apart = points.filter((p, i) => {
    const e = sub(p, points[(i + points.length - 1) % points.length]);
    return dot(e, e) > 1e-7;
  });
  return apart.filter((p, i) => {
    const a = unit(sub(p, apart[(i + apart.length - 1) % apart.length])), b = unit(sub(apart[(i + 1) % apart.length], p)), c = cross(a, b);
    return dot(c, c) > 1e-6;
  });
}

/** The polygon moved in by `by` metres on every side, or by a little less where it is too narrow for that. A bevel under 3 mm would only flicker. */
function inset(points: Vec3[], normal: Vec3, by: number): Vec3[] | null {
  const count = points.length;
  const inward = points.map((p, i) => unit(cross(normal, sub(points[(i + 1) % count], p))));
  for (let w = by, tries = 0; tries < 3; w *= 0.55, tries++) {
    const inner = points.map((p, i) => {
      const a = inward[(i + count - 1) % count], b = inward[i], s = w / (1 + dot(a, b));
      return add(add(p, a, s), b, s);
    });
    if (inner.every((p, i) => dot(sub(inner[(i + 1) % count], p), sub(points[(i + 1) % count], points[i])) > 0)) return inner;
  }
  return null;
}

/** How broad a face is (m): twice its area over its rim. */
function spread(face: readonly Vec3[]): number {
  let area: Vec3 = [0, 0, 0], rim = 0;
  face.forEach((p, i) => {
    const q = face[(i + 1) % face.length], e = sub(q, p);
    area = add(area, cross(sub(p, face[0]), sub(q, face[0])));
    rim += Math.sqrt(dot(e, e));
  });
  return Math.sqrt(dot(area, area)) / rim;
}

/** The face that one cut leaves on the stone, between all the others. */
function faceOf(planes: readonly Plane[], plane: Plane, tip: Vec3, wide: number): Vec3[] {
  const { n, d } = plane, s = unit(cross(Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], n)), t = cross(n, s), middle = add(tip, n, d - dot(n, tip));
  let points: Vec3[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => add(add(middle, s, a * wide), t, b * wide));
  for (const other of planes) if (other !== plane) points = clip(points, other);
  return points;
}

/** The ways out from the axis of a crystal, and the turn of its first side face. */
function frame({ axis, seed }: Shard): { radial: (a: number) => Vec3; turn: number } {
  const e1 = unit(cross(Math.abs(axis[0]) > 0.9 ? [0, 0, 1] : [1, 0, 0], axis)), e2 = cross(axis, e1);
  return { radial: (a) => add([e1[0] * Math.cos(a), e1[1] * Math.cos(a), e1[2] * Math.cos(a)], e2, Math.sin(a)), turn: hash22(1, seed)[0] * Math.PI / 3 };
}

/** Where the axis of a great crystal goes into the rock (m). At least 0.3 m of it stands free. */
function rootY(tip: Vec3, axis: Vec3): number {
  for (let l = 0.3; l < 4; l += 0.05) {
    const p = add(tip, axis, -l);
    if (p[1] <= terrainY(p[0], p[2])) return p[1];
  }
  return FOOT_Y;
}

/**
 * The cuts that make one crystal: six uneven side faces, a bevel on each of the six edges between them, six cuts through the tip, the
 * crown and the foot. As on raw quartz, steep broad faces of the point take turns with flat small ones, and no two are equal.
 */
function cuts(shard: Shard): Plane[] {
  const { tip, axis, radius, length, foot, taper, point, seed, fine } = shard, { radial, turn } = frame(shard);
  // Two opposite sides are narrow, so the section is an uneven hexagon.
  const sides = Array.from({ length: 6 }, (_, k) => {
    const [r, s] = hash22(k, seed + 31);
    return { a: turn + k * Math.PI / 3 + 0.16 * (s - 0.5), r: radius * [1, 0.72, 0.86][k % 3] * mix(0.88, 1.08, r) };
  });
  const side = (a: number, r: number, bevel: boolean): Plane => {
    const way = radial(a), n = unit(add(way, axis, taper));
    return { n, d: dot(n, add(tip, way, r)), bevel };
  };
  const list = sides.map(({ a, r }) => side(a, r, false));
  sides.forEach(({ a, r }, k) => {
    // The bevel stands halfway between its two faces and takes off a part of the corner.
    const next = sides[(k + 1) % 6], b = next.a + (k === 5 ? Math.PI * 2 : 0), mid = (a + b) / 2, h = (b - a) / 2;
    const corner = [(r * Math.sin(b) - next.r * Math.sin(a)) / Math.sin(b - a), (next.r * Math.cos(a) - r * Math.cos(b)) / Math.sin(b - a)];
    const reach = corner[0] * Math.cos(mid) + corner[1] * Math.sin(mid);
    list.push(side(mid, reach - radius * mix(0.055, 0.085, hash22(k, seed + 57)[0]) / Math.cos(h), true));
  });
  for (let k = 0; k < 6; k++) {
    const [r, s] = hash22(k, seed + 83), slope = point * (k % 2 ? mix(0.95, 1.35, r) : mix(0.52, 0.78, r));
    const n = unit(add(radial(sides[k].a + 0.22 * (s - 0.5)), axis, slope));
    list.push({ n, d: dot(n, tip), bevel: false });
  }
  const down: Vec3 = [-axis[0], -axis[1], -axis[2]];
  const feet: Plane[] = [
    { n: down, d: dot(down, add(tip, down, length)), bevel: false, foot: true }, { n: [0, -1, 0], d: -foot, bevel: false, foot: true },
  ];
  return fine ? [...crown(shard, [...list, ...feet], sides.map(({ a }) => a)), ...feet] : [...list, ...feet];
}

/**
 * The crown of a grown crystal. Six bare cuts through one point make a tent, and from the walk only two of its faces show. Raw quartz breaks
 * them up: an extra face of its own width on each edge of the point, two or three that lie nearly flush with the broad faces, and small slanted
 * ones on the shoulders. Each cut only takes stone away, so no point rises and no outline grows. Returns the stone without its feet.
 */
function crown(shard: Shard, stone: Plane[], ways: readonly number[]): Plane[] {
  const { tip, axis, radius, length, point, seed } = shard, { radial } = frame(shard), feet = stone.splice(stone.length - 2), wide = 2 * length + 6;
  /** Takes `by` metres off the furthest place of the stone that way. */
  const cut = (way: number, slope: number, by: number): void => {
    const n = unit(add(radial(way), axis, slope)), all = [...stone, ...feet];
    let far = -Infinity;
    for (const plane of all) for (const p of faceOf(all, plane, tip, wide)) far = Math.max(far, dot(p, n));
    const plane = { n, d: far - by, bevel: false }, face = tidy(faceOf([...all, plane], plane, tip, wide));
    // A face narrower than a few pixels would only flicker.
    if (face.length > 2 && spread(face) > 0.011) stone.push(plane);
  };
  for (let k = 0; k < 6; k++) {
    const [r, s] = hash22(k, seed + 97), [t] = hash22(k, seed + 109), next = ways[(k + 1) % 6] + (k === 5 ? Math.PI * 2 : 0);
    cut(mix(ways[k], next, mix(0.30, 0.70, s)), point * mix(0.62, 0.98, t), radius * mix(0.020, 0.115, r * r));
  }
  for (let k = 0; k < 6; k += 2) {
    const [r, s] = hash22(k, seed + 127), [t] = hash22(k, seed + 139);
    cut(ways[k] + mix(0.16, 0.34, r) * (s < 0.5 ? -1 : 1), point * mix(0.40, 0.56, t), radius * mix(0.035, 0.085, s));
  }
  for (let k = 0; k < 6; k++) {
    const [r, s] = hash22(k, seed + 151), next = ways[(k + 1) % 6] + (k === 5 ? Math.PI * 2 : 0);
    if (r > 0.25) cut(mix(ways[k], next, mix(0.36, 0.64, s)), point * mix(0.24, 0.42, r), radius * mix(0.05, 0.15, s));
  }
  return stone;
}

/** Triangles with one normal per face, so light never runs smoothly around an edge. */
class Facets {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly edge: number[] = [];
  readonly meta: number[] = [];
  readonly tip: number[] = [];
  readonly axis: number[] = [];
  readonly side: number[] = [];

  shard(shard: Shard): void {
    const planes = cuts(shard), { tip, axis, radius, root, length, site, id, fine } = shard, { radial, turn } = frame(shard), side = radial(turn);
    planes.forEach((plane, face) => {
      const { n, bevel, foot } = plane, points = tidy(faceOf(planes, plane, tip, 2 * length + 6));
      // The foot of the great crystal goes into the rock, and the foot of a tooth into the great crystal. Only a companion may show its own.
      if (points.length < 3 || (foot && (id === 0 || !fine))) return;

      const triangle = (list: readonly (readonly [Vec3, number])[], facing = n) => {
        const [a, b, c] = list.map(([p]) => p), area = cross(sub(b, a), sub(c, a));
        if (dot(area, area) < 1e-14) return;
        for (const [p, edge] of list) {
          this.position.push(...p);
          this.normal.push(...facing);
          this.edge.push(edge);
          this.meta.push(site, tip[1] - p[1], id, face);
          this.tip.push(...tip);
          this.axis.push(...axis, radius);
          this.side.push(...side, root);
        }
      };
      const fan = (loop: Vec3[], edge: number) => {
        for (let i = 1; i + 1 < loop.length; i++) triangle([[loop[0], edge], [loop[i], edge], [loop[i + 1], edge]]);
      };
      const inner = fine && !bevel && !foot ? inset(points, n, EDGE) : null;
      if (!inner) { fan(points, bevel ? 1 : 0); return; }
      fan(inner, 0);
      points.forEach((p, i) => {
        // Each worn edge is a narrow face of its own. It leans out, so it flashes only where it meets the light.
        const j = (i + 1) % points.length, lean = unit(add(n, unit(cross(sub(points[j], p), n)), EDGE_LEAN));
        triangle([[p, 1], [points[j], 1], [inner[j], 0]], lean);
        triangle([[p, 1], [inner[j], 0], [inner[i], 0]], lean);
      });
    });
  }
}

export function crystalGeometry(): THREE.BufferGeometry {
  // The rock comes first in the mesh, so the clear stone blends over it.
  const rocks = new Facets(), out = new Facets();
  CLEFT_SPIRES.forEach(([x, z, depth], site) => {
    const { radius, lean, splay, wall, teeth, lead } = CLUSTERS[site], seed = 7001 + 131 * site;
    let id = 0;
    const tip: Vec3 = [x, -depth - (lead ?? 0), z], axis = unit([-lean[0], 1, -lean[1]]);
    const main: Omit<Shard, 'seed' | 'id'> = { tip, axis, radius, root: rootY(tip, axis), length: 5, foot: FOOT_Y, taper: 0.026, point: 0.44, site, fine: true };
    out.shard({ ...main, seed, id: id++ });

    // Companions grow out of the great crystal: each one runs back into it on its way down.
    splay.forEach(([way, tilt, off, deeper, r], i) => {
      const a = radians(way), t = radians(tilt), y = -Math.max(depth + deeper, SHALLOWEST + 0.005);
      out.shard({
        ...main, tip: [x + off * Math.cos(a), y, z + off * Math.sin(a)], axis: [Math.sin(t) * Math.cos(a), Math.cos(t), Math.sin(t) * Math.sin(a)],
        radius: r, length: off / Math.sin(t) + 0.5 * radius, taper: 0.036, point: mix(0.38, 0.56, hash22(i, seed + 211)[0]), seed: seed + 17 * (i + 1), id: id++,
      });
    });

    // The leading companion stands in a buttress of the same dark rock, which comes up from the wall and closes round its lower half.
    if (lead) {
      const [way, tilt, off, deeper, r] = splay[0], a = radians(way), t = radians(tilt), top = -depth - deeper;
      for (let i = 0; i < 7; i++) {
        const [r1, r2] = hash22(i, seed + 651), [r3, r4] = hash22(i, seed + 652), b = (i + 0.7 * (r1 - 0.5)) * 2 * Math.PI / 7, fall = mix(0.20, 0.40, r3);
        const px = x + (off - fall * Math.tan(t)) * Math.cos(a) + (r + 0.035) * mix(0.9, 1.2, r4) * Math.cos(b), pz = z + (off - fall * Math.tan(t)) * Math.sin(a) + (r + 0.035) * mix(0.9, 1.2, r4) * Math.sin(b);
        const lean_ = radians(mix(4, 13, r2)), axis_ = unit([-Math.sin(lean_) * Math.cos(b), Math.cos(lean_), -Math.sin(lean_) * Math.sin(b)]);
        rocks.shard({
          ...main, tip: [px, top - fall, pz], axis: axis_, radius: mix(0.060, 0.090, r2), length: Math.max(top - fall - terrainY(px, pz), 0) + 0.45, taper: 0.11, point: 0.80,
          seed: seed + 851 + 17 * i, id: COLLAR + 20 + i, fine: false,
        });
      }
    }

    // Broken teeth at the root. They sit in the side of the great crystal, so none of them can float, whatever the rock does.
    for (let i = 0; i < teeth; i++) {
      const [r1, r2] = hash22(i, seed + 401), [r3, r4] = hash22(i, seed + 402);
      const a = radians(wall + (i - (teeth - 1) / 2) * 62 + 24 * (r1 - 0.5)), t = radians(mix(34, 52, r2)), tall = mix(0.18, 0.45, r3);
      const root = add(tip, axis, -(0.85 + 0.30 * i + 0.22 * r4)), way: Vec3 = [Math.sin(t) * Math.cos(a), Math.cos(t), Math.sin(t) * Math.sin(a)];
      out.shard({
        ...main, tip: add(add(root, [Math.cos(a), 0, Math.sin(a)], 0.32 * radius), way, tall), axis: way, radius: mix(0.055, 0.095, r4),
        length: tall + 0.13, taper: 0.10, point: 0.72, seed: seed + 501 + 17 * i, id: id++, fine: false,
      });
    }

    // A collar of broken dark rock grips the foot of the cluster: blunt splinters lean against it, broad below and narrow above, and climb
    // up to half of the free stone, and less on the two beside the walk. So even from afar the crystal grows out of the canyon and never lies on it as a chip.
    const free = tip[1] - main.root, splinters = 9;
    for (let i = 0; i < splinters; i++) {
      const [r1, r2] = hash22(i, seed + 601), [r3, r4] = hash22(i, seed + 602);
      const a = (i + 0.6 * (r1 - 0.5)) * 2 * Math.PI / splinters, t = radians(mix(5, 17, r2)), climb = mix(0.16, 0.50, i % 3 ? 0.6 * r3 : 0.55 + 0.45 * r3) * Math.min(free, 1.9) * (site < 2 ? 0.55 : 1);
      // The splinters lean in to the crystal at the top.
      const way: Vec3 = unit([axis[0] - Math.sin(t) * Math.cos(a), Math.cos(t), axis[2] - Math.sin(t) * Math.sin(a)]);
      const foot = add(tip, axis, (main.root - tip[1]) / axis[1]), out_ = radius * mix(0.95, 1.25, r4) + 0.03;
      const point: Vec3 = [foot[0] + out_ * Math.cos(a), Math.min(main.root + climb, -SHALLOWEST - 0.03), foot[2] + out_ * Math.sin(a)];
      rocks.shard({
        ...main, tip: point, axis: way, radius: mix(0.050, 0.080, r2), length: point[1] - main.root + 0.55, taper: 0.13, point: 0.85,
        seed: seed + 701 + 17 * i, id: COLLAR + i, fine: false,
      });
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...rocks.position, ...out.position], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([...rocks.normal, ...out.normal], 3));
  geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute([...rocks.edge, ...out.edge], 1));
  geometry.setAttribute('aMeta', new THREE.Float32BufferAttribute([...rocks.meta, ...out.meta], 4));
  // The body of the crystal that a face belongs to, so the shader can look inside it: tip, axis and radius, first side and root.
  geometry.setAttribute('aTip', new THREE.Float32BufferAttribute([...rocks.tip, ...out.tip], 3));
  geometry.setAttribute('aAxis', new THREE.Float32BufferAttribute([...rocks.axis, ...out.axis], 4));
  geometry.setAttribute('aSide', new THREE.Float32BufferAttribute([...rocks.side, ...out.side], 4));
  geometry.computeBoundingSphere();
  return geometry;
}

const VERTEX = /* glsl */ `${PRECISION_GLSL}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
uniform float uSpireGlow[${CLEFT_SPIRES.length}];
in vec3 position;
in vec3 normal;
in float aEdge;
in vec4 aMeta;
in vec3 aTip;
in vec4 aAxis;
in vec4 aSide;
out vec3 vWorldPos;
out float vEdge;
out float vBelow;
flat out vec3 vFacet;
flat out vec4 vMark;    // glow of the site, shard, face, 1 for rock
flat out vec3 vTip;
flat out vec4 vAxis;    // way of the axis, radius
flat out vec4 vSide;    // way out through the first side face, height of the rock
/** Only constant indices, so the D3D compiler has nothing to unroll. */
float spireGlowAt(int i) {
${CLEFT_SPIRES.map((_, i) => `  if (i == ${i}) return uSpireGlow[${i}];`).join('\n')}
  return 0.0;
}
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vEdge = aEdge;
  vBelow = aMeta.y;
  vFacet = normalize(mat3(modelMatrix) * normal);
  vMark = vec4(spireGlowAt(int(aMeta.x + 0.5)), aMeta.x * 9.0 + aMeta.z, aMeta.w, step(${COLLAR.toFixed(1)} - 0.5, aMeta.z));
  vTip = aTip;
  vAxis = aAxis;
  vSide = aSide;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `${PRECISION_GLSL}
out vec4 outColor;              // light toward the eye, and how much of the rock behind it hides
in vec3 vWorldPos;
in float vEdge;
in float vBelow;
flat in vec3 vFacet;
flat in vec4 vMark;
flat in vec3 vTip;
flat in vec4 vAxis;
flat in vec4 vSide;
uniform vec3 cameraPosition;
uniform vec3 uKeyDirection;   // toward the great galaxy
uniform vec3 uKeyLight;
uniform vec3 uSkyLight;
uniform float uFlankWake;     // exactly 0 until the walk begins
uniform float uFlankReach;    // the light of the walk, and 12.5 m ahead of it
${NOISE3_GLSL}

const vec3 GLASS = vec3(0.0042, 0.0125, 0.0270), INDIGO = vec3(0.0040, 0.0062, 0.0190);   // the clear stone, and its smoky root
const vec3 SAPPHIRE = vec3(0.040, 0.240, 0.600), TURQUOISE = vec3(0.075, 0.50, 0.56), ICE = vec3(0.52, 0.86, 1.0), IVORY = vec3(1.0, 0.95, 0.84);
const vec3 BASALT = vec3(0.0250, 0.0340, 0.0390);
const vec3 FALLOFF = vec3(0.32, 0.11, 0.055);   // light lost per metre of water, as in water/deep.glsl.ts
const vec3 SMOKE = vec3(4.6, 1.7, 1.25);        // light lost per metre of glass
const float ROUGH = 0.05, F0 = 0.08, PEAK = 1.55, EDGE = ${EDGE.toFixed(4)}, TAU = 6.2831853;

/** GGX lobe of a polished face. */
float polish(float nh, float a2) { float d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (3.14159265 * d * d); }

/** The water around the stone as a face mirrors it: the galaxy and the sky through the round window overhead, and dark teal under it. */
vec3 around(vec3 d, vec3 L) {
  float k = max(dot(d, L), 0.0), k4 = k * k * k * k, window = smoothstep(0.50, 0.76, d.y);
  return mix(vec3(0.002, 0.009, 0.014), vec3(0.008, 0.040, 0.056), smoothstep(-0.5, 0.6, d.y)) + uSkyLight * (0.16 * window)
    + uKeyLight * (0.06 * k4 + 1.3 * k4 * k4 * k4 * k4);
}
/** Way to the far side (m) between one pair of side faces. 'o' starts inside, so the way is never negative. */
float across(float o, float d, float r) { return max((r - o * sign(d)) / max(abs(d), 1e-3), 0.0); }

void main() {
  if (vWorldPos.y > 0.005) discard;
  // The cleft keeps its secret until the walk comes to it. The stones rise out of the dark between 21 and 24 m of walk, and only for someone
  // who stands that far out, so from the outcrop no pale shape hangs in the water. ChasmTerrain has the same gate for their light on the rock.
  float shown = smoothstep(33.5, 36.5, uFlankReach) * smoothstep(21.0, 23.6, -cameraPosition.z);
  if (shown <= 0.0) discard;
  vec3 V = normalize(cameraPosition - vWorldPos), N = normalize(vFacet), axis = vAxis.xyz;
  float footprint = max(length(dFdx(vWorldPos)), length(dFdy(vWorldPos)));
  // Growth lines run around the side faces, straight across the axis: broad steps and a fine score between them, each only over a part of the
  // face. The faces of the point grew in low waves instead. A pixel that is too wide for them sees a plain face.
  float side = 1.0 - step(11.5, vMark.z), up = dot(vWorldPos - vTip, axis);
  float drift = gn3(vec3(up * 5.0, vMark.y * 2.7, vMark.z * 1.9)), rung = up * 31.0 + 1.3 * drift;
  float score = 0.17 * sin(TAU * rung) * (1.0 - smoothstep(0.006, 0.016, footprint)) + 0.12 * sin(TAU * (rung * 2.63 + 0.8 * drift)) * (1.0 - smoothstep(0.002, 0.006, footprint));
  score *= side * smoothstep(-0.55, 0.35, gn3(vWorldPos * vec3(5.0, 3.0, 5.0) + vMark.y * 1.3)) * (1.0 - vEdge);
  vec3 swellAt = vWorldPos * 8.5 + vMark.z * 3.1;
  vec3 hills = vec3(gn3(swellAt), 0.0, gn3(swellAt + 37.0)) * (0.055 * (1.0 - side) * (1.0 - smoothstep(0.012, 0.045, footprint)));
  N = normalize(N + (axis * score + hills) * (1.0 - vMark.w));
  float nv = clamp(dot(N, V), 0.02, 1.0);
  vec3 L = -refract(-normalize(uKeyDirection), vec3(0.0, 1.0, 0.0), 0.7502);
  float nl = max(dot(N, L), 0.0), depth = max(-vWorldPos.y, 0.0);
  vec3 through = exp(-FALLOFF * depth);

  // The stone answers only to someone who walks beside the cleft. From the outcrop, from the overlook and from afar it rests as dark glass.
  float along = -cameraPosition.z, afar = length(cameraPosition.xz - vTip.xz);
  float beside = smoothstep(18.0, 23.0, along) * (1.0 - smoothstep(38.0, 42.0, along)) * (1.0 - 0.85 * smoothstep(9.0, 16.0, afar));
  float awake = uFlankWake * beside * smoothstep(0.03, 0.23, vMark.x), wave = uFlankWake * beside * max(vMark.x - 0.23, 0.0);
  // The dark root climbs higher on a far cluster, so there the light sits in the upper stone.
  float remote = smoothstep(4.0, 9.0, afar), rocky = vMark.w;
  // From about 8 m on only the upper stone shows over the near bank. There the light sits in the point and dies out below it, so no crystal ends
  // in a bright cut edge, and the thin companions sink back into the dark.
  float beyond = smoothstep(6.8, 9.0, afar), slight = beyond * (1.0 - smoothstep(0.085, 0.115, vAxis.w));
  float free_ = 0.0;   // 0 at the rock, 1 on the clean stone
  if (rocky < 0.5) {
    float dark = vSide.w + 0.04 + 0.10 * remote;
    free_ = smoothstep(dark, max(mix(vSide.w, vTip.y, 0.46 + 0.22 * remote) + 0.06, dark + 0.04), vWorldPos.y);
    free_ *= 1.0 - beyond * smoothstep(0.14, 0.46, vBelow);
  }

  // The look goes on inside the stone, straight to the far side of its six-sided body.
  vec3 T = refract(-V, N, 0.65), o = vWorldPos - vTip;
  o -= axis * dot(o, axis);
  vec3 t = T - axis * dot(T, axis);
  float body = vAxis.w * min(0.22 + 1.7 * vBelow, 1.0) + 0.03 * vBelow;
  vec3 a1 = vSide.xyz, b1 = cross(axis, a1), a2 = 0.5 * a1 + 0.8660254 * b1, a3 = 0.8660254 * b1 - 0.5 * a1;
  vec3 ways = vec3(across(dot(o, a1), dot(t, a1), body), across(dot(o, a2), dot(t, a2), body), across(dot(o, a3), dot(t, a3), body));
  float way = min(ways.x, min(ways.y, ways.z)), next = max(min(ways.x, ways.y), min(max(ways.x, ways.y), ways.z));
  vec3 first = step(ways, vec3(way + 1e-6));
  vec3 back = normalize(first.x * sign(dot(t, a1)) * a1 + first.y * sign(dot(t, a2)) * a2 + first.z * sign(dot(t, a3)) * a3);
  way = min(way, 1.2);
  vec3 clear = exp(-SMOKE * way);
  // The far faces that look at the galaxy let its light in, and their edges shine as thin lines through the near face. The stone bends blue
  // more than red, so beside each ice-cyan line runs a sapphire one, and the two part with the way through the glass.
  float window = max(dot(back, L), 0.0), lines = 0.014 + 0.8 * footprint;
  float parted = next - way, blue = parted - 0.10 * min(way, 0.4);
  vec3 ridge = (ICE * exp(-parted * parted / (lines * lines)) + 1.0 * SAPPHIRE * exp(-blue * blue / (2.5 * lines * lines))) * (0.014 / lines);

  // The nearest that the look comes to the axis: there hangs the bright heart. It slides behind the faces as one walks.
  float s = clamp(-dot(o, t) / max(dot(t, t), 1e-4), 0.0, way);
  vec3 q = o + t * s, p1 = vWorldPos + T * s, p2 = vWorldPos + T * min(0.35 * way + 0.02, way);
  float off = dot(q, q) / max(body * body, 1e-5), heart = exp(-15.0 * off);
  float fine = 1.0 - smoothstep(0.010, 0.050, footprint);
  float veil = gn3(p1 * vec3(9.0, 2.6, 9.0) + vMark.y * 3.7), mist = gn3(p1 * vec3(3.4, 1.5, 3.4) + 19.0);
  // Caustics: the far faces gather the light into thin bright folds, ice-cyan with a sapphire hem.
  float hem = veil - 0.085;
  vec3 vein = (ICE * exp(-veil * veil / 0.0045) + 0.9 * SAPPHIRE * exp(-hem * hem / 0.007)) * (fine * smoothstep(-0.35, 0.30, mist));
  float cloud = smoothstep(-0.30, 0.70, 0.6 * mist + 0.4 * veil);
  // Healed breaks: flat oblique sheets through the stone, each only a piece of a plane. They flash at one angle and vanish at the next.
  vec3 cleft_ = normalize(a1 * 0.70 + axis * 0.62 + b1 * 0.35);
  float sheet = dot(p2 - vTip, cleft_) * 5.5 + 0.10 * gn3(p2 * 6.0 + 5.0) + vMark.y * 0.37, gap = abs(fract(sheet) - 0.5);
  float broken = exp(-gap * gap / 0.0016) * smoothstep(0.05, 0.45, gn3(p2 * vec3(4.0, 3.0, 4.0) + 41.0)) * fine;

  // Dark smoky glass, obsidian and indigo toward the root. No two planes are equally dark, so an edge always parts one tone from another.
  float cleave = fract(vMark.y * 0.618 + vMark.z * 0.382), tone = mix(0.30, 1.15, cleave * cleave * (3.0 - 2.0 * cleave));
  float smoke = 1.0 - exp(-2.6 * vBelow), high = exp(-1.9 * vBelow) * free_, pulse = awake * 0.62 + 1.10 * wave;
  // Far off only the upper stone shows, a few pixels wide. There one calm glow stands for all that happens inside.
  float whole = mix(1.0, 3.0, beyond);
  vec3 light = mix(GLASS, INDIGO, smoke) * tone * mix(0.50, 1.0, nv);
  light += clear * mix(SAPPHIRE, TURQUOISE, 0.35 + 0.60 * cloud) * (window * window * (0.024 + 0.034 * awake) * free_ * mix(0.15, 1.35, cleave) * mix(1.0, 0.30, smoke));
  light += clear * ridge * ((0.014 + 0.13 * awake + 0.13 * wave) * (0.30 + 0.70 * window) * free_);

  // The heart: a narrow flame of turquoise in the axis, and ivory where it is densest. A footstep sends a wave of it along the cleft.
  float kindle = mix(0.80, 1.90, smoothstep(0.18, 0.60, vBelow)), core = kindle * heart * (0.12 + 0.88 * cloud * cloud) * mix(0.35, 1.0, cleave);
  light += mix(mix(SAPPHIRE, TURQUOISE, cloud), IVORY, clamp(0.60 * heart * cloud, 0.0, 0.55)) * clear * (core * high * (0.008 + 0.30 * whole * pulse));
  light += clear * vein * (exp(-1.6 * off) * high * (0.010 + 0.34 * pulse) * (0.35 + 0.65 * window));
  light += mix(ICE, IVORY, 0.4) * clear * (broken * high * (0.012 + 0.30 * pulse) * (0.4 + 0.6 * window));

  // Each growth step bends the light inside a little, so the score shows as fine level bars across the side faces.
  light *= max(1.0 + 2.6 * score, 0.45);

  // The polished skin mirrors the water. Faces that look at the galaxy catch it cold and bright, but only in streaks, never as a wash.
  float graze = 1.0 - nv, fresnel = F0 + (1.0 - F0) * graze * graze * graze * graze * graze;
  vec3 skin = around(reflect(-V, N), L) * fresnel;
  float facing = smoothstep(0.30, 0.95, nl);
  skin += mix(ICE, uKeyLight, 0.15) * (facing * facing * (0.003 + 0.024 * cloud * cloud * cleave + 0.12 * graze * graze * graze) * whole);
  vec3 H = normalize(L + V);
  float nh = max(dot(N, H), 0.0), rough = ROUGH * ROUGH + 0.35 * footprint, glint = polish(nh, rough * rough) * nl * (F0 + (1.0 - F0) * pow(1.0 - max(dot(V, H), 0.0), 5.0));
  skin += uKeyLight * (glint / (1.0 + 0.6 * glint));
  // A worn edge thinner than a pixel is not a mirror of its own.
  float rise = length(vec2(dFdx(vEdge), dFdy(vEdge))), share = smoothstep(0.8, 2.4, min(EDGE / max(footprint, 1e-5), 1.0 / max(rise, 1e-4)));
  skin *= mix(1.0, 0.25 + 0.75 * share, step(0.001, vEdge));
  // Far off, a white skin turns a whole crystal into a pale chip. There the deep teal of the glass leads.
  light += skin * through * mix(0.22, 1.0, awake) * mix(0.15, 1.0, free_) * mix(vec3(1.0), vec3(0.26, 0.44, 0.48), remote);

  // Edges of polished glass, never drawn lines. An edge shines only where it meets a real light: the galaxy, where the edge faces it and throws it
  // to the eye, or the turquoise heart, where that lies right behind the edge. An edge on the far or the dark side keeps a trace of its glass.
  // A pixel wider than the bevel shows only its share of it, and a face seen edge on has none, so no edge breaks into dots.
  float edge = smoothstep(0.20, 1.00, vEdge) * mix(0.05, 1.0, share) * smoothstep(0.05, 0.40, nv);
  float spark = 0.25 + 0.75 * smoothstep(-0.20, 0.50, gn3(vWorldPos * vec3(7.0, 4.0, 7.0) + vMark.z * 2.3));
  float meets = smoothstep(0.35, 0.90, nl), flash = smoothstep(0.70, 0.99, nh);
  float burn = meets * (0.12 * meets + mix(1.15, 2.6, remote) * flash * flash * flash);
  float seep = max(dot(normalize(o + axis * 1e-4), V), 0.0) * nv;
  vec3 gleam = mix(ICE, IVORY, 0.25 + 0.55 * cleave) * burn + mix(SAPPHIRE, TURQUOISE, 0.6) * (0.032 + 0.19 * seep * seep);
  light += gleam * through
    * (edge * spark * free_ * exp(-0.9 * vBelow) * ((0.007 + awake * 1.70 + 1.10 * wave) * mix(1.0, 0.60, remote) * whole));

  // The root: dark wet mineral crust that grows out of the wall of the cleft, so no crystal ends in open water.
  float rough_ = gn3(vWorldPos * vec3(13.0, 8.0, 13.0) + 3.0), crust = mix(0.42 + 0.34 * rough_ + 0.30 * gn3(vWorldPos * vec3(41.0, 23.0, 41.0) + 7.0) * fine, 0.70 + 0.40 * rough_ * fine, rocky);
  light = mix(BASALT * crust * (0.65 + 0.20 * N.y + mix(0.30, 0.60, rocky) * nl) * mix(1.0, 0.62, rocky), light, (0.04 + 0.96 * free_) * (1.0 - rocky));
  // Each metre of water takes a little of the light, so the clusters sink back one behind the other.
  light *= exp(-0.04 * max(afar - 2.5, 0.0));
  light *= mix(vec3(1.0), vec3(0.84, 1.52, 1.58), beyond) * (1.0 - 0.75 * slight);

  // Bright, never burning: the strongest channel leans against its limit and the hue stays.
  float top = max(max(light.r, light.g), max(light.b, 1e-4));
  light *= PEAK * (1.0 - exp(-top / PEAK)) / top;
  // Clear stone lets the rock behind it through. The crust and every bright place hide it.
  float solid = mix(1.0, mix(0.70, 0.88, awake), free_);
  outColor = vec4(light, clamp(solid + 1.5 * top, 0.0, 1.0)) * shown;
}`;

/** The seven crystal clusters of the side cleft, all in one mesh. */
export class CrystalSpires {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>;

  constructor(shared: SharedUnderwaterUniforms) {
    const { uKeyDirection, uKeyLight, uSkyLight, uSpireGlow, uFlankWake, uFlankReach } = shared;
    this.mesh = new THREE.Mesh(crystalGeometry(), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...noiseUniforms, uKeyDirection, uKeyLight, uSkyLight, uSpireGlow, uFlankWake, uFlankReach },
      // Light adds up, and the alpha hides what lies behind: that is a premultiplied picture. The water still reads the depth of the stone.
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: true,
      depthTest: true,
    }));
    this.mesh.frustumCulled = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

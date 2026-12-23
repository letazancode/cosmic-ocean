import * as THREE from 'three';
import { type CosmicWaterState, leviathanPose } from '../core/cosmicState';
import { NOISE3_GLSL, PRECISION_GLSL } from '../core/noise.glsl';
import { noiseUniforms } from '../core/noiseTexture';

/** What the underwater pass shares by reference, so creature, crystal, rock and water always agree. */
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

/** The creature swims this deep (m). */
export const SWIM_Y = -5.0;
/** Half of the wingspan (m). */
const SPAN = 7.0;
/** The tail starts to bend at `from` and ends `length` metres behind it. */
const TAIL = { from: -3.3, length: 9.8 } as const;
/** Five gill grooves under the head: their places along the chord (0 nose, 1 trailing edge), their half-width there, and their depth (m). */
const GILLS = { first: 0.29, step: 0.045, sigma: 0.0095, depth: 0.09 } as const;
/** The keel along the back, and the ridge on each side of it: height, half-width and distance from the middle (m). */
const KEEL = { height: 0.12, sigma: 0.085 } as const, FLANK = { height: 0.08, sigma: 0.10, off: 0.62 } as const;

type Vec3 = [number, number, number];
/** spanU, chordV, tailK, sideSign, and then dorsal ridge, gill groove, living light, open to the light. */
type Skin = readonly [rig: readonly [number, number, number, number], anatomy: readonly [number, number, number, number]];

const { lerp, smoothstep } = THREE.MathUtils;
const bell = (x: number, sigma: number) => Math.exp(-0.5 * (x / sigma) ** 2);
/** Smooth minimum and maximum: two outlines meet in a round corner about k wide. */
const softMin = (a: number, b: number, k: number) => Math.min(a, b) - 0.25 * k * (Math.max(k - Math.abs(a - b), 0) / k) ** 2;
const softMax = (a: number, b: number, k: number) => -softMin(-a, -b, k);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const size = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const steps = (n: number, ease = (t: number) => t) => Array.from({ length: n + 1 }, (_, i) => ease(i / n));

/** Half-thickness of a NACA-0014 section at `c` of its chord, as a share of the chord. The trailing edge is closed. */
const naca0014 = (c: number) => 0.7 * (0.2969 * Math.sqrt(c) - 0.1260 * c - 0.3516 * c ** 2 + 0.2843 * c ** 3 - 0.1036 * c ** 4);

/** The share of the span where the two edges of the wing meet, so the tip closes at exactly `SPAN`. */
const TIP = (-3.6 + Math.sqrt(3.6 ** 2 + 4 * 2.3 * 5.8)) / 4.6;

/** Front and rear edge (z) at `ax` metres from the middle: a sickle wing that runs into a broad flat snout. */
function planform(ax: number): [lead: number, trail: number] {
  const u = ax / SPAN * TIP;
  const wing = 2.4 - 0.8 * u - 4.9 * u * u;
  const head = 6.2 - 0.25 * ax * ax - 4.5 * smoothstep(ax, 1.0, 1.95);
  const wave = 0.13 * Math.sin(19 * u) * smoothstep(u, 0.12, 0.35) * (1 - smoothstep(u, 0.45, 1));
  return [softMax(head, wing, 0.9), softMin(-4.8 + 1.6 * ax * ax, -3.4 + 2.8 * u - 2.6 * u * u + wave, 0.6)];
}

const ridgeRun = (c: number) => smoothstep(c, 0.04, 0.14);
const keelAt = (x: number, c: number) => bell(x, KEEL.sigma) * ridgeRun(c) * (1 - smoothstep(c, 0.86, 0.99));
const flankAt = (ax: number, c: number) => bell(ax - FLANK.off + 0.2 * smoothstep(c, 0.5, 0.9), FLANK.sigma)
  * ridgeRun(c) * (1 - smoothstep(c, 0.70, 0.90));
const gillAt = (ax: number, c: number) => {
  let cut = 0;
  for (let i = 0; i < 5; i++) cut += bell(c - GILLS.first - GILLS.step * i, GILLS.sigma);
  return cut * smoothstep(ax, 0.42, 0.60) * (1 - smoothstep(ax, 1.15, 1.40));
};

/**
 * Trunk, head and wings are one closed skin. `q` runs around the section at `x`: -1 is the trailing edge, then along the belly
 * to the nose at 0, and along the back to 1. The chord share is its square, which keeps the blunt nose of the section smooth.
 */
function hull(x: number, q: number): Vec3 {
  const ax = Math.abs(x), c = q * q, [lead, trail] = planform(ax), chord = lead - trail, u = ax / SPAN;
  // The shoulders fall away from the back, so the trunk is an arch and no flat slab.
  const arch = 1 - 0.24 * smoothstep(ax, 0.15, 1.3) * (1 - smoothstep(ax, 1.4, 2.8));
  const camber = 4 * lerp(0.0055, 0.022, smoothstep(ax, 1.0, 2.6)) * chord * c * (1 - c);
  const relief = q > 0 ? KEEL.height * keelAt(x, c) + FLANK.height * flankAt(ax, c) : GILLS.depth * gillAt(ax, c);
  return [x, camber + 1.9 * u * u * (1 - u) + Math.sign(q) * naca0014(c) * chord * arch + relief, lead - c * chord];
}
const tailShare = (z: number) => Math.max((TAIL.from - z) / TAIL.length, 0);

/** Triangles with a normal from the exact slope of the surface, not from its facets. */
class Sculpture {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly rig: number[] = [];
  readonly anatomy: number[] = [];
  readonly index: number[] = [];

  /**
   * Lays a sheet of `at(u, v)` over the two lists. Its outside is cross(d/du, d/dv). `mirror` turns it over to the right side.
   * `place` may shift the rows from one strip to the next. Rows that meet in one point leave no empty triangles behind.
   */
  sheet(
    us: readonly number[], vs: readonly number[], at: (u: number, v: number) => Vec3, skin: (u: number, v: number, p: Vec3) => Skin,
    mirror = false, place: (u: number, row: number) => number = (_, row) => row,
  ): void {
    const first = this.position.length / 3, m = mirror ? -1 : 1, h = 1e-3;
    const u0 = us[0] + 2 * h, u1 = us[us.length - 1] - 2 * h;
    for (const u of us) {
      for (const row of vs) {
        const v = place(u, row), p = at(u, v), s = Math.min(Math.max(u, u0), u1);
        const n = cross(sub(at(s + h, v), at(s - h, v)), sub(at(s, v + h), at(s, v - h))), l = size(n);
        const [rig, anatomy] = skin(u, v, p);
        this.position.push(m * p[0], p[1], p[2]);
        this.normal.push(m * n[0] / l, n[1] / l, n[2] / l);
        this.rig.push(rig[0], rig[1], rig[2], m * rig[3]);
        this.anatomy.push(...anatomy);
      }
    }
    const n = vs.length;
    for (let i = 0; i + 1 < us.length; i++) {
      for (let j = 0; j + 1 < n; j++) {
        const a = first + i * n + j;
        this.face(a, a + n, a + n + 1, mirror);
        this.face(a, a + n + 1, a + 1, mirror);
      }
    }
  }

  private face(a: number, b: number, c: number, turn: boolean): void {
    const p = (i: number): Vec3 => [this.position[3 * i], this.position[3 * i + 1], this.position[3 * i + 2]];
    if (size(cross(sub(p(b), p(a)), sub(p(c), p(a)))) < 1e-7) return;
    if (turn) this.index.push(a, c, b);
    else this.index.push(a, b, c);
  }
}

/** 1 along a tube, and a round end over the first `a` and the last `b` of it. */
const roundEnds = (t: number, a: number, b: number) => Math.sqrt(Math.max(1 - (Math.max(a - t, 0) / a) ** 2, 0))
  * Math.sqrt(Math.max(1 - (Math.max(t - 1 + b, 0) / b) ** 2, 0));
const turnAround = (n: number) => steps(n, (t) => t * Math.PI * 2);

export function leviathanGeometry(): THREE.BufferGeometry {
  const out = new Sculpture();

  // Trunk: 28 strips that crowd at the ridges and the gills. Wings: 25 strips each. Both share every point of their seam.
  const half = [0.07, 0.15, 0.25, 0.38, 0.50, 0.57, 0.64, 0.72, 0.82, 0.98, 1.16, 1.36, 1.60, 1.90];
  for (let i = 1; i <= 25; i++) half.push(i === 25 ? SPAN : 1.9 + (SPAN - 1.9) * (1 - (1 - i / 25) ** 1.25));
  const across = [...half.map((x) => -x).reverse(), 0, ...half];
  const back = steps(23, (t) => (1 - Math.cos(Math.PI * t)) / 2);
  const belly = [0, 0.006, 0.03, 0.08, 0.16, 0.24, 0.2675, 0.29, 0.3125, 0.335, 0.3575, 0.38, 0.4025, 0.425, 0.4475, 0.47, 0.4925,
    0.55, 0.64, 0.74, 0.84, 0.93, 0.98, 1];
  // The rows are numbers, not places: row -7 lies on the first groove at the trunk, and evens out toward the wing.
  const chordOf = (x: number, row: number) => {
    const i = Math.min(Math.floor(Math.abs(row)), 22), t = Math.abs(row) - i;
    const even = lerp(back[i], back[i + 1], t);
    return row >= 0 ? even : lerp(lerp(belly[i], belly[i + 1], t), even, smoothstep(Math.abs(x), 1.36, 2.4));
  };
  out.sheet(across, Array.from({ length: 47 }, (_, i) => i - 23), hull, (x, q, p) => {
    const c = q * q, ax = Math.abs(x), u = ax / SPAN, above = q > 0, gill = above ? 0 : Math.min(gillAt(ax, c), 1);
    const ridge = above ? Math.max(keelAt(x, c), 0.8 * flankAt(ax, c)) : 0;
    // Between the ridges, in the grooves and where the lobes grow, less light gets in.
    const valley = above ? bell(ax - 0.33, 0.11) * ridgeRun(c) * (1 - smoothstep(c, 0.75, 0.95)) : 0;
    const root = bell(ax - 1.15, 0.22) * (1 - smoothstep(c, 0.03, 0.16));
    const flank = above ? bell(ax - 0.95 - 0.12 * Math.sin(9 * c), 0.17) * smoothstep(c, 0.10, 0.25) * (1 - smoothstep(c, 0.72, 0.92)) : 0;
    const pectoral = above ? 0.7 * bell(c - 0.24 - 0.05 * Math.sin(16 * u), 0.05) * smoothstep(u, 0.20, 0.32) * (1 - smoothstep(u, 0.50, 0.74)) : 0;
    return [[u, c, tailShare(p[2]), x < 0 ? -1 : 1],
      [ridge, gill, Math.min(Math.max(flank, pectoral, gill), 1), 1 - 0.55 * gill - 0.22 * valley - 0.30 * root]];
  }, false, (x, row) => Math.sign(row) * Math.sqrt(chordOf(x, row)));

  // Cephalic lobes: flat paddles that bow out beside the snout, curve in again ahead of it, and unroll toward their ends.
  const lobe = (t: number, a: number): Vec3 => {
    const z = 4.35 + 2.75 * t, w = (z / 0.865 - 6.7) / 1.5, r = roundEnds(t, 0.10, 0.38);
    const wide = 0.27 * (1 - 0.35 * t) * r * Math.cos(a), thick = 0.135 * (1 - 0.45 * t) * r * Math.sin(a), roll = 0.15 + 0.85 * t;
    return [1.40 - 0.45 * w * w + wide * Math.cos(roll) - thick * Math.sin(roll), 0.02 - 0.24 * t * t + wide * Math.sin(roll) + thick * Math.cos(roll), z];
  };
  const lobeSkin = (t: number, a: number, p: Vec3): Skin => [[p[0] / SPAN, 0, 0, 1],
    [0, 0, 0.35 * Math.max(Math.sin(a), 0) * smoothstep(t, 0.35, 0.6), 1 - 0.35 * (1 - smoothstep(t, 0.10, 0.45))]];
  // The sheet runs forward here, so its rows run clockwise to keep the outside out.
  for (const mirror of [false, true]) {
    out.sheet(steps(15, (t) => t * (1.25 - 0.25 * t)), turnAround(10), (t, a) => lobe(t, -a), (t, a, p) => lobeSkin(t, -a, p), mirror);
  }

  // Tail: it grows out of the trunk ahead of the trailing edge, keeps the keel for a while, and thins to a whip.
  const tail = (t: number, a: number): Vec3 => {
    const z = -1.6 - 10.7 * t, k = tailShare(z), r = roundEnds(t, 0.03, 0.06);
    const wide = (0.115 + 0.47 * (1 - Math.min(k, 1)) ** 2.2) * lerp(0.72, 1, smoothstep(-z, 1.6, 3.4));
    const y = Math.sin(a), ridge = y > 0 ? 0.24 * bell(Math.cos(a), 0.30) * (1 - smoothstep(k, 0.35, 0.75)) : 0;
    return [r * wide * Math.cos(a), r * wide * (0.72 + ridge + 0.20 * smoothstep(k, 0.3, 0.8)) * y, z];
  };
  out.sheet(steps(26), turnAround(12), tail, (_, a, p) => {
    const k = tailShare(p[2]), side = bell(Math.sin(a) - 0.35, 0.22);
    return [[Math.abs(p[0]) / SPAN, 1, k, p[0] < 0 ? -1 : 1],
      [Math.sin(a) > 0 ? bell(Math.cos(a), 0.30) * (1 - smoothstep(k, 0.35, 0.75)) : 0, 0, 0.55 * side * (1 - smoothstep(k, 0.45, 0.85)), 0.92]];
  });

  // Fluke: a thin crescent wing, level like the fluke of a whale, with a notch behind.
  const fluke = (x: number, q: number): Vec3 => {
    const v = (Math.hypot(x / 1.02, 0.12) - 0.12) / (Math.hypot(1, 0.12) - 0.12), c = q * q;
    const lead = -11.55 - 0.5 * v - 1.05 * v * v, chord = 0.75 + 0.30 * v - 1.05 * v * v;
    return [x, -0.06 * v * v + Math.sign(q) * naca0014(c) * chord * 1.15, lead - c * chord];
  };
  const around = steps(12, (t) => Math.sign(t - 0.5) * Math.abs(2 * t - 1) ** 0.8);
  out.sheet(steps(16, (t) => 1.02 * Math.sin((t - 0.5) * Math.PI)), around, fluke,
    (_x, _q, p) => [[Math.abs(p[0]) / SPAN, 1, tailShare(p[2]), p[0] < 0 ? -1 : 1], [0, 0, 0, 1]]);

  // Dorsal fin: low and swept back. Its foot follows the back, a little under the skin.
  const fin = (s: number, q: number): Vec3 => {
    const c = q * q, chord = 1.45 * (1 - s) * (1 + 0.35 * s), z = -1.25 - 1.30 * s - 0.35 * s * s - c * chord;
    const [lead, trail] = planform(0), foot = hull(0, Math.sqrt((lead + 1.25 + 1.45 * c) / (lead - trail)))[1] - 0.12;
    return [Math.sign(q) * naca0014(c) * chord * 0.85, foot + 0.72 * s, z];
  };
  out.sheet(steps(6), steps(10, (t) => Math.sign(t - 0.5) * Math.abs(2 * t - 1) ** 0.8), fin,
    (s, _q, p) => [[Math.abs(p[0]) / SPAN, 0.8, tailShare(p[2]), p[0] < 0 ? -1 : 1], [0.6 * s, 0, 0, 0.75 + 0.25 * s]]);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(out.position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(out.normal, 3));
  geometry.setAttribute('aRig', new THREE.Float32BufferAttribute(out.rig, 4));
  geometry.setAttribute('aAnatomy', new THREE.Float32BufferAttribute(out.anatomy, 4));
  geometry.setIndex(out.index);
  geometry.computeBoundingSphere();
  return geometry;
}

const f = (n: number) => n.toFixed(5);

/**
 * One slow stroke drives the whole body. The wave leaves the shoulders, reaches the wingtips later and the tail last.
 * `swim` moves any place of the resting body, so the parts that touch each other stay together.
 */
export const SWIM_GLSL = /* glsl */ `
const float SPAN = ${f(SPAN)}, TAIL_LENGTH = ${f(TAIL.length)};
/** Where the place 'rest' + 'd' goes. 'rig' belongs to 'rest'. */
vec3 swim(vec3 rest, vec3 d, vec4 rig) {
  float beat = uDeepTime * 1.15;
  float u = abs(rig.x + rig.w * d.x / SPAN), k = max(rig.z - d.z / TAIL_LENGTH, 0.0);
  // The rear edge follows the front edge later. Per metre that is the same all along the span, so a narrow tip does not twist over.
  float chord = 5.8 - 3.6 * u - 2.3 * u * u, late = 0.55 * (rig.y * clamp(chord / 4.7, 0.0, 1.0) - d.z / 4.7);
  vec3 p = rest + d;

  // Wings: a wave that runs outward and backward. A raised or lowered wing reaches less far out, because its skin keeps its length.
  float ph = beat - u * 2.35 - late, lift = 0.30 * u + 1.24 * u * u;
  float slope = ((0.30 + 2.48 * u) * sin(ph) - 2.35 * lift * cos(ph)) / SPAN;
  p.y += lift * sin(ph);
  p.x -= rig.w * SPAN * u * slope * slope / 6.0;
  p.z -= 0.16 * u * u * cos(ph);

  // The trunk gives way to the stroke, and the head nods against it.
  float nod = clamp((p.z - 1.0) / 6.1, 0.0, 1.0);
  p.y += -0.10 * sin(beat - 0.9) + 0.16 * nod * nod * sin(beat - 0.5);

  // Tail: an S-wave that grows toward the fluke. Each section turns with the bend, so the tail neither shears nor stretches.
  float sw = 3.6 * k - beat + 1.1, reach = 1.3 * k * k * (1.6 - 0.6 * k), grow = 1.3 * k * (3.2 - 1.8 * k);
  float bend = -(grow * sin(sw) + 3.6 * reach * cos(sw)) / TAIL_LENGTH, turn = inversesqrt(1.0 + bend * bend);
  float off = p.x;
  p.x = reach * sin(sw) + off * turn;
  p.z += -off * bend * turn + 0.245 * k * k * k * k;
  p.y += 0.38 * k * k * sin(sw + 0.9);
  return p;
}
`;

const VERTEX = /* glsl */ `${PRECISION_GLSL}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
uniform float uDeepTime;
in vec3 position;
in vec3 normal;
in vec4 aRig;
in vec4 aAnatomy;
out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vRest;
out vec4 vRig;
out vec4 vAnatomy;
out vec3 vOutward;   // where the skin's own +x and +z point in the world, bent with the stroke
out vec3 vForward;
${SWIM_GLSL}
void main() {
  // The slopes of the bent space along x and z turn the normal with the skin. Height only rides along.
  const float E = 0.02;
  vec3 p = swim(position, vec3(0.0), aRig);
  vec3 ax = (swim(position, vec3(E, 0.0, 0.0), aRig) - p) / E, az = (swim(position, vec3(0.0, 0.0, E), aRig) - p) / E;
  const vec3 AY = vec3(0.0, 1.0, 0.0);
  vec3 n = normal.x * cross(AY, az) + normal.y * cross(az, ax) + normal.z * cross(ax, AY);

  vec4 world = modelMatrix * vec4(p, 1.0);
  n = mat3(modelMatrix) * n;
  // In the steepest bank the raised wingtip would break the surface. It flattens out under it instead.
  float over = max(world.y + 1.1, 0.0), press = exp(-over / 0.75);
  world.y = min(world.y, -1.1) + 0.75 * (1.0 - press);
  n.xz *= press;

  vWorldPos = world.xyz;
  vNormal = n;
  vRest = position;
  vRig = aRig;
  vAnatomy = aAnatomy;
  vOutward = mat3(modelMatrix) * ax;
  vForward = mat3(modelMatrix) * az;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `${PRECISION_GLSL}
out vec4 outColor;
in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vRest;
in vec4 vRig;       // share of the span, share of the chord, share of the tail, side
in vec4 vAnatomy;   // ridge of the back, gill groove, living light, open to the light
in vec3 vOutward;
in vec3 vForward;
uniform vec3 cameraPosition;
uniform float uDeepTime;
uniform vec3 uKeyDirection;   // toward the great galaxy
uniform vec3 uKeyLight;
uniform vec3 uSkyLight;
${NOISE3_GLSL}

const vec3 OBSIDIAN = vec3(0.012, 0.019, 0.034), SLATE = vec3(0.015, 0.024, 0.040);
/** Light lost per metre of water, red first, as in water/deep.glsl.ts. The way down from the surface is short. */
const vec3 FALLOFF = vec3(0.32, 0.11, 0.055);
/** Light of the abyss that comes up from the vents, and what is left of it when it has come through a thin fin. */
const vec3 ABYSSAL = vec3(0.0110, 0.0520, 0.0660), MEMBRANE = vec3(0.0150, 0.0900, 0.0960);
/** The wing rays spread from here, beside the shoulder (rest x, z), RAYS of them per radian. */
const vec2 SHOULDER = vec2(0.55, 3.10);
const float RAYS = 11.0, TAU = 6.2831853;

/** One sheet of the net of light that waves cast: thin bright lines where a noise crosses zero. A wide pixel widens and dims them. */
float net(vec2 p, float t, float blur) {
  p += 0.45 * vec2(gn3(vec3(p * 0.6, t * 0.7)), gn3(vec3(p * 0.6 + 19.0, t * 0.7)));
  // A second wave runs across the first, turned by 37 degrees, so no line keeps to the lattice of the noise and none kinks.
  float n = 0.74 * gn3(vec3(p, t)) + 0.46 * gn3(vec3(vec2(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y) * 1.63 + 7.0, t * 1.2 + 11.0));
  float width = 0.080 + blur;
  return sqrt(0.080 / width) * exp(-n * n / (width * width));
}

/** Pale spots in loose rows, one in most cells of size 1. 'blur' is the width of a pixel in cells. */
float spotRow(vec2 p, float blur) {
  vec2 cell = floor(p);
  vec4 r = textureLod(uNoise, (cell + 0.5) / 256.0, 0.0);
  float size = 0.11 + 0.13 * r.g, d = length(p - cell - 0.30 - 0.40 * r.ba);
  return (1.0 - smoothstep(size - 0.05 - 0.5 * blur, size + 0.05 + 0.5 * blur, d)) * smoothstep(0.22, 0.34, r.r);
}

/** Half-thickness of the wing (m) at 'u' of the span and 'c' of the chord: the same section as in hull(). */
float wingThickness(float u, float c) {
  float chord = max(5.8 - 3.6 * u - 2.3 * u * u, 0.0);
  return chord * 0.7 * max(0.2969 * sqrt(max(c, 0.0)) - c * (0.1260 + c * (0.3516 - c * (0.2843 - 0.1036 * c))), 0.0);
}

/** One small living light in each cell: 'at' is the place in the cell, 'size' the cell (m), 'dot_' its radius (m). A wide pixel spreads and dims it. */
float photophore(vec2 at, vec2 size, float dot_, float footprint) {
  vec2 d = (at - 0.5) * size;
  float r2 = dot_ * dot_, wide = r2 + 0.30 * footprint * footprint;
  return (r2 / wide) * exp(-min(dot(d, d) / wide, 40.0));
}

void main() {
  if (vWorldPos.y > 0.005) discard;
  vec3 V = normalize(cameraPosition - vWorldPos), N0 = normalize(vNormal);
  float footprint = max(length(dFdx(vWorldPos)), length(dFdy(vWorldPos)));
  float near = 1.0 - smoothstep(0.03, 0.11, footprint);

  // Skin: broad clouds of tone, and a fine grain that only a close look resolves.
  vec2 s = vRest.xz + vRest.y * vec2(0.31, 0.17);
  vec4 broad = texture(uNoise, s * 0.0069 + 0.13) - 0.5, grain = texture(uNoise, s * 0.0410 + 0.41) - 0.5;
  vec4 pores = texture(uNoise, s * 0.1270 + 0.77) - 0.5;
  float patches = gn3(vec3(s * 1.3, 4.0)) + 0.45 * gn3(vec3(s * 3.1, 9.0));
  float mottle = clamp(0.40 * broad.r + 0.24 * grain.r + 0.12 * pores.r + 0.16 * patches, -0.35, 0.35);
  // The grain belongs to the skin, so it turns and bends with the body.
  vec3 along = normalize(vForward), outward = normalize(vOutward);
  vec3 bump = (grain.b * 0.10 + pores.b * 0.12) * outward + (grain.a * 0.10 + pores.a * 0.12) * along;

  // The wing is a hand: long rays spread from the shoulder to the rear edge, with the muscle in bundles between them near the body. The
  // rays bend back a little on their way, and each second one starts further out, where the fan has room for it.
  float u = vRig.x, c = clamp(vRig.y, 0.0, 1.0), wing = smoothstep(0.17, 0.30, u);
  vec2 arm = vec2(abs(vRest.x) - SHOULDER.x, SHOULDER.y - vRest.z);
  float reach = max(length(arm), 0.3), fan = atan(arm.y, max(arm.x, 0.02)) - 0.030 * reach, ray = fan * RAYS;
  float finer = smoothstep(2.6, 4.2, reach), pitch = reach / RAYS, resolved = 1.0 - smoothstep(0.18, 0.55, footprint / pitch);
  // 'rib' is 1 on a ray and 0 in the web between two of them. 'tilt' is how steeply the skin leans across the ray.
  float turn = TAU * ray, one = 0.5 + 0.5 * cos(turn), two = 0.5 + 0.5 * cos(2.0 * turn);
  float rib = mix(one * one, max(one * one, 0.70 * two * two), finer) * resolved;
  float tilt = -(one * sin(turn) + 0.9 * finer * two * sin(2.0 * turn)) * resolved;
  float bundle = 0.5 + 0.5 * cos(0.31 * turn + 0.8), flesh = wing * (1.0 - smoothstep(0.55, 0.92, c)) * (1.0 - smoothstep(0.42, 0.78, u));
  float swell = -0.16 * sin(0.31 * turn + 0.8) * flesh;
  float side = vRig.w >= 0.0 ? 1.0 : -1.0, bearing = atan(arm.y, max(arm.x, 0.02));
  vec3 across = -sin(bearing) * side * outward - cos(bearing) * along;
  float relief = wing * (1.0 - smoothstep(0.90, 1.0, u));

  vec3 N = normalize(N0 + bump * near - across * (relief * (0.30 * tilt + swell)));
  // No normal turns away from the eye by more than the outline does.
  N = normalize(N + V * max(0.02 - dot(N, V), 0.0));
  float nv = clamp(dot(N, V), 0.02, 1.0);

  // Dark back, and a belly only a little lighter and cooler: seen from the shoal it must stand dark before the glowing water.
  float belly = 1.0 - smoothstep(-0.45, 0.10, N0.y + 0.35 * broad.g);
  vec3 albedo = mix(OBSIDIAN, SLATE, belly) * (1.0 + 1.3 * mottle);
  float groove = vAnatomy.y, ridge = vAnatomy.x, open = vAnatomy.w * (1.0 - 0.85 * groove);
  // The outline keeps to the dark skin. Everything that shines on the back starts inside it.
  float hem = smoothstep(0.0, 0.07, c) * (1.0 - smoothstep(0.90, 1.0, c)) * (1.0 - smoothstep(0.88, 0.98, u));
  float inside = smoothstep(0.16, 0.54, nv) * mix(1.0, 0.25 + 0.75 * hem, wing);

  // The galaxy through the surface: steeper, and a little bluer with each metre.
  vec3 L = -refract(-normalize(uKeyDirection), vec3(0.0, 1.0, 0.0), 0.7502);
  float depth = max(-vWorldPos.y, 0.0);
  vec3 through = exp(-FALLOFF * depth * 0.55);
  float wrap = max((dot(N, L) + 0.35) / 1.35, 0.0);
  float sky = 0.5 + 0.5 * N.y;
  albedo *= 1.0 + relief * (0.40 * rib - 0.16 * resolved);
  vec3 light = albedo * open * (uKeyLight * through * (wrap * wrap * 0.95) + uSkyLight * (0.15 + 0.50 * sky)) * mix(0.34, 1.0, inside);

  // Marks of a whale shark over the shoulders and the roots of the wings: rows of pale slate spots, and faint bars between the rows.
  float dorsal = smoothstep(0.15, 0.50, N0.y) * inside;
  float marked = dorsal * (1.0 - 0.55 * smoothstep(0.34, 0.62, u)) * (1.0 - smoothstep(0.90, 0.99, u)) * smoothstep(-4.2, -2.0, vRest.z) * (1.0 - smoothstep(5.2, 6.4, vRest.z));
  vec2 row = vec2(abs(vRest.x) + 0.10 * sin(vRest.z * 1.1), vRest.z + 0.35 * abs(vRest.x));
  float bars = abs(fract(row.y * 0.80) - 0.5), wide = 0.06 + footprint;
  float marks = 0.85 * spotRow(row * vec2(2.9, 2.4) + 40.0, 2.9 * footprint) + 0.55 * spotRow(row * vec2(5.3, 4.6) + 90.0, 5.3 * footprint)
    + 0.30 * exp(-bars * bars / (wide * wide)) * smoothstep(-0.1, 0.5, patches);
  light += vec3(0.0150, 0.0270, 0.0310) * (marks * marked * open * (0.55 + 0.45 * wrap) * (1.0 + mottle));

  // The wet skin has a tight shine. It runs along the three ridges and over the arch of the shoulders, broken by the grain.
  vec3 H = normalize(L + V);
  float shine = pow(max(dot(N, H), 0.0), 48.0) * (0.055 + 0.130 * ridge);
  light += uKeyLight * through * shine * open * (1.0 + 1.6 * mottle);
  light += vec3(0.0100, 0.0230, 0.0290) * (ridge * smoothstep(0.2, 0.9, N.y) * inside * (1.0 + mottle));

  // Light that the waves gather dances over the back. Two sheets cross, so the net opens and closes. It slides along the light.
  float up = smoothstep(0.10, 0.55, N.y) * inside * (1.0 - 0.55 * smoothstep(0.10, 0.50, vRig.z));
  vec2 q = vWorldPos.xz - L.xz / max(L.y, 0.2) * vWorldPos.y;
  float blur = clamp(1.5 * footprint, 0.0, 0.6);
  float a = net(q * 1.05 + uDeepTime * vec2(0.10, 0.06), uDeepTime * 0.22, blur);
  float b = net(vec2(0.8 * q.x - 0.6 * q.y, 0.6 * q.x + 0.8 * q.y) * 1.62 - uDeepTime * vec2(0.07, 0.11), uDeepTime * 0.29 + 31.0, blur);
  // The swell above gathers the net in one place and opens it in the next, and that runs back along the body as it swims.
  float gather = 0.70 + 0.45 * gn3(vec3(q * 0.42 + uDeepTime * vec2(0.16, 0.05), uDeepTime * 0.10 + 53.0));
  float caustic = (0.62 * a + 0.42 * b + 0.90 * a * b) * gather * 1.08;
  float crest = 0.55 + 0.45 * max(ridge, smoothstep(0.70, 1.0, N.y));
  light += vec3(0.62, 0.96, 1.0) * (min(caustic, 1.25) * 0.135 * up * crest * open * (1.0 + 0.8 * mottle) * exp(-0.09 * depth));

  // A fin is thin at its rear edge and toward its tip, and there it lets light through: the glow of the abyss from below, the galaxy and the
  // net of the waves from above. The rays stay dark in it, like fingers in front of a lamp, and the web between them glows aquamarine.
  float thick = wingThickness(u, c), web = wing * exp(-11.0 * thick) * (1.0 - 0.70 * smoothstep(0.93, 1.0, c)) * (1.0 - 0.74 * rib) * (1.0 + 1.2 * mottle);
  float below = 1.0 - smoothstep(-0.35, 0.05, N0.y), behind = max(-dot(V, L), 0.0), lee = max(-dot(N, L), 0.0);
  vec3 lantern = MEMBRANE * (0.30 + 0.55 * lee + 0.90 * behind * behind) * (0.75 + 0.50 * min(caustic, 1.25));
  light += lantern * through * (0.62 * web * below * mix(0.15, 1.0, inside));
  light += MEMBRANE * (0.16 * web * (1.0 - below) * inside);

  // The underside answers the abyss: a soft light from below that models the rays and the muscle, and falls off toward the shoulder.
  float cup = clamp(0.5 - 0.5 * N.y, 0.0, 1.0), hollow = 0.55 + 0.45 * smoothstep(0.0, 0.7, c) + 0.55 * rib;
  light += ABYSSAL * (wing * below * cup * cup * hollow * (0.55 + 0.45 * nv) * (1.0 + 1.6 * mottle) * (1.0 + 0.55 * swell / 0.16) * 0.34);

  // The vents in the chasm light the body from below. The light gathers along the flanks, never as a wash over the belly.
  float under = max(-N.y, 0.0), lateral = 1.0 - abs(N.y);
  float accent = 0.08 * under + 0.10 * lateral * lateral * smoothstep(-0.35, 0.25, -N.y);
  light += vec3(0.010, 0.042, 0.052) * accent * (1.0 + 2.5 * mottle) * vAnatomy.w;
  // Each gill slit is a dark cut. Only its two lips carry a thread of living light.
  float lips = 4.0 * groove * (1.0 - groove);
  light += vec3(0.006, 0.036, 0.042) * (lips * lips * (0.70 + 0.30 * sin(uDeepTime * 0.9 + vRest.z * 1.6)));

  // A thin edge of light along the front of the wings and the lobes of the head. It dies out behind the front edge, so the wing stays dark.
  float front = 1.0 - smoothstep(0.015, 0.140, vRig.y), rim = pow(1.0 - nv, 4.5);
  light += vec3(0.0070, 0.0250, 0.0300) * (rim * front * (0.35 + 0.65 * sky)) + vec3(0.0006, 0.0026, 0.0034) * rim;

  // Living light: fine broken threads and dapples, never a line, and a breath that runs back along the body.
  float mask = vAnatomy.z;
  float thread = gn3(vec3(s * vec2(4.6, 2.1), 17.0)), piece = gn3(vec3(s * 1.7, 23.0)), thin = 0.10 + 1.4 * footprint;
  float filament = (0.10 / thin) * exp(-thread * thread / (thin * thin)) * smoothstep(-0.10, 0.45, piece);
  float dapple = smoothstep(0.42, 0.80, gn3(vec3(s * 5.2, 29.0))) * near;
  float breath = 0.72 + 0.28 * sin(uDeepTime * 0.9 + vRest.z * 0.8);
  light += vec3(0.020, 0.070, 0.085) * min(mask * (1.0 - groove) * (0.75 * filament + 0.45 * dapple + 0.03) * breath * inside, 1.0);

  // Photophores: small lights in arcs that cross the rays of the wing, one on every ray, and one row on each side of the ridge of the tail.
  // A slow breath runs out along the arcs and back along the tail, so never more than a part of them is awake.
  float arc = reach * 1.55 - 0.25 * u, row_ = floor(arc), bead = floor(ray + 0.5);
  float asleep = textureLod(uNoise, (vec2(bead, row_ + 7.0 * side) + 0.5) / 256.0, 0.0).r;
  float strand = (fract(arc) - 0.5) * 0.645, silk = 0.018 + 0.9 * footprint;
  float lamp = 0.07 * (0.018 / silk) * exp(-min(strand * strand / (silk * silk), 40.0)) + 1.5 * photophore(vec2(fract(ray + 0.5), fract(arc)), vec2(pitch, 0.645), 0.020, footprint) * smoothstep(0.30, 0.50, asleep);
  float glow = 0.30 + 0.70 * smoothstep(-0.2, 1.0, sin(uDeepTime * 0.75 - 1.5 * reach + 0.6 * asleep));
  float wake = lamp * glow * relief * smoothstep(0.05, 0.14, c) * (1.0 - smoothstep(0.93, 0.99, c));
  float k = vRig.z, stern = smoothstep(0.02, 0.10, k) * (1.0 - smoothstep(0.80, 0.98, k)) * smoothstep(0.10, 0.45, N0.y) * (1.0 - wing);
  float spine = abs(abs(vRest.x) - 0.10 * (1.0 - 0.6 * k)), link = fract(vRest.z * 2.6) - 0.5;
  wake += photophore(vec2(spine, link / 2.6) + 0.5, vec2(1.0), 0.016, footprint) * stern * (0.30 + 0.70 * smoothstep(-0.2, 1.0, sin(uDeepTime * 0.75 + vRest.z * 0.9)));
  light += vec3(0.060, 0.300, 0.340) * (wake * smoothstep(0.08, 0.30, nv));
  outColor = vec4(light, 1.0);
}`;

/** The great creature of the chasm: a real body that beats its wings, banks and trails its tail. */
export class Leviathan3D {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>;

  constructor(shared: SharedUnderwaterUniforms) {
    const { uKeyDirection, uKeyLight, uSkyLight, uDeepTime } = shared;
    this.mesh = new THREE.Mesh(leviathanGeometry(), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...noiseUniforms, uKeyDirection, uKeyLight, uSkyLight, uDeepTime },
      depthWrite: true,
      depthTest: true,
    }));
    // The wings leave the bounds of the resting body.
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  update(state: CosmicWaterState & { leviathanHidden?: boolean }): void {
    if (state.leviathanHidden || !Number.isFinite(state.leviathanPhase)) {
      this.mesh.visible = false;
      return;
    }
    const pose = leviathanPose(state.leviathanPhase);
    this.mesh.visible = true;
    this.mesh.position.set(pose.x, SWIM_Y, pose.z);
    // Roll first, then heading: a positive bank lifts +X, the left wing, and dips the right one on the inside of the turn.
    this.mesh.rotation.set(0, pose.heading, pose.bank, 'YXZ');
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

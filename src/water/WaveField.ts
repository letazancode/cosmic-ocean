import * as THREE from 'three';
import { halfTarget, Pass } from '../core/Pass';
import type { SeabedCache } from '../world/SeabedCache';

export const WAVE_CELLS = 512;
export const WAVE_SIZE = 16;
export const WAVE_TEXEL = WAVE_SIZE / WAVE_CELLS;
export const WAVE_STEP = 1 / 120;
/** Enough for full-speed waves down to 15 fps. */
const MAX_STEPS_PER_FRAME = 8;
const MAX_IMPULSES = 12;
const MEASURE_INTERVAL = 0.15;
/** Below this height (m) the water counts as dead calm. */
const FLAT = 1e-6;
const IDLE_FRAMES = 30;
const KIND = { ring: 0, drop: 1, dipole: 2 } as const;

export interface Impulse {
  /** ring: foot plant. drop: falling water. dipole: moving shin. */
  kind: 'ring' | 'drop' | 'dipole';
  x: number;
  z: number;
  radius: number;
  /** Peak surface velocity change per second (m/s^2). Sign included. */
  strength: number;
  /** Unit travel direction, for the dipole. */
  dx?: number;
  dz?: number;
  delay?: number;
  duration: number;
}

/** The raised rim of a pressed ring: its half-width, and the fall of the pressed middle, both as shares of the radius. */
const RING_RIM = 0.30, RING_MIDDLE = 0.85;
/** The middle takes exactly the water that the rim lifts: rim volume 2 pi^1.5 * RIM over middle volume pi * MIDDLE^2, so no step adds any. */
const RING_BALANCE = Math.sqrt(Math.PI) * RING_RIM / (0.5 * RING_MIDDLE ** 2);

/** Loss of the shortest waves (m^4/s). */
const HYPER = 1.2e-6;

/**
 * The 25 taps of `roughness`: the 9-point Laplacian taken twice. The weights are products of (18, 8, 1) and of (4, 1, 0), counted from the
 * middle cell. They are written out here because a vector indexed by a loop counter makes Direct3D warn (X4000) about ANGLE's lookup.
 */
const ROUGHNESS_TAPS = (() => {
  const wide = [18, 8, 1], near = [4, 1, 0], cells = [-2, -1, 0, 1, 2];
  return cells.flatMap((j) => cells.map((i) => {
    const [a, b] = [Math.abs(i), Math.abs(j)];
    const weight = 0.0025 * wide[a] * wide[b] - 0.18 * near[a] * near[b] + (a + b === 0 ? 3.24 : 0);
    return `${weight.toFixed(4)} * at(p + ivec2(${i}, ${j})).y`;
  })).join('\n    + ');
})();

const FIELD_GLSL = /* glsl */ `
uniform sampler2D uState;   // r: height (m), g: vertical velocity (m/s), b: water depth (m)
const int CELLS = ${WAVE_CELLS};
const float DX = ${WAVE_TEXEL.toFixed(8)};
`;

const STEP_FRAGMENT = /* glsl */ `
out vec4 outColor;
${FIELD_GLSL}
uniform ivec2 uShift;           // whole texels the window moved since the last step
uniform sampler2D uSeabed;
uniform vec3 uSeabedMap;        // seabed uv = cell uv * z + xy
uniform float uSettle;           // 0 while wading, 1 once the walker has stood still
uniform int uImpulseCount;
uniform vec4 uImpulse[${MAX_IMPULSES}];      // x, z (m from the window corner), radius, strength
uniform vec4 uImpulseShape[${MAX_IMPULSES}]; // direction x, z, kind (0 ring, 1 drop, 2 dipole)
const float DT = ${WAVE_STEP.toFixed(8)};

/** Height, velocity, depth. Depth is 0 straight after a clear, and -1 outside the window. */
vec3 at(ivec2 p) {
  p += uShift;
  if (any(lessThan(p, ivec2(0))) || any(greaterThanEqual(p, ivec2(CELLS)))) return vec3(0.0, 0.0, -1.0);
  return texelFetch(uState, p, 0).rgb;
}

/**
 * Flow through one cell face (depth-weighted height, plain velocity). Both cells see the same number, so a
 * ledge bends and returns waves without making water or energy.
 */
vec2 face(vec3 c, vec3 n) {
  float k = n.z < 0.0 ? c.z : (n.z > 0.0 && c.z > 0.0 ? 0.5 * (n.z + c.z) : 0.0);
  return vec2(k, step(1e-4, k)) * (n.xy - c.xy);
}

/** div(depth * grad(height)) and the Laplacian of velocity, 9-point isotropic: 0.2 / 0.05, over 0.3 dx^2. */
vec2 flow(ivec2 p, vec3 c) {
  vec2 cardinal = face(c, at(p + ivec2(1, 0))) + face(c, at(p - ivec2(1, 0)))
    + face(c, at(p + ivec2(0, 1))) + face(c, at(p - ivec2(0, 1)));
  vec2 diagonal = face(c, at(p + ivec2(1, 1))) + face(c, at(p - ivec2(1, 1)))
    + face(c, at(p + ivec2(1, -1))) + face(c, at(p + ivec2(-1, 1)));
  return (0.2 * cardinal + 0.05 * diagonal) / (0.3 * DX * DX);
}

/**
 * The same 9-point Laplacian taken twice, of the velocity. It must see the velocity of this step: one that is a step old makes the
 * shortest waves grow.
 */
float roughness(ivec2 p) {
  float sum = ${ROUGHNESS_TAPS};
  return sum / (0.09 * DX * DX * DX * DX);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 c = at(p);
  float depth = textureLod(uSeabed, gl_FragCoord.xy / float(CELLS) * uSeabedMap.z + uSeabedMap.xy, 0.0).r;
  if (c.z < 0.0) c.z = depth;   // this cell has just entered the window
  // Waves run at sqrt(g * depth): 1.6 m/s in a basin, 0.9 m/s on a shoal. At the 0.28 m limit the Courant number is 0.44.
  vec2 change = flow(p, c);

  float push = 0.0;
  vec2 here = gl_FragCoord.xy * DX;
  for (int i = 0; i < uImpulseCount; i++) {
    vec4 im = uImpulse[i];
    vec2 d = (here - im.xy) / im.z;
    float r2 = dot(d, d);
    if (r2 > 9.0) continue;
    vec4 shape = uImpulseShape[i];
    // Every shape moves water without adding any. Ring: pressed sole, narrow raised rim, which
    // sets short crisp wavelets. Drop: the same at a point. Dipole: bow wave ahead, trough behind.
    float u = (sqrt(r2) - 1.0) / ${RING_RIM};
    float profile = shape.z < 0.5 ? exp(-u * u) - ${RING_BALANCE.toFixed(5)} * exp(-r2 / ${(RING_MIDDLE ** 2).toFixed(5)})
      : shape.z < 1.5 ? (r2 - 1.0) * exp(-r2)
      : 2.33 * dot(d, shape.xy) * exp(-2.0 * r2);
    push += im.w * profile;
  }

  // Bottom friction goes with 1 / depth: a shoal takes a wake quickly, a deep basin lets it linger. Once the walker
  // stands still the surface film settles too: it takes the last faint ripples, which returns a true mirror.
  // The numbers are set at the spawn depth (0.17 m), where the water must be calm within about 7 to 8 s.
  float energy = c.y * c.y + 300.0 * c.x * c.x;
  float drag = mix(0.018, 0.175 + 0.195 * exp(-energy / 1.2e-5), uSettle) / depth;

  // A wave taller than a fifth of the depth breaks and loses its energy on the spot.
  drag += 70.0 * max(abs(c.x) / depth - 0.2, 0.0);

  // The second loss grows with the fourth power of the wave number. A 30 cm ripple hardly feels it (0.23 per second), but waves of two to
  // four cells, which run at another speed along the grid than across it and make a ring boxy, are gone at once (7 to 36 per second).
  float velocity = c.y + DT * (9.81 * change.x + 0.0006 * change.y - ${HYPER.toExponential(1)} * roughness(p) + push);
  velocity *= exp(-drag * DT);
  float height = (c.x + DT * velocity) * exp(-(0.05 + 0.15 * drag) * DT);

  // 24-texel cubic sponge: outgoing waves fade without an echo or a visible edge.
  vec2 border = min(gl_FragCoord.xy, float(CELLS) - gl_FragCoord.xy);
  float sponge = clamp(1.0 - min(border.x, border.y) / 24.0, 0.0, 1.0);
  float absorb = 1.0 - 0.16 * sponge * sponge * sponge;
  height *= absorb; velocity *= absorb;

  // Flush below half-float noise so that still water is exactly flat.
  height = sign(height) * max(abs(height) - 4.0e-8, 0.0);
  velocity = sign(velocity) * max(abs(velocity) - 6.0e-7, 0.0);
  outColor = vec4(height, velocity, depth, 1.0);
}
`;

/** Slope, curvature and squared slope, extrapolated to the exact display time. */
const SLOPE_FRAGMENT = /* glsl */ `
out vec4 outColor;
${FIELD_GLSL}
uniform float uAhead;
float at(ivec2 p) {
  vec2 s = texelFetch(uState, clamp(p, ivec2(0), ivec2(CELLS - 1)), 0).rg;
  return s.r + s.g * uAhead;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float c = at(p);
  float l = at(p + ivec2(-1, 0)), r = at(p + ivec2(1, 0)), d = at(p + ivec2(0, -1)), u = at(p + ivec2(0, 1));
  float ld = at(p + ivec2(-1, -1)), rd = at(p + ivec2(1, -1)), lu = at(p + ivec2(-1, 1)), ru = at(p + ivec2(1, 1));
  vec2 slope = vec2((r - l) * 4.0 + (rd - ld) + (ru - lu), (u - d) * 4.0 + (lu - ld) + (ru - rd)) / (12.0 * DX);
  float lap = (0.2 * (l + r + d + u) + 0.05 * (ld + rd + lu + ru) - c) / (0.3 * DX * DX);
  vec2 border = min(gl_FragCoord.xy, float(CELLS) - gl_FragCoord.xy);
  float fade = smoothstep(2.0, 26.0, min(border.x, border.y));
  outColor = vec4(slope, lap, 0.0) * fade;
  outColor.a = dot(outColor.xy, outColor.xy);
}
`;

const reduceFragment = (cells: number, first: boolean) => /* glsl */ `
out vec4 outColor;
uniform sampler2D uSource;
void main() {
  ivec2 base = ivec2(gl_FragCoord.xy) * ${cells};
  float peak = 0.0;
  for (int j = 0; j < ${cells}; j++) for (int i = 0; i < ${cells}; i++)
    peak = max(peak, abs(texelFetch(uSource, base + ivec2(i, j), 0).r));
  outColor = vec4(peak${first ? ' * 16.0' : ''}, 0.0, 0.0, 1.0);
}`;

export class WaveField {
  /** World position of the window's low corner, for the state now on display. */
  readonly corner = new THREE.Vector2();
  readonly slope: THREE.WebGLRenderTarget;
  peakHeight = 0;
  readbackEnabled = true;
  /** Simulated seconds. */
  time = 0;

  private front: THREE.WebGLRenderTarget;
  private back: THREE.WebGLRenderTarget;
  private readonly step: Pass;
  private readonly slopePass: Pass;
  private readonly reduceTargets = [64, 8, 1].map((n) => halfTarget(n, {
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  }));
  private readonly reduceFirst = new Pass(reduceFragment(8, true), { uSource: { value: null } });
  private readonly reduceNext = new Pass(reduceFragment(8, false), { uSource: { value: null } });
  private readonly readback = new Uint16Array(4);
  private reading = false;
  private measureIn = 0;
  /** True when the last reading began after the last impulse had ended. */
  private current = false;
  private idleSettledFrames = 0;
  private generation = 0;
  private originX = NaN;
  private originZ = NaN;
  private lag = 0;
  private queue: (Impulse & { start: number })[] = [];

  constructor(private readonly renderer: THREE.WebGLRenderer, anisotropy: number) {
    const nearest = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;
    this.front = halfTarget(WAVE_CELLS, nearest);
    this.back = halfTarget(WAVE_CELLS, nearest);
    this.slope = halfTarget(WAVE_CELLS, {
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy,
    });
    const vectors = () => Array.from({ length: MAX_IMPULSES }, () => new THREE.Vector4());
    this.step = new Pass(STEP_FRAGMENT, {
      uState: { value: null },
      uShift: { value: new THREE.Vector2() },
      uSeabed: { value: null },
      uSeabedMap: { value: new THREE.Vector3() },
      uSettle: { value: 1 },
      uImpulseCount: { value: 0 },
      uImpulse: { value: vectors() },
      uImpulseShape: { value: vectors() },
    });
    this.slopePass = new Pass(SLOPE_FRAGMENT, { uState: { value: null }, uAhead: { value: 0 } });
    this.clear();
  }

  compile(): Promise<unknown>[] {
    return [
      this.step.compile(this.renderer, this.front),
      this.slopePass.compile(this.renderer, this.slope),
      this.reduceFirst.compile(this.renderer, this.reduceTargets[0]),
      this.reduceNext.compile(this.renderer, this.reduceTargets[1]),
    ];
  }

  add(impulse: Impulse): void {
    this.queue.push({ ...impulse, start: this.time + (impulse.delay ?? 0) });
    this.current = false;
    this.idleSettledFrames = 0;
  }

  clear(): void {
    this.queue = [];
    this.lag = 0;
    this.peakHeight = 0;
    this.generation++;
    this.renderer.setClearColor(0x000000, 0);
    for (const target of [this.front, this.back, this.slope]) {
      this.renderer.setRenderTarget(target);
      this.renderer.clear(true, false, false);
    }
    this.renderer.setRenderTarget(null);
  }

  update(dt: number, x: number, z: number, wading: boolean, seabed: SeabedCache): void {
    const settle = this.step.uniforms.uSettle;
    settle.value = wading ? Math.max(settle.value - dt * 2, 0) : Math.min(settle.value + dt * 0.9, 1);
    this.lag += dt;
    let steps = Math.floor(this.lag / WAVE_STEP + 1e-6);
    this.lag -= steps * WAVE_STEP;
    // A slow frame slows the ripples for a moment. It never makes the solver unstable.
    steps = Math.min(steps, MAX_STEPS_PER_FRAME);
    for (let i = 0; i < steps; i++) this.advance(x, z, seabed);

    this.slopePass.uniforms.uState.value = this.front.texture;
    this.slopePass.uniforms.uAhead.value = Math.max(this.lag, 0);
    this.slopePass.render(this.renderer, this.slope);

    // Dead calm water with no impulse waiting has nothing to measure, so rest costs no readback at all.
    const calm = this.current && this.queue.length === 0 && this.peakHeight < FLAT;
    this.idleSettledFrames = calm ? this.idleSettledFrames + 1 : 0;
    this.measureIn -= dt;
    if (this.readbackEnabled && this.idleSettledFrames <= IDLE_FRAMES && this.measureIn <= 0 && !this.reading) {
      this.measureIn = MEASURE_INTERVAL;
      void this.measure();
    }
  }

  private advance(x: number, z: number, seabed: SeabedCache): void {
    const ox = Math.floor(x / WAVE_TEXEL) - WAVE_CELLS / 2;
    const oz = Math.floor(z / WAVE_TEXEL) - WAVE_CELLS / 2;
    const u = this.step.uniforms;
    const jump = (now: number, before: number) => THREE.MathUtils.clamp(now - before || 0, -WAVE_CELLS, WAVE_CELLS);
    u.uShift.value.set(jump(ox, this.originX), jump(oz, this.originZ));
    this.originX = ox;
    this.originZ = oz;
    this.corner.set(ox * WAVE_TEXEL, oz * WAVE_TEXEL);

    const far = seabed.far;
    u.uSeabed.value = far.target.texture;
    u.uSeabedMap.value.set(
      (this.corner.x - far.corner.x) / far.size, (this.corner.y - far.corner.y) / far.size, WAVE_SIZE / far.size,
    );

    let count = 0;
    for (const im of this.queue) {
      if (count === MAX_IMPULSES) break;
      const t = (this.time - im.start) / im.duration;
      if (t < 0 || t >= 1) continue;
      const envelope = Math.sin(Math.PI * Math.min(t + WAVE_STEP / im.duration / 2, 1)) ** 2 * 2;
      u.uImpulse.value[count].set(im.x - this.corner.x, im.z - this.corner.y, im.radius, im.strength * envelope);
      u.uImpulseShape.value[count].set(im.dx ?? 0, im.dz ?? 0, KIND[im.kind], 0);
      count++;
    }
    u.uImpulseCount.value = count;
    this.queue = this.queue.filter((im) => this.time < im.start + im.duration);

    u.uState.value = this.front.texture;
    this.step.render(this.renderer, this.back);
    [this.front, this.back] = [this.back, this.front];
    this.time += WAVE_STEP;
  }

  /** Reads the highest wave back without stalling the GPU. */
  private async measure(): Promise<void> {
    this.reading = true;
    const generation = this.generation;
    this.current = this.queue.length === 0;   // the next impulse clears it, also while this read is on its way
    let source = this.front.texture;
    this.reduceTargets.forEach((target, i) => {
      const pass = i === 0 ? this.reduceFirst : this.reduceNext;
      pass.uniforms.uSource.value = source;
      pass.render(this.renderer, target);
      source = target.texture;
    });
    try {
      await this.renderer.readRenderTargetPixelsAsync(this.reduceTargets[2], 0, 0, 1, 1, this.readback);
      if (generation !== this.generation) return;
      this.peakHeight = THREE.DataUtils.fromHalfFloat(this.readback[0]) / 16;
    } catch {
      // A lost context rejects the read. The next frame reports the loss itself.
      this.current = false;
    } finally {
      this.reading = false;
    }
  }

  dispose(): void {
    [this.front, this.back, this.slope, ...this.reduceTargets].forEach((t) => t.dispose());
    [this.step, this.slopePass, this.reduceFirst, this.reduceNext].forEach((p) => p.dispose());
  }
}

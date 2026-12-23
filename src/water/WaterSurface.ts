import * as THREE from 'three';
import { ABYSS, CLEFT_SPIRES, CONSTELLATION_NODES, type CosmicWaterState, leviathanPose } from '../core/cosmicState';
import { PRECISION_GLSL } from '../core/noise.glsl';
import { noiseUniforms } from '../core/noiseTexture';
import { VIEW_RAY_GLSL, viewRayUniforms } from '../core/viewRay.glsl';
import { SKY_GLSL, skyUniforms } from '../sky/sky.glsl';
import { hash22 } from '../world/noise';
import { PULSE_LIFE, PULSE_RING, PULSES } from './deep.glsl';
import type { PlanarReflection } from './PlanarReflection';
import type { UnderwaterPass } from './UnderwaterPass';
import { RIPPLE_SCALES, WATER_GLSL } from './water.glsl';
import type { WaveField } from './WaveField';

const RADIUS = 2400;
/** A whole number of noise-texture repeats at every grain scale. */
const GRAIN_PERIOD = 256;
/** Toward the great galaxy in the celestial frame: azimuth -3, elevation 21.5 degrees, as in galaxies.glsl.ts. */
const KEY = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 21.5), THREE.MathUtils.degToRad(180 + 3));

/** How the three layers of fine ripples run: speed (m/s) and way (radians). The speeds are those of real ripples 14, 6.5 and 3.2 cm long. */
const RIPPLE_RUN = [[0.47, 0.5], [0.33, 2.7], [0.25, 4.5]] as const;

const IDLE = 99;
/** The answer of the crystals to a footstep: the first one lights after `first` s, and each next one `next` s later. */
const CASCADE = { first: 0.08, next: 0.17, rise: 0.09, fade: 0.26 } as const;
/**
 * A crystal wakes for good when the light of the walk is `lead` m away, and over `over` m of walk. Where the cleft first opens to a
 * level gaze, 24 m out, four of them are awake. Its chime in Experience has the same lead (SPIRE_LEAD).
 */
const SPIRE_WAKE = { lead: 10, over: 1.4 } as const;
/** The mineral patches sleep until the light of the walk has gone `still` m, are awake at `begun` m, and reach `ahead` m in front of it. */
const FLANK_WAKE = { still: 0.05, begun: 1.2, ahead: 12.5 } as const;
const AT_REST: CosmicWaterState = {
  time: 0, wakeDistance: 0, stepOriginX: 0, stepOriginZ: 0, stepAge: IDLE, leviathanPhase: 0,
};

/** Flat disc with rings that grow with distance, so far triangles keep their depth precision. */
function discGeometry(): THREE.BufferGeometry {
  const rings = 22, segments = 64;
  const positions: number[] = [0, 0, 0];
  const index: number[] = [];
  for (let r = 0; r < rings; r++) {
    const radius = 0.6 * (RADIUS / 0.6) ** (r / (rings - 1));
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      positions.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
      const n = (s + 1) % segments, here = 1 + r * segments, before = here - segments;
      if (r === 0) index.push(0, here + n, here + s);
      else index.push(before + s, before + n, here + s, before + n, here + n, here + s);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  return geometry;
}

/**
 * The surface: the mirrored sky and outcrop, and the real world under it from `UnderwaterPass`. Its `uniforms` also hold the light and the
 * state of the walk that everything under the water shares by reference.
 */
export class WaterSurface {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>;
  private readonly toWorld = new THREE.Matrix3();
  private lastTime = 0;
  readonly uniforms = {
    uEyeHeight: { value: 1.65 },
    uSlope: { value: null as THREE.Texture | null },
    uSlopeOffset: { value: new THREE.Vector2() },
    uGrainOffset: { value: new THREE.Vector2() },
    uRippleDrift: { value: RIPPLE_SCALES.map(() => new THREE.Vector2()) },
    uKeyDirection: { value: KEY.clone() },
    uKeyLight: { value: new THREE.Color().setRGB(1.34, 1.19, 0.98, THREE.LinearSRGBColorSpace) },
    uSkyLight: { value: new THREE.Color().setRGB(0.28, 0.34, 0.46, THREE.LinearSRGBColorSpace) },
    uWorldCamera: { value: new THREE.Vector2() },
    uDeepTime: { value: 0 },
    uPulses: { value: Array.from({ length: PULSES }, () => new THREE.Vector3(0, 0, IDLE)) },
    uNodeGlow: { value: new Float32Array(CONSTELLATION_NODES.length) },
    uSpireGlow: { value: new Float32Array(CLEFT_SPIRES.length) },
    uFlankWake: { value: 0 },
    uFlankReach: { value: 0 },
    uRoll: { value: 0 },
  };

  constructor(under: UnderwaterPass, reflection: PlanarReflection) {
    this.mesh = new THREE.Mesh(discGeometry(), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: `${PRECISION_GLSL}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
in vec3 position;
void main() { gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }`,
      fragmentShader: `${PRECISION_GLSL}
out vec4 outColor;
${VIEW_RAY_GLSL}
${SKY_GLSL}
${WATER_GLSL}
void main() { outColor = vec4(oceanSurface(viewRay()), 1.0); }`,
      uniforms: {
        ...viewRayUniforms, ...skyUniforms, ...noiseUniforms, ...this.uniforms,
        uUnderColor: { value: under.colorTexture }, uUnderDepth: { value: under.depthTexture }, uUnderRange: { value: under.range },
        uPlanarRefl: { value: reflection.texture }, uReflMatrix: { value: reflection.matrix },
      },
      side: THREE.DoubleSide,
    }));
    this.mesh.frustumCulled = false;
  }

  /** All positions are relative to the camera, computed in double precision, so far travel stays exact. */
  update(camera: THREE.Vector3, waves: WaveField, state: CosmicWaterState = AT_REST): void {
    const u = this.uniforms;
    this.mesh.position.set(camera.x, 0, camera.z);
    u.uEyeHeight.value = camera.y;
    u.uSlope.value = waves.slope.texture;
    u.uSlopeOffset.value.set(camera.x - waves.corner.x, camera.z - waves.corner.y);
    // The sky matrix turns world to celestial. Its transpose turns the light back, so it follows the galaxy.
    u.uKeyDirection.value.copy(KEY).applyMatrix3(this.toWorld.copy(skyUniforms.uSkyRotation.value).transpose());
    u.uGrainOffset.value.set(camera.x % GRAIN_PERIOD, camera.z % GRAIN_PERIOD);
    RIPPLE_RUN.forEach(([speed, way], i) => {
      const travel = waves.time * speed * RIPPLE_SCALES[i];
      u.uRippleDrift.value[i].set((travel * Math.cos(way)) % 1, (travel * Math.sin(way)) % 1);
    });
    this.updateDeep(camera, state);
  }

  private updateDeep(camera: THREE.Vector3, state: CosmicWaterState): void {
    const u = this.uniforms;
    u.uWorldCamera.value.set(camera.x, camera.z);
    u.uDeepTime.value = state.time;

    // The state holds only the newest footstep. Older rings live on here, or each new step would cut the last one off.
    const pulses = u.uPulses.value, dt = Math.max(state.time - this.lastTime, 0);
    this.lastTime = state.time;
    for (const p of pulses) p.z = Math.min(p.z + dt, IDLE);
    if (state.stepAge < PULSE_LIFE && state.stepAge < pulses[0].z - 0.05) pulses.unshift(pulses.pop()!);
    pulses[0].set(state.stepOriginX, state.stepOriginZ, state.stepAge);

    const nodeGlow = u.uNodeGlow.value;
    // Asleep, each point is a faint pinpoint. Waking lifts it to about 1, and a passing footstep ring flares it for a moment.
    const begun = THREE.MathUtils.smoothstep(state.wakeDistance, 0, 3);
    const reach = state.wakeDistance + 9;
    for (let i = 0; i < CONSTELLATION_NODES.length; i++) {
      const [nx, nz] = CONSTELLATION_NODES[i];
      const d = -nz;
      const vary = hash22(i, 77)[1];
      let g = THREE.MathUtils.lerp(0.22 + 0.10 * vary, 0.88 + 0.12 * vary, begun * (1 - THREE.MathUtils.smoothstep(d, reach, reach + 6)));
      for (const p of pulses) {
        if (p.z >= PULSE_LIFE) continue;
        const r = (Math.hypot(nx - p.x, nz - p.y) - PULSE_RING.start - PULSE_RING.speed * p.z) / PULSE_RING.width;
        g += 0.75 * Math.exp(-r * r) * THREE.MathUtils.smoothstep(p.z, 0, 0.12) * (1 - THREE.MathUtils.smoothstep(p.z, 0.45, PULSE_LIFE));
      }
      nodeGlow[i] = g;
    }

    // The mineral patches wake far ahead on both sides. Before the first step they give no light at all.
    u.uFlankWake.value = THREE.MathUtils.smoothstep(state.wakeDistance, FLANK_WAKE.still, FLANK_WAKE.begun);
    u.uFlankReach.value = state.wakeDistance + FLANK_WAKE.ahead;

    // The crystals of the side cleft wake one by one as the walk goes on. Each footstep beside the cleft also sends a wave
    // of light along them, always from the shoal toward the opening.
    const spireGlow = u.uSpireGlow.value;
    for (let i = 0; i < spireGlow.length; i++) {
      const awake = THREE.MathUtils.smoothstep(state.wakeDistance + SPIRE_WAKE.lead + CLEFT_SPIRES[i][1], 0, SPIRE_WAKE.over);
      let wave = 0;
      for (const p of pulses) {
        const age = p.z - CASCADE.first - CASCADE.next * i;
        if (age <= 0 || p.z >= IDLE) continue;
        const beside = THREE.MathUtils.smoothstep(-p.y, 19.5, 21.5) * (1 - THREE.MathUtils.smoothstep(-p.y, 38, 41));
        wave = Math.max(wave, beside * THREE.MathUtils.smoothstep(age, 0, CASCADE.rise) * Math.exp(-Math.max(age - CASCADE.rise, 0) / CASCADE.fade));
      }
      spireGlow[i] = 0.03 + 0.20 * awake + 0.95 * wave;
    }

    if ((state as { leviathanHidden?: boolean }).leviathanHidden || !Number.isFinite(state.leviathanPhase)) {
      // Its swell goes with it.
      u.uRoll.value = 0;
      return;
    }
    const pose = leviathanPose(state.leviathanPhase);
    // Only someone out at the abyss feels it pass. At the spawn point, over 40 m away, this is exactly 0.
    const near = 1 - THREE.MathUtils.smoothstep(Math.hypot(pose.x - camera.x, pose.z - camera.z), 9, 24);
    const over = 1 - THREE.MathUtils.smoothstep(Math.hypot(ABYSS.x - camera.x, ABYSS.z - camera.z), 22, 34);
    u.uRoll.value = 0.007 * near * over;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

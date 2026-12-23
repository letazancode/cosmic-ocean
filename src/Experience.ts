import * as THREE from 'three';
import { PACING_CONFIG } from './config';
import { ABYSS, CLEFT_SPIRES, CONSTELLATION_NODES, type CosmicWaterState, leviathanPose, SHOAL } from './core/cosmicState';
import { updateViewRays } from './core/viewRay.glsl';
import { PostPipeline } from './post/PostPipeline';
import { Sky } from './sky/Sky';
import { PlanarReflection } from './water/PlanarReflection';
import { UnderwaterPass } from './water/UnderwaterPass';
import { WaterSurface } from './water/WaterSurface';
import { WaveField } from './water/WaveField';
import { Awakening, GALAXY_YAW, STANDING } from './world/Awakening';
import { ChasmTerrain } from './world/ChasmTerrain';
import { CrystalSpires } from './world/CrystalSpires';
import { Leviathan3D } from './world/Leviathan3D';
import { Monoliths } from './world/Monoliths';
import { SeabedCache } from './world/SeabedCache';
import { type JourneyListener, type MoveInput, type StepEvent, Wader } from './world/Wader';

/** `maximum` holds the full display resolution. `adaptive` may lower it to protect the frame rate. */
export type QualityMode = 'maximum' | 'adaptive';
export interface Quality { mode: QualityMode; skySize: number; seabedSize: number; samples: number }

/** Seconds in which the light of the constellation closes most of the gap to the walker. */
const WAKE_EASE = 0.6;
/** `stepAge` when no pulse travels. */
const STEP_IDLE = 99;
/** How near a foot must land to ring an awakened node. The straight way ahead passes the nodes at up to 2.8 m. */
const NODE_REACH = 3.2;
/** A step wakes the side cleft while the walker is this far out, in metres. */
const CLEFT_WALK = { from: 25, to: 38 };
/** The spires wake this far ahead of the light, so the wave leads the eye on toward CLEAR_OPENING. */
const SPIRE_LEAD = 10;
/** Beyond this distance from the foot a spire is not heard. */
const SPIRE_REACH = 10;
/** The spires lie left of the walk, so their chimes stay softly on that side. */
const SPIRE_PAN = { min: -0.65, max: -0.25 };
/** Where the gaze rests at the end of the opening. */
const WAKE_REST_PITCH = { landscape: -0.02, portrait: 0 };

/**
 * Resolves after the browser has painted. The code after an `await` on the frame callback alone still runs before that frame is
 * painted, so heavy work there would hold back the loader's newest progress.
 */
const nextFrame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => setTimeout(resolve)); });

/** 1 up to `near` metres, falling smoothly to 0 at `far`. */
const proximity = (distance: number, near: number, far: number) => 1 - THREE.MathUtils.smoothstep(distance, near, far);

/**
 * What a test may set. A `leviathanPhase` of null hands the silhouette back to its own clock. `leviathanHidden`
 * takes the silhouette out of the water and leaves its clock alone. False or null brings it back.
 */
export interface CreativeOptions {
  wakeDistance?: number;
  leviathanPhase?: number | null;
  leviathanHidden?: boolean | null;
  triggerStepPulse?: boolean;
}

/** Also hears each spire of the side cleft wake, and the ear of the person clear. */
export interface CleftListener extends JourneyListener {
  /** `pan` is the place in the stereo field, -1 to 1. */
  wakeSpire(i: number, pan: number): void;
  /** 0 = muffled, 1 = the full sound. Called on every frame. */
  setAwakeningClarity(clarity: number): void;
}

/** Bytes that three.js allocates for one target: RGBA16F colour with its mipmaps, the MSAA copy, and 24-bit depth in 32. */
function targetBytes(target: THREE.WebGLRenderTarget): number {
  const { width, height, samples, depthBuffer } = target;
  let texels = width * height;
  if (target.texture.generateMipmaps) {
    for (let w = width, h = height; w > 1 || h > 1;) {
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      texels += w * h;
    }
  }
  const faces = target instanceof THREE.WebGLCubeRenderTarget ? 6 : 1;
  // A multisampled target keeps a single-sample depth buffer beside the multisampled one.
  const depth = depthBuffer ? width * height * 4 * (1 + samples) : 0;
  return texels * faces * 8 + width * height * samples * 8 + depth;
}

/** The whole world without any page code: sky, water, floor, waves and the person in it. */
export class Experience {
  readonly camera = new THREE.PerspectiveCamera(68, 1, 0.08, 5000);
  readonly sky: Sky;
  readonly waves: WaveField;
  readonly seabed: SeabedCache;
  readonly wader: Wader;
  readonly awakening = new Awakening();
  time = 0;
  /** Scene seconds times the event pace. It turns the sky. Walking, waves and the opening stay on `time`. */
  eventTime = 0;
  timeScale = 1;
  renderScale = 1;
  /** Drives the constellation, the footstep pulse and the silhouette in the water. */
  readonly cosmicState: CosmicWaterState & { leviathanHidden?: boolean } = {
    time: 0, wakeDistance: 0, stepOriginX: 0, stepOriginZ: 0, stepAge: STEP_IDLE,
    leviathanPhase: PACING_CONFIG.leviathanGlideStart, leviathanHidden: false,
  };
  /** Holds the silhouette at one phase. */
  leviathanPhaseOverride: number | null = null;
  /** Takes the silhouette out of the picture and the sound. */
  leviathanHidden = false;

  /** Furthest metres ahead that the person has been. The light follows it. */
  private reached = 0;
  /** The silhouette waits at its start phase until the person first reaches the shoal. */
  private glidePhase: number = PACING_CONFIG.leviathanGlideStart;
  private _eventPace: number = PACING_CONFIG.defaultPace;
  /** Nodes that have already sounded. */
  private readonly rung = new Set<number>();
  /** Spires that have already sounded. */
  private readonly rungSpires = new Set<number>();
  private mode: QualityMode;
  /** What the eye meets first: the outcrop, the surface and the sky. */
  private readonly scene = new THREE.Scene();
  /** The outcrop alone. It hangs inside `scene`, and the mirror draws it by itself, so its mesh never changes its place. */
  private readonly outcropScene = new THREE.Scene();
  /** Everything under the surface. */
  private readonly underwaterScene = new THREE.Scene();
  private readonly underwater = new UnderwaterPass();
  private readonly reflection = new PlanarReflection();
  private readonly water: WaterSurface;
  private readonly monoliths: Monoliths;
  private readonly terrain: ChasmTerrain;
  private readonly spires: CrystalSpires;
  private readonly leviathan: Leviathan3D;
  private readonly post: PostPipeline;

  constructor(readonly renderer: THREE.WebGLRenderer, quality: Quality, private readonly journey: CleftListener) {
    this.mode = quality.mode;
    renderer.autoClear = false;
    renderer.info.autoReset = false;
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.08;
    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.sky = new Sky(quality.skySize, Math.min(4, anisotropy));
    this.seabed = new SeabedCache(quality.seabedSize, anisotropy);
    this.waves = new WaveField(renderer, anisotropy);
    this.water = new WaterSurface(this.underwater, this.reflection);
    // Stone, rock, crystals and creature share the light and the state of the water. Its update moves them all at once.
    const shared = this.water.uniforms;
    this.monoliths = new Monoliths(shared);
    this.terrain = new ChasmTerrain(shared);
    this.spires = new CrystalSpires(shared);
    this.leviathan = new Leviathan3D(shared);
    this.post = new PostPipeline(quality.samples);
    this.wader = new Wader((i) => this.waves.add(i), {
      plant: (e) => {
        this.pulse(e.x, e.z);
        this.ringNode(e);
        this.ringSpires(e);
        journey.plant(e);
      },
      lift: (e) => journey.lift(e),
    });
    // The small bodies first: the costly rock behind them is then never shaded.
    this.leviathan.mesh.renderOrder = -2;
    this.spires.mesh.renderOrder = -1;
    this.underwaterScene.add(this.terrain.mesh, this.monoliths.underwaterMesh, this.spires.mesh, this.leviathan.mesh);
    this.outcropScene.add(this.monoliths.mesh);
    this.scene.add(this.outcropScene, this.water.mesh, this.sky.dome);
  }

  /**
   * Compiles every shader, bakes the first sky and draws one whole frame behind the loader, so the first visible frame is complete.
   * Each stage starts only after its progress (0 to 1) has been painted.
   */
  async prepare(onProgress?: (progress: number, stage: string) => void): Promise<void> {
    const { renderer } = this;
    const begin = (progress: number, stage: string) => {
      onProgress?.(progress, stage);
      return nextFrame();
    };

    await begin(0.10, 'Shaping sky and water…');
    renderer.setRenderTarget(this.post.scene);
    const world = renderer.compileAsync(this.scene, this.camera);
    renderer.setRenderTarget(null);
    await Promise.all([world, this.sky.compile(renderer)]);

    await begin(0.32, 'Carving reflections and stone…');
    await Promise.all([
      this.underwater.compile(renderer, this.underwaterScene, this.camera), this.reflection.compile(renderer, this.outcropScene),
    ]);

    await begin(0.52, 'Stirring shallow currents…');
    await Promise.all([this.seabed.compile(renderer), ...this.waves.compile(), ...this.post.compile(renderer)]);

    await begin(0.72, 'Painting the spiral sky…');
    this.sky.prime(renderer, this.eventTime);

    await begin(0.90, 'Warming first horizon…');
    // No time passes, so no clock, foot or wave moves.
    this.frame(0, { forward: 0, right: 0, sprint: false });
    onProgress?.(1, 'Ready');
  }

  /** How fast the sky turns, meteors come and the silhouette circles. 1 = the natural pace. */
  get eventPace(): number { return this._eventPace; }

  /** Clamps to the limits of the config. A value that is not a finite number changes nothing. */
  setEventPace(pace: number): void {
    if (Number.isFinite(pace)) this._eventPace = THREE.MathUtils.clamp(pace, PACING_CONFIG.minPace, PACING_CONFIG.maxPace);
  }

  get qualityMode(): QualityMode { return this.mode; }

  /** Both modes start at full scale. The caller must call `resize` next. */
  setQualityMode(mode: QualityMode, skySize: number): void {
    this.mode = mode;
    this.renderScale = 1;
    this.sky.setSize(skySize, this.renderer, this.eventTime);
  }

  getInternalSceneSize(): [number, number] { return [this.post.scene.width, this.post.scene.height]; }
  getMsaaSamples(): number { return this.post.scene.samples; }
  getSeabedSize(): number { return this.seabed.near.target.width; }

  /** Sums every live render target in MiB. The browser's own canvas buffers and driver padding are not included. */
  estimateVramMB(): number {
    const { post, waves, seabed } = this;
    // Bracket access reads the private live targets, and the compiler still checks the names.
    const targets = [
      post.scene, ...post['down'], ...post['up'],
      ...this.sky.targets,
      ...seabed.near['targets'], ...seabed.far['targets'],
      waves['front'], waves['back'], waves.slope, ...waves['reduceTargets'],
      this.underwater.target, this.reflection.target,
    ];
    const bytes = targets.reduce((sum, target) => sum + targetBytes(target), 0);
    return Math.round((bytes / 1048576) * 10) / 10;
  }

  /** `width` and `height` are canvas pixels. */
  resize(width: number, height: number): void {
    const aspect = width / height;
    this.camera.aspect = aspect;
    // Portrait phones get a taller view, so the great galaxy still fits.
    this.camera.fov = THREE.MathUtils.lerp(82, 71, THREE.MathUtils.smoothstep(aspect, 0.55, 1.3));
    this.camera.updateProjectionMatrix();
    this.post.resize(
      Math.max(1, Math.round(width * this.renderScale)), Math.max(1, Math.round(height * this.renderScale)), width, height,
    );
    const [sceneW, sceneH] = this.getInternalSceneSize();
    this.underwater.resize(sceneW, sceneH);
    this.reflection.resize(sceneW, sceneH);
  }

  /** Set the wake after the pose: the light always climbs back to the person's own distance. */
  setCreativeState({ wakeDistance, leviathanPhase, leviathanHidden, triggerStepPulse }: CreativeOptions): void {
    const state = this.cosmicState;
    if (wakeDistance !== undefined) {
      this.reached = state.wakeDistance = Math.max(0, wakeDistance);
      CONSTELLATION_NODES.forEach(([, z], i) => { if (-z > state.wakeDistance) this.rung.delete(i); });
      for (let i = this.cleftSpiresAwake; i < CLEFT_SPIRES.length; i++) this.rungSpires.delete(i);
    }
    if (leviathanPhase !== undefined) {
      this.leviathanPhaseOverride = leviathanPhase;
      state.leviathanPhase = leviathanPhase ?? this.glidePhase;
    }
    if (leviathanHidden !== undefined) this.leviathanHidden = state.leviathanHidden = leviathanHidden === true;
    if (triggerStepPulse) this.pulse(this.wader.x, this.wader.z);
  }

  private get wakeRestPitch(): number {
    return this.camera.aspect < 1 ? WAKE_REST_PITCH.portrait : WAKE_REST_PITCH.landscape;
  }

  /** Ends the opening at once. The person stands and faces the galaxy, unless they already look around by themselves. */
  skipAwakening(): void {
    if (this.awakening.holdsGaze) this.wader.look(GALAXY_YAW, this.wakeRestPitch);
    this.awakening.finish();
  }

  /** Holds the opening at one second for a still. Null ends the opening. */
  setAwakeningTime(seconds: number | null): void {
    if (seconds === null) this.skipAwakening();
    else this.awakening.pin(seconds);
  }

  /** Turns the gaze, the lids and the ear. The body itself follows in `raise`, after the walker has placed the camera. */
  private stepAwakening(dt: number): void {
    const { awakening, wader } = this;
    const pose = awakening.step(dt, this.wakeRestPitch);
    if (awakening.holdsGaze) wader.look(pose.yaw, pose.pitch);
    else if (awakening.pitchStep) wader.look(wader.yaw, wader.pitch + awakening.pitchStep);
    this.post.setAwakening(pose.eyelidOpen, pose.focusBlur);
    this.journey.setAwakeningClarity(pose.audioClarity);
  }

  /** Lowers and tilts the camera only. The walker keeps its place, so no foot moves. */
  private raise(): void {
    if (!this.awakening.engaged) return;
    const { eyeY, roll } = this.awakening.pose;
    this.camera.position.y += eyeY - STANDING.eyeY;
    this.camera.rotation.z = roll;
    this.camera.updateMatrixWorld();
  }

  private pulse(x: number, z: number): void {
    this.cosmicState.stepOriginX = x;
    this.cosmicState.stepOriginZ = z;
    this.cosmicState.stepAge = 0;
  }

  /** The first step beside a node that has just lit up. One step rings one node at most. */
  private ringNode({ x, z }: StepEvent): void {
    const i = CONSTELLATION_NODES.findIndex(([nx, nz], n) => !this.rung.has(n)
      && -nz <= this.cosmicState.wakeDistance && Math.hypot(nx - x, nz - z) < NODE_REACH);
    if (i < 0) return;
    this.rung.add(i);
    this.journey.wakeNode(this.panTo(...CONSTELLATION_NODES[i]));
  }

  /** How many spires of the side cleft the light has reached. They stand in order, nearest first. */
  get cleftSpiresAwake(): number {
    return CLEFT_SPIRES.filter(([, z]) => -z <= this.cosmicState.wakeDistance + SPIRE_LEAD).length;
  }

  /** A step beside the cleft sounds every spire that has woken since the last one. The sound engine spaces them out. */
  private ringSpires({ x, z }: StepEvent): void {
    if (-this.wader.z < CLEFT_WALK.from || -this.wader.z > CLEFT_WALK.to) return;
    for (let i = 0; i < this.cleftSpiresAwake; i++) {
      const [sx, sz] = CLEFT_SPIRES[i];
      if (this.rungSpires.has(i) || Math.hypot(sx - x, sz - z) > SPIRE_REACH) continue;
      this.rungSpires.add(i);
      this.journey.wakeSpire(i, THREE.MathUtils.clamp(this.panTo(sx, sz), SPIRE_PAN.min, SPIRE_PAN.max));
    }
  }

  /** -1 = left of the gaze, 1 = right. A place underfoot is centred. */
  private panTo(x: number, z: number): number {
    const { wader } = this, dx = x - wader.x, dz = z - wader.z;
    return (dx * Math.cos(wader.yaw) - dz * Math.sin(wader.yaw)) / Math.max(Math.hypot(dx, dz), 4);
  }

  private stepJourney(dt: number): void {
    const { wader, cosmicState: state } = this;
    state.time = this.time;
    this.reached = Math.max(this.reached, -wader.z);
    state.wakeDistance = THREE.MathUtils.damp(state.wakeDistance, this.reached, 1 / WAKE_EASE, dt);
    if (this.reached >= SHOAL.startD) this.glidePhase += PACING_CONFIG.leviathanGlideRate * this._eventPace * dt;
    state.leviathanPhase = this.leviathanPhaseOverride ?? this.glidePhase;
    state.leviathanHidden = this.leviathanHidden;

    const abyss = Math.hypot(ABYSS.x - wader.x, ABYSS.z - wader.z);
    const { x, z } = leviathanPose(state.leviathanPhase);
    this.journey.setEnvironment(
      proximity(abyss, ABYSS.radius * 0.6, ABYSS.radius + 20),
      this.leviathanHidden ? 0 : proximity(Math.hypot(x - wader.x, z - wader.z), 8, 30),
      this.panTo(x, z),
    );
  }

  frame(realDt: number, input: MoveInput): void {
    const dt = Math.min(realDt, 0.1) * this.timeScale;
    this.time += dt;
    this.eventTime += dt * this._eventPace;
    this.renderer.info.reset();
    // A step in this frame starts its pulse at age 0.
    this.cosmicState.stepAge = Math.min(this.cosmicState.stepAge + dt, STEP_IDLE);
    this.stepAwakening(dt);
    this.wader.update(dt, input);
    this.wader.applyTo(this.camera, dt);
    this.raise();
    this.stepJourney(dt);
    this.sky.update(this.renderer, this.time, this._eventPace, this.eventTime);
    this.seabed.update(this.renderer, this.wader.x, this.wader.z);
    this.waves.update(dt, this.wader.x, this.wader.z, this.wader.moving, this.seabed);
    this.water.update(this.camera.position, this.waves, this.cosmicState);
    this.leviathan.update(this.cosmicState);
    this.underwater.render(this.renderer, this.camera, this.underwaterScene);
    this.reflection.render(this.renderer, this.camera, this.outcropScene);

    const target = this.post.scene;
    updateViewRays(this.camera, target.width, target.height);
    this.renderer.setRenderTarget(target);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, this.camera);
    this.post.render(this.renderer);
  }

  dispose(): void {
    this.sky.dispose();
    this.seabed.dispose();
    this.waves.dispose();
    this.water.dispose();
    this.monoliths.dispose();
    this.terrain.dispose();
    this.spires.dispose();
    this.leviathan.dispose();
    this.underwater.dispose();
    this.reflection.dispose();
    this.post.dispose();
  }
}

import type { Controls } from './controls/Controls';
import type { FrameMeter } from './core/FrameMeter';
import { leviathanPose } from './core/cosmicState';
import type { CreativeOptions, Experience, QualityMode } from './Experience';
import { bedAt } from './world/bathymetry';
import type { MoveInput } from './world/Wader';

interface Sources {
  world: Experience;
  controls: Controls;
  meter: FrameMeter;
  status(): { ready: boolean; entered: boolean; paused: boolean; muted: boolean; viewport: [number, number, number] };
  limits: { texture: number; cube: number; renderbuffer: number };
  enter(): void;
  setQualityMode(mode: QualityMode): void;
  /** Without it the hook sets the pace of the world directly. */
  setEventPace?: (pace: number) => void;
}

/** `window.__COSMIC_OCEAN__`: read state and drive the scene in tests. Angles are radians. Pitch below zero looks down. */
export function installTestHook({
  world, controls, meter, status, limits, enter, setQualityMode, setEventPace = (pace) => world.setEventPace(pace),
}: Sources): void {
  const params = new URLSearchParams(window.location.search);
  if (params.get('freezeSky') === '1') world.sky.freezeUpdates = true;
  if (params.get('noReadback') === '1') world.waves.readbackEnabled = false;

  const gl = world.renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const rendererInfo = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;

  const hook = {
    getState() {
      const { wader, waves, sky, camera, renderer } = world;
      const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      return {
        ...status(),
        fps: meter.average ? 1000 / meter.average : 0,
        frameTimeMs: meter.last,
        avgFrameTimeMs: meter.average,
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        jsHeapMB: memory ? memory.usedJSHeapSize / 1048576 : null,
        playerPos: [wader.x, camera.position.y, wader.z] as [number, number, number],
        yaw: wader.yaw,
        pitch: wader.pitch,
        speed: wader.speed,
        waterDepth: wader.depth,
        peakWaveHeight: waves.peakHeight,
        ripplesActive: wader.moving || waves.peakHeight > 1e-4,
        skyCubeUpdates: sky.updates,
        time: world.time,
        running: controls.running,
        eventPace: world.eventPace,
        renderScale: world.renderScale,
        qualityMode: world.qualityMode,
        internalSceneSize: world.getInternalSceneSize(),
        outputBufferSize: [renderer.domElement.width, renderer.domElement.height] as [number, number],
        skyCubeSize: sky.size,
        seabedSize: world.getSeabedSize(),
        msaaSamples: world.getMsaaSamples(),
        estimatedVramMB: world.estimateVramMB(),
        maxTextureSize: limits.texture,
        maxCubeMapSize: limits.cube,
        maxRenderbufferSize: limits.renderbuffer,
        fovDeg: camera.fov,
        webgl2,
        rendererInfo,
      };
    },
    enterExperience: enter,
    setQualityMode(mode: QualityMode) {
      if (mode !== 'maximum' && mode !== 'adaptive') throw new TypeError(`Unknown quality mode: ${mode}`);
      setQualityMode(mode);
    },
    setPose(pose: { x?: number; z?: number; yaw?: number; pitch?: number }) {
      const { wader } = world;
      controls.clearLook();
      world.skipAwakening();
      wader.place(pose.x ?? wader.x, pose.z ?? wader.z);
      wader.look(pose.yaw ?? wader.yaw, pose.pitch ?? wader.pitch);
    },
    setMoveInput(input: Partial<MoveInput> = {}) {
      controls.scripted = { forward: input.forward ?? 0, right: input.right ?? 0, sprint: input.sprint ?? false };
    },
    clearWaves: () => world.waves.clear(),
    setTimeScale(scale: number) {
      world.timeScale = Math.max(0, scale);
    },
    /** The pace of the sky, the meteors and the silhouette. The world clamps it to its limits. */
    setEventPace(pace: number) {
      if (!Number.isFinite(pace)) throw new TypeError(`Not a finite number: ${pace}`);
      setEventPace(pace);
    },
    setRunning(on: boolean) {
      controls.setRunning(Boolean(on));
    },
    setDiagnostics(opts: { freezeSky?: boolean; readbackEnabled?: boolean } = {}) {
      if (typeof opts.freezeSky === 'boolean') world.sky.freezeUpdates = opts.freezeSky;
      if (typeof opts.readbackEnabled === 'boolean') world.waves.readbackEnabled = opts.readbackEnabled;
    },
    showMeteor(slot: number | null, age?: number) {
      world.sky.showMeteor(slot, age);
    },
    /** Call it after `setPose`: the wake climbs back to the person's own distance. */
    setCreativeState(opts: CreativeOptions = {}) {
      for (const value of [opts.wakeDistance, opts.leviathanPhase]) {
        if (value != null && !Number.isFinite(value)) throw new TypeError(`Not a finite number: ${value}`);
      }
      world.setCreativeState(opts);
    },
    getCreativeState() {
      const { wakeDistance, stepAge, leviathanPhase } = world.cosmicState;
      return {
        wakeDistance, stepAge, leviathanPhase,
        leviathanHidden: world.leviathanHidden,
        /** World place, heading, bank and distance from the overlook. */
        leviathan: leviathanPose(leviathanPhase),
        cleftSpiresAwake: world.cleftSpiresAwake,
      };
    },
    /** Holds the opening at one second (0 to 7.5) for a still. Null ends the opening. `setPose` also ends it. */
    setAwakeningTime(seconds: number | null) {
      if (seconds !== null && !Number.isFinite(seconds)) throw new TypeError(`Not a finite number: ${seconds}`);
      world.setAwakeningTime(seconds);
    },
    getAwakeningState() {
      const { active, pinnedTime, pose } = world.awakening;
      return { active, pinnedTime, ...pose };
    },
    getBedAt(x?: number, z?: number) {
      return bedAt(x ?? world.wader.x, z ?? world.wader.z);
    },
  };
  Object.assign(window, { __COSMIC_OCEAN__: hook });
}

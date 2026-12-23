import * as THREE from 'three';
import { AudioEngine } from './audio/AudioEngine';
import { Controls } from './controls/Controls';
import { FrameMeter, ResolutionGovernor } from './core/FrameMeter';
import { Experience, type QualityMode } from './Experience';
import './styles.css';
import { installTestHook } from './telemetry';
import { GALAXY_YAW } from './world/Awakening';

type State = 'loading' | 'ready' | 'playing' | 'paused' | 'failed';

/** The core of the great galaxy and its mirror twin are both in view. */
const SPAWN = { yaw: GALAXY_YAW, pitch: 0.03 };
const REST_PITCH = { landscape: -0.04, portrait: 0 };
const GLIDE_S = 2.2;
/** A hand still drifts a little after the click on Enter. Only a net turn above this (radians) is a wish to look. */
const LOOK_INTENT = 0.05;
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = element<HTMLCanvasElement>('view');
const cover = element('cover');
const title = element('title');
const enterButton = element<HTMLButtonElement>('enter');
const muteButton = element<HTMLButtonElement>('mute');
const qualityButton = element<HTMLButtonElement>('quality');

/** Keeps the screen on during play. A refusal is normal (low battery, old browser). */
let wakeLock: WakeLockSentinel | undefined;
async function keepAwake(on: boolean): Promise<void> {
  try {
    if (on) {
      const lock = await navigator.wakeLock?.request('screen');
      // The grant can arrive after a pause, or twice.
      if (state === 'playing' && !wakeLock) wakeLock = lock;
      else await lock?.release();
    } else {
      const held = wakeLock;
      wakeLock = undefined;
      await held?.release();
    }
  } catch { /* the scene works without it */ }
}

let state: State = 'loading';
function show(next: State): void {
  state = next;
  void keepAwake(next === 'playing');
  document.body.dataset.state = next;
  cover.inert = next === 'playing';
  title.textContent = next === 'paused' ? 'Paused' : next === 'failed' ? 'No 3D' : 'The Cosmic Ocean';
  enterButton.textContent = { loading: 'Loading', ready: 'Enter', playing: 'Enter', paused: 'Resume', failed: 'Reload' }[next];
  enterButton.disabled = next === 'loading';
}

function createRenderer(): THREE.WebGLRenderer | null {
  try {
    // The scene resolves its own MSAA target, so the canvas needs no second copy.
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' });
    // Without renderable half floats there is no wave solver and no HDR sky.
    if (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float')) return renderer;
    renderer.dispose();
  } catch { /* WebGL 2 is not available */ }
  return null;
}

/** `?quality=maximum` (or `max`) and `?quality=adaptive` override the choice made from the hardware. */
function requestedQuality(): QualityMode | null {
  const wanted = new URLSearchParams(location.search).get('quality')?.toLowerCase();
  if (wanted === 'maximum' || wanted === 'max') return 'maximum';
  return wanted === 'adaptive' ? 'adaptive' : null;
}

/** `?skipIntro=1` starts on the feet, without the opening. */
const skipIntro = new URLSearchParams(location.search).get('skipIntro') === '1';

async function start(renderer: THREE.WebGLRenderer): Promise<void> {
  const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
  const gl = renderer.getContext();
  const limits = {
    texture: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    cube: gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE) as number,
    renderbuffer: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
  };
  const maxDim = Math.min(limits.texture, limits.renderbuffer);
  const capable = !phone && limits.cube >= 4096 && limits.texture >= 8192;
  const skySizeFor = (mode: QualityMode) =>
    Math.min(mode === 'maximum' ? (phone ? 1024 : 2048) : (phone ? 768 : 1024), limits.cube);
  const firstMode = requestedQuality() ?? (capable ? 'maximum' : 'adaptive');
  const audio = new AudioEngine();
  const world = new Experience(renderer, {
    mode: firstMode,
    skySize: skySizeFor(firstMode),
    seabedSize: phone ? 768 : 1024,
    samples: Math.min(4, renderer.capabilities.maxSamples),
  }, audio);
  const meter = new FrameMeter();
  world.wader.look(SPAWN.yaw, SPAWN.pitch);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const applyCalm = () => {
    world.wader.bob = !calm.matches;
    if (calm.matches) world.skipAwakening();
  };
  calm.addEventListener('change', applyCalm);
  applyCalm();

  const viewport: [number, number, number] = [0, 0, 1];
  // Resizing clears the canvas, so it happens inside the frame that redraws it.
  let stale = false;
  let seenDpr = 1;
  const resize = () => {
    stale = false;
    // The exact box, not the rounded client size: at 175% scaling that would miss the native size by a pixel.
    const box = canvas.getBoundingClientRect();
    const width = Math.max(1, box.width), height = Math.max(1, box.height);
    seenDpr = window.devicePixelRatio || 1;
    const wanted = world.qualityMode === 'maximum' ? seenDpr : Math.min(seenDpr, 2);
    const dpr = Math.min(wanted, maxDim / width, maxDim / height);
    viewport.splice(0, 3, Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight), dpr);
    renderer.setSize(Math.max(1, Math.round(width * dpr)), Math.max(1, Math.round(height * dpr)), false);
    world.resize(canvas.width, canvas.height);
  };
  const governor = new ResolutionGovernor(meter, (scale) => {
    world.renderScale = scale;
    stale = true;
  });
  /** Milliseconds since loading or the last quality change. */
  let governed = 0;

  const labelQuality = () => {
    const maximum = world.qualityMode === 'maximum';
    qualityButton.textContent = maximum ? 'Quality: Max' : 'Quality: Adaptive';
    qualityButton.setAttribute('aria-pressed', String(maximum));
  };
  const setQualityMode = (mode: QualityMode) => {
    if (mode === world.qualityMode) return;
    world.setQualityMode(mode, skySizeFor(mode));
    governor.reset();
    governed = 0;
    resize();
    labelQuality();
  };
  labelQuality();

  let entered = false;
  const play = (viaMouse: boolean) => {
    if (state === 'loading' || state === 'failed' || state === 'playing') return;
    entered = true;
    show('playing');
    audio.setPaused(false);
    controls.start(viaMouse);
  };
  const pause = () => {
    if (state !== 'playing') return;
    show('paused');
    controls.stop();
    audio.setPaused(true);
    enterButton.focus({ preventScroll: true });
  };
  const mute = () => {
    audio.setMuted(!audio.muted);
    muteButton.textContent = audio.muted ? 'Unmute' : 'Mute';
    muteButton.setAttribute('aria-pressed', String(audio.muted));
  };
  const controls = new Controls(canvas, element('pad'), element('touch'), { pause, mute });

  /** The gaze settles from the landing view to the walking view. Any input ends it at once. */
  let glide: { from: number; to: number; at: number; activity: number } | null = null;
  const settleGaze = () => {
    const to = innerWidth < innerHeight ? REST_PITCH.portrait : REST_PITCH.landscape;
    if (calm.matches) world.wader.look(world.wader.yaw, to);
    else glide = { from: world.wader.pitch, to, at: 0, activity: controls.activity };
  };
  const stepGlide = (dt: number, moving: boolean) => {
    if (!glide) return;
    if (moving || state !== 'playing' || controls.activity !== glide.activity) {
      glide = null;
      return;
    }
    glide.at = Math.min(glide.at + Math.min(dt, 0.1) / GLIDE_S, 1);
    world.wader.look(world.wader.yaw, THREE.MathUtils.lerp(glide.from, glide.to, THREE.MathUtils.smootherstep(glide.at, 0, 1)));
    if (glide.at === 1) glide = null;
  };

  /** The turn that the person has asked for since the opening began, and the input count that it has seen. */
  const asked = { yaw: 0, pitch: 0, activity: 0 };
  const wake = () => {
    Object.assign(asked, { yaw: 0, pitch: 0, activity: controls.activity });
    world.awakening.start();
  };
  /** The opening gives way to a step, a real look, a key, a touch or a pause. */
  const yieldAwakening = (moving: boolean, look: { yaw: number; pitch: number }) => {
    const { awakening } = world;
    if (!awakening.active) return;
    const pressed = controls.activity !== asked.activity && !look.yaw && !look.pitch;
    asked.activity = controls.activity;
    asked.yaw += look.yaw;
    asked.pitch += look.pitch;
    const looking = Math.hypot(asked.yaw, asked.pitch) > LOOK_INTENT;
    if (moving || looking || pressed || state !== 'playing') awakening.release();
    if (looking) awakening.settles = false;
  };

  let pointerType = 'mouse';
  cover.addEventListener('pointerdown', (e) => { pointerType = e.pointerType; });
  cover.addEventListener('click', (e) => {
    if (state !== 'ready' && state !== 'paused') return;
    audio.unlock();
    if (e.target === muteButton) {
      mute();
      return;
    }
    if (e.target === qualityButton) {
      setQualityMode(world.qualityMode === 'maximum' ? 'adaptive' : 'maximum');
      return;
    }
    // detail is 0 for a keyboard press on the button.
    const touch = e.detail > 0 && pointerType !== 'mouse';
    const arriving = !entered;
    play(!touch);
    if (touch) controls.hintTouch();
    // Only a visitor's own entry moves the camera. The test hook never does.
    if (arriving) {
      if (skipIntro || calm.matches) settleGaze();
      else wake();
    }
  });
  element('hold').addEventListener('click', pause);
  document.addEventListener('visibilitychange', () => {
    audio.setHidden(document.hidden);
    if (document.hidden) pause();
  });
  // A phone call can leave the sound interrupted until the next touch.
  for (const type of ['pointerdown', 'pageshow', 'focus']) addEventListener(type, () => audio.wake());

  let ready = false;
  installTestHook({
    world, controls, meter, limits, setQualityMode,
    status: () => ({ ready, entered, paused: state === 'paused', muted: audio.muted, viewport: [...viewport] }),
    enter: () => play(false),
  });

  resize();
  new ResizeObserver(() => { stale = true; }).observe(canvas);
  await world.prepare();

  let before = performance.now();
  let wading = false;
  renderer.setAnimationLoop((now) => {
    const ms = Math.max(now - before, 0);
    before = now;
    if (ms > 0) meter.add(ms);
    if (stale || (window.devicePixelRatio || 1) !== seenDpr) resize();
    const move = controls.read();
    const moving = move.forward !== 0 || move.right !== 0;
    stepGlide(ms / 1000, moving);
    const look = controls.takeLook(ms / 1000);
    yieldAwakening(moving, look);
    if (look.yaw || look.pitch) world.wader.look(world.wader.yaw + look.yaw, world.wader.pitch + look.pitch);
    world.frame(ms / 1000, move);
    if (wading !== world.wader.moving) audio.setWading((wading = world.wader.moving));
    if (!ready) {
      ready = true;
      show('ready');
    }
    // Maximum never lowers the resolution. Loading hitches must not count as a slow device.
    if ((governed += ms) > 4000 && world.qualityMode === 'adaptive') governor.update(ms);
  });
}

const renderer = createRenderer();
enterButton.addEventListener('click', () => { if (state === 'failed') location.reload(); });
if (renderer) {
  canvas.addEventListener('webglcontextlost', () => {
    renderer.setAnimationLoop(null);
    show('failed');
  });
  start(renderer).catch((error) => {
    console.error(error);
    show('failed');
  });
} else show('failed');

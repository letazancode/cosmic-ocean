/**
 * The opening of the scene. The person wakes low in the shallows, blinks twice, sits up, looks about and stands.
 * This file holds only the timing. It touches no camera, no shader and no sound.
 */

/** One moment of the waking body. Metres and radians. Positive yaw turns left. */
export interface WakePose {
  eyeY: number;
  roll: number;
  yaw: number;
  pitch: number;
  /** 0 = closed, 1 = fully open. */
  eyelidOpen: number;
  /** 0 = sharp, 1 = the soft sight of a person who wakes. */
  focusBlur: number;
  /** 0 = muffled, 1 = the full sound. */
  audioClarity: number;
}

/** Faces the great galaxy, 3 degrees left of north. The opening begins and ends here. */
export const GALAXY_YAW = 0.052;
export const AWAKENING_S = 7.5;
/** How long the person's own control takes over an opening that has not ended. */
export const RELEASE_S = 0.35;

const DEG = Math.PI / 180;
const STAND_Y = 1.65;
/** The body stands. This pose changes nothing in the picture or the sound. */
export const STANDING: Readonly<WakePose> = {
  eyeY: STAND_Y, roll: 0, yaw: GALAXY_YAW, pitch: 0, eyelidOpen: 1, focusBlur: 0, audioClarity: 1,
};

type Key = readonly [time: number, value: number];

/**
 * A smooth curve through every key (Fritsch and Carlson). It never passes beyond two neighbours and it rests at each
 * turning point, so a lid cannot open too far and the head cannot swing past its mark.
 */
function track(keys: readonly Key[]): (t: number) => number {
  const last = keys.length - 1;
  const rise = keys.slice(1).map(([t, v], i) => (v - keys[i][1]) / (t - keys[i][0]));
  const slope = keys.map((_, i) => {
    if (i === 0 || i === last || rise[i - 1] * rise[i] <= 0) return 0;
    const before = keys[i][0] - keys[i - 1][0], after = keys[i + 1][0] - keys[i][0];
    const a = 2 * after + before, b = after + 2 * before;
    return (a + b) / (a / rise[i - 1] + b / rise[i]);
  });
  return (t) => {
    if (t <= keys[0][0]) return keys[0][1];
    if (t >= keys[last][0]) return keys[last][1];
    const i = keys.findIndex(([end]) => t < end) - 1;
    const [t0, v0] = keys[i], [t1, v1] = keys[i + 1], span = t1 - t0, u = (t - t0) / span;
    return v0 + (v1 - v0) * u * u * (3 - 2 * u) + span * u * (1 - u) * (slope[i] * (1 - u) - slope[i + 1] * u);
  };
}

const LOW_HZ = 320, FULL_HZ = 20000;
/** The place of a low-pass frequency on the scale of `audioClarity`. */
const clarityOf = (hz: number) => Math.log(hz / LOW_HZ) / Math.log(FULL_HZ / LOW_HZ);

// A dark hush, a heavy half blink, a short close, then the eyes stay open.
const lids = track([[0, 0], [0.45, 0.06], [1.2, 0.50], [1.65, 0.56], [2.25, 0.08], [2.85, 0.62], [3.35, 0.96], [3.85, 1]]);
const blur = track([[0, 1], [0.45, 0.78], [1.65, 0.55], [2.25, 0.65], [2.85, 0.28], [3.35, 0.05], [3.85, 0]]);
const clarity = track([[0, 0], [0.45, 0], [1.65, clarityOf(900)], [2.25, clarityOf(550)], [3.85, 1]]);
// Head lift, sit up, stand up. The body rises a little too far, then its weight settles.
const eye = track([[2.8, 0.36], [3.9, 0.58], [5.1, 1.12], [6.35, 1.662], [6.9, 1.643], [AWAKENING_S, STAND_Y]]);
const roll = track([[2.8, 14 * DEG], [3.9, 5 * DEG], [5.1, 0]]);
const pitch = track([[2.8, 0.38], [3.9, 0.27], [5.1, 0.06], [6.8, 0]]);
/** 0 = the sit-up gaze, 1 = the resting gaze of the person who stands. */
const rested = track([[5.1, 0], [6.8, 1]]);
// "Where am I?": left over the sea and the stones, right along the horizon, then back to the galaxy.
const yaw = track([[3.4, GALAXY_YAW], [4.85, 0.33], [5.1, 0.34], [6.3, -0.22], [AWAKENING_S, GALAXY_YAW]]);

/** The body `t` seconds after it begins to wake. `restPitch` is the gaze of the person who stands. */
export function wakePose(t: number, restPitch: number): WakePose {
  return {
    eyeY: eye(t), roll: roll(t), yaw: yaw(t), pitch: pitch(t) + restPitch * rested(t),
    eyelidOpen: lids(t), focusBlur: blur(t), audioClarity: clarity(t),
  };
}

/** How much brighter the first starlight looks to an eye that comes out of the dark. */
const IRIS_GAIN = 0.08;
/**
 * The exposure of the waking eye. The pupil is wide after the dark, so the picture swells as the lids part, then the iris closes to its
 * resting width. It follows the lids, so the blink breathes too. It is exactly 1 on closed lids and from 0.999 open.
 */
export function irisExposure(eyelidOpen: number): number {
  if (eyelidOpen <= 0 || eyelidOpen >= 0.999) return 1;
  const ramp = (from: number, to: number) => ease(Math.min(Math.max((eyelidOpen - from) / (to - from), 0), 1));
  return 1 + IRIS_GAIN * ramp(0, 0.35) * (1 - ramp(0.5, 0.999));
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const ease = (u: number) => u * u * (3 - 2 * u);

/** Runs the opening once, pins it for a still, or gives the body to the person early. */
export class Awakening {
  /** A test holds the opening at this second. */
  pinnedTime: number | null = null;
  /** The opening runs, or control passes to the person. */
  active = false;
  /** While control passes, the gaze sinks to rest. Set it to false as soon as the person looks around. */
  settles = true;
  /** How far the gaze sinks in this frame. */
  pitchStep = 0;

  private at = 0;
  /** Seconds since the person took over, or null. */
  private released: number | null = null;
  private pitchAtRelease = 0;
  private current: WakePose = { ...STANDING };

  /** The pose moves the camera, the lids and the sound. */
  get engaged(): boolean { return this.active || this.pinnedTime !== null; }
  /** The opening runs by itself and the person has not taken over. */
  get playing(): boolean { return this.active && this.pinnedTime === null && this.released === null; }
  /** The opening also turns the gaze. */
  get holdsGaze(): boolean { return this.playing || this.pinnedTime !== null; }
  get pose(): Readonly<WakePose> { return this.current; }

  start(): void {
    this.finish();
    this.active = true;
    this.at = 0;
    this.current = wakePose(0, 0);
    this.settles = true;
  }

  release(): void {
    if (!this.playing) return;
    this.released = 0;
    this.pitchAtRelease = this.current.pitch;
  }

  pin(seconds: number): void {
    this.finish();
    this.pinnedTime = Math.min(Math.max(seconds, 0), AWAKENING_S);
  }

  /** The person stands and is awake, at once. */
  finish(): void {
    this.active = false;
    this.pinnedTime = this.released = null;
    this.pitchStep = 0;
    this.current = { ...STANDING };
  }

  step(dt: number, restPitch: number): Readonly<WakePose> {
    this.pitchStep = 0;
    if (this.pinnedTime !== null) return (this.current = wakePose(this.pinnedTime, restPitch));
    if (!this.active) return this.current;
    if (this.at >= AWAKENING_S || (this.released ?? 0) >= RELEASE_S) {
      this.finish();
      return this.current;
    }
    this.at = Math.min(this.at + dt, AWAKENING_S);
    const pose = wakePose(this.at, restPitch);
    if (this.released === null) return (this.current = pose);

    // The body still moves under the blend, so nothing stops short when the person takes over.
    const before = ease(this.released / RELEASE_S);
    this.released = Math.min(this.released + dt, RELEASE_S);
    const k = ease(this.released / RELEASE_S);
    if (this.settles) this.pitchStep = (restPitch - this.pitchAtRelease) * (k - before);
    return (this.current = {
      ...pose,
      eyeY: mix(pose.eyeY, STANDING.eyeY, k),
      roll: mix(pose.roll, 0, k),
      eyelidOpen: mix(pose.eyelidOpen, 1, k),
      focusBlur: mix(pose.focusBlur, 0, k),
      audioClarity: mix(pose.audioClarity, 1, k),
    });
  }
}

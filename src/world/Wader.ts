import * as THREE from 'three';
import { MOVEMENT_CONFIG } from '../config';
import type { Impulse } from '../water/WaveField';
import { bedAt, type Bed, waterDepth } from './bathymetry';
import { pushOutOfSeaStack } from './Monoliths';

export interface MoveInput { forward: number; right: number; sprint: boolean }
/** `x` and `z` are where the foot is, in metres. `speed` is how hard the leg drives the water (`wakeSpeed`), in m/s. */
export interface StepEvent { side: -1 | 1; speed: number; depth: number; strength: number; bed: Bed; x: number; z: number }
export interface GaitListener { plant(e: StepEvent): void; lift(e: StepEvent): void }
/** Also hears the places that the person passes. Pans run from -1 (left of the gaze) to 1 (right). */
export interface JourneyListener extends GaitListener {
  wakeNode(pan: number): void;
  /** Proximities are 0 (far) to 1 (here). Called on every frame. */
  setEnvironment(abyssProximity: number, leviathanProximity: number, leviathanPan: number): void;
}

const EYE = MOVEMENT_CONFIG.eyeHeight;
const WALK = { speed: MOVEMENT_CONFIG.walkSpeed, stride: MOVEMENT_CONFIG.walkStride };   // 1.72 steps/s
const FAST = { speed: MOVEMENT_CONFIG.runSpeed, stride: MOVEMENT_CONFIG.runStride };     // 2.57 steps/s
const FOOT_SIDE = 0.20;
const PITCH_LIMIT = 1.5;
/** One pulse of the moving shin, in seconds. Fixed, so the wake is the same at every display rate. */
const SHIN_PULSE = 1 / 60;
/** When the outer leg chops the wake of a turn, as parts of a step, and the heading range of each chop in degrees. */
const CHOPS = [{ at: 0.26, from: 50, to: 80 }, { at: 0.76, from: 110, to: 145 }];
const DEG = Math.PI / 180;
/**
 * Drops that the toe flicks ahead in a step: how many, how far (m), when they land (s), how hard. The first step from rest kicks more of them
 * across the water that a level gaze sees, 2 to 4.5 m ahead, and the near ones land first. That water would else stay flat for a second.
 */
const FLICK = { count: [3, 5], near: 0.9, span: 2.5, strength: [20, 28] } as const;
const OPENING = { count: 11, near: 2.0, span: 2.5, due: 0.05, spread: 0.23, strength: [28, 35] } as const;

interface Point { x: number; z: number }
/** What makes one step differ from the next. */
interface Step { side: number; ahead: number; tempo: number; force: number; fan: [number, number]; sway: number }
type Splash = Point & { due: number; radius: number; strength: number };

/** The person in the water: position, gaze, and a two-legged gait that disturbs the surface. */
export class Wader {
  x = 0;
  z = 0;
  yaw = 0;
  pitch = 0;
  speed = 0;
  depth = waterDepth(0, 0);
  bob = true;
  moving = false;

  private vx = 0;
  private vz = 0;
  /** 0 = the swing foot leaves the floor, 1 = it lands. */
  private phase = 0;
  private swing: -1 | 1 = 1;
  private dirX = 0;
  private dirZ = -1;
  private lift = 0;

  /** Where each sole stands on the floor: left, right. */
  private readonly soles: [Point, Point] = [{ x: 0, z: 0 }, { x: 0, z: 0 }];
  private step: Step = { side: 0, ahead: 0, tempo: 1, force: 1, fan: [30, 30], sway: 0 };
  /** Drops in the air. */
  private splashes: Splash[] = [];
  private shinLag = 0;
  private seenYaw = 0;
  /** Smoothed turn, in radians per second. Positive turns left. */
  private turn = 0;
  private seed = 0x5ea57a2;

  constructor(private readonly disturb: (i: Impulse) => void, private readonly gait: GaitListener) {}

  look(yaw: number, pitch: number): void {
    this.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    this.pitch = THREE.MathUtils.clamp(pitch, -PITCH_LIMIT, PITCH_LIMIT);
  }

  place(x: number, z: number): void {
    if (x === this.x && z === this.z) return;
    this.x = x;
    this.z = z;
    this.depth = waterDepth(x, z);
    this.splashes = [];
    this.stand();
  }

  update(dt: number, input: MoveInput): void {
    const length = Math.max(1, Math.hypot(input.forward, input.right));
    const f = input.forward / length, r = input.right / length;
    const pace = input.sprint ? FAST : WALK;
    // Thicker water is slower to push through.
    const top = pace.speed * THREE.MathUtils.clamp(1 - (this.depth - 0.15) * 0.9, 0.86, 1.06);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const tx = (r * cos - f * sin) * top, tz = (-r * sin - f * cos) * top;
    const ease = 1 - Math.exp(-dt / (tx || tz ? MOVEMENT_CONFIG.accelSeconds : MOVEMENT_CONFIG.decelSeconds));
    this.vx += (tx - this.vx) * ease;
    this.vz += (tz - this.vz) * ease;
    this.speed = Math.hypot(this.vx, this.vz);
    if (!tx && !tz && this.speed < 0.012) this.vx = this.vz = this.speed = 0;

    this.x += this.vx * dt;
    this.z += this.vz * dt;
    if (this.speed > 0) {
      this.collide();
      this.depth = waterDepth(this.x, this.z);
      if (this.speed > 0.05) {
        this.dirX = this.vx / this.speed;
        this.dirZ = this.vz / this.speed;
      }
    }
    this.follow(dt);
    this.walk(dt, tx !== 0 || tz !== 0, pace.stride);
  }

  /** Solid stone stops the part of the motion that goes into it, so the walker slides along the cliff. A placed pose stays until it moves. */
  private collide(): void {
    const push = pushOutOfSeaStack(this.x, this.z, MOVEMENT_CONFIG.playerRadius);
    if (!push.hit) return;
    this.x = push.x;
    this.z = push.z;
    const inward = this.vx * push.nx + this.vz * push.nz;
    if (inward >= 0) return;
    this.vx -= inward * push.nx;
    this.vz -= inward * push.nz;
    this.speed = Math.hypot(this.vx, this.vz);
  }

  private follow(dt: number): void {
    const change = Math.atan2(Math.sin(this.yaw - this.seenYaw), Math.cos(this.yaw - this.seenYaw));
    this.seenYaw = this.yaw;
    if (dt <= 0) return;
    // A larger change in one frame is a placed camera, not a person who turns.
    const rate = Math.abs(change) < 0.6 ? THREE.MathUtils.clamp(change / dt, -2.5, 2.5) : 0;
    this.turn += (rate - this.turn) * (1 - Math.exp(-dt / 0.12));
  }

  /** Repeatable chance from `low` to `high`, so that a scripted walk can be compared with itself. */
  private chance(low: number, high: number): number {
    this.seed = (this.seed + 0x6d2b79f5) | 0;
    let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return low + (high - low) * (((t ^ (t >>> 14)) >>> 0) / 4294967296);
  }

  /** The travel direction, turned left by `heading` radians. */
  private toward(heading: number): { dx: number; dz: number } {
    const cos = Math.cos(heading), sin = Math.sin(heading);
    return { dx: this.dirX * cos + this.dirZ * sin, dz: this.dirZ * cos - this.dirX * sin };
  }

  /** A point beside the body. `heading` turns it away from the travel direction. */
  private beside(side: number, ahead: number, heading = 0): Point {
    const { dx, dz } = this.toward(heading);
    return { x: this.x + dx * ahead - dz * side, z: this.z + dz * ahead + dx * side };
  }

  /** 0 = straight ahead, 1 = a clear turn. */
  private get turning(): number {
    return THREE.MathUtils.smoothstep(Math.abs(this.turn), 0.08, 0.3);
  }

  /** The speed that the water and the ear feel. Past 1.45 m/s the leg cuts through, so a run stirs the water a little more and not many times more. */
  private get wakeSpeed(): number {
    return Math.min(this.speed, 1.45) + 0.18 * Math.max(this.speed - 1.45, 0);
  }

  private stand(): void {
    this.soles[0] = this.beside(-FOOT_SIDE, 0);
    this.soles[1] = this.beside(FOOT_SIDE, 0);
  }

  private get sole(): 0 | 1 {
    return this.swing < 0 ? 0 : 1;
  }

  private event(strength: number, at: Point): StepEvent {
    const bed = bedAt(this.x, this.z);
    return { side: this.swing, speed: this.wakeSpeed, depth: bed.h, strength, bed, x: at.x, z: at.z };
  }

  private walk(dt: number, wants: boolean, pace: number): void {
    if (!this.moving) {
      if (!wants || this.speed < 0.06) return;
      this.moving = true;
      this.stand();
      this.phase = 0.35;          // the first step starts from standing, so it is shorter
      this.leave(pace, true);
    }
    if (!wants && this.speed < 0.3) {
      this.settle();
      return;
    }
    const stride = pace * this.step.tempo;
    const before = this.phase;
    this.phase += (this.speed / stride) * dt;

    // While the body turns, the foot lands further round the arc.
    const left = Math.max(1 - this.phase, 0);
    const arc = THREE.MathUtils.clamp(this.turn * left * stride / Math.max(this.speed, 0.3) * 0.5, -0.5, 0.5);
    const landing = this.beside(this.swing * FOOT_SIDE + this.step.side, stride * (0.5 + left) + this.step.ahead, arc);

    this.shin(dt, landing);
    for (const c of CHOPS) if (before < c.at && this.phase >= c.at) this.chop(c.from, c.to);
    // Each half step of a turn twists the ankle that carries the weight.
    if (before < 0.5 && this.phase >= 0.5) this.pivot(this.soles[1 - this.sole]);
    if (before < 1 && this.phase >= 1) {
      const strength = 0.75 + 0.25 * Math.min(this.speed / WALK.speed, 1.45);
      this.soles[this.sole] = landing;
      this.plant(landing, strength * this.step.force);
      this.pivot(landing);
      this.phase -= 1;
      this.swing = -this.swing as -1 | 1;
      this.leave(pace);
    }
    this.land(dt);
  }

  /** The raised foot comes down softly beside the other one. After its ring the walker disturbs nothing. */
  private settle(): void {
    const at = this.beside(this.swing * FOOT_SIDE, 0.06);
    this.ring(at, 0.6);
    // Straight after a landing the feet are already heard to be down.
    if (this.phase > 0.12) this.gait.plant(this.event(0.5, at));
    this.splashes = [];
    this.moving = false;
    this.shinLag = 0;
    this.swing = -this.swing as -1 | 1;
  }

  /**
   * The swinging shin moves at about twice the body speed and pushes a bow wave out to each side ahead of it.
   * In a turn the two sides widen and take the lead in turn, three times a step. The wave crests then cross
   * each other. Equal pushes along one line would leave parallel stripes. The sway follows the step and not
   * the pulse count: a change on every pulse is too fast for the water and would average out.
   */
  private shin(dt: number, landing: Point): void {
    this.shinLag += dt;
    if (this.shinLag < SHIN_PULSE - 1e-6) return;
    // Pulses overlap by half, so the push per second does not depend on their number.
    const duration = this.shinLag * 2;
    this.shinLag = 0;
    const from = this.soles[this.sole], done = Math.min(this.phase, 1);
    const x = from.x + (landing.x - from.x) * done, z = from.z + (landing.z - from.z) * done;
    // Over a shoal, or in a run, the walker is as fast as the waves (1 = the same speed). The bow wave cannot leave, and piles up.
    const pace = this.speed / Math.sqrt(9.81 * this.depth), crowd = 1 - 0.5 * THREE.MathUtils.smoothstep(pace, 0.68, 0.95);
    const strength = 3.4 * this.wakeSpeed ** 2 * Math.sin(Math.PI * done) * this.step.force * crowd;
    const turning = this.turning, sway = Math.sin(2 * Math.PI * (3 * done + this.step.sway));
    this.step.fan.forEach((degrees, i) => {
      const side = i ? -1 : 1, lead = side * sway;
      const angle = THREE.MathUtils.lerp(degrees, 43.5 + 11.5 * lead, turning);   // 32 to 55 degrees in a turn
      const { dx, dz } = this.toward(side * angle * DEG);
      this.disturb({
        kind: 'dipole', x: x + dx * 0.08, z: z + dz * 0.08, radius: 0.095, dx, dz,
        strength: strength * (1 + 0.6 * lead * turning), duration,
      });
    });
  }

  /** In a turn the outer leg drags a small cross wave behind the body, at an angle to the bow wave. */
  private chop(from: number, to: number): void {
    const turning = this.turning;
    if (turning === 0) return;
    const out = Math.sign(this.turn);
    const at = this.beside(out * this.chance(0.28, 0.40), -this.chance(0.08, 0.22));
    this.disturb({
      kind: 'dipole', ...at, ...this.toward(-out * this.chance(from, to) * DEG), radius: this.chance(0.09, 0.12),
      strength: 2.7 * turning * Math.min(this.speed / WALK.speed, 1.3) * this.step.force, duration: 0.10,
    });
  }

  /** The sole presses a ring. The toe follows, ahead and outward, and its ripple breaks the ring open. */
  private plant(at: Point, strength: number): void {
    this.ring(at, strength);
    const { dx, dz } = this.toward(-this.swing * this.chance(25, 65) * DEG), reach = this.chance(0.11, 0.16);
    this.disturb({
      kind: 'drop', x: at.x + dx * reach, z: at.z + dz * reach, radius: this.chance(0.07, 0.095),
      strength: 7 * strength * this.chance(0.85, 1.15), duration: 0.03, delay: 0.025,
    });
    this.gait.plant(this.event(strength, at));
  }

  /** The rim is wide (0.30 of the radius), so a gentle push already lifts a clear, round ring. */
  private ring(at: Point, strength: number): void {
    this.disturb({ kind: 'ring', ...at, radius: this.chance(0.13, 0.165), strength: 5.6 * strength, duration: 0.05 });
  }

  /** A turn grinds the ankle: a small ring, and a push to the outside that leans the other way on each step. */
  private pivot(at: Point): void {
    const twist = Math.min(Math.abs(this.turn) / 1.4, 1);
    if (twist < 0.2) return;
    const outward = -Math.sign(this.turn) * 90 * DEG, out = this.toward(outward);
    const x = at.x + out.dx * 0.16 + this.dirX * 0.05, z = at.z + out.dz * 0.16 + this.dirZ * 0.05;
    const push = this.toward(outward + this.swing * this.chance(20, 45) * DEG);
    this.disturb({ kind: 'ring', x, z, radius: 0.12, strength: 1.6 * twist, duration: 0.09 });
    this.disturb({ kind: 'dipole', x, z, radius: 0.12, ...push, strength: 3.2 * twist, duration: 0.14 });
  }

  /** The trailing foot leaves the water. Drops fall from it a moment later. `opening`: the first step from rest. */
  private leave(stride: number, opening = false): void {
    this.step = {
      side: this.chance(-0.035, 0.035), ahead: this.chance(-0.035, 0.035),
      tempo: this.chance(0.93, 1.07), force: this.chance(0.88, 1.12),
      fan: [this.chance(22, 38), this.chance(22, 38)], sway: this.chance(0, 1),
    };
    const from = this.soles[this.sole];
    const drips = Math.floor(this.chance(2, 5));
    for (let i = 0; i < drips; i++) {
      const carried = (0.14 + i * 0.19) * stride;
      this.splashes.push({
        x: from.x + this.dirX * carried + this.chance(-0.045, 0.045),
        z: from.z + this.dirZ * carried + this.chance(-0.045, 0.045),
        radius: 0.06, strength: 2.2 * (1 - i * 0.2) * this.chance(0.8, 1.2), due: 0.22 + i * 0.075,
      });
    }
    // The toe also flicks drops forward. Their rings cross ahead of the walker, where the wake cannot reach.
    // Each flick gets its own share of the reach. It lands as two unequal drops, close in place and time, so
    // that their ripples cross. One drop alone would print a closed ring.
    const flicked = opening ? OPENING.count : Math.floor(this.chance(FLICK.count[0], FLICK.count[1]));
    const { near, span, strength: [soft, hard] } = opening ? OPENING : FLICK;
    for (let i = 0; i < flicked; i++) {
      const share = (i + this.chance(0, 1)) / flicked;
      const reach = (near + span * share) * Math.max(1, 0.7 + 0.3 * Math.min(this.speed / WALK.speed, 1.45));
      const due = opening ? OPENING.due + OPENING.spread * share : this.chance(0.2, 0.5);
      // The opening drops fall left and right in turn, so they never bunch on one side.
      const heading = opening ? (i % 2 ? 1 : -1) * this.swing * this.chance(2, 26) : this.chance(-34, 34);
      const at = this.beside(this.swing * FOOT_SIDE, reach + this.speed * due, heading * DEG);
      const strength = this.chance(soft, hard), apart = this.chance(0.12, 0.20);
      const { dx, dz } = this.toward(this.chance(-180, 180) * DEG);
      this.splashes.push(
        { ...at, radius: this.chance(0.075, 0.09), strength: 0.7 * strength, due },
        {
          x: at.x + dx * apart, z: at.z + dz * apart, radius: this.chance(0.07, 0.085),
          strength: 0.5 * strength, due: due + this.chance(0.025, 0.075),
        },
      );
    }
    this.gait.lift(this.event(1, from));
  }

  private land(dt: number): void {
    this.splashes = this.splashes.filter((s) => {
      if ((s.due -= dt) > 0) return true;
      this.disturb({ kind: 'drop', x: s.x, z: s.z, radius: s.radius, strength: s.strength, duration: 0.03 });
      return false;
    });
  }

  applyTo(camera: THREE.PerspectiveCamera, dt: number): void {
    // A small rise at mid-stance. It settles to exactly eye height at rest.
    const rise = this.moving && this.bob ? 0.016 * Math.sin(Math.PI * Math.min(this.phase, 1)) * Math.min(this.speed / WALK.speed, 1.35) : 0;
    this.lift += (rise - this.lift) * (1 - Math.exp(-dt * 9));
    if (Math.abs(this.lift) < 1e-5) this.lift = 0;
    camera.position.set(this.x, EYE + this.lift, this.z);
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
  }
}

import type { CleftListener } from '../Experience';
import type { StepEvent } from '../world/Wader';

const FADE = 0.25;
/** The mix is untouched up to `knee`, then bends softly toward `top`, about -10.2 dB, and never passes it. */
const CEILING = { knee: 0.2, top: 0.31 };
/** The ear of a person who wakes: the low-pass runs from the first frequency up to the second. */
const MUFFLED_HZ = 320, CLEAR_HZ = 20000;
const BED_LEVEL = 0.032;      // about -30 dB
const BED_DUCKED = 0.63;      // -4 dB
const SPACE = 0.25;           // send into the open space
const SPACE_DEEP = 0.34;      // the same, for a step in the deep basin

/** Partials of a struck body: frequency, level, seconds. The longest comes first. */
type Partials = [number, number, number][];
/** A breath of air: the middle of its pitch in Hz, how far and how often that sways, then the same for its level, and the tape speed. */
interface Air { hz: number; sway: number; rate: number; level: number; breath: number; pace: number; speed: number }

const CHIME_ATTACK = 0.06;
/** Glass overtones of the 48 and 72 Hz stillness: frequency, level, seconds. The faint upper three are the glass harp. */
const CHIME: Partials = [[288, 0.016, 2.2], [432, 0.010, 1.9], [576, 0.005, 1.5], [864, 0.0026, 1.2], [1296, 0.0013, 0.9], [1728, 0.0007, 0.7]];
/** One tone for each spire of the side cleft, rising toward the opening: whole multiples of the 48 Hz stillness. */
const SPIRES = [864, 960, 1152, 1296, 1440, 1728, 1920];
/** Wet mineral over a spire's tone: ratio, level, seconds. Together they peak near -40 dB, because the ear is keen up here. */
const SPIRE: Partials = [[1, 0.007, 1.6], [1.5, 0.0016, 1.1], [2.76, 0.0022, 0.7], [5.4, 0.0006, 0.35]];
const SPIRE_ATTACK = 0.018;
/** Seconds between two spires that wake on the same step. */
const SPIRE_STAGGER = 0.18;
/** Each partial of the glass is a pair, a little apart in pitch (Hz) and in place, so it beats slowly from side to side. */
const SHIMMER = { apart: 1.7, wide: 0.35 };
/** What the ground answers to a step. Basalt knocks, a salt crust rings short and thin, the deep basin hums. */
const BASALT: Partials = [[196, 0.020, 0.16], [331, 0.010, 0.10]];
const CRUST: Partials = [[1180, 0.0050, 0.09], [1830, 0.0028, 0.06]];
const HOLLOW: Partials = [[82, 0.026, 0.45], [123, 0.013, 0.34]];
const ABYSS_LEVEL = 0.03;     // about -30 dB
const DEEP_LEVEL = 0.07;      // felt more than heard: the ear is weak at 37 Hz
/** The far voice of the silhouette: frequency, level, swells per second, glide in Hz. Two voices a fifth apart, never in step. */
const CALLS: [number, number, number, number][] = [[148, 0.34, 0.041, 13], [222, 0.20, 0.029, 24]];
/** Less change than this in the surroundings is not audible. */
const NOTICEABLE = 0.01;

const between = (a: number, b: number) => a + (b - a) * Math.random();
/** 0 = open flat, 1 = the deep floor of the ring basin. */
const basin = (depth: number) => {
  const t = Math.min(Math.max((depth - 0.22) / 0.04, 0), 1);
  return t * t * (3 - 2 * t);
};

/** All sound is made here at run time. Nothing is loaded. */
export class AudioEngine implements CleftListener {
  muted = false;
  private paused = false;
  private hidden = false;
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  /** Every sound meets here. While the person wakes, `veil` muffles it on the way to the master level. */
  private ear!: GainNode;
  private veil!: BiquadFilterNode;
  private clarity = 1;
  private dry!: GainNode;
  private space!: GainNode;
  private dropSpace!: GainNode;
  private bedDuck!: GainNode;
  private abyss!: GainNode;
  private deep!: GainNode;
  private deepPan!: StereoPannerNode;
  /** The surroundings that the graph already follows: abyss, silhouette, pan. */
  private around = [0, 0, 0];
  /** The earliest time at which the next spire may sound. */
  private spireDue = 0;
  private pink!: AudioBuffer;
  private white!: AudioBuffer;

  /** Must run inside a user gesture the first time. */
  unlock(): void {
    if (!this.ctx) {
      try {
        this.build(new AudioContext({ latencyHint: 'interactive' }));
      } catch {
        return; // no audio device: the scene stays silent and fully usable
      }
    }
    this.wake();
    this.applyLevel();
  }

  /** iOS leaves the sound 'interrupted' after a call or an alarm. A refusal waits for the next touch. */
  wake(): void {
    if (!this.ctx || this.hidden || this.ctx.state === 'running' || this.ctx.state === 'closed') return;
    void this.ctx.resume().catch(() => {});
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyLevel();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.applyLevel();
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) void this.ctx?.suspend().catch(() => {});
    else this.wake();
  }

  /** The stillness returns slowly as the mirror reforms. */
  setWading(wading: boolean): void {
    if (!this.ctx) return;
    this.bedDuck.gain.setTargetAtTime(wading ? BED_DUCKED : 1, this.ctx.currentTime, wading ? 0.4 : 2.2);
  }

  /** 0 = muffled at 320 Hz, 1 = full sound. From 0.999 the filter is out of the path, so the sound is exactly the usual one. */
  setAwakeningClarity(clarity: number): void {
    const next = clarity >= 0.999 ? 1 : Math.max(clarity, 0);
    if (!this.ctx || next === this.clarity) return;
    const t = this.ctx.currentTime, wasClear = this.clarity === 1;
    this.clarity = next;
    const hz = Math.min(MUFFLED_HZ * (CLEAR_HZ / MUFFLED_HZ) ** next, this.ctx.sampleRate / 2);
    if (next === 1 || wasClear) {
      this.veil.frequency.cancelScheduledValues(t);
      this.veil.frequency.setValueAtTime(hz, t);
      // The opening begins under a silent master level and ends near 20 kHz, so neither change of path is heard.
      this.ear.disconnect();
      this.ear.connect(next === 1 ? this.master : this.veil);
    } else this.veil.frequency.setTargetAtTime(hz, t, 0.02);
  }

  /** A star under the water wakes: a breath of glass, more in the open space than at the ear. */
  wakeNode(pan: number): void {
    if (!this.audible()) return;
    this.glass(this.ctx!.currentTime + 0.01, Math.min(Math.max(pan, -1), 1) * 0.6, CHIME, CHIME_ATTACK);
  }

  /** Spire `i` of the side cleft wakes. Spires that wake on one step follow each other as a rising shimmer. */
  wakeSpire(i: number, pan: number): void {
    if (!this.audible()) return;
    const t = Math.max(this.ctx!.currentTime + 0.01, this.spireDue);
    this.spireDue = t + SPIRE_STAGGER;
    this.glass(t, pan, SPIRE.map(([ratio, level, seconds]) => [SPIRES[i] * ratio, level, seconds]), SPIRE_ATTACK);
  }

  /** Struck glass at one place, with a wide shimmer and a long tail. */
  private glass(t: number, pan: number, partials: Partials, attack: number): void {
    const ctx = this.ctx!, send = ctx.createGain();
    send.gain.value = 2.3;
    send.connect(this.space);
    for (const side of [-1, 1]) {
      const place = ctx.createStereoPanner();
      place.pan.value = Math.min(Math.max(pan + side * SHIMMER.wide, -1), 1);
      place.connect(this.dry);
      place.connect(send);
      const pair = partials.map(([f, level, seconds]): Partials[number] => [f + (side * SHIMMER.apart) / 2, level * 0.6, seconds]);
      this.strike(place, t, pair, attack, place, send);
    }
  }

  /** Rings each partial once. The first one rings longest, so it also lets go of `shared`. */
  private strike(out: AudioNode, t: number, partials: Partials, attack: number, ...shared: AudioNode[]): void {
    const ctx = this.ctx!;
    partials.forEach(([frequency, level, seconds], i) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(level * between(0.85, 1), t + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + seconds + 0.02);
      this.release(osc, gain, ...(i === 0 ? shared : []));
    });
  }

  /** Runs every frame, but only an audible change reaches the graph. Before the first touch there is no graph. */
  setEnvironment(abyssProximity: number, leviathanProximity: number, leviathanPan: number): void {
    if (!this.ctx) return;
    const next = [abyssProximity, leviathanProximity, leviathanPan];
    if (next.every((v, i) => Math.abs(v - this.around[i]) < NOTICEABLE)) return;
    this.around = next;
    const t = this.ctx.currentTime;
    this.abyss.gain.setTargetAtTime(ABYSS_LEVEL * abyssProximity, t, 1.5);
    this.deep.gain.setTargetAtTime(DEEP_LEVEL * leviathanProximity, t, 1.5);
    this.deepPan.pan.setTargetAtTime(Math.min(Math.max(leviathanPan, -1), 1) * 0.6, t, 0.5);
  }

  /** Foot meets water: a warm rush of displaced water, an airy wash of spray, a silk edge where the ankle parts it, and bright beads. */
  plant(e: StepEvent): void {
    if (!this.audible()) return;
    const ctx = this.ctx!, t = ctx.currentTime + 0.005;
    const pace = Math.min(e.speed / 0.85, 1.9);
    const shallow = Math.min(Math.max((0.2 - e.depth) / 0.12, 0), 1);
    const { sand, pale } = e.bed, deep = basin(e.bed.h);
    const length = between(0.30, 0.40) * (1.12 - 0.12 * pace) * (1 + 0.25 * deep);
    const level = 0.95 * e.strength * (0.55 + 0.45 * pace) * between(0.85, 1.12);
    const pan = this.panned(e.side * 0.22, deep);
    // Thin water sounds brighter, deep water rounder.
    const tone = (0.82 + 0.36 * shallow) * between(0.92, 1.1);

    // Each step leans a little toward the rush or toward the spray.
    const lean = between(0.85, 1.15), peak = between(0.9, 1.12);
    this.swish(this.pink, pan, t, length, level * lean, [180 * tone, 780 * tone * peak, 300 * tone], 0.95, between(0.2, 0.28));
    this.swish(this.white, pan, t + between(0.012, 0.03), length * between(0.68, 0.84),
      level * (0.14 + 0.16 * shallow) * (1 - 0.3 * sand) / lean, [1400 * tone, 3400 * tone * peak, 1800 * tone], 0.8, 0.24);
    this.swish(this.white, pan, t + between(0.02, 0.04), length * 0.5, level * (0.035 + 0.045 * shallow) / lean,
      [3000 * tone, 6400 * tone * peak, 4200 * tone], 0.9, 0.3);
    this.beads(e, t);
    // The ground fades in by weight. Below 2% it is far under the stillness, so its sounds are not made.
    if (sand > 0.02) this.swish(this.pink, pan, t + 0.008, between(0.055, 0.068), 0.42 * level * sand, [210, 340, 230], 1.2);
    if (pale > 0.02) this.crust(pan, t, pale);
    const answer = (body: Partials, weight: number) => {
      if (weight > 0.05) this.strike(pan, t, body.map(([f, l, s]): Partials[number] => [f * tone, l * weight * e.strength, s]), 0.006);
    };
    answer(BASALT, (1 - sand) * (1 - pale) * (1 - deep));
    answer(CRUST, pale);
    answer(HOLLOW, deep);

    const thud = ctx.createOscillator(), body = ctx.createGain(), pitch = 1 - 0.2 * deep;
    thud.frequency.setValueAtTime(118 * between(0.92, 1.08) * pitch, t);
    thud.frequency.exponentialRampToValueAtTime(58 * pitch, t + 0.13);
    body.gain.setValueAtTime(0.0001, t);
    body.gain.exponentialRampToValueAtTime(0.16 * e.strength, t + 0.012);
    body.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
    thud.connect(body).connect(pan);
    thud.start(t);
    thud.stop(t + 0.2);
    this.release(thud, body);
  }

  /** Mineral crust gives way under the sole: two or three ticks of 8 ms, none above -32 dB. */
  private crust(out: AudioNode, t: number, pale: number): void {
    const ctx = this.ctx!, ticks = Math.random() < 0.5 ? 2 : 3;
    let at = t + between(0.015, 0.035);
    for (let i = 0; i < ticks; i++) {
      const osc = ctx.createOscillator(), gain = ctx.createGain(), f = between(3500, 5000);
      osc.frequency.setValueAtTime(f, at);
      osc.frequency.exponentialRampToValueAtTime(f * 0.86, at + 0.008);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.022 * pale * between(0.5, 1), 0.0002), at + 0.001);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.008);
      osc.connect(gain).connect(out);
      osc.start(at);
      osc.stop(at + 0.009);
      this.release(osc, gain);
      at += between(0.018, 0.055);
    }
  }

  /** Three to five tiny beads of water jump from the surface around the foot, high and very quiet. */
  private beads(e: StepEvent, t: number): void {
    const ctx = this.ctx!, count = Math.floor(between(3, 6));
    for (let i = 0, at = t + 0.05; i < count; i++, at += between(0.025, 0.08)) {
      const place = ctx.createStereoPanner(), f = between(2600, 5200), seconds = between(0.02, 0.04);
      place.pan.value = e.side * between(0.1, 0.55);
      place.connect(this.dry);
      place.connect(this.space);
      this.strike(place, at, [[f, 0.007 * e.strength, seconds]], 0.002, place);
    }
  }

  /** Foot leaves the water: a soft draining lift, then a few drops around the walker. */
  lift(e: StepEvent): void {
    if (!this.audible()) return;
    const ctx = this.ctx!, t = ctx.currentTime + 0.03;
    this.swish(this.pink, this.panned(e.side * 0.22, basin(e.bed.h)), t, 0.24, 0.24 * (0.6 + 0.4 * e.speed), [560, 1200, 1700], 1.2);

    const drops = Math.floor(between(1, 4));
    let at = t + 0.19;
    for (let i = 0; i < drops; i++) {
      this.drop(at, e.side * between(0.05, 0.8), between(-1.3, 0.7), between(0.35, 1));
      at += between(0.05, 0.19);
    }
  }

  /** Minnaert bubble: a short sine that rises as the bubble closes, placed in space around the listener. */
  private drop(t: number, x: number, z: number, level: number): void {
    const ctx = this.ctx!;
    const f0 = between(1100, 3100);
    const osc = ctx.createOscillator(), gain = ctx.createGain(), place = ctx.createPanner();
    place.panningModel = 'HRTF';
    place.distanceModel = 'inverse';
    place.refDistance = 1.6;
    place.positionX.value = x;
    place.positionY.value = -1.5;
    place.positionZ.value = z;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.38, t + between(0.018, 0.032));
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.055 * level, t + 0.002);
    gain.gain.setTargetAtTime(0, t + 0.003, between(0.009, 0.016));
    osc.connect(gain).connect(place);
    place.connect(this.dry);
    place.connect(this.dropSpace);
    osc.start(t);
    osc.stop(t + 0.2);
    this.release(osc, gain, place);
  }

  private swish(buffer: AudioBuffer, out: AudioNode, t: number, length: number, level: number, sweep: number[], q: number, attack = 0.2): void {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource(), band = ctx.createBiquadFilter(), gain = ctx.createGain();
    source.buffer = buffer;
    source.playbackRate.value = between(0.9, 1.12);
    band.type = 'bandpass';
    band.Q.value = q;
    band.frequency.setValueAtTime(sweep[0], t);
    band.frequency.exponentialRampToValueAtTime(sweep[1], t + length * 0.32);
    band.frequency.exponentialRampToValueAtTime(sweep[2], t + length);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(level, 0.0002), t + length * attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    source.connect(band).connect(gain).connect(out);
    source.start(t, between(0, buffer.duration - 1));
    source.stop(t + length + 0.02);
    this.release(source, band, gain);
  }

  /** The place of one step. A deep basin sends more of the step, and only of the step, into the open space. */
  private panned(pan: number, deep: number): StereoPannerNode {
    const node = this.ctx!.createStereoPanner(), send = this.ctx!.createGain();
    node.pan.value = pan;
    send.gain.value = (SPACE + (SPACE_DEEP - SPACE) * deep) / SPACE;
    node.connect(this.dry);
    node.connect(send).connect(this.space);
    // Every sound of one step ends well inside this time.
    window.setTimeout(() => [node, send].forEach((n) => n.disconnect()), 1500);
    return node;
  }

  private release(source: AudioScheduledSourceNode, ...nodes: AudioNode[]): void {
    source.onended = () => [source, ...nodes].forEach((n) => n.disconnect());
  }

  private audible(): boolean {
    return this.ctx?.state === 'running' && !this.muted && !this.paused;
  }

  private applyLevel(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, gain = this.master.gain;
    gain.cancelScheduledValues(t);
    gain.setValueAtTime(gain.value, t);
    gain.linearRampToValueAtTime(this.muted || this.paused ? 0 : 0.9, t + FADE);
  }

  private build(ctx: AudioContext): void {
    this.ctx = ctx;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.2;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    // The limiter lets the first milliseconds of a fast splash through. The ceiling holds them.
    const ceiling = ctx.createWaveShaper(), { knee, top } = CEILING;
    ceiling.curve = Float32Array.from({ length: 4097 }, (_, i) => {
      const x = i / 2048 - 1, over = Math.max(Math.abs(x) - knee, 0);
      return Math.sign(x) * (Math.min(Math.abs(x), knee) + (top - knee) * Math.tanh(over / (top - knee)));
    });
    this.master.connect(limiter).connect(ceiling).connect(ctx.destination);

    this.veil = ctx.createBiquadFilter();
    this.veil.type = 'lowpass';
    this.veil.frequency.value = Math.min(CLEAR_HZ, ctx.sampleRate / 2);
    this.veil.Q.value = 0.7;
    this.veil.connect(this.master);
    this.ear = ctx.createGain();
    this.ear.connect(this.master);

    this.dry = ctx.createGain();
    this.dry.connect(this.ear);
    this.buildSpace(ctx);
    this.white = this.noise(ctx, 3, false);
    this.pink = this.noise(ctx, 3, true);
    this.buildBed(ctx);
    this.buildDepths(ctx);
  }

  /** An open plain has no walls: a sparse, dark, wide tail with two slow stereo repeats. */
  private buildSpace(ctx: AudioContext): void {
    this.space = ctx.createGain();
    this.space.gain.value = SPACE;
    // Drops are small and far apart, so more of them is heard as open space.
    this.dropSpace = ctx.createGain();
    this.dropSpace.gain.value = 1.7;
    this.dropSpace.connect(this.space);
    const seconds = 2.8, n = Math.floor(ctx.sampleRate * seconds);
    const impulse = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const data = impulse.getChannelData(c);
      let low = 0;
      for (let i = 0; i < n; i++) {
        const u = i / n;
        const grain = Math.random() < 0.06 + 0.5 * u ? Math.random() * 2 - 1 : 0;
        const k = 0.55 - 0.45 * u;          // the tail loses its high notes with distance
        low += (grain - low) * k;
        data[i] = low * Math.exp(-5.2 * u) * Math.min(i / (0.012 * ctx.sampleRate), 1);
      }
    }
    const reverb = ctx.createConvolver();
    reverb.buffer = impulse;
    this.space.connect(reverb).connect(this.ear);

    const left = ctx.createDelay(1), right = ctx.createDelay(1), feedback = ctx.createGain(), merge = ctx.createChannelMerger(2);
    const soft = ctx.createBiquadFilter(), level = ctx.createGain();
    left.delayTime.value = 0.31;
    right.delayTime.value = 0.43;
    feedback.gain.value = 0.32;
    soft.type = 'lowpass';
    soft.frequency.value = 2400;
    level.gain.value = 0.45;
    this.space.connect(soft).connect(left);
    left.connect(merge, 0, 0);
    left.connect(right);
    right.connect(merge, 0, 1);
    right.connect(feedback).connect(left);
    merge.connect(level).connect(this.ear);
  }

  /** The stillness: 48 and 72 Hz over a sub-octave, with faint upper partials for small speakers, under a breath of air and a high, wide wind. */
  private buildBed(ctx: AudioContext): void {
    this.bedDuck = ctx.createGain();
    const bed = ctx.createGain();
    bed.gain.value = BED_LEVEL;
    bed.connect(this.bedDuck).connect(this.ear);
    const partials: [number, number, number][] = [
      [48, 0.95, -0.15], [48.13, 0.76, 0.15], [72, 0.6, 0.25], [72.09, 0.5, -0.25], [144.1, 0.16, 0.4], [216.2, 0.07, -0.4],
      [24.03, 0.4, 0], [96.07, 0.2, 0.3], [95.98, 0.16, -0.3],
    ];
    this.drone(ctx, bed, partials);

    this.air(ctx, bed, 0, { hz: 520, sway: 170, rate: 0.037, level: 0.68, breath: 0.31, pace: 0.053, speed: 0.6 });
    // Twilight wind far overhead. The two sides never move together, so it drifts across the sky.
    this.air(ctx, bed, -0.85, { hz: 1500, sway: 420, rate: 0.023, level: 0.13, breath: 0.08, pace: 0.031, speed: 0.83 });
    this.air(ctx, bed, 0.85, { hz: 1720, sway: 480, rate: 0.019, level: 0.13, breath: 0.08, pace: 0.043, speed: 0.71 });
  }

  /** One endless breath of soft noise: its pitch sways and its level rises and falls, each at its own slow rate. */
  private air(ctx: AudioContext, out: AudioNode, pan: number, a: Air): void {
    const air = ctx.createBufferSource(), band = ctx.createBiquadFilter(), breath = ctx.createGain(), at = ctx.createStereoPanner();
    air.buffer = this.pink;
    air.loop = true;
    air.playbackRate.value = a.speed;
    band.type = 'bandpass';
    band.frequency.value = a.hz;
    band.Q.value = 0.6;
    breath.gain.value = a.level;
    at.pan.value = pan;
    this.lfo(ctx, band.frequency, a.rate, a.sway);
    this.lfo(ctx, breath.gain, a.pace, a.breath);
    air.connect(band).connect(breath).connect(at).connect(out);
    air.start();
  }

  /** Two silent layers that `setEnvironment` opens. Wading ducks them with the stillness, so the steps stay in front. */
  private buildDepths(ctx: AudioContext): void {
    // The Luminous Abyss: a deep root under an airy open fifth.
    this.abyss = ctx.createGain();
    this.abyss.gain.value = 0;
    this.abyss.connect(this.bedDuck);
    this.drone(ctx, this.abyss, [
      [36, 1.0, 0], [144, 0.42, -0.5], [144.12, 0.36, 0.5], [216, 0.26, 0.6], [216.15, 0.22, -0.6],
    ]);

    // The silhouette: pressure that wanders between 33 and 41 Hz, with the grain of moving water around it.
    this.deep = ctx.createGain();
    this.deep.gain.value = 0;
    this.deepPan = ctx.createStereoPanner();
    this.deep.connect(this.deepPan).connect(this.bedDuck);
    const hum = ctx.createOscillator(), body = ctx.createGain();
    hum.frequency.value = 37;
    body.gain.value = 0.8;
    this.lfo(ctx, hum.frequency, 0.045, 4);
    hum.connect(body).connect(this.deep);
    hum.start();
    const water = ctx.createBufferSource(), band = ctx.createBiquadFilter(), grain = ctx.createGain();
    water.buffer = this.pink;
    water.loop = true;
    water.playbackRate.value = 0.35;
    band.type = 'bandpass';
    band.frequency.value = 37;
    band.Q.value = 1.6;
    grain.gain.value = 2;
    water.connect(band).connect(grain).connect(this.deep);
    water.start();

    // A slow chord over the pressure, and a far voice that swells out of silence. Both move with the creature.
    this.drone(ctx, this.deep, [[74, 0.2, -0.2], [111, 0.14, 0.2], [111.07, 0.1, -0.2]]);
    for (const [frequency, level, rate, glide] of CALLS) {
      const voice = ctx.createOscillator(), swell = ctx.createGain();
      voice.frequency.value = frequency;
      swell.gain.value = 0;
      this.lfo(ctx, voice.frequency, rate * 1.7, glide);
      this.lfo(ctx, swell.gain, rate, level);
      voice.connect(swell).connect(this.deep);
      voice.start();
    }
    // Only the voice and the top of the chord carry into the open water. The pressure stays dry, so the tail is clean.
    const far = ctx.createBiquadFilter(), carry = ctx.createGain();
    far.type = 'highpass';
    far.frequency.value = 130;
    carry.gain.value = 1;
    this.deepPan.connect(far).connect(carry).connect(this.space);
  }

  /** Steady partials (frequency, level, pan) that each breathe at their own slow rate. */
  private drone(ctx: AudioContext, out: AudioNode, partials: [number, number, number][]): void {
    partials.forEach(([frequency, level, pan], i) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain(), at = ctx.createStereoPanner();
      osc.frequency.value = frequency;
      gain.gain.value = level;
      at.pan.value = pan;
      this.lfo(ctx, gain.gain, 0.021 + i * 0.0073, level * 0.3);
      osc.connect(gain).connect(at).connect(out);
      osc.start();
    });
  }

  private lfo(ctx: AudioContext, target: AudioParam, rate: number, depth: number): void {
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.frequency.value = rate;
    gain.gain.value = depth;
    osc.connect(gain).connect(target);
    osc.start();
  }

  private noise(ctx: AudioContext, seconds: number, pink: boolean): AudioBuffer {
    const n = Math.floor(ctx.sampleRate * seconds), overlap = Math.floor(ctx.sampleRate * 0.1);
    const raw = new Float32Array(n + overlap);
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1;
      if (pink) {
        a = 0.99765 * a + w * 0.0990460;
        b = 0.96300 * b + w * 0.2965164;
        c = 0.57000 * c + w * 1.0526913;
        raw[i] = (a + b + c + w * 0.1848) * 0.22;
      } else raw[i] = w * 0.6;
    }
    // Cross-fade the end into the start, so that the looped air has no click.
    const buffer = ctx.createBuffer(1, n, ctx.sampleRate), out = buffer.getChannelData(0);
    out.set(raw.subarray(0, n));
    for (let i = 0; i < overlap; i++) {
      const u = i / overlap;
      out[i] = raw[i] * Math.sqrt(u) + raw[n + i] * Math.sqrt(1 - u);
    }
    return buffer;
  }
}

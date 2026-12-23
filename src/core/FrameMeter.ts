/** Frame timing for the test hook and for the automatic resolution step. */
export class FrameMeter {
  last = 0;
  private readonly samples = new Float32Array(60);
  private count = 0;

  add(ms: number): void {
    this.last = ms;
    this.samples[this.count++ % this.samples.length] = ms;
  }

  get average(): number {
    const n = Math.min(this.count, this.samples.length);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.samples[i];
    return n ? sum / n : 0;
  }

  reset(): void {
    this.count = 0;
  }
}

const SLOW_MS = 20.5;
const PATIENCE_MS = 2500;
const STEPS = [1, 0.85, 0.72, 0.6];

/**
 * Lowers the render resolution on a device that cannot hold the frame rate. If a step does not help, the
 * limit is elsewhere (a 30 Hz power mode, a busy page), so full quality comes back and stays.
 */
export class ResolutionGovernor {
  private step = 0;
  private slowFor = 0;
  private before = 0;
  private done = false;

  constructor(private readonly meter: FrameMeter, private readonly apply: (scale: number) => void) {}

  /** Starts again from full scale. */
  reset(): void {
    this.step = 0;
    this.slowFor = 0;
    this.done = false;
    this.meter.reset();
  }

  update(ms: number): void {
    if (this.done) return;
    // One long gap (a hidden tab, a debugger, a screenshot) says nothing about speed.
    if (ms > 200) {
      this.slowFor = 0;
      this.meter.reset();
      return;
    }
    const average = this.meter.average;
    this.slowFor = average > SLOW_MS ? this.slowFor + ms : 0;
    if (this.slowFor < PATIENCE_MS) return;
    this.slowFor = 0;
    if (this.step > 0 && average > this.before * 0.93) {
      this.done = true;
      this.step = 0;
    } else if (this.step === STEPS.length - 1) {
      this.done = true;
      return;
    } else {
      this.before = average;
      this.step++;
    }
    this.apply(STEPS[this.step]);
    this.meter.reset();
  }
}

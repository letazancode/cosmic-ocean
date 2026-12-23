import type { MoveInput } from '../world/Wader';

const MOUSE_SPEED = 0.0021;
const DRAG_SPEED = 0.0034;
const TOUCH_SPEED = 0.0048;
/**
 * The look moves like a camera on a fluid head: each frame closes a part of the turn that is still owed. A slow hand gives one count
 * every few frames, and this time constant (seconds) spreads it over them. As a fast turn builds up, the head loosens and stays close
 * to the hand. One stage only: a second one swings when a person or a test steers by what the picture shows.
 */
const HEAD = { slow: 0.038, fast: 0.014, from: 0.01, to: 0.06 };   // `from` and `to` are the owed turn, in radians
/** Below this (radians) the rest of the turn is given at once, so the gaze ends exactly on its mark and then stands still. */
const SETTLED = 1e-5;
const STICK_RADIUS = 46;
const IDLE_MS = 1400;

const FORWARD = ['KeyW', 'ArrowUp'], BACK = ['KeyS', 'ArrowDown'], LEFT = ['KeyA', 'ArrowLeft'], RIGHT = ['KeyD', 'ArrowRight'];
/** One press turns the run on or off. These keys are never held keys. */
const RUN = new Set(['ShiftLeft', 'ShiftRight']);
const HANDLED = new Set([...FORWARD, ...BACK, ...LEFT, ...RIGHT, 'Space']);

export interface ControlEvents {
  pause(): void;
  mute(): void;
  cyclePace?: () => void;
  onRunChange?: (running: boolean) => void;
}

/** Mouse, keyboard and touch. Mouse look uses pointer lock, and plain dragging where lock is not available. */
export class Controls {
  /** Set by the test hook. Added to real input. */
  scripted: MoveInput = { forward: 0, right: 0, sprint: false };
  /** Grows with every look, key, touch or placed pose. A camera move compares it and gives way. */
  activity = 0;

  private active = false;
  /** Outlives a pause and a lost focus: only the person turns it off. */
  private _running = false;
  private readonly keys = new Set<string>();
  private pendingYaw = 0;
  private pendingPitch = 0;
  private drag: { id: number; x: number; y: number; moved: number } | null = null;
  private lookTouch: { id: number; x: number; y: number } | null = null;
  private stick: { id: number; x: number; y: number; dx: number; dy: number } | null = null;
  private idleTimer = 0;
  private readonly knob: HTMLElement;

  constructor(
    private readonly surface: HTMLCanvasElement,
    private readonly pad: HTMLElement,
    private readonly touchUi: HTMLElement,
    private readonly events: ControlEvents,
  ) {
    this.knob = pad.firstElementChild as HTMLElement;
    addEventListener('keydown', (e) => this.onKey(e, true));
    addEventListener('keyup', (e) => this.onKey(e, false));
    addEventListener('blur', () => this.release());
    // The pad and the thumb no longer match after a rotation. Held keys stay.
    for (const type of ['resize', 'orientationchange']) addEventListener(type, () => this.releaseTouches());
    this.showLookMode();
    document.addEventListener('pointerlockchange', () => {
      this.showLookMode();
      if (!this.locked && this.active) this.events.pause();
      // A slow grant can arrive after the pause. Give the pointer back.
      else if (this.locked && !this.active) document.exitPointerLock();
    });
    surface.addEventListener('pointerdown', (e) => this.onDown(e));
    surface.addEventListener('pointermove', (e) => this.onMove(e));
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      surface.addEventListener(type, (e) => this.onUp(e, type === 'pointerup'));
    }
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get running(): boolean {
    return this._running;
  }

  setRunning(on: boolean): void {
    if (Boolean(on) === this._running) return;
    this._running = Boolean(on);
    this.events.onRunChange?.(this._running);
  }

  toggleRun(): boolean {
    this.setRunning(!this._running);
    return this._running;
  }

  private get locked(): boolean {
    return document.pointerLockElement === this.surface;
  }

  start(viaMouse: boolean): void {
    this.active = true;
    if (viaMouse) this.lock();
  }

  stop(): void {
    this.active = false;
    this.release();
    if (this.locked) document.exitPointerLock();
  }

  /** Shows where the walking pad is, for a moment. */
  hintTouch(): void {
    this.placePad(this.home());
    this.showTouchUi(3200);
  }

  read(): MoveInput {
    if (!this.active) return { forward: 0, right: 0, sprint: false };
    const held = (codes: string[]) => (codes.some((c) => this.keys.has(c)) ? 1 : 0);
    const push = this.stick ? Math.hypot(this.stick.dx, this.stick.dy) / STICK_RADIUS : 0;
    const scale = this.stick && push > 0.14 ? 1 / Math.max(Math.hypot(this.stick.dx, this.stick.dy), STICK_RADIUS) : 0;
    const clamp = (v: number) => Math.min(Math.max(v, -1), 1);
    return {
      forward: clamp(held(FORWARD) - held(BACK) + this.scripted.forward - (this.stick?.dy ?? 0) * scale),
      right: clamp(held(RIGHT) - held(LEFT) + this.scripted.right + (this.stick?.dx ?? 0) * scale),
      sprint: this._running || this.scripted.sprint || push > 1.55,
    };
  }

  /** Look change since the last frame, in radians. */
  takeLook(dt: number): { yaw: number; pitch: number } {
    const owed = Math.hypot(this.pendingYaw, this.pendingPitch);
    const u = Math.min(Math.max((owed - HEAD.from) / (HEAD.to - HEAD.from), 0), 1);
    const seconds = HEAD.slow + (HEAD.fast - HEAD.slow) * u * u * (3 - 2 * u);
    // Two frames can carry the same time. A look must still move then, or it would count as a key press.
    const share = 1 - Math.exp(-Math.max(dt, 0.001) / seconds);
    const k = owed * (1 - share) < SETTLED ? 1 : share;
    const yaw = this.pendingYaw * k, pitch = this.pendingPitch * k;
    this.pendingYaw -= yaw;
    this.pendingPitch -= pitch;
    return { yaw, pitch };
  }

  clearLook(): void {
    this.activity++;
    this.pendingYaw = this.pendingPitch = 0;
  }

  private release(): void {
    this.keys.clear();
    this.drag = null;
    this.clearLook();
    this.releaseTouches();
  }

  private releaseTouches(): void {
    this.lookTouch = this.stick = null;
    this.hideTouchUi();
  }

  /** The page hides the cursor only while it is locked. */
  private showLookMode(): void {
    document.body.dataset.look = this.locked ? 'lock' : 'drag';
  }

  private lock(): void {
    // A refusal is normal (embedded page, no permission, just after Escape). Dragging still works then.
    try {
      const request = this.surface.requestPointerLock() as unknown as Promise<void> | undefined;
      request?.catch(() => {});
    } catch { /* not supported */ }
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (!down) {
      this.keys.delete(e.code);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyM' && !e.repeat) this.events.mute();
    if (!this.active) return;
    this.activity++;
    if (e.code === 'Escape') this.events.pause();
    else if (RUN.has(e.code)) {
      if (!e.repeat) this.toggleRun();
      e.preventDefault();
    } else if (e.code === 'KeyT') {
      if (!e.repeat) this.events.cyclePace?.();
      e.preventDefault();
    } else if (HANDLED.has(e.code)) {
      this.keys.add(e.code);
      e.preventDefault();
    }
  }

  private addLook(dx: number, dy: number, speed: number): void {
    if (!dx && !dy) return;       // some browsers report an empty move when lock begins
    this.activity++;
    this.pendingYaw -= dx * speed;
    this.pendingPitch -= dy * speed;
  }

  private onDown(e: PointerEvent): void {
    if (!this.active) return;
    this.activity++;
    if (e.pointerType === 'mouse') {
      if (this.locked || e.button !== 0) return;
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
      this.surface.setPointerCapture(e.pointerId);
      return;
    }
    e.preventDefault();
    this.surface.setPointerCapture(e.pointerId);
    const inPadZone = e.clientX < innerWidth * 0.46 && e.clientY > innerHeight * 0.5;
    if (inPadZone && !this.stick) {
      this.stick = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
      this.placePad({ x: e.clientX, y: e.clientY });
    } else if (!this.lookTouch) {
      this.lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY };
      if (!this.stick) this.placePad(this.home());
    }
    this.showTouchUi();
  }

  private onMove(e: PointerEvent): void {
    if (!this.active) return;
    if (this.locked) {
      // Some browsers report one huge jump when lock begins. Drop it.
      if (Math.abs(e.movementX) < 400 && Math.abs(e.movementY) < 400) this.addLook(e.movementX, e.movementY, MOUSE_SPEED);
    } else if (this.drag?.id === e.pointerId) {
      const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
      this.drag = { ...this.drag, x: e.clientX, y: e.clientY, moved: this.drag.moved + Math.abs(dx) + Math.abs(dy) };
      this.addLook(dx, dy, DRAG_SPEED);
    } else if (this.stick?.id === e.pointerId) {
      this.stick.dx = e.clientX - this.stick.x;
      this.stick.dy = e.clientY - this.stick.y;
      const shrink = Math.min(1, STICK_RADIUS / Math.max(Math.hypot(this.stick.dx, this.stick.dy), 1));
      this.knob.style.transform = `translate(${this.stick.dx * shrink}px, ${this.stick.dy * shrink}px)`;
    } else if (this.lookTouch?.id === e.pointerId) {
      this.addLook(e.clientX - this.lookTouch.x, e.clientY - this.lookTouch.y, TOUCH_SPEED);
      this.lookTouch.x = e.clientX;
      this.lookTouch.y = e.clientY;
    }
  }

  private onUp(e: PointerEvent, clean: boolean): void {
    if (this.drag?.id === e.pointerId) {
      const click = clean && this.drag.moved < 5;
      this.drag = null;
      if (click) this.lock();
    }
    if (this.stick?.id === e.pointerId) {
      this.stick = null;
      this.knob.style.transform = '';
    }
    if (this.lookTouch?.id === e.pointerId) this.lookTouch = null;
    if (e.pointerType !== 'mouse' && !this.stick && !this.lookTouch && this.active) this.showTouchUi();
  }

  private home(): { x: number; y: number } {
    return { x: Math.max(78, innerWidth * 0.2), y: innerHeight - Math.max(92, innerHeight * 0.16) };
  }

  private placePad(at: { x: number; y: number }): void {
    // Keep the ring on screen. The thumb's own start point stays the centre of the reading.
    const margin = STICK_RADIUS + 14;
    this.pad.style.left = `${Math.min(Math.max(at.x, margin), innerWidth - margin)}px`;
    this.pad.style.top = `${Math.min(Math.max(at.y, margin), innerHeight - margin)}px`;
  }

  private showTouchUi(ms = IDLE_MS): void {
    this.touchUi.classList.add('shown');
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      if (!this.stick && !this.lookTouch) this.hideTouchUi();
    }, ms);
  }

  private hideTouchUi(): void {
    clearTimeout(this.idleTimer);
    this.touchUi.classList.remove('shown');
    this.knob.style.transform = '';
  }
}

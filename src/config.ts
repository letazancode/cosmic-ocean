/**
 * Public configuration for Elsewhere — The Cosmic Ocean.
 * Edit these values to customize movement speed, run toggle pace, and cosmic event speed.
 */

export interface PacePreset {
  readonly id: 'calm' | 'brisk' | 'vivid';
  readonly label: string;
  readonly scale: number;
}

export const MOVEMENT_CONFIG = {
  /** Base brisk wading speed in metres per second. */
  walkSpeed: 1.65,
  /** Base stride length in metres while wading. */
  walkStride: 0.96,
  /** Fast run speed (toggled with Shift or the mobile Run button) in metres per second. */
  runSpeed: 3.55,
  /** Stride length in metres while running. */
  runStride: 1.38,
  /** Velocity acceleration time constant in seconds. */
  accelSeconds: 0.18,
  /** Velocity deceleration time constant in seconds. */
  decelSeconds: 0.16,
  /** Camera eye height above the water surface in metres. */
  eyeHeight: 1.65,
  /** Horizontal collision radius around above-water physical rock outcrops in metres. */
  playerRadius: 0.38,
} as const;

export const PACING_CONFIG = {
  /** Default cosmic event pace multiplier (1 = contemplative, 2 = brisk, 4 = vivid). */
  defaultPace: 1,
  /** Selectable event pace presets cycled via T key or the Pace button. */
  presets: [
    { id: 'calm', label: '1×', scale: 1 },
    { id: 'brisk', label: '2×', scale: 2 },
    { id: 'vivid', label: '4×', scale: 4 },
  ] as readonly PacePreset[],
  /** Base Leviathan glide rate in radians per second at 1× pace. */
  leviathanGlideRate: 0.11,
  /** Initial Leviathan phase when entering the shoal, timed so brisk walking meets the bank at the overlook. */
  leviathanGlideStart: -1.55,
  /** Base mean interval between meteors in seconds at 1× pace. */
  meteorMeanIntervalSeconds: 33.5,
  /** Base meteor timing jitter in seconds at 1× pace. */
  meteorSpreadSeconds: 5.75,
  /** Allowed bounds for custom event pace multipliers (e.g. via ?pace= or telemetry). */
  minPace: 0.25,
  maxPace: 8,
} as const;

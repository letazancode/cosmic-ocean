/**
 * Shared immutable geometry and animation state for Cosmic Ocean's submerged constellation,
 * narrow shoal, luminous abyss, and massive deep silhouette.
 * Imported by both water/floor shaders and Experience/Audio/Telemetry.
 */
export interface CosmicWaterState {
  time: number;
  /** Furthest distance (metres ahead along -Z) awakened along the submerged constellation. */
  wakeDistance: number;
  /** World XZ of the most recent footstep pulse racing along the constellation. */
  stepOriginX: number;
  stepOriginZ: number;
  /** Seconds since the latest footstep pulse (99 when idle). */
  stepAge: number;
  /** Continuous phase (radians) driving the massive silhouette's slow glide beneath the shoal. */
  leviathanPhase: number;
}

export interface SilhouettePose {
  x: number;
  z: number;
  heading: number;
  /** Roll bank angle (radians, positive = inner right wing dips deeper while outer left wing lifts). */
  bank: number;
  /** Distance from the narrow shoal overlook (-2.54, -42.5). */
  nearShoal: number;
}

export const ABYSS = { x: -2.54, z: -56.0, radius: 24.0 } as const;
/** Wide luminous clear chasm opening to the left-ahead of the shoal nose, fully clear of the reflected hero galaxy. */
export const CLEAR_OPENING = { x: -16.5, z: -56.5, radius: 14.5 } as const;
export const SHOAL = { startD: 20.0, endD: 45.0, overlookX: -2.54, overlookZ: -42.5 } as const;

/** Mid-walk side cleft carved along the west flank of the shoal, guiding the eye toward CLEAR_OPENING. */
export const SIDE_CLEFT = { startX: -1.4, startZ: -26.5, endX: -7.8, endZ: -38.5 } as const;

/** 4 waypoints defining the 3-segment S-curved winding tectonic rift (x, z, halfWidthM). */
export const RIFT_POINTS: readonly [number, number, number][] = [
  [-2.0, -23.0, 0.55], // narrow head beside west flank (clear of straight walk x = -1.20)
  [-4.9, -29.2, 1.30], // widened dark mid-pool west bend
  [-3.8, -33.8, 0.72], // tight tectonic pinch curving back east
  [-8.8, -39.5, 2.15], // wide flaring mouth opening into the luminous abyss
];

/**
 * 7 submerged crystalline mineral spires along RIFT_POINTS (worldX, worldZ, tipDepthM), in three uneven clusters with open
 * dark water between them. They stay ordered nearest first: the wake wave and the audio count them by z.
 * All remain submerged (>= 0.28 m) so the mirror surface and horizon stay unbroken; steps trigger a wave along them.
 */
export const CLEFT_SPIRES: readonly [number, number, number][] = [
  // Head and west pool.
  [-2.45, -25.4, 0.30],
  [-3.65, -27.0, 0.28],
  [-5.55, -28.8, 0.34],
  // East wall, across the pinch.
  [-3.65, -31.8, 0.30],
  [-3.55, -33.6, 0.38],
  // Outer west bend, opening into the abyss.
  [-6.95, -36.6, 0.44],
  [-9.10, -38.8, 0.56],
];

export interface EmergentMonolith {
  /** World XZ center (m). Always off-axis from spawn central mirror (|x/d| >= 0.18) and behind overlook (z > -38). */
  x: number;
  z: number;
  /** Base half-radius at waterline y = 0 (m). Tapers cleanly upward to a narrow cleaved basalt peak. */
  baseRadius: number;
  /** Height above waterline y = 0 (m). The walls run on to y = -0.08 m, under the water. */
  height: number;
  /** Horizontal lean (dx, dz per metre of height) for natural sheared volcanic basalt posture. */
  leanX: number;
  leanZ: number;
  /** Azimuth rotation of basalt prism faces (radians). */
  yaw: number;
  /** Oblique cleavage roof normal tilt (radians from vertical, 0.18..0.55) & direction (radians). */
  shearAngle: number;
  shearYaw: number;
  /** Aspect compression across the 3 prism axes (irregular 5-to-6-sided basalt column, never a symmetric hex). */
  aspect: readonly [number, number, number];
  /** Optional low grounded companion shard offset (dx, dz, radiusScale, heightScale) or null. */
  companion: readonly [number, number, number, number] | null;
}

/**
 * One low volcanic reef in the left margin, seven fused blocks: the cleaved crest with a waterline spur on its east side, a broad
 * bench with a broken shoulder on its west side, and three low steps that fell against their near faces.
 * The 3D mesh and the water reflection both read this list, so they meet at y = 0.
 * `height` is measured on the axis. The cleavage and the broken roof lift the uphill corner above it, so the crest reaches 0.61 m.
 * Keep each block tall enough for its cut: the lowest roof corner must stay over 0.05 m after `Monoliths.ts` drops a quarter of the
 * roof by up to 0.045 m, and a companion is cut 0.12 rad steeper than its main block.
 * Limits: x -8.9..-6.7, z -23.3..-22.1, no point over 0.65 m. From spawn (yaw 0.052, 16:9) the reef stays 13.5 deg or more left of
 * the view centre and covers <= 5.6% of the width. A taller or nearer crest spends the height that its reflection has in the frame.
 */
export const MONOLITHS: readonly EmergentMonolith[] = [
  { // #0 Cleaved crest, with the low spur on its east side
    x: -7.46, z: -22.79, baseRadius: 0.44, height: 0.515, leanX: -0.10, leanZ: 0.05, yaw: 3.54,
    shearAngle: 0.42, shearYaw: 0.20, aspect: [1.0, 0.62, 0.84], companion: [0.46, 0.18, 0.58, 0.45],
  },
  { // #1 Broad lava bench, with the broken shoulder on its west side
    x: -7.94, z: -22.71, baseRadius: 0.62, height: 0.34, leanX: -0.05, leanZ: -0.04, yaw: 2.90,
    shearAngle: 0.26, shearYaw: 2.70, aspect: [1.0, 0.76, 0.86], companion: [-0.50, 0.06, 0.64, 0.70],
  },
  { // #2 Low step in the corner between the crest and the spur
    x: -7.24, z: -22.44, baseRadius: 0.30, height: 0.18, leanX: 0.04, leanZ: -0.06, yaw: 0.70,
    shearAngle: 0.20, shearYaw: 5.60, aspect: [1.0, 0.70, 0.88], companion: null,
  },
  { // #3 Higher step against the bench
    x: -7.82, z: -22.39, baseRadius: 0.31, height: 0.25, leanX: 0.03, leanZ: -0.08, yaw: 1.95,
    shearAngle: 0.24, shearYaw: 1.20, aspect: [0.82, 1.0, 0.68], companion: null,
  },
  { // #4 Last low step, at the foot of the shoulder
    x: -8.42, z: -22.40, baseRadius: 0.25, height: 0.14, leanX: 0.05, leanZ: -0.04, yaw: 4.40,
    shearAngle: 0.18, shearYaw: 2.30, aspect: [0.90, 0.66, 1.0], companion: null,
  },
];

/**
 * 11 major submerged constellation star-nodes curving along the spine from spawn out to the
 * narrow shoal overlook at the rim of the Luminous Abyss.
 */
export const CONSTELLATION_NODES: readonly [number, number][] = [
  [-0.25, -3.5],
  [0.55, -7.8],
  [-0.90, -12.4],
  [0.75, -17.0],
  [1.65, -21.8],
  [0.20, -26.4],
  [-1.35, -30.8],
  [-0.65, -35.2],
  [-2.20, -39.2],
  [-1.40, -42.6],
  [-2.54, -45.2],
];

/**
 * Computes the massive deep silhouette's two-act oceanic banking circuit inside CLEAR_OPENING:
 * - Act 1 (phase ~ -0.30..+0.85): Whole-body bank farther out (21-27 m, azimuth -31..-41 deg) against wide
 *   luminous pelagic teal open water — entire head, lobes, wings, and tail framed clearly away from the hero galaxy.
 * - Act 2 (phase ~ +1.50..+2.50): Close articulated sweep past the shoal drop-off (11.7-14 m, azimuth -28..-45 deg),
 *   occluding the submerged crystal vents in sequence while remaining clear of the galaxy reflection.
 */
export function leviathanPose(phase: number): SilhouettePose {
  const s = Math.sin(phase);
  const c = Math.cos(phase);
  // Act 1 (phase -0.15..+0.80): whole-body bank at 16.5-19.5 m (az -38..-45 deg) right in the bright teal heart.
  // Act 2 (phase +1.70..+2.65): close articulated sweep at 10.8-12.0 m (az -40..-52 deg), clear of hero reflection.
  const x = -16.0 + 6.8 * s - 1.0 * c;
  const z = -53.2 - 3.6 * c + 0.8 * s;
  // Analytic tangent for exact smooth heading.
  const dx = 6.8 * c + 1.0 * s;
  const dz = 3.6 * s + 0.8 * c;
  // Analytic curvature proxy for subtle 3D banking roll during turns.
  const ddx = -6.8 * s + 1.0 * c;
  const ddz = 3.6 * c - 0.8 * s;
  const speed2 = Math.max(dx * dx + dz * dz, 1e-4);
  const bank = Math.max(-0.45, Math.min(0.45, (dx * ddz - dz * ddx) / (speed2 * Math.sqrt(speed2)) * 2.8));
  const heading = Math.atan2(dx, dz);
  const nearShoal = Math.hypot(x - SHOAL.overlookX, z - SHOAL.overlookZ);
  return { x, z, heading, bank, nearShoal };
}

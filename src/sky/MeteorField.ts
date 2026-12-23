import * as THREE from 'three';
import { PACING_CONFIG } from '../config';

const DEG = Math.PI / 180;
const LONGEST_BURN = 1.4;
const TRAIN = 2.7; // six time constants of the green train
/** The beat never gets shorter than this (s), and no start strays further from it than this share. One meteor then always ends before the next. */
const SHORTEST_MEAN = 6.2, WIDEST_SPREAD = 0.22;
/** Slot 7 as a test shows it: right of the great galaxy, over dark sky, with its mirror image also in view. */
const FRAMED = { slot: 7, from: [2, 26], to: [22, 12], seconds: 0.9 } as const;
/** The view that every other pinned slot is aimed at: due north on a 16:9 screen. */
const PINNED_SPREAD = 1.8;

export interface MeteorPath { from: THREE.Vector3; along: THREE.Vector3; length: number; seconds: number; light: number }

/** mulberry32: a few repeatable numbers for one meteor. */
function dice(slot: number): () => number {
  let s = Math.imul(slot + 1, 0x9e3779b1);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Azimuth 0 = -Z, clockwise, as aim() in galaxies.glsl.ts. Radians. */
const toward = (azimuth: number, elevation: number) => new THREE.Vector3(
  Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), -Math.cos(azimuth) * Math.cos(elevation),
);

/** `heading`: view azimuth. `spread`: horizontal field of view. Radians. One slot in six is a long, rising grazer. */
export function pathOf(slot: number, heading: number, spread: number): MeteorPath {
  const r = dice(slot);
  r(); // the first number sets the start time
  const grazer = slot % 6 === 4;
  const near = r() < 0.7;
  const azimuth = heading + (near ? (r() - 0.5) * 0.8 * spread : (r() * 2 - 1) * Math.PI);
  const elevation = (grazer ? 6 + 4 * r() : 15 + 17 * r()) * DEG;
  const seconds = grazer ? 1.2 + (LONGEST_BURN - 1.2) * r() : 0.6 + 0.4 * r();
  // Travel crosses the middle of the view, never away from it. A narrow screen gets a steeper fall.
  const side = Math.sin(azimuth - heading) > 0 ? -1 : 1;
  const bank = (grazer ? 6 + 10 * r() : -((spread < 1.1 ? 26 : 8) + 24 * r())) * DEG;
  let length = (grazer ? 34 + 12 * r() : 13 + 15 * r()) * DEG;
  if (!grazer) length = Math.min(length, (elevation - 4 * DEG) / Math.sin(-bank)); // it dies above the horizon
  const east = new THREE.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
  const along = toward(azimuth, elevation + Math.PI / 2).multiplyScalar(Math.sin(bank)).addScaledVector(east, side * Math.cos(bank));
  return { from: toward(azimuth, elevation), along, length, seconds, light: 0.55 + 0.45 * r() };
}

/** The same path on every call and in every view, for tests. */
export function pinnedPath(slot: number): MeteorPath {
  if (slot !== FRAMED.slot) return pathOf(slot, 0, PINNED_SPREAD);
  const from = toward(FRAMED.from[0] * DEG, FRAMED.from[1] * DEG);
  const to = toward(FRAMED.to[0] * DEG, FRAMED.to[1] * DEG);
  const along = to.clone().addScaledVector(from, -to.dot(from)).normalize();
  return { from, along, length: from.angleTo(to), seconds: FRAMED.seconds, light: 1 };
}

/**
 * `pace` brings the meteors closer together and never shortens one: `age` is always in real seconds. At most one meteor lives at a time:
 * the longest lasts 4.1 s with its train, and the shortest gap is 22 s at pace 1 and 5.5 s at pace 4. Slot numbers belong to one pace.
 */
export function slotAt(time: number, pace = 1): { slot: number; age: number } | null {
  const safePace = Math.max(0.25, pace);
  const mean = Math.max(PACING_CONFIG.meteorMeanIntervalSeconds / safePace, SHORTEST_MEAN);
  const spread = Math.min(PACING_CONFIG.meteorSpreadSeconds / safePace, WIDEST_SPREAD * mean);
  const guess = Math.round(time / mean);
  for (const slot of [guess, guess - 1]) {
    const age = time - (mean * slot + spread * (2 * dice(slot)() - 1));
    if (slot > 0 && age >= 0) return age < LONGEST_BURN + TRAIN ? { slot, age } : null;
  }
  return null;
}

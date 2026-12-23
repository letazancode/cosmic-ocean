import { clamp, hash22, mix, smoothstep, sn2, turned } from './noise';
import { type Bed, zones } from './zones';

export type { Bed } from './zones';

/** Distance to the nearest border between random polygons, in cell units: dried salt plates. */
function plates(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  let a = 9, b = 9;
  for (let k = 0; k < 9; k++) {
    const cx = ix + (k % 3) - 1, cz = iz + Math.floor(k / 3) - 1;
    const r = hash22(cx + 911, cz + 911);
    const l = Math.hypot(cx + 0.12 + 0.76 * r[0] - x, cz + 0.12 + 0.76 * r[1] - z);
    if (l < a) { b = a; a = l; } else b = Math.min(b, l);
  }
  return b - a;
}

/**
 * The sea floor at world (x, z): depth and surface weights. CPU twin of `bathymetry.glsl.ts`, at its finest
 * texel: change both together. The weights are the broad ones, before the shader frays the edge of the crust.
 */
export function bedAt(px: number, pz: number): Bed {
  const wx = sn2(px * 0.043 + 17.3, pz * 0.043 - 4.1), wy = sn2(px * 0.043 - 8.7, pz * 0.043 + 31.9);
  const qx = px + wx * 3.1, qy = pz + wy * 3.1;

  let ux = qx * 0.047, uy = qy * 0.047;
  let n = 0.5 * sn2(ux, uy);
  const octaves: [number, number, number][] = [[2.13, 3.7, 0.27], [2.2113, 9.1, 0.15], [2.189, 1.3, 0.08]];
  for (const [frequency, offset, weight] of octaves) {
    const [tx, ty] = turned(ux, uy);
    ux = tx * frequency + offset; uy = ty * frequency + offset;
    n += weight * sn2(ux, uy);
  }

  // Regions a few hundred metres wide: some lean to sand, some are long, dark and quiet.
  const region = 0.34 * sn2(px * 0.0043 + 2.7, pz * 0.0043 - 6.2);
  const [sx, sy] = turned(qx, qy);
  const shelf = smoothstep(0.10, 0.52, region + sn2(qx * 0.031 + 5.2, qy * 0.031 + 1.7) + 0.35 * sn2(sx * 0.097, sy * 0.097));

  // Sand ripples. The crests drift, swap between two directions, and fade in patches, so they never line up.
  const [bx, by] = turned(px, pz);
  const drift = 7.5 * sn2(px * 0.052 + 7.1, pz * 0.052 + 7.1) + 3.2 * sn2(px * 0.17 + 19, pz * 0.17 + 19)
    + 1.1 * sn2(bx * 0.53 + 2, by * 0.53 + 2);
  const swap = smoothstep(-0.3, 0.3, sn2(px * 0.083 + 41, pz * 0.083 + 41));
  const crest = 0.5 + 0.5 * mix(
    Math.sin((px * 0.86 + pz * 0.51) * 13.1 + drift), Math.sin((px * 0.52 + pz * 0.854) * 17.3 - 0.8 * drift + 1.9), swap,
  );
  const patches = smoothstep(0.02, 0.55, sn2(qx * 0.16 + 3.1, qy * 0.16 + 8.4) + 0.45 * sn2(sx * 0.41, sy * 0.41));
  const ridge = 0.018 * crest ** 1.5 * (0.45 + 0.55 * patches) * (0.62 + 0.38 * sn2(px * 0.33 + 14, pz * 0.33 + 14));

  const vein = 0.6 * (1 - smoothstep(0.012, 0.05, Math.abs(sn2(qx * 0.0185 - 3.3, qy * 0.0185 + 9.1))));
  const b: Bed = { h: mix(0.165 + 0.034 * n, 0.108 - ridge, shelf), pale: vein, sand: shelf * (1 - vein), dark: 0, shoal: 0 };
  b.h = mix(b.h, 0.126 + 0.012 * n, 0.85 * vein);
  zones(px, pz, n, ridge, b);

  // Fine relief, all under 1 cm: raised salt ridges and veinlets on pale crust, dark cracks in bare rock.
  const chip = sn2(bx * 5.1 + 12, by * 5.1 + 12), micro = sn2(px * 6.71 + 4, pz * 6.71 + 4);
  const ragged = 0.6 * sn2(px * 2.3 + 30, pz * 2.3 + 30) + 0.4 * chip;
  const pale = clamp(b.pale + b.pale * (1 - b.pale) * 1.7 * ragged, 0, 1);
  const glass = smoothstep(0.19, 0.25, b.h);

  // Broad bends carry the plate borders off their straight lines. Small ones fray them.
  const ex = px + 0.14 * sn2(px * 1.4 + 50, pz * 1.4 + 50) + 0.04 * chip;
  const ez = pz + 0.14 * sn2(px * 1.4 + 70, pz * 1.4 + 70) + 0.03 * micro;
  const rim = plates(ex * 1.6, ez * 1.6);

  // Salt growth: 1 where pressure piles it up, 0 where water dissolves it. Only crust near the surface dissolves,
  // down to wet basalt, so the deeper pale path stays whole.
  const grow = clamp(0.5 + 0.55 * sn2(bx * 0.83 + 27, by * 0.83 + 27) + 0.28 * ragged + 0.12 * micro, 0, 1);
  // The salt lips of the shoal's steps never dissolve.
  const lip = b.shoal * (1 - b.sand) * smoothstep(0.90, 0.99, b.pale);
  const eroded = (1 - smoothstep(0.20, 0.60, grow)) * (1 - smoothstep(0.092, 0.112, b.h)) * (1 - lip);
  const reach = mix(0.08, 0.28, grow), salt = smoothstep(0.35, 0.8, pale);
  const crust = (1 - smoothstep(0.2 * reach, reach, rim)) * salt * (1 - eroded);
  const [vx, vy] = turned(ex, ez);
  const veinlet = (1 - smoothstep(0, 0.18, Math.abs(sn2(vx * 3.4 + 8, vy * 3.4 + 8)))) * smoothstep(0.45, 0.75, grow)
    * smoothstep(0.10, 0.24, rim) * salt * (1 - crust);
  const crack = (1 - smoothstep(0, 0.055, rim)) * (1 - smoothstep(0.05, 0.3, pale + b.sand)) * (1 - b.dark * mix(0.5, 1, glass));

  // Ridges and cracks replace the swell under them, so the sum stays within -0.008 and +0.006 m.
  const swell = 0.0034 * sn2(px * 2.93 + 1, pz * 2.93 + 1) + 0.0016 * micro;
  b.h = clamp(b.h + swell * (1 - 0.8 * (crust + crack)) - 0.007 * crust - 0.001 * veinlet + 0.005 * crack, 0.06, 0.28);
  return b;
}

export const waterDepth = (x: number, z: number): number => bedAt(x, z).h;

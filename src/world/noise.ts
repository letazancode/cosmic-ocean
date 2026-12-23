/** CPU twin of `core/noise.glsl.ts` and of the GLSL built-ins the sea floor uses. */
export const fract = (x: number) => x - Math.floor(x);
export const clamp = (x: number, a: number, b: number) => Math.min(Math.max(x, a), b);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const K = 1664525;
const C = 1013904223;
function pcg2(ix: number, iy: number): [number, number] {
  let x = (Math.imul(ix, K) + C) >>> 0;
  let y = (Math.imul(iy, K) + C) >>> 0;
  x = (x + Math.imul(y, K)) >>> 0; y = (y + Math.imul(x, K)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; y = (y ^ (y >>> 16)) >>> 0;
  x = (x + Math.imul(y, K)) >>> 0; y = (y + Math.imul(x, K)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; y = (y ^ (y >>> 16)) >>> 0;
  return [x, y];
}
export function hash22(x: number, y: number): [number, number] {
  const h = pcg2(x, y);
  return [(h[0] >>> 8) / 16777216, (h[1] >>> 8) / 16777216];
}

function corner(ix: number, iy: number, dx: number, dy: number): number {
  let h = Math.max(0.5 - dx * dx - dy * dy, 0);
  h *= h; h *= h;
  if (h === 0) return 0;
  const a = (pcg2(ix, iy)[0] >>> 8) * (6.283185307 / 16777216);
  return h * (dx * Math.cos(a) + dy * Math.sin(a));
}
/** 2D simplex noise, about [-1, 1]. */
export function sn2(x: number, y: number): number {
  const s = (x + y) * 0.36602540378;
  const i = Math.floor(x + s), j = Math.floor(y + s);
  const g = (i + j) * 0.2113248654;
  const ax = x - i + g, ay = y - j + g;
  const ox = ax > ay ? 1 : 0, oy = 1 - ox;
  return 99.2 * (corner(i, j, ax, ay)
    + corner(i + ox, j + oy, ax - ox + 0.2113248654, ay - oy + 0.2113248654)
    + corner(i + 1, j + 1, ax - 1 + 0.4226497308, ay - 1 + 0.4226497308));
}
/** TURN * p, with GLSL column-major TURN. */
export const turned = (x: number, y: number): [number, number] => [0.8 * x - 0.6 * y, 0.6 * x + 0.8 * y];

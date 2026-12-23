/** Integer-hash noise. No sin() hashes: identical on every GPU and free of large-coordinate banding. */
export const NOISE_GLSL = /* glsl */ `
uvec2 pcg2(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v;
}
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec2 hash22(ivec2 p) { return vec2(pcg2(uvec2(p)) >> 8u) / 16777216.0; }
vec3 hash33(ivec3 p) { return vec3(pcg3(uvec3(p)) >> 8u) / 16777216.0; }

vec2 grad2(ivec2 i) {
  float a = float(pcg2(uvec2(i)).x >> 8u) * (6.283185307 / 16777216.0);
  return vec2(cos(a), sin(a));
}

/** 2D simplex noise with unit gradients, about [-1, 1]. */
float sn2(vec2 p) {
  vec2 i = floor(p + (p.x + p.y) * 0.36602540378);
  vec2 a = p - i + (i.x + i.y) * 0.2113248654;
  vec2 o = a.x > a.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec2 b = a - o + 0.2113248654;
  vec2 c = a - 1.0 + 0.4226497308;
  vec3 h = max(0.5 - vec3(dot(a, a), dot(b, b), dot(c, c)), 0.0);
  h *= h; h *= h;
  ivec2 ii = ivec2(i);
  return 99.2 * dot(h, vec3(dot(a, grad2(ii)), dot(b, grad2(ii + ivec2(o))), dot(c, grad2(ii + 1))));
}
`;

/** 3D noise from the lattice texture (noiseTexture.ts), about [-1, 1]. Only the sky bake needs it. */
export const NOISE3_GLSL = /* glsl */ `
uniform sampler2D uNoise;
float gn3(vec3 p) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 rg = textureLod(uNoise, (i.xy + vec2(37.0, 17.0) * i.z + u.xy + 0.5) / 256.0, 0.0).rg;
  return mix(rg.r, rg.g, u.z) * 2.0 - 1.0;
}
vec3 nextOctave(vec3 p) { return vec3(0.8 * p.x + 0.6 * p.z, p.y, -0.6 * p.x + 0.8 * p.z).yzx * 2.13 + 11.7; }
/** Cloud noise with a fixed number of octaves. Written without loops: the D3D compiler is slow to unroll them. */
float fbm3_2(vec3 p) { return 0.5 * gn3(p) + 0.25 * gn3(nextOctave(p)); }
float fbm3_3(vec3 p) { return 0.5 * gn3(p) + 0.5 * fbm3_2(nextOctave(p)); }
float fbm3_4(vec3 p) { return fbm3_2(p) + 0.25 * fbm3_2(nextOctave(nextOctave(p))); }
`;

export const PRECISION_GLSL = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp samplerCube;
`;

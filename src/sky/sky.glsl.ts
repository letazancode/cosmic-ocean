import * as THREE from 'three';
import { NOISE_GLSL } from '../core/noise.glsl';
import { DISK_END, type Disk, GREAT_DISK, PAIR_DISK, SOMBRERO } from './galaxies.glsl';
import { METEOR_GLSL } from './meteor.glsl';
import { STARS_GLSL } from './stars.glsl';

/** The disk of a galaxy as GLSL literals: its center, its long and short axis in units of its radius, and its shape. */
function diskFrame(g: Disk) {
  const rad = Math.PI / 180, az = g.azimuth * rad, el = g.elevation * rad, turn = g.angle * rad, size = Math.tan(g.radius * rad);
  const center = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
  const east = new THREE.Vector3().crossVectors(center, new THREE.Vector3(0, 1, 0)).normalize();
  const north = new THREE.Vector3().crossVectors(east, center);
  const axis = (e: number, n: number) => east.clone().multiplyScalar(e / size).addScaledVector(north, n / size);
  const v = (a: THREE.Vector3) => `vec3(${a.toArray().map((x) => x.toFixed(7)).join(', ')})`;
  return {
    center: v(center), along: v(axis(Math.cos(turn), Math.sin(turn))), across: v(axis(-Math.sin(turn), Math.cos(turn))),
    shape: `vec4(${[g.cosTilt, g.nearness, g.winding, 1 / size].map((x) => x.toFixed(6)).join(', ')})`,
  };
}
const great = diskFrame(GREAT_DISK), pair = diskFrame(PAIR_DISK);
const sombrero = diskFrame({ ...GREAT_DISK, ...SOMBRERO }).center;

/** Turn of both disks at a scene time, as in the bake. */
export function diskSpin(time: number, out: THREE.Vector2): void {
  out.set((GREAT_DISK.phase + time * GREAT_DISK.spin) % (2 * Math.PI), (PAIR_DISK.phase + time * PAIR_DISK.spin) % (2 * Math.PI));
}

/**
 * The single sky function. The dome calls it with the view ray and the water calls it with the reflected
 * ray, so at y = 0 both sides evaluate the same number and no horizon seam can exist.
 */
export const SKY_GLSL = /* glsl */ `
// rgb: galaxies and stellar haze, a: visible star density. Two moments of the same sky, and the blend between them.
uniform samplerCube uSkyCube;
uniform samplerCube uSkyCubeNext;
uniform float uSkyBlend;
uniform mat3 uSkyRotation;      // world -> celestial frame (slow sidereal drift)
uniform vec2 uSkySpin;          // turn of the great galaxy and of the pair at the moment that is on screen
${NOISE_GLSL}
${STARS_GLSL}
${METEOR_GLSL}

float airmass(float s) { return 1.0 / (s + 0.055 * exp(-8.5 * s)); }
vec3 extinction(float s) { return exp(-vec3(0.105, 0.125, 0.150) * airmass(s)); }

/**
 * Night glow, from the zenith down: obsidian indigo, cool twilight sapphire, and a whisper of glacial silver in the lowest 1.5
 * degrees. Its peak is 38 to 46 of 255 on screen: enough to lift the horizon from black, never milky.
 * Two faint warm lights give the dark its depth. The zodiacal light is an oblique cone of sunlit dust between the great galaxy
 * and the sombrero, and the gegenschein is a wide, dim pool behind the player.
 * Every layer depends on D.xz and s * s only, so it is smooth and even in s. The glow joins its reflection with no crease.
 */
vec3 airglow(vec3 D, float s) {
  float s2 = s * s;
  float drift = 1.0 + 0.07 * sin(D.x * 2.1 + D.z * 1.3 + 0.7) + 0.04 * sin(D.z * 3.7 - D.x * 2.5);
  vec3 glow = vec3(0.0021, 0.0052, 0.0290) * exp(-s2 / 0.0170);
  glow += vec3(0.0030, 0.0095, 0.0290) * exp(-s2 / 0.0028);
  glow += vec3(0.0038, 0.0064, 0.0074) * exp(-s2 / 0.00070);
  // The cone leans to the right as it climbs. It stays off the horizon, where the air would swallow it.
  float lean = dot(D.xz, vec2(0.934, 0.358)) - 1.15 * s2;
  float cone = exp(-lean * lean * (26.0 + 70.0 * s2) + 3.6 * (dot(D.xz, vec2(0.358, -0.934)) - 1.0)) * (1.0 - 0.80 * exp(-s2 / 0.010));
  vec2 away = D.xz - vec2(-0.296, 0.814);
  vec3 dust = vec3(0.0052, 0.0044, 0.0036) * cone + vec3(0.0021, 0.0019, 0.0017) * exp(-dot(away, away) / 0.045);
  return glow * drift + dust;
}

/**
 * The finest dust. A cube texel covers 1.5 pixels at 4K, so the baked clouds alone look painted beside the crisp stars. This
 * factor (0.8 to 1.25) sharpens them and threads them with filaments at the size of a few pixels.
 * It depends on the direction only, never on the pixel grid, and each octave fades out before it is too fine for the pixel.
 * A pan therefore cannot make it shimmer. In the two spirals it lives in the turning disk and winds with the arms.
 * px: the larger side of the pixel footprint, in radians.
 */
vec3 fineDust(vec3 S, vec3 baked, float px, float lobe2) {
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
  float light = dot(baked, LUMA);
  float gate = smoothstep(0.012, 0.070, light) * (1.0 - smoothstep(0.0, 6.0e-7, lobe2)) * (1.0 - smoothstep(0.0010, 0.0017, px));
  if (gate <= 0.0) return vec3(1.0);
  float soft = dot(mix(textureLod(uSkyCube, S, 2.0).rgb, textureLod(uSkyCubeNext, S, 2.0).rgb, uSkyBlend), LUMA);
  float tone = log(max(soft, 1e-4));

  bool isPair = dot(S, ${pair.center}) > dot(S, ${great.center});
  vec3 center = isPair ? ${pair.center} : ${great.center};
  vec3 along = isPair ? ${pair.along} : ${great.along};
  vec3 across = isPair ? ${pair.across} : ${great.across};
  vec4 shape = isPair ? ${pair.shape} : ${great.shape};
  vec2 q = vec2(dot(S, along), dot(S, across)) / max(dot(S, center), 0.1);
  float squash = max(shape.x + shape.y * q.y, 0.08);
  q.y /= squash;
  float reach = length(q);
  // Outside the disks: a stereographic map from below. It keeps shapes and has no seam above the horizon.
  float open = 1.0 + max(S.y, -0.5);
  vec2 at = S.xz / open * 250.0;
  float pitch = px / open * 250.0;                       // noise cells in one pixel
  if (reach < ${DISK_END.toFixed(1)}) {
    float turn = (isPair ? uSkySpin.y : uSkySpin.x) + 0.20 * shape.z * log(max(reach, 0.02));
    float cs = cos(turn), ss = sin(turn);
    at = vec2(cs * q.x + ss * q.y, cs * q.y - ss * q.x) * 78.0;
    pitch = px * shape.w / squash * 78.0 * 1.25;            // the winding shears the cells
    gate *= 1.0 - smoothstep(${(DISK_END - 0.3).toFixed(1)}, ${DISK_END.toFixed(1)}, reach);
  } else {
    gate *= smoothstep(${DISK_END.toFixed(1)}, ${(DISK_END + 0.3).toFixed(1)}, reach);
  }
  // The filaments bend around bright clouds: the light itself shifts the noise.
  at += 0.9 * tone * vec2(0.8, -0.6);
  float broad = sn2(at) * (1.0 - smoothstep(0.26, 0.50, pitch));
  float fineShare = 1.0 - smoothstep(0.26, 0.50, pitch * 2.1);
  float small = fineShare > 0.0 ? sn2(vec2(1.62 * at.x - 1.34 * at.y, 1.34 * at.x + 1.62 * at.y) + 0.7 * broad + 31.0) * fineShare : 0.0;
  float grain = reach < ${DISK_END.toFixed(1)} ? 0.13 : 0.075;
  float web = broad + 0.55 * small;
  float vein = exp(-web * web / 0.050);                  // thin dark threads on the zero lines
  // The cores and the bulge of the sombrero are smooth seas of stars: only their edges get sharper.
  float calm = (1.0 - 0.65 * smoothstep(0.9, 3.0, light)) * smoothstep(0.012, 0.045, 1.0 - dot(S, ${sombrero}));
  float crisp = 0.42 * log(max(light, 1e-4) / max(soft, 1e-4));
  vec3 grade = crisp + calm * (0.055 + grain * small + 0.05 * broad - 0.20 * vein * vec3(0.82, 1.0, 1.18));
  return clamp(exp(gate * grade), 0.80, 1.25);
}

/** D: unit direction (either hemisphere). Dx, Dy: its screen derivatives. lobe2: extra blur variance, rad^2. */
vec3 cosmicSky(vec3 D, vec3 Dx, vec3 Dy, float lobe2, float mipBoost) {
  float s = abs(D.y);
  vec3 up = vec3(1.0, D.y < 0.0 ? -1.0 : 1.0, 1.0);
  vec3 S = uSkyRotation * (D * up);
  vec3 Sx = uSkyRotation * (Dx * up), Sy = uSkyRotation * (Dy * up);

  vec3 Gx = Sx * mipBoost, Gy = Sy * mipBoost;
  vec4 baked = mix(textureGrad(uSkyCube, S, Gx, Gy), textureGrad(uSkyCubeNext, S, Gx, Gy), uSkyBlend);
  baked.rgb *= fineDust(S, baked.rgb, sqrt(max(dot(Sx, Sx), dot(Sy, Sy))), lobe2);

  vec3 T = normalize(abs(S.y) < 0.9 ? cross(S, vec3(0.0, 1.0, 0.0)) : cross(S, vec3(1.0, 0.0, 0.0)));
  vec3 B = cross(S, T);
  vec2 a = vec2(dot(Sx, T), dot(Sx, B)), b = vec2(dot(Sy, T), dot(Sy, B));
  // Pixel filter sigma 0.62 px, as a covariance (xx, xy, yy).
  vec3 cov = 0.3844 * vec3(a.x * a.x + b.x * b.x, a.x * a.y + b.x * b.y, a.y * a.y + b.y * b.y);
  cov.xz += lobe2;

  // Radii stay under half a pixel at 1440p, so the pixel filter sets the star size. Light = radiance * radius^2:
  // when a radius changes, scale both radiances by (old / new)^2.
  vec3 stars = starTier(S, T, B, cov, 11.0, 1, 0.00036, 0.40, 7.184, 128.55, 0.35 + baked.a);
  stars += starTier(S, T, B, cov, 33.0, 2, 0.00027, 0.52, 1.558, 37.09, 0.06 + baked.a);
  stars += starTier(S, T, B, cov, 80.0, 3, 0.00022, 0.95, 0.8018, 10.205, baked.a);
  stars += starTier(S, T, B, cov, 157.0, 4, 0.00022, 0.90, 0.1928, 2.700, baked.a);

  // World frame: meteors belong to the air, so they do not turn with the stars.
  vec3 streak = meteor(D * up, Dx * up, Dy * up, lobe2);

  return (baked.rgb * 1.75 + stars * 1.5 + streak) * extinction(s) + airglow(D, s);
}
`;

export const skyUniforms = {
  uSkyCube: { value: null as THREE.CubeTexture | null },
  uSkyCubeNext: { value: null as THREE.CubeTexture | null },
  uSkyBlend: { value: 0 },
  uSkyRotation: { value: new THREE.Matrix3() },
  uSkySpin: { value: new THREE.Vector2() },
  uMeteorFrom: { value: new THREE.Vector3(0, 0, -1) },
  uMeteorAlong: { value: new THREE.Vector3(1, 0, 0) },
  uMeteor: { value: new THREE.Vector4() },
};

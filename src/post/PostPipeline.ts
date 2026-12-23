import * as THREE from 'three';
import { halfTarget, Pass } from '../core/Pass';
import { irisExposure } from '../world/Awakening';

const LEVELS = 5;
const THRESHOLD = 1.25;
const STRENGTH = 0.3;
/**
 * How much of each level comes from the wider one, finest level first. The wide levels lead a little, as light that scatters inside film
 * does: a thin veil far around the core of a galaxy, taken from the near glow. The parts always sum to 1, so no light is added.
 */
const SPREAD = [0.55, 0.6, 0.68, 0.76];
/** The spread (sigma) of full defocus, as a part of the shorter side of the picture. */
const DEFOCUS = 0.008;
/** The least spread, in texels of the soft picture. Less would show its texels. */
const LEAST_SPREAD = 0.9;

/** The space between two reads of the lash streak, as a part of the picture height. The streak reaches four of them each way. */
const LASH_STEP = 0.006;
const LASH_STRENGTH = 0.35;

/** First level: bright parts only, with Karis weights so that one hot pixel cannot flash. */
const BRIGHT_FRAGMENT = /* glsl */ `
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
vec3 bright(vec2 o) {
  vec3 c = min(textureLod(uSource, (gl_FragCoord.xy + o * 0.5) * uTexel, 0.0).rgb, vec3(64.0));
  float l = max(max(c.r, c.g), c.b);
  float knee = clamp(l - ${(THRESHOLD * 0.6).toFixed(3)}, 0.0, ${(THRESHOLD * 0.8).toFixed(3)});
  knee = knee * knee / ${(THRESHOLD * 1.6).toFixed(3)};
  return c * max(knee, l - ${THRESHOLD.toFixed(3)}) / max(l, 1e-4);
}
vec4 box(vec3 a, vec3 b, vec3 c, vec3 d) {
  vec3 s = (a + b + c + d) * 0.25;
  float w = 1.0 / (1.0 + dot(s, vec3(0.2126, 0.7152, 0.0722)));
  return vec4(s * w, w);
}
void main() {
  vec3 a = bright(vec2(-2, 2)), b = bright(vec2(0, 2)), c = bright(vec2(2, 2));
  vec3 d = bright(vec2(-2, 0)), e = bright(vec2(0, 0)), f = bright(vec2(2, 0));
  vec3 g = bright(vec2(-2, -2)), h = bright(vec2(0, -2)), i = bright(vec2(2, -2));
  vec3 j = bright(vec2(-1, 1)), k = bright(vec2(1, 1)), l = bright(vec2(-1, -1)), m = bright(vec2(1, -1));
  vec4 s = box(j, k, l, m) * 0.5 + (box(a, b, d, e) + box(b, c, e, f) + box(d, e, g, h) + box(e, f, h, i)) * 0.125;
  outColor = vec4(s.rgb / max(s.a, 1e-4), 1.0);
}`;

const DOWN_FRAGMENT = /* glsl */ `
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
vec3 at(float x, float y) { return textureLod(uSource, (gl_FragCoord.xy + vec2(x, y) * 0.5) * uTexel, 0.0).rgb; }
void main() {
  vec3 s = at(0.0, 0.0) * 0.125;
  s += (at(-1.0, 1.0) + at(1.0, 1.0) + at(-1.0, -1.0) + at(1.0, -1.0)) * 0.125;
  s += (at(0.0, 2.0) + at(-2.0, 0.0) + at(2.0, 0.0) + at(0.0, -2.0)) * 0.0625;
  s += (at(-2.0, 2.0) + at(2.0, 2.0) + at(-2.0, -2.0) + at(2.0, -2.0)) * 0.03125;
  outColor = vec4(s, 1.0);
}`;

const UP_FRAGMENT = /* glsl */ `
out vec4 outColor;
uniform sampler2D uSource;   // coarser level
uniform sampler2D uDetail;   // this level
uniform vec2 uTexel;
uniform vec2 uSourceTexel;
uniform float uSpread;       // the part that comes from the coarser level
vec3 at(float x, float y) { return textureLod(uSource, gl_FragCoord.xy * uTexel + vec2(x, y) * uSourceTexel, 0.0).rgb; }
void main() {
  vec3 s = at(0.0, 0.0) * 4.0
    + (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 2.0
    + at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
  outColor = vec4(mix(texelFetch(uDetail, ivec2(gl_FragCoord.xy), 0).rgb, s / 16.0, uSpread), 1.0);
}`;

/**
 * One axis of a Gaussian blur. Across and then down gives a round disc. The taps lie on the texel centres of the quarter-size target, so
 * a bilinear read of a half-size source takes in every texel once. Gaps between the taps would show as a grid in each star, so a wider
 * blur takes more taps: 11 for the half blink at 1440p.
 */
export const BLUR_FRAGMENT = /* glsl */ `
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uGlow;
uniform vec2 uTexel;
uniform vec2 uAxis;            // (1, 0) across, (0, 1) down
uniform float uSigma;          // in texels of the target
uniform float uGlowStrength;   // the first axis adds the bloom, so that the glow of a star is as soft as the star
void main() {
  vec2 uv = gl_FragCoord.xy * uTexel;
  int reach = int(ceil(uSigma * 2.5));
  vec4 sum = vec4(0.0);
  for (int i = -reach; i <= reach; i++) {
    float x = float(i), w = exp(-0.5 * x * x / (uSigma * uSigma));
    vec2 at = uv + uAxis * uTexel * x;
    vec3 c = textureLod(uSource, at, 0.0).rgb;
    if (uGlowStrength > 0.0) c += textureLod(uGlow, at, 0.0).rgb * uGlowStrength;
    sum += vec4(c, 1.0) * w;
  }
  outColor = vec4(sum.rgb / sum.a, 1.0);
}`;

/**
 * Three.js supplies AgX, exposure and the output colour space for this one material. The lids work on the light before the tone
 * curve, so a bright star still glows through the soft edge.
 */
export const FINISH_FRAGMENT = /* glsl */ `
uniform sampler2D uSource;
uniform sampler2D uSoft;       // the blurred scene with its bloom. It is current only while the sight is soft
uniform sampler2D uBloom;
uniform vec2 uPixel;
uniform float uEyelidOpen;     // 0 closed, 1 open
uniform float uFocusBlur;      // 0 sharp, 1 soft
uniform float uIris;           // the exposure of the waking eye

/** Four reads between the texels of the quarter-size picture hide its grid, so a star stays round. */
vec3 softSight(vec2 uv) {
  vec2 o = 0.5 / vec2(textureSize(uSoft, 0));
  return (textureLod(uSoft, uv + o, 0.0).rgb + textureLod(uSoft, uv - o, 0.0).rgb
    + textureLod(uSoft, uv + vec2(o.x, -o.y), 0.0).rgb + textureLod(uSoft, uv + vec2(-o.x, o.y), 0.0).rgb) * 0.25;
}

/**
 * 0 = clear, 1 = covered by a lid. Two arcs meet in the corners of the eye, so the opening has the shape of an almond. p is -1 to 1
 * across the picture. On closed lids both arcs lie on one line, so no gap shows.
 */
float lidShade(vec2 p) {
  // A wide eye draws the lids and the corners out of the picture. The last step to fully open then changes nothing.
  float away = smoothstep(0.5, 0.95, uEyelidOpen);
  // The corners stand at the sides of the picture. On a tall phone they stand outside it, or the eye would be taller than wide.
  float aspect = uPixel.y / uPixel.x;
  float x = p.x * aspect / (max(aspect, 0.8) * (1.04 + 1.4 * away));
  float arch = max(1.0 - x * x, 0.0);
  // The upper lid travels more than the lower lid. They meet a little below the middle.
  float upper = arch * (1.24 * uEyelidOpen + 0.75 * away) - 0.04;
  float lower = -arch * (1.04 * uEyelidOpen + 0.85 * away) - 0.04;
  return 1.0 - smoothstep(0.0, 0.28, upper - p.y) * smoothstep(0.0, 0.28, p.y - lower);
}

/** The lashes at the edge of a lid draw the glow of a light out into a short, soft, upright streak. */
vec3 lashGlow(vec2 uv) {
  vec3 sum = vec3(0.0);
  float all = 0.0;
  for (int i = -4; i <= 4; i++) {
    float x = float(i), w = exp(-0.125 * x * x);
    sum += textureLod(uBloom, uv + vec2(0.0, x * ${LASH_STEP}), 0.0).rgb * w;
    all += w;
  }
  return sum / all;
}

void main() {
  vec2 uv = gl_FragCoord.xy * uPixel;
  vec3 light = texture2D(uSource, uv).rgb + texture2D(uBloom, uv).rgb * ${STRENGTH.toFixed(2)};
  // The first trace of blur fades in over the sharp picture.
  if (uFocusBlur > 0.0) light = mix(light, softSight(uv), smoothstep(0.0, 0.25, uFocusBlur));
  if (uEyelidOpen < 0.999) {
    // It is night, so no light comes through the skin. The lid is only a shadow.
    float clear = 1.0 - lidShade(uv * 2.0 - 1.0);
    // The streaks live only in the soft edge, and the lid still takes them down to black.
    float rim = 4.0 * clear * (1.0 - clear);
    if (rim > 0.0) light += lashGlow(uv) * rim * ${LASH_STRENGTH.toFixed(2)};
    light *= clear * clear * uIris;
  }
  gl_FragColor = vec4(light, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  // A fixed sub-level dither hides banding in the dark sky. It does not change over time, so it cannot shimmer.
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  gl_FragColor.rgb += (n - 0.5) / 255.0;
}`;

export class PostPipeline {
  /** Scene-linear HDR image. The world draws here. */
  readonly scene: THREE.WebGLRenderTarget;
  private readonly down: THREE.WebGLRenderTarget[];
  private readonly up: THREE.WebGLRenderTarget[];
  private readonly bright = new Pass(BRIGHT_FRAGMENT, PostPipeline.taps());
  private readonly shrink = new Pass(DOWN_FRAGMENT, PostPipeline.taps());
  private readonly grow = new Pass(UP_FRAGMENT, {
    ...PostPipeline.taps(), uDetail: { value: null }, uSourceTexel: { value: new THREE.Vector2() }, uSpread: { value: 0 },
  });
  private readonly blur = new Pass(BLUR_FRAGMENT, {
    ...PostPipeline.taps(), uGlow: { value: null }, uAxis: { value: new THREE.Vector2() },
    uSigma: { value: 1 }, uGlowStrength: { value: 0 },
  });
  private readonly finish: Pass;

  constructor(samples: number) {
    this.scene = halfTarget(4, { depthBuffer: true, samples });
    this.down = Array.from({ length: LEVELS }, () => halfTarget(4));
    this.up = Array.from({ length: LEVELS - 1 }, () => halfTarget(4));
    const uniforms = {
      uSource: { value: this.scene.texture },
      uSoft: { value: this.up[1].texture },
      uBloom: { value: this.up[0].texture },
      uPixel: { value: new THREE.Vector2() },
      uEyelidOpen: { value: 1 },
      uFocusBlur: { value: 0 },
      uIris: { value: 1 },
    };
    this.finish = new Pass('', uniforms, new THREE.ShaderMaterial({
      uniforms,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: FINISH_FRAGMENT,
    }));
  }

  private static taps() {
    return { uSource: { value: null as THREE.Texture | null }, uTexel: { value: new THREE.Vector2() } };
  }

  compile(renderer: THREE.WebGLRenderer): Promise<unknown>[] {
    return [
      this.bright.compile(renderer, this.down[0]),
      this.shrink.compile(renderer, this.down[1]),
      this.grow.compile(renderer, this.up[0]),
      this.blur.compile(renderer, this.down[1]),
      this.finish.compile(renderer, null),
    ];
  }

  /** `width` and `height` are the scene size. `outWidth` and `outHeight` are the canvas pixels. */
  resize(width: number, height: number, outWidth: number, outHeight: number): void {
    this.scene.setSize(width, height);
    let w = width, h = height;
    for (let i = 0; i < LEVELS; i++) {
      w = Math.max(1, Math.round(w / 2));
      h = Math.max(1, Math.round(h / 2));
      this.down[i].setSize(w, h);
      if (i < LEVELS - 1) this.up[i].setSize(w, h);
    }
    this.finish.uniforms.uPixel.value.set(1 / outWidth, 1 / outHeight);
  }

  /** Open eyes cost nothing: the picture is then exactly the one without lids and blur. */
  setAwakening(eyelidOpen: number, focusBlur: number): void {
    const awake = eyelidOpen >= 0.999, { uEyelidOpen, uFocusBlur, uIris } = this.finish.uniforms;
    uEyelidOpen.value = awake ? 1 : Math.max(eyelidOpen, 0);
    uFocusBlur.value = awake || focusBlur <= 0.001 ? 0 : Math.min(focusBlur, 1);
    uIris.value = irisExposure(eyelidOpen);
  }

  render(renderer: THREE.WebGLRenderer): void {
    let source: THREE.WebGLRenderTarget = this.scene;
    this.down.forEach((target, i) => {
      const pass = i === 0 ? this.bright : this.shrink;
      pass.uniforms.uSource.value = source.texture;
      pass.uniforms.uTexel.value.set(1 / target.width, 1 / target.height);
      pass.render(renderer, target);
      source = target;
    });
    for (let i = LEVELS - 2; i >= 0; i--) {
      const target = this.up[i], u = this.grow.uniforms;
      u.uSource.value = source.texture;
      u.uDetail.value = this.down[i].texture;
      u.uTexel.value.set(1 / target.width, 1 / target.height);
      u.uSourceTexel.value.set(1 / source.width, 1 / source.height);
      u.uSpread.value = SPREAD[i];
      this.grow.render(renderer, target);
      source = target;
    }
    if (this.finish.uniforms.uFocusBlur.value > 0) this.soften(renderer);
    this.finish.render(renderer, null);
  }

  /** Halves the scene, then blurs it across and down at quarter size. The bloom is complete, so its smaller targets are free. */
  private soften(renderer: THREE.WebGLRenderer): void {
    const half = this.down[0], across = this.down[1], soft = this.up[1];
    this.shrink.uniforms.uSource.value = this.scene.texture;
    this.shrink.uniforms.uTexel.value.set(1 / half.width, 1 / half.height);
    this.shrink.render(renderer, half);

    const u = this.blur.uniforms;
    u.uTexel.value.set(1 / soft.width, 1 / soft.height);
    u.uSigma.value = Math.max(LEAST_SPREAD, this.finish.uniforms.uFocusBlur.value * DEFOCUS * Math.min(soft.width, soft.height));
    u.uSource.value = half.texture;
    u.uGlow.value = this.up[0].texture;
    u.uGlowStrength.value = STRENGTH;
    u.uAxis.value.set(1, 0);
    this.blur.render(renderer, across);
    u.uSource.value = across.texture;
    u.uGlowStrength.value = 0;
    u.uAxis.value.set(0, 1);
    this.blur.render(renderer, soft);
  }

  dispose(): void {
    [this.scene, ...this.down, ...this.up].forEach((t) => t.dispose());
    [this.bright, this.shrink, this.grow, this.blur, this.finish].forEach((p) => p.dispose());
  }
}

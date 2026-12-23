import * as THREE from 'three';
import { Pass } from '../core/Pass';
import { PRECISION_GLSL } from '../core/noise.glsl';
import { noiseUniforms } from '../core/noiseTexture';
import { VIEW_RAY_GLSL, viewRayUniforms } from '../core/viewRay.glsl';
import { GALAXIES_FRAGMENT } from './galaxies.glsl';
import { type MeteorPath, pathOf, pinnedPath, slotAt } from './MeteorField';
import { diskSpin, SKY_GLSL, skyUniforms } from './sky.glsl';

/** GL cube face axes: right (s), up (t), forward. */
const FACES: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [
  [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0)],
  [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0), new THREE.Vector3(-1, 0, 0)],
  [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)],
  [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)],
  [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1)],
  [new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, -1)],
];

const SIDEREAL_RATE = 0.0004; // rad/s
const SIDEREAL_AXIS = new THREE.Vector3(0.16, 1, -0.19).normalize();
/** Each face is baked in strips of about 85 rows, one per frame, so the load is even and small in every frame. */
const stripsPerFace = (size: number) => (size >= 2048 ? 24 : 12);

/**
 * Renders the galaxies into a hidden cube map, strip by strip. A cube shows only when all six faces share one
 * moment in time, so face edges never disagree. One whole sky takes 72 frames (144 at 2048), in which the outer
 * arms move by more than a pixel. The sky therefore fades from each finished cube to the next instead of jumping.
 */
export class Sky {
  readonly dome: THREE.Mesh;
  updates = 0;
  freezeUpdates = false;

  private cubes: THREE.WebGLCubeRenderTarget[];
  private readonly bake: Pass;
  /** The hidden cube. The two cubes after it, in ring order, are the ones on screen. */
  private back = 0;
  private face = 0;
  private strip = 0;
  private bakeTime = 0;
  /** Scene times of the two cubes on screen, older first. */
  private readonly moments: [number, number] = [0, 0];
  private readonly spin = new THREE.Matrix4();
  private pinned: { path: MeteorPath; age: number } | null = null;
  /** The scheduled meteor on its way. It is aimed once, when it starts, and then stays fixed in the sky. */
  private live: { slot: number; path: MeteorPath } | null = null;
  /** The pace of the meteor schedule. A new pace waits until the live meteor has ended, so none is cut off. */
  private meteorPace = 1;
  /** A slot that was already under way when the pace changed. It stays dark, so no meteor appears half burnt. */
  private missed: number | null = null;

  constructor(size: number, private readonly anisotropy: number) {
    this.cubes = this.createCubes(size);
    this.bake = new Pass(GALAXIES_FRAGMENT, {
      uFaceRight: { value: new THREE.Vector3() },
      uFaceUp: { value: new THREE.Vector3() },
      uFaceForward: { value: new THREE.Vector3() },
      uInvSize: { value: 1 / size },
      uTime: { value: 0 },
      ...noiseUniforms,
    });

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.dome = new THREE.Mesh(geometry, new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      // At the far plane and drawn last, so covered pixels cost nothing.
      vertexShader: `${PRECISION_GLSL}
in vec3 position;
void main() { gl_Position = vec4(position.xy, 1.0, 1.0); }`,
      fragmentShader: `${PRECISION_GLSL}
out vec4 outColor;
${VIEW_RAY_GLSL}
${SKY_GLSL}
void main() {
  vec3 D = viewRay();
  outColor = vec4(cosmicSky(D, dFdx(D), dFdy(D), 0.0, 1.0), 1.0);
}`,
      uniforms: { ...viewRayUniforms, ...skyUniforms },
      depthWrite: false,
      depthFunc: THREE.LessEqualDepth,
    }));
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 10;
  }

  private createCubes(size: number): THREE.WebGLCubeRenderTarget[] {
    return [0, 1, 2].map(() => {
      const cube = new THREE.WebGLCubeRenderTarget(size, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        anisotropy: this.anisotropy,
        depthBuffer: false,
      });
      cube.texture.mipmapsAutoUpdate = false;
      return cube;
    });
  }

  /** Pixels along one cube face edge. */
  get size(): number { return this.cubes[0].width; }

  /** All three cubes, for the memory estimate. */
  get targets(): readonly THREE.WebGLRenderTarget[] { return this.cubes; }

  /** Replaces the cubes with ones of another size and bakes a whole sky at once, so no frame shows an empty sky. */
  setSize(size: number, renderer: THREE.WebGLRenderer, time: number): void {
    if (size === this.size) return;
    this.cubes.forEach((c) => c.dispose());
    this.cubes = this.createCubes(size);
    this.back = 0;
    this.bake.uniforms.uInvSize.value = 1 / size;
    this.prime(renderer, time);
    renderer.setRenderTarget(null);
  }

  compile(renderer: THREE.WebGLRenderer): Promise<unknown> {
    return this.bake.compile(renderer, this.cubes[0]);
  }

  /** Bakes one whole sky at once, before the first visible frame and after a size change. */
  prime(renderer: THREE.WebGLRenderer, time: number): void {
    // All three cubes get their memory now. A large first allocation during play could drop a frame.
    this.cubes.forEach((c) => renderer.initRenderTarget(c));
    const cube = this.cubes[this.back];
    this.face = this.strip = 0;
    this.bakeTime = time;
    for (let face = 0; face < 6; face++) this.bakeRows(renderer, cube, face, 0, cube.height);
    this.show(cube.texture, cube.texture);
    this.moments.fill(time);
    this.turnDust();
    this.back = (this.back + 1) % 3;
    this.rotate(time);
  }

  /** `time` runs in real seconds and ages the meteors. `eventPace` sets how often they come. `skyTime` turns the sky and the galaxies. */
  update(renderer: THREE.WebGLRenderer, time: number, eventPace = 1, skyTime = time): void {
    this.rotate(skyTime);
    this.moveMeteor(time, eventPace);
    if (!this.freezeUpdates) this.bakeStrip(renderer, skyTime);
    this.turnDust();
  }

  /** Test hook: holds one slot still at `age`, a fraction of its burn (above 1 only the train is left). Null returns to the schedule. */
  showMeteor(slot: number | null, age = 0.7): void {
    this.pinned = slot === null ? null : { path: pinnedPath(slot), age: Math.max(age, 0) };
    this.live = null;
  }

  private moveMeteor(time: number, pace: number): void {
    if (this.pinned) {
      this.drawMeteor(this.pinned.path, this.pinned.age * this.pinned.path.seconds);
      return;
    }
    if (pace !== this.meteorPace && !this.live) {
      this.meteorPace = pace;
      this.missed = slotAt(time, pace)?.slot ?? null;
    }
    const now = slotAt(time, this.meteorPace);
    if (!now || now.slot !== this.missed) this.missed = null;
    if (!now || this.missed !== null) {
      this.live = null;
      skyUniforms.uMeteor.value.w = 0;
      return;
    }
    if (this.live?.slot !== now.slot) {
      const f = viewRayUniforms.uRayForward.value, r = viewRayUniforms.uRayRight.value;
      this.live = { slot: now.slot, path: pathOf(now.slot, Math.atan2(f.x, -f.z), 2 * Math.atan(r.length())) };
    }
    this.drawMeteor(this.live.path, now.age);
  }

  private drawMeteor(path: MeteorPath, age: number): void {
    skyUniforms.uMeteorFrom.value.copy(path.from);
    skyUniforms.uMeteorAlong.value.copy(path.along);
    skyUniforms.uMeteor.value.set(age, path.length / path.seconds, path.length, path.light);
  }

  private bakeStrip(renderer: THREE.WebGLRenderer, time: number): void {
    if (this.face === 0 && this.strip === 0) this.bakeTime = time;
    const cube = this.cubes[this.back], strips = stripsPerFace(this.size);
    const row = (i: number) => Math.round((cube.height * i) / strips);
    this.bakeRows(renderer, cube, this.face, row(this.strip), row(this.strip + 1));
    this.strip = (this.strip + 1) % strips;
    if (this.strip === 0) this.face = (this.face + 1) % 6;
    if (this.strip === 0 && this.face === 0) {
      this.show(skyUniforms.uSkyCubeNext.value!, cube.texture);
      this.moments[0] = this.moments[1];
      this.moments[1] = this.bakeTime;
      this.back = (this.back + 1) % 3;
    } else {
      skyUniforms.uSkyBlend.value = (this.face * strips + this.strip) / (6 * strips);
    }
  }

  /** Bakes rows `from` to `to` of one face. The last rows of the last face also build the mipmaps. */
  private bakeRows(renderer: THREE.WebGLRenderer, cube: THREE.WebGLCubeRenderTarget, face: number, from: number, to: number): void {
    const [right, up, forward] = FACES[face];
    const u = this.bake.uniforms;
    u.uFaceRight.value.copy(right);
    u.uFaceUp.value.copy(up);
    u.uFaceForward.value.copy(forward);
    u.uTime.value = this.bakeTime;
    cube.scissorTest = true;
    cube.scissor.set(0, from, cube.width, to - from);
    const whole = to === cube.height;
    cube.texture.mipmapsAutoUpdate = whole && face === 5;
    this.bake.render(renderer, cube, face);
    if (whole) this.updates++;
  }

  private show(older: THREE.CubeTexture, newer: THREE.CubeTexture): void {
    skyUniforms.uSkyCube.value = older;
    skyUniforms.uSkyCubeNext.value = newer;
    skyUniforms.uSkyBlend.value = 0;
  }

  /** The live dust follows the moment that the blend of the two cubes shows, not the clock, so it never slides over the clouds. */
  private turnDust(): void {
    diskSpin(THREE.MathUtils.lerp(...this.moments, skyUniforms.uSkyBlend.value), skyUniforms.uSkySpin.value);
  }

  private rotate(time: number): void {
    skyUniforms.uSkyRotation.value.setFromMatrix4(this.spin.makeRotationAxis(SIDEREAL_AXIS, time * SIDEREAL_RATE));
  }

  dispose(): void {
    this.cubes.forEach((c) => c.dispose());
    this.bake.dispose();
    this.dome.geometry.dispose();
    (this.dome.material as THREE.Material).dispose();
  }
}

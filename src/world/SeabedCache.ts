import * as THREE from 'three';
import { halfTarget, Pass } from '../core/Pass';
import { BATHYMETRY_GLSL } from './bathymetry.glsl';

/** A window is baked in this many strips, one per frame. The resolution must divide by it. */
const STRIPS = 8;

/**
 * One square window of baked sea floor. It follows the player in whole-texel jumps, so the floor never swims.
 * The next window is baked in strips into a hidden target, then swapped in complete.
 */
class SeabedWindow {
  /** World position of the visible window's low corner. */
  readonly corner = new THREE.Vector2(NaN, NaN);
  private readonly next = new THREE.Vector2(NaN, NaN);
  private readonly jump: number;
  private readonly targets: THREE.WebGLRenderTarget[];
  private strip = STRIPS;

  constructor(readonly size: number, resolution: number, jumpTexels: number, anisotropy: number) {
    this.targets = [0, 1].map(() => halfTarget(resolution, {
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy,
    }));
    this.jump = (size / resolution) * jumpTexels;
  }

  /** The complete window, for display. */
  get target(): THREE.WebGLRenderTarget { return this.targets[0]; }

  private snap(v: number): number { return Math.round(v / this.jump) * this.jump - this.size / 2; }

  /** The first bake and a teleport cannot wait. The negated test is also true for the NaN start corner. */
  lost(x: number, z: number): boolean {
    const off = Math.max(Math.abs(this.snap(x) - this.corner.x), Math.abs(this.snap(z) - this.corner.y));
    return !(off < this.jump * 1.5);
  }

  /** Bakes one strip, or everything when lost. Returns false when there was nothing to do. */
  update(renderer: THREE.WebGLRenderer, pass: Pass, x: number, z: number): boolean {
    const all = this.lost(x, z);
    if (all || this.strip === STRIPS) {
      const cx = this.snap(x), cz = this.snap(z);
      if (cx === this.corner.x && cz === this.corner.y) return false;
      this.next.set(cx, cz);
      this.strip = 0;
    }
    do this.bake(renderer, pass); while (all && this.strip < STRIPS);
    return true;
  }

  private bake(renderer: THREE.WebGLRenderer, pass: Pass): void {
    const target = this.targets[1], rows = target.height / STRIPS;
    pass.uniforms.uWindow.value.set(this.next.x, this.next.y, this.size / target.width);
    target.scissorTest = true;
    target.scissor.set(0, this.strip * rows, target.width, rows);
    target.texture.mipmapsAutoUpdate = this.strip === STRIPS - 1;
    pass.render(renderer, target);
    if (++this.strip < STRIPS) return;
    this.targets.reverse();
    this.corner.copy(this.next);
  }

  dispose(): void { this.targets.forEach((t) => t.dispose()); }
}

export class SeabedCache {
  readonly near: SeabedWindow;
  readonly far: SeabedWindow;
  private readonly pass = new Pass(/* glsl */ `
out vec4 outColor;
uniform vec3 uWindow;
${BATHYMETRY_GLSL}
void main() { outColor = seabed(uWindow.xy + gl_FragCoord.xy * uWindow.z, uWindow.z); }
`, { uWindow: { value: new THREE.Vector3() } });

  constructor(resolution: number, anisotropy: number) {
    this.near = new SeabedWindow(18, resolution, resolution / 16, anisotropy);
    this.far = new SeabedWindow(104, resolution, resolution / 16, anisotropy);
  }

  /** Also bakes the floor at the spawn point, so the first visible frame does not pay for it. */
  async compile(renderer: THREE.WebGLRenderer): Promise<unknown> {
    const done = await this.pass.compile(renderer, this.near.target);
    this.near.update(renderer, this.pass, 0, 0);
    this.far.update(renderer, this.pass, 0, 0);
    renderer.setRenderTarget(null);
    return done;
  }

  /** The two windows never bake in the same frame while walking. The near one goes first. */
  update(renderer: THREE.WebGLRenderer, x: number, z: number): void {
    const busy = this.near.update(renderer, this.pass, x, z);
    if (!busy || this.far.lost(x, z)) this.far.update(renderer, this.pass, x, z);
  }

  dispose(): void {
    this.near.dispose();
    this.far.dispose();
    this.pass.dispose();
  }
}

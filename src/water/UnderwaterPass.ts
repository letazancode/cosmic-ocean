import * as THREE from 'three';
import { halfTarget } from '../core/Pass';

/**
 * The real world under the surface, drawn before the water: colour without the way up to the eye, and depth.
 * The water bends, dims and mirrors over it. Empty water is (0, 0, 0, 0) at depth 1.
 */
export class UnderwaterPass {
  readonly target: THREE.WebGLRenderTarget;
  /** Near and far plane of the camera that drew the depth (m), shared by reference with the water. */
  readonly range = new THREE.Vector2(0.08, 5000);
  private readonly saved = new THREE.Color();

  constructor() {
    const depth = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    depth.format = THREE.DepthFormat;
    depth.minFilter = depth.magFilter = THREE.NearestFilter;
    this.target = halfTarget(4, { depthBuffer: true, samples: 0, depthTexture: depth });
  }

  get colorTexture(): THREE.Texture { return this.target.texture; }
  get depthTexture(): THREE.DepthTexture { return this.target.depthTexture!; }

  /** `width` and `height` must be those of the scene image, so that one pixel here is one pixel there. */
  resize(width: number, height: number): void { this.target.setSize(width, height); }

  compile(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Promise<unknown> {
    renderer.setRenderTarget(this.target);
    const done = renderer.compileAsync(scene, camera);
    renderer.setRenderTarget(null);
    return done;
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, scene: THREE.Scene): void {
    const before = renderer.getRenderTarget(), alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.saved);
    this.range.set(camera.near, camera.far);
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);
    renderer.setClearColor(this.saved, alpha);
    renderer.setRenderTarget(before);
  }

  dispose(): void { this.target.dispose(); }
}

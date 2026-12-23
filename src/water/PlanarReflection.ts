import * as THREE from 'three';
import { halfTarget } from '../core/Pass';

/** Clip space to texture space. */
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

/**
 * The outcrop as the still water mirrors it, seen by a camera that hangs as far under y = 0 as the eye stands over it. That camera is
 * not turned inside out: it only looks up where the eye looks down, so every triangle keeps its winding. Its picture is therefore upside
 * down against the mirror image, and `matrix` takes a place on the water to the right texel.
 *
 * Four samples, as in the scene image: three.js resolves them at the end of `render`, and clamps the count to what the GPU has. Nothing
 * reads the depth of this picture, so it needs no depth texture.
 */
export class PlanarReflection {
  readonly target = halfTarget(4, { depthBuffer: true, samples: 4 });
  /** World place to texture, shared by reference with the water. */
  readonly matrix = new THREE.Matrix4();
  readonly camera = new THREE.PerspectiveCamera();
  private readonly saved = new THREE.Color();

  get texture(): THREE.Texture { return this.target.texture; }

  /** `width` and `height` must be those of the scene image, so the mirrored stone is as sharp as the stone itself. */
  resize(width: number, height: number): void { this.target.setSize(width, height); }

  /** Puts the camera under the water. `source` has no roll. */
  aim(source: THREE.PerspectiveCamera): void {
    const { camera } = this, { position: p, rotation: r } = source;
    camera.position.set(p.x, -p.y, p.z);
    camera.rotation.set(-r.x, r.y, 0, 'YXZ');
    camera.fov = source.fov;
    camera.aspect = source.aspect;
    camera.near = source.near;
    camera.far = source.far;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();   // also sets matrixWorldInverse
    this.matrix.copy(BIAS).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  }

  compile(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Promise<unknown> {
    renderer.setRenderTarget(this.target);
    const done = renderer.compileAsync(scene, this.camera);
    renderer.setRenderTarget(null);
    return done;
  }

  /** `scene` holds only what stands out of the water. */
  render(renderer: THREE.WebGLRenderer, source: THREE.PerspectiveCamera, scene: THREE.Scene): void {
    this.aim(source);
    const before = renderer.getRenderTarget(), alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.saved);
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, this.camera);
    renderer.setClearColor(this.saved, alpha);
    renderer.setRenderTarget(before);
  }

  dispose(): void { this.target.dispose(); }
}

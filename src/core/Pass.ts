import * as THREE from 'three';
import { PRECISION_GLSL } from './noise.glsl';

export type Uniforms = Record<string, THREE.IUniform>;

const triangle = new THREE.BufferGeometry();
triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));

const VERTEX = `${PRECISION_GLSL}
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** One full-screen shader pass. Every offscreen step of the scene uses it. */
export class Pass {
  readonly material: THREE.ShaderMaterial | THREE.RawShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(fragment: string, readonly uniforms: Uniforms, material?: THREE.ShaderMaterial) {
    this.material = material ?? new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: `${PRECISION_GLSL}\n${fragment}`,
      uniforms,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    const mesh = new THREE.Mesh(triangle, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.scene.matrixWorldAutoUpdate = false;
  }

  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, face = 0): void {
    renderer.setRenderTarget(target, face);
    renderer.render(this.scene, this.camera);
  }

  /** Compiles for the given target without blocking the page where the browser supports it. */
  compile(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null): Promise<unknown> {
    renderer.setRenderTarget(target);
    const done = renderer.compileAsync(this.scene, this.camera);
    renderer.setRenderTarget(null);
    return done;
  }

  dispose(): void {
    this.material.dispose();
  }
}

export function halfTarget(size: number, options: THREE.RenderTargetOptions = {}): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(size, size, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    ...options,
  });
}

import * as THREE from 'three';

/**
 * The one source of view rays. Sky and water both derive their direction from the pixel centre,
 * so the reflection cannot drift from the sky by interpolation error.
 */
export const VIEW_RAY_GLSL = /* glsl */ `
uniform vec2 uInvResolution;
uniform vec3 uRayRight;
uniform vec3 uRayUp;
uniform vec3 uRayForward;
vec3 viewRay() {
  vec2 ndc = gl_FragCoord.xy * uInvResolution * 2.0 - 1.0;
  return normalize(uRayForward + ndc.x * uRayRight + ndc.y * uRayUp);
}
`;

export const viewRayUniforms = {
  uInvResolution: { value: new THREE.Vector2(1, 1) },
  uRayRight: { value: new THREE.Vector3() },
  uRayUp: { value: new THREE.Vector3() },
  uRayForward: { value: new THREE.Vector3() },
};

export function updateViewRays(camera: THREE.PerspectiveCamera, width: number, height: number): void {
  const e = camera.matrixWorld.elements;
  const ty = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  viewRayUniforms.uInvResolution.value.set(1 / width, 1 / height);
  viewRayUniforms.uRayRight.value.set(e[0], e[1], e[2]).multiplyScalar(ty * camera.aspect);
  viewRayUniforms.uRayUp.value.set(e[4], e[5], e[6]).multiplyScalar(ty);
  viewRayUniforms.uRayForward.value.set(-e[8], -e[9], -e[10]);
}

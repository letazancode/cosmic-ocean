import * as THREE from 'three';

const SIZE = 256;

/**
 * Random lattice values made at startup (no download). Red and green hold neighbouring z slices, so one
 * filtered fetch gives smooth 3D noise. That keeps the sky shader small and quick to compile.
 */
function create(): THREE.DataTexture {
  let s = 0x2f6e2b1;
  const random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const base = Float32Array.from({ length: SIZE * SIZE }, random);
  const data = new Uint16Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const o = (y * SIZE + x) * 4;
      data[o] = THREE.DataUtils.toHalfFloat(base[y * SIZE + x]);
      data[o + 1] = THREE.DataUtils.toHalfFloat(base[((y + 17) % SIZE) * SIZE + ((x + 37) % SIZE)]);
      data[o + 2] = THREE.DataUtils.toHalfFloat(random());
      data[o + 3] = THREE.DataUtils.toHalfFloat(random());
    }
  }
  const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export const noiseUniforms = { uNoise: { value: create() as THREE.Texture } };

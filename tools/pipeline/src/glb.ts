// Shared pieces of the GLB writer (layer-glb.ts): vector and bounds types, and merging a part's meshes.
import type { ObjMesh } from './obj.js';

export type Vec3 = [number, number, number];

export interface GlbBounds {
  min: Vec3;
  max: Vec3;
}

/** Concatenates meshes into one indexed triangle list, shifting positions by `offset` and normalising normals. */
export function mergeMeshes(meshes: ObjMesh[], offset: Vec3) {
  const vertexCount = meshes.reduce((n, m) => n + m.positions.length / 3, 0);
  const indexCount = meshes.reduce((n, m) => n + m.indices.length, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  let v = 0;
  let k = 0;
  for (const m of meshes) {
    if (m.normals.length !== m.positions.length) throw new Error(`${m.fileId}: normal count differs from vertex count`);
    for (let i = 0; i < m.positions.length; i += 3) {
      const o = v * 3 + i;
      for (let a = 0; a < 3; a++) positions[o + a] = m.positions[i + a]! + offset[a]!;
      const x = m.normals[i]!;
      const y = m.normals[i + 1]!;
      const z = m.normals[i + 2]!;
      const len = Math.hypot(x, y, z) || 1;
      normals[o] = x / len;
      normals[o + 1] = y / len;
      normals[o + 2] = z / len;
    }
    for (const i of m.indices) indices[k++] = i + v;
    v += m.positions.length / 3;
  }
  return { positions, normals, indices };
}

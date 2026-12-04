import { expect, test } from 'vitest';
import { mergeMeshes } from '../src/glb.js';
import type { ObjMesh } from '../src/obj.js';

type Vec3 = [number, number, number];

/** One triangle in glTF space (metres, Y-up), shifted by `d`, with an unnormalised normal. */
function tri(d: Vec3 = [0, 0, 0]): ObjMesh {
  const [x, y, z] = d;
  return {
    fileId: 'FJ0',
    conceptId: 'FMA0',
    name: 'triangle',
    positions: new Float32Array([x, y, z, x + 0.1, y, z, x, y + 0.1, z]),
    normals: new Float32Array([0, 0, 2, 0, 0, 2, 0, 0, 2]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

test('mergeMeshes concatenates meshes, shifts every position by the offset and normalises normals', () => {
  const { positions, normals, indices } = mergeMeshes([tri(), tri([0, 0, 0.05])], [1, 2, 3]);
  expect(Array.from(indices)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(positions).toHaveLength(18);
  [1, 2, 3, 1.1, 2, 3, 1, 2.1, 3].forEach((v, i) => expect(positions[i]).toBeCloseTo(v, 6));
  expect(positions[17]).toBeCloseTo(3.05, 6);
  for (let i = 0; i < normals.length; i += 3) expect([normals[i], normals[i + 1], normals[i + 2]]).toEqual([0, 0, 1]);
});

test('mergeMeshes refuses a mesh whose normal count differs from its vertex count', () => {
  const bad = { ...tri(), fileId: 'FJ7', normals: new Float32Array([0, 0, 1]) };
  expect(() => mergeMeshes([bad], [0, 0, 0])).toThrow(/FJ7: normal count differs/);
});

import { expect, test } from 'vitest';
import { removeSpecks, weldByPosition } from '../src/mesh-cleanup.js';
import type { ObjMesh } from '../src/obj.js';

/** Synthetic: a mesh from triangles given as corner positions (each triangle its own three vertices), normals +z. */
function soup(fileId: string, triangles: number[][][]): ObjMesh {
  const positions = Float32Array.from(triangles.flat(2));
  const normals = new Float32Array(positions.length).map((_, i) => (i % 3 === 2 ? 1 : 0));
  return { fileId, conceptId: fileId, name: fileId, positions, normals, indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) };
}
/** A flat strip of `n` triangles along +x from `x0` (metres), at height `y`: connected through shared positions. */
function strip(x0: number, n: number, y = 0, size = 0.01): number[][][] {
  const out: number[][][] = [];
  for (let i = 0; i < n; i++) {
    const x = x0 + Math.floor(i / 2) * size;
    out.push(i % 2 === 0 ? [[x, y, 0], [x + size, y, 0], [x, y + size, 0]] : [[x + size, y, 0], [x + size, y + size, 0], [x, y + size, 0]]);
  }
  return out;
}
const triangleCount = (m: ObjMesh) => m.indices.length / 3;

test('weldByPosition: vertices at one position become one, with the area-weighted normal of the triangles around it', () => {
  // A roof: two triangles meeting at the ridge (y = 1) at a right angle, each with its own copy of the ridge vertices
  // and its own face normal, as BodyParts3D splits vertices along a normal seam.
  const s = Math.SQRT1_2;
  const roof: ObjMesh = {
    fileId: 'FJ1', conceptId: 'FMA1', name: 'roof',
    positions: Float32Array.from([0, 1, 0, 1, 1, 0, 0, 0, 1, /* */ 1, 1, 0, 0, 1, 0, 1, 0, -1]),
    normals: Float32Array.from([0, s, s, 0, s, s, 0, s, s, /* */ 0, s, -s, 0, s, -s, 0, s, -s]),
    indices: Uint32Array.from([0, 2, 1, 3, 5, 4]),
  };
  const w = weldByPosition(roof);
  expect(w).toMatchObject({ fileId: 'FJ1', conceptId: 'FMA1', name: 'roof' });
  expect(w.positions.length / 3).toBe(4); // the two ridge vertices are shared
  expect(triangleCount(w)).toBe(2);
  // Each triangle keeps its corners, now through the shared vertices.
  const corners = (m: ObjMesh, t: number) => [0, 1, 2].map((k) => [...m.positions.subarray(m.indices[t * 3 + k]! * 3, m.indices[t * 3 + k]! * 3 + 3)]);
  expect(corners(w, 0)).toEqual(corners(roof, 0));
  expect(corners(w, 1)).toEqual(corners(roof, 1));
  // A ridge vertex's normal bisects the two faces (straight up); the eaves keep their face's normal. All unit length.
  const normalAt = (p: number[]) => {
    for (let v = 0; v < w.positions.length / 3; v++) {
      if ([0, 1, 2].every((a) => w.positions[v * 3 + a] === p[a])) return [...w.normals.subarray(v * 3, v * 3 + 3)];
    }
    throw new Error(`no vertex at ${p}`);
  };
  for (const [p, n] of [[[0, 1, 0], [0, 1, 0]], [[1, 1, 0], [0, 1, 0]], [[0, 0, 1], [0, s, s]], [[1, 0, -1], [0, s, -s]]] as const) {
    normalAt([...p]).forEach((c, a) => expect(c).toBeCloseTo(n[a]!, 6));
  }
  // A mesh with no shared positions keeps its vertices and triangles.
  const apart = soup('FJ2', [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]);
  expect(weldByPosition(apart).positions).toEqual(apart.positions);
  expect(weldByPosition(apart).indices).toEqual(apart.indices);
});

test('removeSpecks: drops small pieces far from every large piece of the part, in any of its meshes, and says what it dropped', () => {
  const settings = { maxTriangles: 4, minGapM: 0.008 };
  // FJ1: a large piece (12 triangles) at x 0…6 cm; a speck (2 triangles) 5 mm off its end, kept (too close); a speck
  // 3 cm off, dropped. FJ2: a large piece 20 cm away (another muscle of a set: kept), a speck 2 mm from it (kept),
  // and a speck far from both large pieces (dropped). FJ3: only a speck far from everything (dropped, mesh gone).
  const fj1 = soup('FJ1', [...strip(0, 12), ...strip(0.065, 2), ...strip(0.09, 2)]);
  const fj2 = soup('FJ2', [...strip(0.26, 6), ...strip(0.292, 2), ...strip(0.5, 3)]);
  const fj3 = soup('FJ3', strip(-0.3, 2));
  const { meshes, removed } = removeSpecks([fj1, fj2, fj3], settings);
  expect(meshes.map((m) => [m.fileId, triangleCount(m)])).toEqual([['FJ1', 14], ['FJ2', 8]]);
  expect(removed).toEqual([
    { meshId: 'FJ1', triangles: 2, gapM: expect.closeTo(0.03, 4) },
    { meshId: 'FJ2', triangles: 3, gapM: expect.closeTo(0.21, 4) },
    { meshId: 'FJ3', triangles: 2, gapM: expect.closeTo(0.29, 4) },
  ]);
  // The kept triangles are exactly the ones that were not dropped, with only the vertices they use.
  expect(Math.max(...meshes[0]!.positions.filter((_, i) => i % 3 === 0))).toBeCloseTo(0.075, 6);
  expect(meshes[0]!.positions.length / 3).toBe(meshes[0]!.indices.length);

  // Nothing to drop: the same mesh objects come back. A part whose pieces are all small keeps its largest one.
  const whole = soup('FJ4', [...strip(0, 12), ...strip(0.065, 2)]);
  const kept = removeSpecks([whole], settings);
  expect(kept.removed).toEqual([]);
  expect(kept.meshes[0]).toBe(whole);
  const small = removeSpecks([soup('FJ5', [...strip(0, 3), ...strip(0.5, 2)])], settings);
  expect(small.meshes.map(triangleCount)).toEqual([3]);
  expect(small.removed).toEqual([{ meshId: 'FJ5', triangles: 2, gapM: expect.closeTo(0.48, 4) }]);
});

test('removeSpecks: a piece is one by shared positions, whatever the vertex indices say', () => {
  // The large piece's triangles have their own vertices (a normal seam everywhere); a 2-triangle piece touching it
  // shares only positions with it. Neither may be split by index into specks.
  const settings = { maxTriangles: 4, minGapM: 0.008 };
  const m = soup('FJ1', [...strip(0, 6), ...strip(0.03, 2)]);
  const r = removeSpecks([m], settings);
  expect(r.removed).toEqual([]);
  expect(r.meshes[0]).toBe(m);
});

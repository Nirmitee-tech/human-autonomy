import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CURATION_DIR, readTable } from '../src/curation.js';
import { bp3dObjDir } from '../src/fetch.js';
import { readPartMeshes } from '../src/layer-input.js';
import { LAYER_PART_COLUMNS } from '../src/layer-curation.js';
import { removeSpecks, WELD_CREASE_ANGLE_DEG, weldByPosition } from '../src/mesh-cleanup.js';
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

const corners = (m: ObjMesh, t: number) => [0, 1, 2].map((k) => [...m.positions.subarray(m.indices[t * 3 + k]! * 3, m.indices[t * 3 + k]! * 3 + 3)]);
const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));
const degreesBetween = (a: number[], b: number[]) => {
  const [p, q] = [unit(a), unit(b)];
  return (Math.acos(Math.max(-1, Math.min(1, p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!))) * 180) / Math.PI;
};
/** The normal of triangle `t` from its winding. */
function faceNormal(m: ObjMesh, t: number): number[] {
  const [a, b, c] = corners(m, t);
  const e1 = [0, 1, 2].map((k) => b![k]! - a![k]!);
  const e2 = [0, 1, 2].map((k) => c![k]! - a![k]!);
  return [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
}
/** Two triangles, each with its own three vertices and its face normal on them (a seam along any shared edge). */
function pair(a: number[][], b: number[][]): ObjMesh {
  const m: ObjMesh = {
    fileId: 'FJ1', conceptId: 'FMA1', name: 'pair', positions: Float32Array.from([...a, ...b].flat()),
    normals: new Float32Array(18), indices: Uint32Array.from([0, 1, 2, 3, 4, 5]),
  };
  for (let t = 0; t < 2; t++) for (let k = 0; k < 3; k++) m.normals.set(unit(faceNormal(m, t)), (t * 3 + k) * 3);
  return m;
}

test('weldByPosition: copies of a vertex whose normals lie within the crease angle become one, with their mean normal', () => {
  // A shallow roof: two triangles meeting at the ridge (y = 1), each face tilted 20° from straight up (40° apart, within
  // WELD_CREASE_ANGLE_DEG), each with its own copy of the ridge vertices, as BodyParts3D splits vertices along a crease.
  const [sin, cos] = [Math.sin(Math.PI / 9), Math.cos(Math.PI / 9)];
  const roof = pair([[0, 1, 0], [0, 1 - sin, cos], [1, 1, 0]], [[1, 1, 0], [1, 1 - sin, -cos], [0, 1, 0]]);
  expect(degreesBetween(faceNormal(roof, 0), faceNormal(roof, 1))).toBeCloseTo(40, 4);
  const w = weldByPosition(roof);
  expect(w).toMatchObject({ fileId: 'FJ1', conceptId: 'FMA1', name: 'pair' });
  expect(w.positions.length / 3).toBe(4); // the two ridge vertices are shared
  expect(triangleCount(w)).toBe(2);
  // Each triangle keeps its corners, now through the shared vertices.
  expect(corners(w, 0)).toEqual(corners(roof, 0));
  expect(corners(w, 1)).toEqual(corners(roof, 1));
  // A ridge vertex's normal is the mean of its copies' (straight up); the eaves keep their own. All unit length.
  const normalAt = (p: number[]) => {
    for (let v = 0; v < w.positions.length / 3; v++) {
      if ([0, 1, 2].every((a) => w.positions[v * 3 + a] === Math.fround(p[a]!))) return [...w.normals.subarray(v * 3, v * 3 + 3)];
    }
    throw new Error(`no vertex at ${p}`);
  };
  for (const [p, n] of [
    [[0, 1, 0], [0, 1, 0]],
    [[1, 1, 0], [0, 1, 0]],
    [[0, 1 - sin, cos], unit(faceNormal(roof, 0))],
    [[1, 1 - sin, -cos], unit(faceNormal(roof, 1))],
  ]) {
    normalAt(p!).forEach((c, a) => expect(c).toBeCloseTo(n![a]!, 6));
  }
  // A mesh with no shared positions keeps its vertices, triangles and normals.
  const apart = soup('FJ2', [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]);
  expect(weldByPosition(apart)).toEqual(apart);
});

test('weldByPosition: a knife edge stays split, so every corner keeps a normal within the crease angle of its face', () => {
  // A thin wedge: B folds back under A along their shared edge (p0, p1), its face 168° from A's. Merged, the edge's
  // normal would point along one face and away from the other (shaded inside out); split, each face keeps its own.
  const [p0, p1, p2, p3] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0.5, 0.05]];
  const wedge = pair([p0!, p1!, p2!], [p0!, p3!, p1!]);
  expect(degreesBetween(faceNormal(wedge, 0), faceNormal(wedge, 1))).toBeGreaterThan(160);
  // Back-to-back: the same three positions, wound both ways (a sheet of no thickness).
  const sheet = pair([p0!, p1!, p2!], [p0!, p2!, p1!]);
  for (const m of [wedge, sheet]) {
    const w = weldByPosition(m);
    expect(w.positions.length / 3).toBe(6);
    for (let t = 0; t < 2; t++) {
      for (let k = 0; k < 3; k++) {
        const v = w.indices[t * 3 + k]!;
        expect(degreesBetween([...w.normals.subarray(v * 3, v * 3 + 3)], faceNormal(w, t))).toBeLessThanOrEqual(WELD_CREASE_ANGLE_DEG);
      }
    }
  }
  expect(WELD_CREASE_ANGLE_DEG).toBe(60);
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = existsSync(new URL('../.cache/bp3d-isa-obj', import.meta.url));

// The muscle meshes, welded as the build welds them: no vertex's normal turns more than 90° from its source normal
// (one that does is shaded inside out on one side of a fold). The unwelded source normals agree with the triangles'
// winding (2 of 2,402,096 triangles disagree), so they are the reference.
test.skipIf(!hasCache)('real data: welding the muscle meshes turns no source normal by more than 90°', async () => {
  const csv = readFileSync(join(CURATION_DIR, 'muscles-parts.csv'), 'utf8');
  const meshIds = [...new Set(readTable(csv, LAYER_PART_COLUMNS, 'muscles-parts.csv').flatMap((r) => r.male_mesh_ids.split(' ')))];
  expect(meshIds).toHaveLength(425);
  const objDir = await bp3dObjDir();
  let vertices = 0;
  let over90 = 0;
  let over120 = 0;
  for (const id of meshIds) {
    const [mesh] = await readPartMeshes(objDir, [id]);
    const w = weldByPosition(mesh!);
    // Triangles keep their order and corners, so corner k of triangle t maps a source vertex to its welded one.
    const to = new Int32Array(mesh!.positions.length / 3).fill(-1);
    for (let i = 0; i < mesh!.indices.length; i++) to[mesh!.indices[i]!] = w.indices[i]!;
    to.forEach((u, v) => {
      if (u < 0) return;
      vertices++;
      const turn = degreesBetween([...mesh!.normals.subarray(v * 3, v * 3 + 3)], [...w.normals.subarray(u * 3, u * 3 + 3)]);
      if (turn > 90) over90++;
      if (turn > 120) over120++;
    });
  }
  expect(vertices).toBe(1_731_384);
  expect({ over90, over120 }).toEqual({ over90: 0, over120: 0 });
}, 600_000);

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

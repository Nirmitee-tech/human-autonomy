import { expect, test } from 'vitest';
import type { Vec3 } from '../src/glb.js';
import { insideFraction, maxPenetration, SurfaceUnion } from '../src/lungs/checks.js';
import { warpLobes, wendland } from '../src/lungs/warp.js';
import type { ObjMesh } from '../src/obj.js';

/** An icosphere of radius `r` about `c`, subdivided `n` times, outward-wound, with radial normals. */
function sphere(r: number, n = 3, c: Vec3 = [0, 0, 0]): ObjMesh {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts: Vec3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  let faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const unitV = (v: Vec3): Vec3 => v.map((x) => x / Math.hypot(...v)) as Vec3;
  verts = verts.map(unitV);
  for (let s = 0; s < n; s++) {
    const mids = new Map<string, number>();
    const mid = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (!mids.has(key)) {
        verts.push(unitV(verts[a]!.map((x, k) => (x + verts[b]![k]!) / 2) as Vec3));
        mids.set(key, verts.length - 1);
      }
      return mids.get(key)!;
    };
    faces = faces.flatMap(([a, b, c]) => {
      const [ab, bc, ca] = [mid(a!, b!), mid(b!, c!), mid(c!, a!)];
      return [[a!, ab, ca], [b!, bc, ab], [c!, ca, bc], [ab, bc, ca]];
    });
  }
  return {
    fileId: 'sphere', conceptId: 'sphere', name: 'sphere',
    positions: Float32Array.from(verts.flatMap((v) => v.map((x, k) => x * r + c[k]!))),
    normals: Float32Array.from(verts.flat()),
    indices: Uint32Array.from(faces.flat()),
  };
}

const faceNormals = (m: ObjMesh): Vec3[] =>
  Array.from({ length: m.indices.length / 3 }, (_, f) => {
    const [a, b, c] = [0, 1, 2].map((k) => [...m.positions.subarray(m.indices[f * 3 + k]! * 3, m.indices[f * 3 + k]! * 3 + 3)]) as [number[], number[], number[]];
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  });
function largestMove(a: ObjMesh, b: ObjMesh): number {
  let m = 0;
  for (let i = 0; i < a.positions.length; i += 3) m = Math.max(m, Math.hypot(a.positions[i]! - b.positions[i]!, a.positions[i + 1]! - b.positions[i + 1]!, a.positions[i + 2]! - b.positions[i + 2]!));
  return m;
}

test('wendland: the C2 Wendland function, 1 at the centre and 0 from the support radius on', () => {
  expect(wendland(0)).toBe(1);
  expect(wendland(1)).toBe(0);
  expect(wendland(1.5)).toBe(0);
  expect(wendland(0.5)).toBeCloseTo(0.5 ** 4 * 3, 12);
});

test('warpLobes pushes the surface off an obstacle and pulls it over an airway point, smoothly and within the cap', () => {
  const lung = sphere(0.1, 4);
  const obstacle: Vec3 = [0.085, 0, 0]; // 15 mm inside, near +x
  const airwayOut: Vec3 = [-0.11, 0, 0]; // 10 mm outside, near −x
  const airwayIn: Vec3[] = [[0, 0, 0], [0.03, 0.02, -0.01], [-0.05, 0.01, 0.02]];
  const before = new SurfaceUnion([lung]);
  expect(before.depth(obstacle)).toBeCloseTo(0.015, 3);
  expect(before.contains(airwayOut)).toBe(false);

  const r = warpLobes([lung], { obstacles: [obstacle], airway: [airwayOut, ...airwayIn] }, { radius: 0.08, maxDisplacement: 0.04, airwayInside: 1 });
  const [out] = r.meshes as [ObjMesh];
  expect(maxPenetration([obstacle], [out])).toBeLessThanOrEqual(0.005);
  expect(insideFraction([airwayOut, ...airwayIn], [out])).toBe(1);
  expect(r.maxDisplacement).toBeLessThanOrEqual(0.04 + 1e-9);
  expect(largestMove(lung, out)).toBeCloseTo(r.maxDisplacement, 6);
  expect(r.radius).toBe(0.08);
  // No triangle flips; the far side of the sphere barely moves.
  const n0 = faceNormals(lung);
  faceNormals(out).forEach((n, f) => expect(n[0] * n0[f]![0] + n[1] * n0[f]![1] + n[2] * n0[f]![2]).toBeGreaterThan(0));
  expect(r.flipped).toBe(0);
  for (let i = 0; i < lung.positions.length; i += 3) {
    if (Math.abs(lung.positions[i + 1]!) > 0.09) expect(Math.abs(out.positions[i + 1]! - lung.positions[i + 1]!)).toBeLessThan(0.002);
  }
  // Normals stay unit length; ids and indices are kept.
  for (let i = 0; i < out.normals.length; i += 3) expect(Math.hypot(out.normals[i]!, out.normals[i + 1]!, out.normals[i + 2]!)).toBeCloseTo(1, 5);
  expect([...out.indices]).toEqual([...lung.indices]);
  expect(out.fileId).toBe('sphere');
});

test('warpLobes never moves a vertex further than maxDisplacement, even when the obstacles ask for more', () => {
  const lung = sphere(0.1, 4);
  const r = warpLobes([lung], { obstacles: [[0.03, 0, 0]], airway: [] }, { radius: 0.1, maxDisplacement: 0.04, airwayInside: 1 });
  expect(r.maxDisplacement).toBeLessThanOrEqual(0.04 + 1e-9);
  expect(largestMove(lung, r.meshes[0]!)).toBeLessThanOrEqual(0.04 + 1e-6);
  expect(maxPenetration([[0.03, 0, 0]], r.meshes)).toBeGreaterThan(0.005); // 70 mm deep: out of reach, and reported as such
  expect(() => warpLobes([lung], { obstacles: [], airway: [] }, { radius: 0.05, maxDisplacement: 0.04, airwayInside: 1 })).toThrow(/radius/);
});

test('warpLobes with nothing to do returns the lobes unchanged', () => {
  const lung = sphere(0.1, 2);
  const r = warpLobes([lung], { obstacles: [[0.5, 0, 0]], airway: [[0, 0, 0]] }, { radius: 0.08, maxDisplacement: 0.04, airwayInside: 0.95 });
  expect(r.maxDisplacement).toBe(0);
  expect([...r.meshes[0]!.positions]).toEqual([...lung.positions]);
});

test('ruling C23: a degenerate triangle (zero normal) neither blocks the warp nor counts as flipped', () => {
  const lung = sphere(0.1, 4);
  // One more triangle on two of the sphere's vertices, the first repeated: its normal is zero before and after.
  const [a, b] = [lung.indices[0]!, lung.indices[1]!];
  const degenerate: ObjMesh = { ...lung, indices: Uint32Array.from([...lung.indices, a, a, b]) };
  const obstacle: Vec3 = [0.085, 0, 0]; // 15 mm inside, near +x
  const r = warpLobes([degenerate], { obstacles: [obstacle], airway: [] }, { radius: 0.08, maxDisplacement: 0.04, airwayInside: 1 });
  expect(r.rounds).toBeGreaterThan(0);
  expect(maxPenetration([obstacle], r.meshes)).toBeLessThanOrEqual(0.005);
  expect(r.flipped).toBe(0);
  // The same warp as without the degenerate triangle.
  const plain = warpLobes([lung], { obstacles: [obstacle], airway: [] }, { radius: 0.08, maxDisplacement: 0.04, airwayInside: 1 });
  expect([...r.meshes[0]!.positions]).toEqual([...plain.meshes[0]!.positions]);
});

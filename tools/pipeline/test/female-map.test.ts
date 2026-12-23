import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { carry, carryAll, readBodyMap, SkinBand, tuck, TUCK_FROM_M, TUCK_TO_M, type BodyMap } from '../src/female-map.js';
import type { Vec3 } from '../src/glb.js';
import type { ObjMesh } from '../src/obj.js';

/** A map of one centre far off: p → p + A(p) (mm), with no bending. */
const affine = (rows: number[], shift: Vec3 = [0, 0, 0]): BodyMap => ({
  maps: [{ centre: [0, 0, 0], size: 1, centres: new Float64Array([1e3, 0, 0]), weights: new Float64Array([0, 0, 0, ...rows]) }],
  shift,
});
/** A box from −h to h (m) about the origin, `n` cells a side, facing out. */
function box(h: number, n = 8): ObjMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const axis of [0, 1, 2]) for (const s of [-1, 1]) {
    const base = positions.length / 3;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const p = [0, 0, 0];
      p[axis] = s * h;
      p[(axis + 1) % 3] = -h + (2 * h * i) / n;
      p[(axis + 2) % 3] = -h + (2 * h * j) / n;
      positions.push(...p);
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const a = base + i * (n + 1) + j, b = a + n + 1;
      indices.push(...(s > 0 ? [a, b, a + 1, a + 1, b, b + 1] : [a, a + 1, b, a + 1, b + 1, b]));
    }
  }
  return { fileId: 'box', conceptId: 'box', name: 'box', positions: new Float32Array(positions), normals: new Float32Array(positions.length), indices: new Uint32Array(indices) };
}

test('carry: moves in BodyParts3D millimetres between the two offsets, and turns the normals with the surface', () => {
  // x stretched to double; BodyParts3D (x, y, z) mm is glTF (x, z, −y) m.
  const map = affine([10, 20, 30, 1, 0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0]);
  const s = Math.SQRT1_2;
  const out = carry(map, { positions: new Float32Array([0.1, 0.5, 0.2]), normals: new Float32Array([s, s, 0]) }, [0, 0.1, 0], [0, 0, 0.5]);
  // His point is (100, −200, 400) mm; hers (100·2 + 10 + 1, −180, 430) mm.
  [0.211, 0.43, 0.18 + 0.5].forEach((v, i) => expect(out.positions[i]).toBeCloseTo(v, 6));
  // A normal turns by the inverse transpose: the stretched axis counts half.
  const n = Math.hypot(0.5, 1);
  [0.5 / n, 1 / n, 0].forEach((v, i) => expect(out.normals[i]).toBeCloseTo(v, 6));
});

test('carry: a radial centre pulls its own point by the weights, and the point far off by the affine part alone', () => {
  const map: BodyMap = { maps: [{ centre: [0, 0, 0], size: 100, centres: new Float64Array([0, 0, 0, 1, 0, 0]), weights: new Float64Array([5, 0, 0, -5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) }], shift: [0, 0, 0] };
  const at = (x: number) => carry(map, { positions: new Float32Array([x, 0, 0]), normals: new Float32Array([0, 1, 0]) }, [0, 0, 0], [0, 0, 0]).positions[0]!;
  expect(at(0)).toBeCloseTo(0.005, 6); // −0·5 + 1·5
  expect(at(0.1)).toBeCloseTo(0.1 - 0.005, 6);
});

test('readBodyMap: reads what tools/female writes, and refuses files that do not match map.json', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'map-'));
  try {
    writeFileSync(join(dir, 'map.json'), JSON.stringify({ maps: [{ centres: 1, centre: [1, 2, 3], size: 9 }], shift: [4, 0, 0] }));
    writeFileSync(join(dir, 'centres.f32'), Buffer.from(new Float32Array([0.5, 1, 2]).buffer));
    writeFileSync(join(dir, 'weights.f64'), Buffer.from(new Float64Array(15).map((_, i) => i).buffer));
    const map = await readBodyMap(dir);
    expect(map.shift).toEqual([4, 0, 0]);
    expect(map.maps[0]).toMatchObject({ centre: [1, 2, 3], size: 9 });
    expect([...map.maps[0]!.centres]).toEqual([0.5, 1, 2]);
    expect(map.maps[0]!.weights).toHaveLength(15);
    writeFileSync(join(dir, 'centres.f32'), Buffer.from(new Float32Array(6).buffer));
    await expect(readBodyMap(dir)).rejects.toThrow(/do not match its map\.json/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('SkinBand: the nearest point of the skin within the band is the true one; further in, none', () => {
  const skin = new SkinBand([box(0.1)]);
  for (const d of [0.001, 0.004, 0.0079]) {
    const inside = skin.nearest([0.1 - d, 0.013, -0.027])!;
    expect(inside.distance).toBeCloseTo(d, 6);
    inside.point.forEach((v, i) => expect(v).toBeCloseTo([0.1, 0.013, -0.027][i]!, 6));
  }
  expect(skin.nearest([0.1 - TUCK_FROM_M - 0.001, 0, 0])).toBeUndefined();
  expect(skin.nearest([0.15, 0, 0])).toBeUndefined();
  expect(skin.nearest([0.15, 0, 0], true)!.distance).toBeCloseTo(0.05, 6); // outside: at any distance
  expect([skin.contains([0, 0, 0]), skin.contains([0.15, 0, 0])]).toEqual([true, false]);
});

test('tuck: everything ends under the skin, in the same order of depth, and what is deep does not move', () => {
  const skin = new SkinBand([box(0.1)]);
  const offset: Vec3 = [0.5, 1, -0.25];
  const depths = [-0.015, -0.006, -0.001, 0.0005, 0.002, 0.005, 0.0079, 0.02, 0.06];
  const p = new Float32Array(depths.flatMap((d) => [offset[0] + 0.1 - d, offset[1] + 0.01, offset[2] + 0.02]));
  expect(tuck(p, skin, offset)).toBeCloseTo(0.015, 5);
  const after = depths.map((_, i) => offset[0] + 0.1 - p[i * 3]!);
  after.forEach((d, i) => {
    expect(d).toBeGreaterThan(TUCK_TO_M);
    if (i > 0) expect(d).toBeGreaterThan(after[i - 1]!);
    if (depths[i]! >= TUCK_FROM_M) expect(d).toBeCloseTo(depths[i]!, 6);
    expect(p[i * 3 + 1]).toBeCloseTo(offset[1] + 0.01, 5);
  });
  expect(tuck(new Float32Array([0.5, 1, -0.25]), skin, offset)).toBe(0);
});

test('carryAll: gives what carry gives, keeps it, and carries again when the map, the offsets or his geometry change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'carried-'));
  try {
    const map = affine([10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const his = [1, 2].map((n) => ({ positions: new Float32Array(n * 3).fill(n / 10), normals: new Float32Array(n * 3).fill(Math.sqrt(1 / 3)) }));
    const zero: Vec3 = [0, 0, 0];
    const first = await carryAll('x', map, 'a', his, zero, zero, dir);
    expect(first).toEqual(his.map((h) => carry(map, h, zero, zero)));
    const file = join(dir, 'x.bin');
    const kept = readFileSync(file);
    // Kept: another map under the same sha is not looked at.
    expect(await carryAll('x', affine([99, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'a', his, zero, zero, dir)).toEqual(first);
    expect(readFileSync(file).equals(kept)).toBe(true);
    // Another map's sha, another offset or another geometry: carried again.
    const other = affine([99, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect((await carryAll('x', other, 'b', his, zero, zero, dir))[0]!.positions[0]).toBeCloseTo(0.199, 6);
    expect((await carryAll('x', other, 'b', his, zero, [1, 0, 0], dir))[0]!.positions[0]).toBeCloseTo(1.199, 6);
    his[0]!.positions[0] = 0.3;
    expect((await carryAll('x', other, 'b', his, zero, [1, 0, 0], dir))[0]!.positions[0]).toBeCloseTo(1.399, 6);
    // A damaged entry is replaced.
    writeFileSync(file, readFileSync(file).subarray(0, 40));
    expect((await carryAll('x', other, 'b', his, zero, [1, 0, 0], dir))[0]!.positions[0]).toBeCloseTo(1.399, 6);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

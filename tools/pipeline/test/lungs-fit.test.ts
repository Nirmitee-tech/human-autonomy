import { expect, test } from 'vitest';
import type { Vec3 } from '../src/glb.js';
import type { LungCheckInput } from '../src/lungs/checks.js';
import {
  AIRWAY_PAIRS, airwayHilum, applyAxisScale, applySimilarity, boundedSearch, canonicalPoints, directionPoint, fitLungs, fitRigid, fitSimilarity,
  rotationDegrees, transformPoint, treeOrigin, type Similarity,
} from '../src/lungs/fit.js';
import type { ObjMesh } from '../src/obj.js';
import { permuted, reordered, syntheticLungs } from './synthetic-lungs.js';

const DEG = Math.PI / 180;
/** Rotation by `deg` about +y, row-major. */
const aboutY = (deg: number): number[] => {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};
const KNOWN: Similarity = { scale: 1.07, rotation: aboutY(12), translation: [0.031, -0.452, 0.118] };

/** Ten points spread in 3D (not coplanar), in metres. */
const POINTS: Vec3[] = [
  [0.01, 0.02, 0.03], [-0.05, 0.11, 0.02], [0.09, -0.04, 0.07], [0.12, 0.08, -0.06], [-0.07, -0.09, 0.05],
  [0.03, 0.15, -0.11], [-0.13, 0.04, -0.02], [0.06, -0.12, -0.08], [0.15, 0.01, 0.12], [-0.02, -0.06, 0.14],
];

test('fitSimilarity recovers a known similarity (scale 1.07, 12° about y, a translation) from 10 pairs, to 1e-9', () => {
  const to = POINTS.map((p) => transformPoint(KNOWN, p));
  const fit = fitSimilarity(POINTS, to);
  expect(Math.abs(fit.scale - KNOWN.scale)).toBeLessThan(1e-9);
  fit.rotation.forEach((r, i) => expect(Math.abs(r - KNOWN.rotation[i]!)).toBeLessThan(1e-9));
  fit.translation.forEach((t, i) => expect(Math.abs(t - KNOWN.translation[i]!)).toBeLessThan(1e-9));
  expect(Math.abs(rotationDegrees(fit) - 12)).toBeLessThan(1e-7);
});

test('fitSimilarity returns a proper rotation (never a reflection), even for mirrored targets', () => {
  const mirrored = POINTS.map(([x, y, z]): Vec3 => [-x, y, z]);
  const r = fitSimilarity(POINTS, mirrored).rotation;
  const det =
    r[0]! * (r[4]! * r[8]! - r[5]! * r[7]!) - r[1]! * (r[3]! * r[8]! - r[5]! * r[6]!) + r[2]! * (r[3]! * r[7]! - r[4]! * r[6]!);
  expect(det).toBeCloseTo(1, 12);
});

test('fitSimilarity needs at least 3 pairs of equal count', () => {
  expect(() => fitSimilarity(POINTS.slice(0, 2), POINTS.slice(0, 2))).toThrow(/at least 3/);
  expect(() => fitSimilarity(POINTS, POINTS.slice(1))).toThrow(/same number/);
});

test('applySimilarity moves the positions and turns the normals, keeping the ids and the indices', () => {
  const mesh: ObjMesh = {
    fileId: 'f', conceptId: 'c', name: 'n',
    positions: Float32Array.from([0.1, 0, 0, 0, 0.2, 0, 0, 0, 0.3]),
    normals: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    indices: Uint32Array.from([0, 1, 2]),
  };
  const out = applySimilarity(mesh, KNOWN);
  expect([out.fileId, out.conceptId, out.name]).toEqual(['f', 'c', 'n']);
  expect([...out.indices]).toEqual([0, 1, 2]);
  for (let v = 0; v < 3; v++) {
    const p = transformPoint(KNOWN, [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!]);
    p.forEach((x, k) => expect(out.positions[v * 3 + k]).toBeCloseTo(x, 6));
  }
  // +x turns by 12° about y: (cos 12°, 0, -sin 12°); normals stay unit length.
  expect(out.normals[0]).toBeCloseTo(Math.cos(12 * DEG), 6);
  expect(out.normals[2]).toBeCloseTo(-Math.sin(12 * DEG), 6);
  expect(Math.hypot(out.normals[3]!, out.normals[4]!, out.normals[5]!)).toBeCloseTo(1, 6);
  expect(mesh.positions[0]).toBeCloseTo(0.1, 7); // the input is not changed
});

test('AIRWAY_PAIRS: every HuBMAP segmental bronchus once, each with a BodyParts3D tree of its side, lobar and trunk nodes unpaired', () => {
  const hubmap = AIRWAY_PAIRS.map((p) => p.hubmap);
  const bp3d = AIRWAY_PAIRS.map((p) => p.bp3d);
  expect(new Set(hubmap).size).toBe(hubmap.length);
  expect(new Set(bp3d).size).toBe(bp3d.length);
  for (const p of AIRWAY_PAIRS) {
    expect(p.hubmap).toMatch(p.side === 'right' ? /^VH_M_right_/ : /^VH_M_left_/);
    expect(p.bp3d).toMatch(/(segmental|lingular) bronchial tree$/);
    if (/^(Right|Left) /.test(p.bp3d)) expect(p.bp3d.startsWith(p.side === 'right' ? 'Right ' : 'Left ')).toBe(true);
  }
  // HuBMAP has 10 right segmental bronchi and 9 left ones (its left apical bronchus is the only one for the apical and
  // posterior segments); the lobar bronchi, the lingular trunk and the unnamed VH_M_bronchus are not segmental.
  expect(AIRWAY_PAIRS.filter((p) => p.side === 'right')).toHaveLength(10);
  expect(AIRWAY_PAIRS.filter((p) => p.side === 'left')).toHaveLength(9);
  for (const unpaired of ['VH_M_left_lingular_bronchus', 'VH_M_right_lower_lobar_bronchus', 'VH_M_bronchus']) {
    expect(hubmap).not.toContain(unpaired);
  }
});

/** A synthetic airway: straight branches leaving a hub point, each a line of points from `start` to `start + len·dir`. */
function branch(hub: Vec3, dir: Vec3, gap: number, len: number, n = 100): Vec3[] {
  const u = dir.map((x) => x / Math.hypot(...dir)) as Vec3;
  return Array.from({ length: n }, (_, i) => hub.map((h, k) => h + u[k]! * (gap + (len * i) / (n - 1))) as Vec3);
}
const HUB: Vec3 = [0.05, 1.2, 0.08];
/** Symmetric branches: the point with the least summed distance to them is the hub itself. */
const DIRS: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

test('airwayHilum finds the point nearest all the trees at once; treeOrigin averages the 5% of a tree nearest it', () => {
  const trees = DIRS.map((d, i) => branch(HUB, d, 0.01, 0.04 + 0.01 * i));
  const h = airwayHilum(trees);
  // The hub is 10 mm from every tree's first point, and the minimiser of the summed distances.
  expect(Math.hypot(...h.map((x, k) => x - HUB[k]!))).toBeLessThan(0.0005);
  trees.forEach((t, i) => {
    const o = treeOrigin(t, h);
    const near = t.slice(0, 5); // 5% of 100 points: the five nearest the hub
    near.reduce((m, p) => m.map((x, k) => x + p[k]! / 5) as Vec3, [0, 0, 0] as Vec3).forEach((x, k) => expect(o[k]).toBeCloseTo(x, 9));
    // directionPoint: 50 mm from the origin, toward the tree's centroid, whatever the tree's length.
    const d = directionPoint(t, o);
    expect(Math.hypot(...d.map((x, k) => x - o[k]!))).toBeCloseTo(0.05, 12);
    const u = DIRS[i]!.map((x) => x / Math.hypot(...DIRS[i]!));
    d.forEach((x, k) => expect((x - o[k]!) / 0.05).toBeCloseTo(u[k]!, 9));
  });
});

test('fitRigid recovers a rotation and translation with scale 1, even when the targets are scaled about their centre', () => {
  const to = POINTS.map((p) => transformPoint(KNOWN, p));
  const fit = fitRigid(POINTS, to);
  expect(fit.scale).toBe(1);
  fit.rotation.forEach((r, i) => expect(Math.abs(r - KNOWN.rotation[i]!)).toBeLessThan(1e-9));
  // The centroids still match.
  const mean = (ps: Vec3[]) => [0, 1, 2].map((k) => ps.reduce((t, p) => t + p[k]!, 0) / ps.length);
  const moved = mean(POINTS.map((p) => transformPoint(fit, p)));
  mean(to).forEach((x, k) => expect(moved[k]).toBeCloseTo(x, 12));
});

test('boundedSearch (Hooke–Jeeves) minimises within the box, stopping at an active bound', () => {
  const f = (x: number[]) => (x[0]! - 0.3) ** 2 + 2 * (x[1]! + 0.1) ** 2 + (x[2]! - 5) ** 2;
  const r = boundedSearch(f, [0, 0, 0], [0.5, 0.5, 0.5], [-1, -1, -1], [1, 1, 1], 1e-6);
  expect(r.x[0]).toBeCloseTo(0.3, 5);
  expect(r.x[1]).toBeCloseTo(-0.1, 5);
  expect(r.x[2]).toBe(1);
  expect(r.value).toBeCloseTo(16, 8);
  expect(r.evaluations).toBeGreaterThan(0);
});

test('applyAxisScale scales about a centre along x, y, z, then moves', () => {
  const m: ObjMesh = { fileId: 'f', conceptId: 'c', name: 'n', positions: Float32Array.from([1, 2, 3]), normals: Float32Array.from([1, 1, 0]), indices: Uint32Array.from([0, 0, 0]) };
  const out = applyAxisScale(m, [0, 1, 0], [2, 0.5, 1], [0.1, 0, -0.1]);
  [...out.positions].forEach((x, k) => expect(x).toBeCloseTo([2.1, 1.5, 2.9][k]!, 6));
  // Normals by the inverse transpose, unit length: (1/2, 1/0.5, 0) normalised.
  const n = [0.5, 2, 0].map((x) => x / Math.hypot(0.5, 2));
  [...out.normals].forEach((x, k) => expect(x).toBeCloseTo(n[k]!, 6));
});

// ---------------------------------------------------------------- ruling C20: the fit depends on content, not order

test('canonicalPoints: lexicographic by x, then y, then z, in a new list', () => {
  const pts: Vec3[] = [[1, 0, 0], [0, 2, 1], [0, 2, 0], [0, -1, 5], [1, 0, 0]];
  const sorted = canonicalPoints(pts);
  expect(sorted).toEqual([[0, -1, 5], [0, 2, 0], [0, 2, 1], [1, 0, 0], [1, 0, 0]]);
  expect(pts[0]).toEqual([1, 0, 0]); // the input keeps its order
  expect(canonicalPoints(permuted(pts))).toEqual(sorted);
});

test('ruling C20: shuffling the order of the parts, their meshes and the gate points gives byte-identical lobes (synthetic)', () => {
  const { lung, trees, input } = syntheticLungs();
  const a = fitLungs(lung, trees, input);
  // The same content in another order: the trees listed backwards, each tree's meshes backwards and their vertices
  // reordered; every point list permuted.
  const shuffledTrees = new Map([...trees].reverse().map(([name, meshes]) => [name, [...meshes].reverse().map(reordered)]));
  const shuffledInput: LungCheckInput = {
    airway: { right: permuted(input.airway.right), left: permuted(input.airway.left) },
    ribs: permuted(input.ribs), heart: permuted(input.heart), diaphragm: permuted(input.diaphragm),
  };
  const b = fitLungs(lung, shuffledTrees, shuffledInput);
  // The search and the warp did work (the case is not trivially still).
  for (const side of ['right', 'left'] as const) {
    expect(a.fits[side].axisScale.some((f) => f !== 1) || a.fits[side].axisShift.some((t) => t !== 0), side).toBe(true);
  }
  expect([...b.lobes.keys()]).toEqual([...a.lobes.keys()]);
  for (const [id, m] of a.lobes) {
    expect(Buffer.from(b.lobes.get(id)!.positions.buffer).equals(Buffer.from(m.positions.buffer)), `${id} positions`).toBe(true);
    expect(Buffer.from(b.lobes.get(id)!.normals.buffer).equals(Buffer.from(m.normals.buffer)), `${id} normals`).toBe(true);
  }
  expect(b.fits).toEqual(a.fits);
});

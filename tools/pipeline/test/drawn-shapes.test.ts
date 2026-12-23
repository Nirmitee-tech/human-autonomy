import { describe, expect, it } from 'vitest';
import { centreline } from '../src/drawn/centreline.js';
import { curveLength, nearestOn, pointAt, resample, slice, through } from '../src/drawn/curve.js';
import { node, tube } from '../src/drawn/shapes.js';
import type { ObjMesh } from '../src/obj.js';
import { dist, dot, sub, unit, vertexAt, type Vec3 } from '../src/skin/vec.js';

/** Six times the volume a mesh encloses: positive when it winds outwards. */
function volume6(m: Pick<ObjMesh, 'positions' | 'indices'>): number {
  let v = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => vertexAt(m.positions, m.indices[t + k]!)) as [Vec3, Vec3, Vec3];
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return v;
}
const edges = (m: Pick<ObjMesh, 'indices'>) => {
  const n = new Map<string, number>();
  for (let t = 0; t < m.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const [a, b] = [m.indices[t + k]!, m.indices[t + ((k + 1) % 3)]!].sort((x, y) => x - y);
      n.set(`${a},${b}`, (n.get(`${a},${b}`) ?? 0) + 1);
    }
  return [...n.values()];
};

describe('curves', () => {
  const corner: Vec3[] = [[0, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0]];
  it('measures, samples and cuts a polyline by its length', () => {
    expect(curveLength(corner)).toBeCloseTo(0.2, 9);
    expect(dist(pointAt(corner, 0.75), [0.1, 0.05, 0])).toBeLessThan(1e-9);
    expect(pointAt(corner, 2)).toEqual([0.1, 0.1, 0]);
    expect(slice(corner, 0.25, 0.75).map((p) => p.map((v) => +v.toFixed(6)))).toEqual([[0.05, 0, 0], [0.1, 0, 0], [0.1, 0.05, 0]]);
    expect(dist(slice(corner, 0.75, 0.25)[0]!, [0.1, 0.05, 0])).toBeLessThan(1e-9);
  });
  it('resamples at even steps and keeps both ends', () => {
    const r = resample(corner, 0.011);
    expect(r[0]).toEqual(corner[0]);
    expect(r.at(-1)).toEqual(corner[2]);
    for (let i = 1; i < r.length; i++) expect(dist(r[i - 1]!, r[i]!)).toBeLessThanOrEqual(0.0111);
  });
  it('runs a smooth curve through every point it is given', () => {
    const c = through(corner, 0.002);
    for (const p of corner) expect(nearestOn(c, p).distance).toBeLessThan(1e-9);
    for (let i = 2; i < c.length; i++) expect(dot(unit(sub(c[i]!, c[i - 1]!)), unit(sub(c[i - 1]!, c[i - 2]!)))).toBeGreaterThan(0.9);
  });
  it('gives the place on a curve nearest to a point', () => {
    const n = nearestOn(corner, [0.12, 0.05, 0]);
    expect(n.t).toBeCloseTo(0.75, 9);
    expect(n.distance).toBeCloseTo(0.02, 9);
  });
});

describe('tube', () => {
  const line = through([[0, 0, 0], [0, 0.05, 0.01], [0.02, 0.1, 0]], 0.003);
  const m = tube(line, 0.002, 0.001);
  it('is closed, winds outwards and has outward unit normals', () => {
    expect(edges(m).every((n) => n === 2)).toBe(true);
    expect(volume6(m)).toBeGreaterThan(0);
    for (let v = 0; v < m.positions.length / 3; v++) {
      const n = vertexAt(m.normals, v);
      expect(Math.hypot(...n)).toBeCloseTo(1, 5);
      expect(dot(n, sub(vertexAt(m.positions, v), nearestOn(line, vertexAt(m.positions, v)).point))).toBeGreaterThan(-1e-9);
    }
  });
  it('keeps to its radii and starts and ends where the curve does', () => {
    const far = Array.from({ length: m.positions.length / 3 }, (_, v) => nearestOn(line, vertexAt(m.positions, v)).distance);
    expect(Math.max(...far)).toBeLessThan(0.00215);
    expect(Math.max(...far)).toBeGreaterThan(0.0018);
  });
  it('spends fewer rings where the curve is straight', () => {
    const straight = tube(resample([[0, 0, 0], [0, 0.2, 0]], 0.003), 0.002);
    const bent = tube(through([[0, 0, 0], [0.03, 0.05, 0], [-0.03, 0.1, 0], [0.03, 0.15, 0], [0, 0.2, 0]], 0.003), 0.002);
    expect(straight.indices.length).toBeLessThan(bent.indices.length / 2);
  });
});

describe('node', () => {
  it('is a closed, outward bean of the size asked', () => {
    const m = node([0.1, 0.2, 0.3], 0.004, [0, 1, 0]);
    expect(edges(m).every((n) => n === 2)).toBe(true);
    expect(volume6(m)).toBeGreaterThan(0);
    const d = Array.from({ length: m.positions.length / 3 }, (_, v) => dist(vertexAt(m.positions, v), [0.1, 0.2, 0.3]));
    expect(Math.max(...d)).toBeLessThan(0.0061);
    expect(Math.min(...d)).toBeGreaterThan(0.0018);
  });
});

describe('centreline', () => {
  const line = through([[0, 0, 0], [0.01, 0.05, 0], [0, 0.1, 0.02], [0, 0.15, 0.02]], 0.002);
  it('finds the middle of a tube from its mesh', () => {
    const c = centreline([tube(line, 0.003)]);
    const got = dist(c[0]!, line[0]!) < dist(c[0]!, line.at(-1)!) ? c : [...c].reverse();
    expect(dist(got[0]!, line[0]!)).toBeLessThan(0.005);
    expect(dist(got.at(-1)!, line.at(-1)!)).toBeLessThan(0.005);
    for (const p of got.slice(3, -3)) expect(nearestOn(line, p).distance).toBeLessThan(0.0008);
  });
  it('follows the trunk past a branch', () => {
    const side = tube(resample([[0.01, 0.05, 0], [0.04, 0.06, 0]], 0.002), 0.001);
    const c = centreline([tube(line, 0.003), side]);
    for (const p of c.slice(3, -3)) expect(nearestOn(line, p).distance).toBeLessThan(0.0012);
  });
});

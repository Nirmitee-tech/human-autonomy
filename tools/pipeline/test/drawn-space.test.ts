import { describe, expect, it } from 'vitest';
import { resample } from '../src/drawn/curve.js';
import { BONE_GAP_M, SKIN_GAP_M, Space } from '../src/drawn/space.js';
import type { ObjMesh } from '../src/obj.js';
import { dist, type Vec3 } from '../src/skin/vec.js';

/** A closed box, wound outwards. */
function box(min: Vec3, max: Vec3, name = 'box'): ObjMesh {
  const p = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [0, 1, 2].map((a) => ((i >> a) & 1 ? max[a]! : min[a]!)));
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  const indices = quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
  return { fileId: name, conceptId: name, name, positions: Float32Array.from(p.flat()), normals: new Float32Array(24), indices: Uint32Array.from(indices) };
}

const skin = box([-0.1, 0, -0.1], [0.1, 0.4, 0.1], 'skin');
const bone = { name: 'Bone', mesh: box([-0.01, 0.1, -0.01], [0.01, 0.3, 0.01]) };
const space = new Space([bone], skin);

describe('Space', () => {
  it('knows its bones and its skin', () => {
    expect(space.boneAt([0, 0.2, 0])).toBe('Bone');
    expect(space.boneAt([0, 0.2, 0], ['Bone'])).toBeUndefined();
    expect(space.boneAt([0.02, 0.2, 0])).toBeUndefined();
    expect(space.depth([0.095, 0.2, 0])).toBeCloseTo(0.005, 6);
    expect(space.depth([0.12, 0.2, 0])).toBeCloseTo(-0.02, 6);
    expect(space.depth([0.05, 0.2, 0])).toBe(Infinity);
    expect(dist(space.atDepth([0.05, 0.2, 0], 0.004), [0.096, 0.2, 0])).toBeLessThan(1e-6);
  });
  it('settles a curve that grazes a bone beside it, and leaves the rest alone', () => {
    const c = resample([[0.009, 0.01, 0], [0.009, 0.39, 0]], 0.004);
    const s = space.settle(c, 0.002);
    for (const [i, p] of s.entries()) {
      expect(space.boneAt(p)).toBeUndefined();
      if (p[1] > 0.105 && p[1] < 0.295) expect(p[0]).toBeGreaterThan(0.01 + 0.002 + BONE_GAP_M - 1e-6);
      if (i > 0) expect(dist(p, s[i - 1]!)).toBeLessThan(0.0055);
    }
    expect(dist(s[0]!, c[0]!)).toBeLessThan(1e-9);
    expect(dist(s.at(-1)!, c.at(-1)!)).toBeLessThan(1e-9);
  });
  it('brings a curve under the skin, and holds the ends it is told to', () => {
    const c = resample([[0.05, 0.05, 0], [0.105, 0.2, 0], [0.05, 0.35, 0]], 0.004);
    const s = space.settle(c, 0.001, { hold: { start: 0.02 } });
    for (const p of s) expect(space.depth(p)).toBeGreaterThanOrEqual(0.001 + SKIN_GAP_M - 1e-6);
    for (let i = 0; i < 5; i++) expect(s[i]).toEqual(c[i]);
  });
  it('runs through a bone it is told it belongs in', () => {
    const c = resample([[0, 0.05, 0], [0, 0.35, 0]], 0.004);
    expect(space.settle(c, 0.002, { inside: ['Bone'] })).toEqual(c);
  });
});

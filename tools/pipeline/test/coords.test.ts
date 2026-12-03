import { expect, test } from 'vitest';
import { placement, toYUpMeters, toYUpNormals, type Box3 } from '../src/coords.js';

const box = (min: [number, number, number], max: [number, number, number]): Box3 => ({ min, max });

test('toYUpMeters maps BodyParts3D axes', () => {
  // BodyParts3D: +X = person's left, -Y = anterior, +Z = superior (mm)
  expect(Array.from(toYUpMeters(new Float32Array([1000, -2000, 3000])))).toEqual([1, 3, 2]);
});
test('toYUpNormals maps without scaling', () => {
  expect(Array.from(toYUpNormals(new Float32Array([1, -2, 3])))).toEqual([1, 3, 2]);
});
test('placement centres x/z and puts feet on the floor', () => {
  const { offset } = placement([box([-0.15, -0.07, -0.18], [0.15, 1.64, 0.1])]);
  [0, 0.07, 0.04].forEach((e, i) => expect(offset[i]).toBeCloseTo(e, 9));
});
test('placement unions multiple boxes', () => {
  const { offset } = placement([box([0, 1, 0], [1, 2, 1]), box([1, 0, 1], [3, 1, 3])]);
  [-1.5, 0, -1.5].forEach((e, i) => expect(offset[i]).toBeCloseTo(e, 9));
});

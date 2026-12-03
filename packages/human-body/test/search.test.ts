import { expect, test } from 'vitest';
import { searchParts } from '../src/index';

test('search ranks exact and prefix matches', () => {
  expect(searchParts('right femur')[0]?.id).toBe('FMA24474');
  expect(searchParts('fem').map((p) => p.id)).toEqual(expect.arrayContaining(['FMA24474', 'FMA24475']));
  expect(searchParts('  ')).toEqual([]);
});
test('search is case and diacritic insensitive and respects limit', () => {
  expect(searchParts('RIGHT Fémur')[0]?.id).toBe('FMA24474');
  expect(searchParts('bone', 3).length).toBeLessThanOrEqual(3);
});
test('returns parts only', () => expect(searchParts('skull').every((p) => !('childIds' in p))).toBe(true));

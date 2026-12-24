import { describe, expect, test } from 'vitest';
import { AGE_GROUPS, ageGroupOf } from '../src/core';

test('AGE_GROUPS lists the four groups, youngest first, with their ages in whole years', () => {
  expect(AGE_GROUPS).toEqual([
    { id: 'baby', ages: [0, 2] },
    { id: 'kid', ages: [3, 12] },
    { id: 'young', ages: [13, 59] },
    { id: 'old', ages: [60, Infinity] },
  ]);
  expect(() => void ((AGE_GROUPS as unknown as { id: string }[])[0]!.id = 'x')).toThrow(TypeError);
  expect(() => void ((AGE_GROUPS as unknown as { ages: number[] }[])[0]!.ages[1] = 9)).toThrow(TypeError);
});

describe('ageGroupOf', () => {
  test.each([
    [0, 'baby'], [2, 'baby'], [2.9, 'baby'], [3, 'kid'], [12, 'kid'], [12.5, 'kid'], [13, 'young'], [30, 'young'],
    [59.9, 'young'], [60, 'old'], [120, 'old'],
  ])('%s is %s', (age, group) => expect(ageGroupOf(age)).toBe(group));
  // As a prop, undefined is the default group: a bad age shows the adult.
  test.each([NaN, Infinity, -1, -0.5, '30', null, undefined])('%s has no group', (age) => expect(ageGroupOf(age as number)).toBeUndefined());
});

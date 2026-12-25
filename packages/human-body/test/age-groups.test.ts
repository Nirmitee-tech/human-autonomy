import { describe, expect, test } from 'vitest';
import { AGE_GROUPS, ageGroupOf, getPart, kindInAgeGroup, partInAgeGroup, type BodyPart } from '../src/core';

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

describe('what each age has', () => {
  const part = (id: string) => getPart(id) as BodyPart;
  const has = (id: string) => AGE_GROUPS.map((g) => g.id).filter((g) => partInAgeGroup(part(id), g));
  test('a bone still in pieces is there as its pieces, and whole in the older bodies', () => {
    expect(has('FMA16586')).toEqual(['young', 'old']); // right hip bone
    for (const id of ['FMA16590', 'FMA16593', 'FMA16596', 'own:growth-cartilage-of-right-hip-bone']) expect(has(id), id).toEqual(['baby', 'kid']);
    expect(has('FMA9922')).toEqual(['kid', 'young', 'old']); // fifth thoracic vertebra
    expect(has('own:left-half-of-arch-of-fifth-thoracic-vertebra')).toEqual(['baby']);
    expect(has('FMA75439')).toEqual(['baby']); // anterior fontanelle
    expect(has('FMA24474')).toEqual(['baby', 'kid', 'young', 'old']); // right femur
  });
  test('a bone that has not turned to bone yet is cartilage at that age', () => {
    const kinds = (id: string) => AGE_GROUPS.map((g) => kindInAgeGroup(part(id), g.id));
    expect(kinds('FMA24486')).toEqual(['cartilage', 'bone', 'bone', 'bone']); // right patella
    expect(kinds('FMA24441')).toEqual(['cartilage', 'cartilage', 'bone', 'bone']); // right pisiform
    expect(kinds('FMA24446')).toEqual(['bone', 'bone', 'bone', 'bone']); // right capitate
  });
});

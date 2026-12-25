import { describe, expect, test } from 'vitest';
import data from '../src/data/skeleton';
import { createCatalog } from '../src/index';
import { HumanBodyError, SYSTEM_IDS, validateProps } from '../src/index';

const catalog = createCatalog(data);
const codes = (p: Parameters<typeof validateProps>[0]) => validateProps(p, catalog).issues.map((i) => i.code);

describe('validateProps', () => {
  test('defaults load the male skeleton with no issues', () => {
    const r = validateProps({ sex: 'male' }, catalog);
    expect(r.issues).toEqual([]);
    expect(r.toLoad.map((m) => m.file)).toEqual(['male/young/skeleton.glb']);
  });
  test('female skeleton loads', () => {
    const r = validateProps({ sex: 'female' }, catalog);
    expect(r.issues).toEqual([]);
    expect(r.toLoad.map((m) => m.file)).toEqual(['female/young/skeleton.glb']);
  });
  test('a layer the catalog has no model of (here it holds the skeleton alone) is unavailable', () => {
    const r = validateProps({ sex: 'female', systems: ['nervous'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.issues[0]!.details).toEqual({ sex: 'female', ageGroup: 'young', system: 'nervous' });
    expect(r.issues[0]!.message).toBe("No nervous model is available yet for sex 'female', age group 'young'.");
    expect(r.issues[0]!).toBeInstanceOf(HumanBodyError);
    expect(r.issues[0]!.name).toBe('HumanBodyError');
    expect(r.toLoad).toEqual([]);
  });
  test.each([undefined, 'young'])('age group %s loads the adult', (ageGroup) => {
    const r = validateProps({ sex: 'male', ageGroup }, catalog);
    expect(r.issues).toEqual([]);
    expect(r.toLoad.map((m) => m.file)).toEqual(['male/young/skeleton.glb']);
  });
  test('an age group without a model loads nothing: never the adult in its place', () => {
    const adults = createCatalog({ ...data, models: data.models.filter((m) => m.ageGroup === 'young') });
    const r = validateProps({ sex: 'female', ageGroup: 'old', systems: ['skeleton', 'skin'] }, adults);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable', 'model-unavailable']);
    expect(r.issues.map((i) => i.details)).toEqual([
      { sex: 'female', ageGroup: 'old', system: 'skeleton' },
      { sex: 'female', ageGroup: 'old', system: 'skin' },
    ]);
    expect(r.toLoad).toEqual([]);
  });
  test('an age group with a model loads that one', () => {
    for (const ageGroup of ['baby', 'kid', 'old']) {
      const r = validateProps({ sex: 'male', ageGroup }, catalog);
      expect(r.issues).toEqual([]);
      expect(r.toLoad.map((m) => m.file)).toEqual([`male/${ageGroup}/skeleton.glb`]);
    }
  });
  test.each(['teen', 'Baby', 30, null, NaN, ''])('unknown age group %s is reported and shows the adult', (ageGroup) => {
    const r = validateProps({ sex: 'male', ageGroup }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['unknown-age-group']);
    expect(r.issues[0]!.details).toEqual({ ageGroup });
    expect(r.toLoad.map((m) => m.file)).toEqual(['male/young/skeleton.glb']);
  });
  test('muscles are unavailable, skeleton still loads', () => {
    const r = validateProps({ sex: 'male', systems: ['skeleton', 'muscles'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.issues[0]!.details).toEqual({ sex: 'male', ageGroup: 'young', system: 'muscles' });
    expect(r.toLoad).toHaveLength(1);
  });
  test('vascular is gone', () => {
    expect(codes({ sex: 'male', systems: ['vascular'] })).toEqual(['unknown-system']);
  });
  test('arteries are unavailable (no model yet)', () => {
    const r = validateProps({ sex: 'male', systems: ['arteries'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.issues[0]!.details).toEqual({ sex: 'male', ageGroup: 'young', system: 'arteries' });
  });
  test('veins beside the skeleton still loads the skeleton', () => {
    const r = validateProps({ sex: 'male', systems: ['skeleton', 'veins'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.toLoad.map((m) => m.file)).toEqual(['male/young/skeleton.glb']);
  });
  test('SYSTEM_IDS lists the eight systems in order', () => {
    expect(SYSTEM_IDS).toEqual(['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']);
  });
  test('unknown sex loads nothing and adds no model-unavailable', () => {
    const r = validateProps({ sex: 'x' }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['unknown-sex']);
    expect(r.issues[0]!.details).toEqual({ sex: 'x' });
    expect(r.toLoad).toEqual([]);
  });
  test('non-array systems falls back to skeleton', () => {
    const r = validateProps({ sex: 'male', systems: 'skeleton' }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['unknown-system']);
    expect(r.issues[0]!.details).toEqual({ systems: 'skeleton' });
    expect(r.toLoad).toHaveLength(1);
  });
  test('unknown system name and duplicates', () => {
    const r = validateProps({ sex: 'male', systems: ['skeleton', 'skeleton', 'bogus'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['unknown-system']);
    expect(r.issues[0]!.details).toEqual({ system: 'bogus' });
    expect(r.toLoad).toHaveLength(1);
  });
  test('issue order is sex, age group, systems', () => {
    expect(codes({ sex: 'q', ageGroup: 'x', systems: ['bogus'] })).toEqual(['unknown-sex', 'unknown-age-group', 'unknown-system']);
  });
});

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
    expect(r.toLoad.map((m) => m.file)).toEqual(['male/skeleton.glb']);
  });
  test('female skeleton loads', () => {
    const r = validateProps({ sex: 'female' }, catalog);
    expect(r.issues).toEqual([]);
    expect(r.toLoad.map((m) => m.file)).toEqual(['female/skeleton.glb']);
  });
  test('a layer the catalog has no model of (here it holds the skeleton alone) is unavailable', () => {
    const r = validateProps({ sex: 'female', systems: ['nervous'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.issues[0]!.details).toEqual({ sex: 'female', system: 'nervous' });
    expect(r.issues[0]!.message).toBe('No female nervous model is available yet.');
    expect(r.issues[0]!).toBeInstanceOf(HumanBodyError);
    expect(r.issues[0]!.name).toBe('HumanBodyError');
    expect(r.toLoad).toEqual([]);
  });
  test('age outside 1-100 still loads the adult', () => {
    const r = validateProps({ sex: 'male', age: 140 }, catalog);
    expect(r.issues[0]!.code).toBe('age-out-of-range');
    expect(r.issues[0]!.details).toEqual({ age: 140 });
    expect(r.toLoad).toHaveLength(1);
  });
  test.each([NaN, Infinity, '30', 0, 101, null])('bad age %s', (age) => expect(codes({ sex: 'male', age })).toEqual(['age-out-of-range']));
  test.each([undefined, 1, 100, 45.5])('fine age %s', (age) => expect(codes({ sex: 'male', age })).toEqual([]));
  test('muscles are unavailable, skeleton still loads', () => {
    const r = validateProps({ sex: 'male', systems: ['skeleton', 'muscles'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.issues[0]!.details).toEqual({ sex: 'male', system: 'muscles' });
    expect(r.toLoad).toHaveLength(1);
  });
  test('vascular is gone', () => {
    expect(codes({ sex: 'male', systems: ['vascular'] })).toEqual(['unknown-system']);
  });
  test('arteries are unavailable (no model yet)', () => {
    const r = validateProps({ sex: 'male', systems: ['arteries'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.issues[0]!.details).toEqual({ sex: 'male', system: 'arteries' });
  });
  test('veins beside the skeleton still loads the skeleton', () => {
    const r = validateProps({ sex: 'male', systems: ['skeleton', 'veins'] }, catalog);
    expect(r.issues.map((i) => i.code)).toEqual(['model-unavailable']);
    expect(r.toLoad.map((m) => m.file)).toEqual(['male/skeleton.glb']);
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
  test('issue order is sex, age, systems', () => {
    expect(codes({ sex: 'q', age: 0, systems: ['bogus'] })).toEqual(['unknown-sex', 'age-out-of-range', 'unknown-system']);
  });
});

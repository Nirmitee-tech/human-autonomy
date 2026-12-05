import { describe, expect, test } from 'vitest';
import { createCatalog, searchParts } from '../src/index';
import type { BodyPart } from '../src/index';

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

const mk = (id: string, name: string, synonyms?: string[]): BodyPart => ({
  id, name, system: 'skeleton', kind: 'bone', side: 'midline', region: 'Test', path: [], models: {}, ...(synonyms ? { synonyms } : {}),
});
const fixture = (parts: BodyPart[]) =>
  createCatalog({ version: 1, parts, groups: [], models: [] });

describe('ranking tiers', () => {
  test('rank 0 exact < rank 1 prefix < rank 2 tokens-in-name < rank 3 synonym', () => {
    const c = fixture([
      mk('syn', 'Zeta', ['bone shaft']),
      mk('tok', 'Long shaft bone'),
      mk('pre', 'Bone shaft process'),
      mk('exact', 'Bone shaft'),
    ]);
    expect(c.searchParts('bone shaft').map((p) => p.id)).toEqual(['exact', 'pre', 'tok', 'syn']);
  });
  test('rank 1 (name starts with query) beats rank 2 even when the rank 2 name is shorter', () => {
    const c = fixture([mk('b', 'A big bone'), mk('a', 'Bone alpha extended name')]);
    expect(c.searchParts('bone').map((p) => p.id)).toEqual(['a', 'b']);
  });
  test('ties break by shorter name, then alphabetical', () => {
    const c = fixture([mk('1', 'Bone zz'), mk('2', 'Bone aa'), mk('3', 'Bone b'), mk('4', 'Bone cc')]);
    expect(c.searchParts('bone').map((p) => p.name)).toEqual(['Bone b', 'Bone aa', 'Bone cc', 'Bone zz']);
  });
  test('"right fem" returns right femur first and no left-side parts', () => {
    const r = searchParts('right fem', 50);
    expect(r[0]?.id).toBe('FMA24474');
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((p) => p.side !== 'left' && /right/i.test(p.name))).toBe(true);
  });
  test('real synonym "thigh bone" matches the femurs only via synonym', () => {
    const r = searchParts('thigh bone');
    expect(r.map((p) => p.id).sort()).toEqual(['FMA24474', 'FMA24475']);
    expect(r.every((p) => !/thigh|bone/i.test(p.name))).toBe(true);
  });
  test('synonym match ranks below a name match for the same query', () => {
    const c = fixture([mk('s', 'A', ['femur']), mk('n', 'Femur head and neck')]);
    expect(c.searchParts('femur').map((p) => p.id)).toEqual(['n', 's']);
  });
  test('non-matching tokens exclude a part', () => {
    expect(fixture([mk('a', 'Bone alpha')]).searchParts('bone beta')).toEqual([]);
  });
});

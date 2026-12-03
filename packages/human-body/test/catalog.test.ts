import { describe, expect, test } from 'vitest';
import { expandIds, getAncestors, getAvailableModels, getChildren, getPart, listParts } from '../src/index';

describe('catalog', () => {
  test('getPart returns the right femur', () =>
    expect(getPart('FMA24474')).toMatchObject({ name: 'Right femur', side: 'right', region: 'Lower limb', kind: 'bone' }));
  test('getPart unknown is undefined', () => expect(getPart('nope')).toBeUndefined());
  test('getAncestors runs root first', () =>
    expect(getAncestors('FMA24474').map((g) => g.id)).toEqual(['FMA23881', 'FMA71222', 'FMA24169', 'FMA24174']));
  test('getAncestors of a group is root to parent; unknown is empty', () => {
    expect(getAncestors('FMA24169').map((g) => g.id)).toEqual(['FMA23881', 'FMA71222']);
    expect(getAncestors('FMA23881')).toEqual([]);
    expect(getAncestors('nope')).toEqual([]);
  });
  test('getChildren follows childIds; part/unknown give []', () => {
    const g = getPart('FMA7485') as { childIds: string[] };
    expect(getChildren('FMA7485').map((c) => c.id)).toEqual(g.childIds);
    expect(getChildren('FMA24474')).toEqual([]);
    expect(getChildren('nope')).toEqual([]);
  });
  test('expandIds turns a group into its parts and reports unknown ids', () => {
    const r = expandIds(['FMA7485', 'nope']);
    expect(r.partIds.sort()).toEqual(['FMA7486', 'FMA7487', 'FMA7488']);
    expect(r.unknownIds).toEqual(['nope']);
  });
  test('expandIds de-duplicates in first-occurrence order', () => {
    expect(expandIds(['FMA7487', 'FMA7485', 'FMA7487']).partIds[0]).toBe('FMA7487');
    expect(expandIds(['FMA7487', 'FMA7485', 'FMA7487']).partIds).toHaveLength(3);
  });
  test('listParts filters by sex model', () => {
    expect(listParts({ sex: 'male' })).toHaveLength(268);
    expect(listParts({ sex: 'female' })).toHaveLength(0);
    expect(listParts()).toHaveLength(275);
    expect(listParts({ side: 'left', kind: 'bone' }).every((p) => p.side === 'left' && p.kind === 'bone')).toBe(true);
  });
  test('coccyx is listed without a male model', () => expect(getPart('FMA20229')).toMatchObject({ models: {} }));
  test('getAvailableModels lists the male skeleton', () =>
    expect(getAvailableModels()).toEqual([{ sex: 'male', system: 'skeleton', file: 'male/skeleton.glb', ages: [1, 100], representsAge: 30 }]));
});

import { describe, expect, test } from 'vitest';
import { Groups, expandIds, getAncestors, getAvailableModels, getChildren, getPart, listParts } from '../src/index';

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

  test('expandIds on the root skeleton group yields all 275 parts', () => {
    const r = expandIds([Groups.skeleton]);
    expect(r.partIds).toHaveLength(275);
    expect(new Set(r.partIds).size).toBe(275);
    expect(r.unknownIds).toEqual([]);
  });
  test('expandIds on a nested group (right hand) yields 8 + 5 + 14 = 27 parts', () => {
    const r = expandIds([Groups.rightHand]);
    expect(r.partIds).toHaveLength(27);
    expect(r.unknownIds).toEqual([]);
    expect(r.partIds.every((id) => !('childIds' in (getPart(id) as object)))).toBe(true);
  });
  test('a group followed by its own part has no duplicate and keeps first-occurrence order', () => {
    const group = expandIds(['FMA7485']).partIds;
    const r = expandIds(['FMA7485', group[1] as string, 'FMA24474', 'FMA7485']);
    expect(r.partIds).toEqual([...group, 'FMA24474']);
    const r2 = expandIds([group[2] as string, 'FMA7485']);
    expect(r2.partIds).toEqual([group[2], ...group.filter((id) => id !== group[2])]);
  });
  test('expandIds de-duplicates the full array and unknown ids', () => {
    const r = expandIds(['FMA7487', 'FMA7485', 'FMA7487', 'x', 'x']);
    expect(r.partIds).toEqual(['FMA7487', ...expandIds(['FMA7485']).partIds.filter((id) => id !== 'FMA7487')]);
    expect(r.unknownIds).toEqual(['x']);
  });
});

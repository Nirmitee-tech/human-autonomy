import { describe, expect, test } from 'vitest';
import data from '../src/data/skeleton.json';
import { createCatalog, type CatalogData } from '../src/index';
import { resolveVisuals, type ViewInputs } from '../src/index';

const catalog = createCatalog(data as unknown as CatalogData);
const ids = catalog.listParts().map((p) => p.id);
const vis = (v: ViewInputs) => resolveVisuals(catalog, ids, v).visuals;

describe('resolveVisuals', () => {
  test('defaults', () => {
    expect(vis({}).get('FMA24474')).toEqual({ visible: true, emphasis: 'none', color: null, translucent: false });
    expect(vis({}).size).toBe(ids.length);
  });
  test('hidden beats isolate', () => expect(vis({ isolateIds: ['FMA7485'], hiddenIds: ['FMA7486'] }).get('FMA7486')!.visible).toBe(false));
  test('isolate hides everything else; empty isolate means none', () => {
    const m = vis({ isolateIds: ['FMA7485'] });
    expect(m.get('FMA7487')!.visible).toBe(true);
    expect(m.get('FMA24474')!.visible).toBe(false);
    expect(vis({ isolateIds: [] }).get('FMA24474')!.visible).toBe(true);
  });
  test('unknown isolate ids are ignored: only unknown ids isolate nothing, mixed ones isolate the known part', () => {
    const stale = resolveVisuals(catalog, ids, { isolateIds: ['FMA_stale'] });
    expect([...stale.visuals.values()].every((v) => v.visible)).toBe(true);
    expect(stale.unknownIds).toEqual(['FMA_stale']);
    const mixed = vis({ isolateIds: ['FMA_stale', 'FMA7485'] });
    expect(mixed.get('FMA7487')!.visible).toBe(true);
    expect(mixed.get('FMA24474')!.visible).toBe(false);
  });
  test('isolating a known part without a mesh (coccyx) still hides everything else', () => {
    const m = vis({ isolateIds: ['FMA20229'] });
    expect([...m].filter(([, v]) => v.visible).map(([id]) => id)).toEqual(['FMA20229']);
  });
  test('selecting a group selects its parts',() => expect(vis({ selectedIds: ['FMA7485'] }).get('FMA7488')!.emphasis).toBe('selected'));
  test('selected beats highlighted; highlighted alone works', () => {
    const m = vis({ selectedIds: ['FMA7486'], highlightedIds: ['FMA7486', 'FMA7487'] });
    expect(m.get('FMA7486')!.emphasis).toBe('selected');
    expect(m.get('FMA7487')!.emphasis).toBe('highlighted');
  });
  test('part colour beats group colour', () =>
    expect(vis({ partColors: { FMA7485: '#00f', FMA7487: '#f00' } }).get('FMA7487')!.color).toBe('#f00'));
  test('group colour applies to its parts; deepest group wins', () => {
    const part = catalog.getPart('FMA7487')!;
    expect(vis({ partColors: { FMA7485: '#00f' } }).get('FMA7487')!.color).toBe('#00f');
    const path = (part as { path: string[] }).path as [string, ...string[]];
    const m = vis({ partColors: { [path[0]]: '#111', [path[path.length - 1]!]: '#222' } });
    expect(m.get('FMA7487')!.color).toBe('#222');
  });
  test('xray makes only un-emphasised parts translucent', () => {
    const m = vis({ xray: true, selectedIds: ['FMA24474'] });
    expect(m.get('FMA24474')!.translucent).toBe(false);
    expect(m.get('FMA24475')!.translucent).toBe(true);
  });
  test('unknown ids are reported once, in order, incl. empty and colour keys', () => {
    expect(resolveVisuals(catalog, ids, { selectedIds: ['x'], hiddenIds: ['x'] }).unknownIds).toEqual(['x']);
    expect(
      resolveVisuals(catalog, ids, { selectedIds: ['a', ''], highlightedIds: ['b'], isolateIds: ['a'], partColors: { c: '#fff', b: '#000' } }).unknownIds,
    ).toEqual(['a', '', 'b', 'c']);
  });
});

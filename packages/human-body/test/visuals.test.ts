import { describe, expect, test } from 'vitest';
import data from '../src/data/skeleton';
import { createCatalog } from '../src/index';
import type { BodyPart } from '../src/core/types';
import * as api from '../src/index';
import * as core from '../src/core/index';
import { resolveVisuals, type ViewInputs } from '../src/index';
import { isSeeThrough, layerOpacities, SEE_THROUGH_BELOW, XRAY_OPACITY, type PartVisual } from '../src/core/visuals';

const catalog = createCatalog(data);
const ids = catalog.listParts().map((p) => p.id);
const vis = (v: ViewInputs) => resolveVisuals(catalog, ids, v).visuals;

describe('resolveVisuals', () => {
  test('defaults', () => {
    expect(vis({}).get('FMA24474')).toEqual({ visible: true, emphasis: 'none', color: null, opacity: 1 });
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
  test('an id prop with a whole bone\'s id is for the pieces a child has it in too; a piece\'s own colour wins', () => {
    const [hip, ilium, pubis] = ['FMA16586', 'FMA16590', 'FMA16596'];
    expect(vis({ selectedIds: [hip] }).get(ilium)!.emphasis).toBe('selected');
    expect(vis({ hiddenIds: [hip] }).get(ilium)!.visible).toBe(false);
    expect(vis({ isolateIds: [hip] }).get(pubis)!.visible).toBe(true);
    const m = vis({ partColors: { [hip]: '#00f', [pubis]: '#f00', FMA24169: '#0f0' } });
    expect([ilium, pubis, 'FMA24474'].map((id) => m.get(id)!.color)).toEqual(['#00f', '#f00', '#0f0']);
  });
  test('xray draws only un-emphasised parts at the x-ray opacity', () => {
    const m = vis({ xray: true, selectedIds: ['FMA24474'], highlightedIds: ['FMA7486'] });
    expect(XRAY_OPACITY).toBe(0.15);
    expect(m.get('FMA24474')!.opacity).toBe(1);
    expect(m.get('FMA7486')!.opacity).toBe(1);
    expect(m.get('FMA24475')!.opacity).toBe(XRAY_OPACITY);
    expect(vis({}).get('FMA24475')!.opacity).toBe(1);
  });
  test('below 50% opacity a part is see-through; at 50% it is solid', () => {
    const at = (opacity: number): PartVisual => ({ visible: true, emphasis: 'none', color: null, opacity });
    expect(SEE_THROUGH_BELOW).toBe(0.5);
    expect([at(0.15), at(0.49), at(0.5), at(1)].map(isSeeThrough)).toEqual([true, true, false, false]);
  });
  test('unknown ids are reported once, in order, incl. empty and colour keys', () => {
    expect(resolveVisuals(catalog, ids, { selectedIds: ['x'], hiddenIds: ['x'] }).unknownIds).toEqual(['x']);
    expect(
      resolveVisuals(catalog, ids, { selectedIds: ['a', ''], highlightedIds: ['b'], isolateIds: ['a'], partColors: { c: '#fff', b: '#000' } }).unknownIds,
    ).toEqual(['a', '', 'b', 'c']);
  });
});

const extra = (id: string, system: BodyPart['system'], more: Partial<BodyPart> = {}): BodyPart => ({
  id,
  name: id,
  system,
  kind: system === 'skin' ? 'skin' : 'organ',
  side: 'midline',
  region: 'Trunk',
  path: [],
  models: {},
  ...more,
});
const layered = createCatalog({
  ...data,
  parts: [...data.parts, extra('SKIN1', 'skin'), extra('SENS1', 'organs', { sensitive: true }), extra('ORG1', 'organs')],
});
const layeredIds = ['FMA24474', 'SKIN1', 'SENS1', 'ORG1'];
const lvis = (v: ViewInputs) => resolveVisuals(layered, layeredIds, v).visuals;

describe('layer opacity and sensitive parts', () => {
  test('layerOpacities: skin alone 1; skin with another system 0.3; explicit wins; clamps; ignores non-numbers and unknown keys', () => {
    expect(layerOpacities(['skin'], undefined).opacity.skin).toBe(1);
    expect(layerOpacities(['skin', 'skeleton'], undefined).opacity.skin).toBe(0.3);
    expect(layerOpacities(['skin', 'skeleton'], { skin: 0.8 }).opacity.skin).toBe(0.8);
    expect(layerOpacities(['skin'], { skin: 1.4 })).toMatchObject({ opacity: { skin: 1 }, warnings: [expect.stringMatching(/clamped to 1/)] });
    expect(layerOpacities(['skin'], { skin: 1.4 }).warnings).toEqual(['systemOpacity.skin 1.4 is outside 0–1; clamped to 1.']);
    expect(layerOpacities(['skin'], { skin: -1 }).opacity.skin).toBe(0);
    expect(layerOpacities(['skin', 'skeleton'], { skin: 'x' }).opacity.skin).toBe(0.3);
    expect(layerOpacities(['skin', 'skeleton'], { skin: 'x' }).warnings).toEqual(['systemOpacity.skin "x" is not a number; ignored.']);
    expect(layerOpacities(['skeleton'], { vascular: 0.5 }).warnings).toEqual(['systemOpacity.vascular is not a system; ignored.']);
    expect(layerOpacities(undefined, undefined).opacity.skeleton).toBe(1);
  });
  test('layerOpacities is public (both entries), so an app\'s opacity controls can start from the opacity drawn', () => {
    expect(api.layerOpacities).toBe(layerOpacities);
    expect(core.layerOpacities).toBe(layerOpacities);
  });
  test('layerOpacities: an undefined value (the Partial type allows it) is skipped silently; null still warns', () => {
    expect(layerOpacities(['skin', 'skeleton'], { skin: undefined, skeleton: 0.5 })).toEqual({
      opacity: expect.objectContaining({ skin: 0.3, skeleton: 0.5 }),
      warnings: [],
    });
    expect(layerOpacities(['skin'], { skin: null }).warnings).toEqual(['systemOpacity.skin null is not a number; ignored.']);
  });
  test('resolveVisuals: xray composes with layer opacity as a minimum; emphasis is always 1', () => {
    const systems = ['skin', 'skeleton'] as const;
    const s = [...systems];
    expect(lvis({ systems: s }).get('SKIN1')!.opacity).toBe(0.3);
    expect(lvis({ systems: s }).get('FMA24474')!.opacity).toBe(1);
    expect(lvis({ systems: s, xray: true }).get('SKIN1')!.opacity).toBe(0.15);
    expect(lvis({ systems: s, xray: true, systemOpacity: { skin: 0.1 } }).get('SKIN1')!.opacity).toBe(0.1);
    expect(lvis({ systems: s, selectedIds: ['SKIN1'], xray: true }).get('SKIN1')!.opacity).toBe(1);
    expect(lvis({ systems: s, highlightedIds: ['SKIN1'] }).get('SKIN1')!.opacity).toBe(1);
  });
  test('resolveVisuals: a layer at opacity 0 (after clamping and xray) is hidden, but not its selected or highlighted parts (ruling R24)', () => {
    const s: ViewInputs['systems'] = ['skin', 'skeleton'];
    expect(lvis({ systems: s, systemOpacity: { skin: 0 } }).get('SKIN1')).toMatchObject({ visible: false });
    expect(lvis({ systems: s, systemOpacity: { skin: -0.5 } }).get('SKIN1')!.visible).toBe(false); // clamped to 0
    expect(lvis({ systems: s, systemOpacity: { skin: 0 }, xray: true }).get('SKIN1')!.visible).toBe(false);
    expect(lvis({ systems: s, systemOpacity: { skin: 0 } }).get('FMA24474')).toMatchObject({ visible: true, opacity: 1 }); // another layer
    expect(lvis({ systems: s, systemOpacity: { skin: 0 }, selectedIds: ['SKIN1'] }).get('SKIN1')).toMatchObject({ visible: true, opacity: 1 });
    expect(lvis({ systems: s, systemOpacity: { skin: 0 }, highlightedIds: ['SKIN1'] }).get('SKIN1')).toMatchObject({ visible: true, opacity: 1 });
    // Any opacity above 0 is still drawn, and tapped as see-through.
    expect(lvis({ systems: s, systemOpacity: { skin: 0.001 } }).get('SKIN1')).toMatchObject({ visible: true, opacity: 0.001 });
    expect(lvis({ systems: s, xray: true }).get('SKIN1')).toMatchObject({ visible: true, opacity: XRAY_OPACITY });
  });
  test('resolveVisuals: sensitive parts hidden unless showGenitals; isolate cannot reveal them', () => {
    expect(lvis({}).get('SENS1')!.visible).toBe(false);
    expect(lvis({ showGenitals: false }).get('SENS1')!.visible).toBe(false);
    expect(lvis({ showGenitals: true }).get('SENS1')!.visible).toBe(true);
    expect(lvis({ isolateIds: ['SENS1'] }).get('SENS1')!.visible).toBe(false);
    expect(lvis({ selectedIds: ['SENS1'] }).get('SENS1')!.visible).toBe(false);
    expect(lvis({}).get('ORG1')!.visible).toBe(true);
  });
});

import { expect, test } from 'vitest';
import type { PartModel } from '../../../packages/human-body/src/core/types.js';
import { formatCatalog, parseCatalogModule } from '../src/build.js';
import { assembleLayerCatalog, assembleSystemCatalog } from '../src/layer-catalog.js';
import type { LayerPartRow, Proposal } from '../src/layer-rules.js';

// Synthetic toy proposal (real FMA skin ids, made-up mesh ids): two roots, a nested group, a sensitive part and a part with no mesh.
const row = (id: string, name: string, groupId: string, maleMeshIds: string[], extra: Partial<LayerPartRow> = {}): LayerPartRow => ({
  id, name, kind: 'skin', side: 'midline', region: 'Pelvis', groupId, maleMeshIds, sensitive: false, ...extra,
});
const proposal: Proposal = {
  groups: [
    { id: 'FMA7163', name: 'Skin', parentId: null },
    { id: 'FMA12167', name: 'Skin of trunk', parentId: 'FMA7163' },
    { id: 'FMA53667', name: 'Hair', parentId: null },
  ],
  parts: [
    row('FMA12166', 'Skin of head', 'FMA7163', ['FJ1'], { region: 'Head' }),
    row('FMA22984', 'Skin of pelvis', 'FMA12167', ['FJ1']),
    row('FMA322817', 'Skin of male external genitalia', 'FMA7163', ['FJ1'], { sensitive: true }),
    row('FMA54319', 'Pubic hair', 'FMA53667', ['FJ3', 'FJ2'], { kind: 'hair', sensitive: true }),
    row('FMA37791', 'Skin of right thigh', 'FMA12167', [], { side: 'right', region: 'Lower limb' }),
  ],
  excluded: [{ meshId: 'FJ9', reason: 'toy' }],
};
const text = (id: string) => (id === 'FMA12166' ? { description: 'The skin of the head.', synonyms: ['scalp skin'] } : { synonyms: [] });

test('assembleLayerCatalog: parts with system, kind, side, region, path, sensitive and male models', () => {
  const data = assembleLayerCatalog('skin', proposal, text);
  expect(data.version).toBe(1);
  expect(data.parts[0]).toEqual({
    id: 'FMA12166', name: 'Skin of head', system: 'skin', kind: 'skin', side: 'midline', region: 'Head', path: ['FMA7163'],
    models: { male: { dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0', sourceIds: ['FJ1'] } },
    description: 'The skin of the head.',
    synonyms: ['scalp skin'],
  });
  expect(data.parts.map((p) => [p.id, p.path, p.sensitive])).toEqual([
    ['FMA12166', ['FMA7163'], undefined],
    ['FMA22984', ['FMA7163', 'FMA12167'], undefined],
    ['FMA322817', ['FMA7163'], true],
    ['FMA54319', ['FMA53667'], true],
    ['FMA37791', ['FMA7163', 'FMA12167'], undefined],
  ]);
  expect(data.parts[1]).not.toHaveProperty('sensitive');
  expect(data.parts[3]).toMatchObject({ kind: 'hair', models: { male: { sourceIds: ['FJ3', 'FJ2'] } } });
  expect(data.parts[4]).toMatchObject({ side: 'right', region: 'Lower limb', models: {} });
  expect(data.parts[4]).not.toHaveProperty('description');
  expect(data.parts[4]).not.toHaveProperty('synonyms');
});

test('assembleLayerCatalog: groups, the model entries of his body and of the baby, kid and old man made from it, and a module round trip', () => {
  const data = assembleLayerCatalog('skin', proposal, text);
  expect(data.groups).toEqual([
    { id: 'FMA7163', name: 'Skin', system: 'skin', path: [], childIds: ['FMA12167', 'FMA12166', 'FMA322817'] },
    { id: 'FMA12167', name: 'Skin of trunk', system: 'skin', path: ['FMA7163'], childIds: ['FMA22984', 'FMA37791'] },
    { id: 'FMA53667', name: 'Hair', system: 'skin', path: [], childIds: ['FMA54319'] },
  ]);
  expect(data.models).toEqual([
    { sex: 'male', ageGroup: 'young', system: 'skin', file: 'male/young/skin.glb', representsAge: 30 },
    { sex: 'male', ageGroup: 'baby', system: 'skin', file: 'male/baby/skin.glb', representsAge: 1, reshapedFrom: 'young' },
    { sex: 'male', ageGroup: 'kid', system: 'skin', file: 'male/kid/skin.glb', representsAge: 8, reshapedFrom: 'young' },
    { sex: 'male', ageGroup: 'old', system: 'skin', file: 'male/old/skin.glb', representsAge: 75, reshapedFrom: 'young' },
  ]);
  expect(assembleLayerCatalog('muscles', proposal, text).models[0]).toMatchObject({ system: 'muscles', file: 'male/young/muscles.glb' });
  expect(parseCatalogModule(formatCatalog(data))).toEqual(data);
});

test('assembleLayerCatalog: a variant id is never a catalog part; unknown groups and cycles are errors', () => {
  const withVariant = { ...proposal, parts: [...proposal.parts, row('FMA22984~neutral', 'Neutral', 'FMA12167', ['FJ1'])] };
  expect(() => assembleLayerCatalog('skin', withVariant, text)).toThrow(/FMA22984~neutral: a ~neutral variant is a piece of a split mesh, not a part/);
  const lost = { ...proposal, parts: [row('FMA1', 'Lost', 'FMA404', ['FJ1'])] };
  expect(() => assembleLayerCatalog('skin', lost, text)).toThrow(/unknown group FMA404/);
  const cycle = { ...proposal, groups: [{ id: 'FMA1', name: 'A', parentId: 'FMA2' }, { id: 'FMA2', name: 'B', parentId: 'FMA1' }], parts: [] };
  expect(() => assembleLayerCatalog('skin', { ...cycle, parts: [row('FMA3', 'C', 'FMA1', [])] }, text)).toThrow(/group cycle at FMA1/);
});

test('assembleLayerCatalog: defaultColor is the palette colour of the nearest group on the part path; absent without a palette', () => {
  const data = assembleLayerCatalog('skin', proposal, text, { FMA7163: '#112233' });
  const colourOf = (id: string) => data.parts.find((p) => p.id === id)?.defaultColor;
  expect(colourOf('FMA12166')).toBe('#112233'); // directly under the palette group
  expect(colourOf('FMA22984')).toBe('#112233'); // under a child group of it
  expect(colourOf('FMA54319')).toBeUndefined(); // another root with no palette entry
  const nearest = assembleLayerCatalog('skin', proposal, text, { FMA7163: '#112233', FMA12167: '#445566' });
  expect(nearest.parts.find((p) => p.id === 'FMA22984')?.defaultColor).toBe('#445566');
  expect(nearest.parts.find((p) => p.id === 'FMA12166')?.defaultColor).toBe('#112233');
  for (const d of [assembleLayerCatalog('skin', proposal, text), assembleLayerCatalog('skin', proposal, text, {})]) {
    expect(d.parts.some((p) => 'defaultColor' in p)).toBe(false);
  }
});

test('assembleLayerCatalog: a part that is itself a palette key takes its own colour first (ruling C7: the Spleen under the root)', () => {
  const root = { id: 'FMA67498', name: 'Organ', parentId: null };
  const spleen = row('FMA7196', 'Spleen', 'FMA67498', ['FJ1']);
  const heart = row('FMA7088x', 'Wall', 'FMA67498', ['FJ2']);
  const p = { parts: [spleen, heart], groups: [root], excluded: [] };
  const data = assembleLayerCatalog('organs', p, text, { FMA7196: '#6e2b3a', FMA67498: '#999999' });
  expect(data.parts.find((x) => x.id === 'FMA7196')?.defaultColor).toBe('#6e2b3a');
  expect(data.parts.find((x) => x.id === 'FMA7088x')?.defaultColor).toBe('#999999');
});

// Spec §9.4: a lobe is another body's mesh moved into ours: its model names HuBMAP's lung and the nodes merged into it.
test('assembleLayerCatalog: a part on a registered mesh (hubmap:<node> or drawn:<name>) gets the model given for that mesh', () => {
  const lobe = row('FMA7333', 'Upper lobe of right lung', 'FMA7163', ['hubmap:VH_M_lungs_R_upper_lobe'], { kind: 'organ', side: 'right', region: 'Thorax' });
  const withLobe: Proposal = { ...proposal, parts: [...proposal.parts, lobe] };
  const lung: PartModel = { dataset: 'HuBMAP VH_M Lung v1.4', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_M_right_apical_bronchopulmonary_segment', 'VH_M_hilum_upper_R'] };
  const registered = new Map([['hubmap:VH_M_lungs_R_upper_lobe', lung]]);
  const data = assembleLayerCatalog('organs', withLobe, text, undefined, registered);
  expect(data.parts.find((x) => x.id === 'FMA7333')!.models).toEqual({ male: lung });
  // BodyParts3D parts keep theirs.
  expect(data.parts[0]!.models.male).toEqual({ dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0', sourceIds: ['FJ1'] });
  // A registered mesh with no model, or a part that has other meshes beside one, is an error.
  expect(() => assembleLayerCatalog('organs', withLobe, text)).toThrow(/^FMA7333: no source for hubmap:VH_M_lungs_R_upper_lobe$/);
  const mixed: Proposal = { ...proposal, parts: [{ ...lobe, maleMeshIds: ['FJ1', 'hubmap:VH_M_lungs_R_upper_lobe'] }] };
  expect(() => assembleLayerCatalog('organs', mixed, text, undefined, registered)).toThrow(/^FMA7333: a part on a registered mesh has that mesh alone, not FJ1/);
});

// Plan Task 7: the skeleton's catalog carries her models beside his. A part she has gets `models.female` from her
// manifest; the catalog lists the female model file; a `variant:` part (no FMA concept) is marked `variant: true`.
test('assembleSystemCatalog: female models per part, the female model entry, and the variant flag', () => {
  const groups = [{ id: 'FMA13478', name: 'Vertebral column', parentId: null }];
  const bone = (id: string, name: string, maleMeshIds: string[], variant?: true) => ({
    id, name, kind: 'bone' as const, side: 'midline' as const, region: 'Vertebral column', groupId: 'FMA13478', maleMeshIds, ...(variant ? { variant } : {}),
  });
  const rows = [bone('FMA13076', 'Fifth lumbar vertebra', ['FJ3168']), bone('FMA20229', 'Coccyx', []), bone('variant:sixth-lumbar-vertebra', 'Sixth lumbar vertebra', [], true), bone('FMA74048', 'Right stapes', [])];
  const ct = { dataset: 'VHF CT', method: 'ct-segmentation', licence: 'NLM Terms and Conditions' } as const;
  const female = new Map([
    ['FMA13076', { ...ct, sourceIds: ['VF0150'] }],
    ['FMA20229', { ...ct, sourceIds: ['VF0151'] }],
    ['variant:sixth-lumbar-vertebra', { ...ct, sourceIds: ['VF0161'] }],
  ]);
  const data = assembleSystemCatalog('skeleton', rows, groups, text, undefined, undefined, female);
  expect(data.models).toEqual([
    { sex: 'male', ageGroup: 'young', system: 'skeleton', file: 'male/young/skeleton.glb', representsAge: 30 },
    { sex: 'female', ageGroup: 'young', system: 'skeleton', file: 'female/young/skeleton.glb', representsAge: 59 },
    { sex: 'male', ageGroup: 'baby', system: 'skeleton', file: 'male/baby/skeleton.glb', representsAge: 1, reshapedFrom: 'young' },
    { sex: 'female', ageGroup: 'baby', system: 'skeleton', file: 'female/baby/skeleton.glb', representsAge: 1, reshapedFrom: 'young' },
    { sex: 'male', ageGroup: 'kid', system: 'skeleton', file: 'male/kid/skeleton.glb', representsAge: 8, reshapedFrom: 'young' },
    { sex: 'female', ageGroup: 'kid', system: 'skeleton', file: 'female/kid/skeleton.glb', representsAge: 8, reshapedFrom: 'young' },
    { sex: 'male', ageGroup: 'old', system: 'skeleton', file: 'male/old/skeleton.glb', representsAge: 75, reshapedFrom: 'young' },
    { sex: 'female', ageGroup: 'old', system: 'skeleton', file: 'female/old/skeleton.glb', representsAge: 75, reshapedFrom: 'young' },
  ]);
  expect(data.parts.map((p) => [p.id, Object.keys(p.models), p.variant])).toEqual([
    ['FMA13076', ['male', 'female'], undefined],
    ['FMA20229', ['female'], undefined],
    ['variant:sixth-lumbar-vertebra', ['female'], true],
    ['FMA74048', [], undefined],
  ]);
  expect(data.parts[0]!.models.female).toEqual({ dataset: 'VHF CT', method: 'ct-segmentation', licence: 'NLM Terms and Conditions', sourceIds: ['VF0150'] });
  expect(data.parts[0]).not.toHaveProperty('variant');
  // The flag sits after the models, as BodyPart lists it; the module round-trips.
  expect(Object.keys(data.parts[2]!)).toEqual(['id', 'name', 'system', 'kind', 'side', 'region', 'path', 'models', 'variant']);
  expect(parseCatalogModule(formatCatalog(data))).toEqual(data);
  // Without female models the catalog is the male one; a female model for a part not in the rows is an error.
  expect(assembleSystemCatalog('skeleton', rows, groups, text).models).toEqual(data.models.filter((m) => m.sex === 'male'));
  expect(() => assembleSystemCatalog('skeleton', rows, groups, text, undefined, undefined, new Map([['FMA1', { ...ct, sourceIds: ['VF0001'] }]]))).toThrow(
    'female model for FMA1, which is not a part of the skeleton',
  );
});

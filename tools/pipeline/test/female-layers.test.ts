import { expect, test } from 'vitest';
import type { PartModel } from '../../../packages/human-body/src/core/types.js';
import { femaleModels, isFemaleLayer, type FemaleSources } from '../src/female-layers.js';
import type { LayerPartRow } from '../src/layer-rules.js';
import { LAYER_RULES } from '../src/rules/index.js';

const row = (id: string, name: string, maleMeshIds: string[], more: Partial<LayerPartRow> = {}): LayerPartRow =>
  ({ id, name, kind: 'organ', side: 'midline', region: 'Pelvis', groupId: 'FMA67498', maleMeshIds, sensitive: false, ...more });
const model: PartModel = { dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_F_uterus'] };
const sources = (...own: [string, string][]): Pick<FemaleSources, 'own'> => {
  const none = () => new Map();
  return { own: { muscles: none(), arteries: none(), veins: none(), nervous: none(), lymphatic: none(), organs: new Map(own.map(([id, name]) => [id, { name, model, part: { id, meshes: [] } }])) } };
};

test('her layers are the six built here, not the skin or the skeleton', () => {
  expect(['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'].filter(isFemaleLayer)).toEqual(['muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']);
});

test('femaleModels: her own part first, his carried where she has none, nothing for what only he has', () => {
  const rows = [
    row('FMA1', 'Uterus', []),
    row('FMA2', 'Upper lobe of right lung', ['hubmap:x']),
    row('FMA3', 'Liver', ['FJ1', 'FJ2']),
    row('FMA4', 'Prostate', ['FJ3']),
  ];
  const models = femaleModels('organs', rows, { notHers: (r) => r.id === 'FMA4' }, sources(['FMA1', 'Uterus'], ['FMA2', 'Upper lobe of right lung']));
  expect([...models.keys()]).toEqual(['FMA1', 'FMA2', 'FMA3']);
  expect(models.get('FMA1')).toBe(model);
  expect(models.get('FMA2')).toBe(model);
  expect(models.get('FMA3')).toEqual({ dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0', sourceIds: ['FJ1', 'FJ2'] });
});

test('femaleModels: fails on a part of hers under another name or not in the catalog, and on a HuBMAP part of his she lacks', () => {
  const rows = [row('FMA1', 'Uterus', [])];
  expect(() => femaleModels('organs', rows, {}, sources(['FMA1', 'Ovary']))).toThrow(/FMA1: expected Uterus, found Ovary/);
  expect(() => femaleModels('organs', rows, {}, sources(['FMA1', 'Uterus'], ['FMA9', 'Gone']))).toThrow(/FMA9 not in the catalog/);
  expect(() => femaleModels('organs', [row('FMA2', 'Upper lobe of right lung', ['hubmap:x'])], {}, sources())).toThrow(/not a BodyParts3D part/);
});

test('what only he has: his genital organs and their vessels, and the ears her skin already has', () => {
  const organs = LAYER_RULES.organs!.notHers!;
  expect(organs(row('FMA9600', 'Prostate', ['FJ1'], { groupId: 'FMA7160' }))).toBe(true);
  expect(organs(row('FMA52781', 'External ear', ['FJ1']))).toBe(true);
  expect(organs(row('FMA7197', 'Liver', ['FJ1']))).toBe(false);
  for (const layer of ['arteries', 'veins'] as const) {
    expect(LAYER_RULES[layer]!.notHers!(row('FMA1', 'x', ['FJ1'], { sensitive: true }))).toBe(true);
    expect(LAYER_RULES[layer]!.notHers!(row('FMA1', 'x', ['FJ1']))).toBe(false);
  }
  expect(LAYER_RULES.muscles!.notHers).toBeUndefined();
});

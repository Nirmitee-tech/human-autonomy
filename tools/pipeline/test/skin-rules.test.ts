// Imported first on purpose: the rules module must load on its own, before the registry (no import cycle).
import { skinRules } from '../src/rules/skin.js';
import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import { bp3dObjDir } from '../src/fetch.js';
import { loadFmaIndex } from '../src/fma.js';
import type { MeshInfo } from '../src/layer-rules.js';
import { readMeshHeaders } from '../src/obj.js';
import { LAYER_RULES } from '../src/rules/index.js';
import { fakeRuleContext } from './fake-context.js';
import { GENITAL_SKIN_ID, SKIN_REGIONS } from '../src/skin/regions.js';

test('the skin rules are registered for the skin layer', () => {
  expect(LAYER_RULES.skin).toBe(skinRules);
  expect(skinRules.layer).toBe('skin');
});

test('the skin split cuts only the whole-body skin', () => {
  const mesh = { fileId: 'FJ2813', conceptId: 'FMA54241', name: 'Hair of head', positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array() };
  expect(() => skinRules.split!('FJ2813', mesh, { skeletonMesh: () => mesh })).toThrow(/^the skin rules split only FJ2810, not FJ2813$/);
});

test('the skin rules fail when a mesh they claim is missing or names another concept', () => {
  // Synthetic headers: the three meshes the rules claim, with their real concept ids, then one changed or dropped.
  const meshes: MeshInfo[] = [
    { fileId: 'FJ2810', conceptId: 'FMA7163', name: 'Skin' },
    { fileId: 'FJ2813', conceptId: 'FMA54241', name: 'Hair of head' },
    { fileId: 'FJ2815', conceptId: 'FMA54319', name: 'Pubic hair' },
  ];
  expect(() => skinRules.propose(meshes.slice(1), {}, fakeRuleContext)).toThrow(/^skin rules: mesh FJ2810 \(Skin, FMA7163\) is not among the source meshes$/);
  expect(() => skinRules.propose([meshes[0]!, meshes[1]!, { ...meshes[2]!, conceptId: 'FMA1' }], {}, fakeRuleContext)).toThrow(
    /^skin rules: mesh FJ2815 is FMA1 \(Pubic hair\), expected FMA54319$/,
  );
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));

test.skipIf(!hasCache)('real headers: 23 parts (19 regions, his genital skin and hers, 2 hair), 20 sharing FJ2810; hair and sensitive flags', async () => {
  const [headers, fma] = await Promise.all([bp3dObjDir().then(readMeshHeaders), loadFmaIndex()]);
  const meshes = [...headers.values()].map(({ fileId, conceptId, name }) => ({ fileId, conceptId, name }));
  const p = skinRules.propose(meshes, fma, fakeRuleContext);

  expect(p.parts).toHaveLength(23);
  const byId = new Map(p.parts.map((x) => [x.id, x]));
  expect(p.parts.filter((x) => x.maleMeshIds.includes('FJ2810')).map((x) => x.id).sort()).toEqual(
    [...SKIN_REGIONS.map((r) => r.id), GENITAL_SKIN_ID].sort(),
  );
  for (const r of SKIN_REGIONS) {
    expect(byId.get(r.id)).toEqual({
      id: r.id, name: r.name, kind: 'skin', side: r.side, region: r.region, groupId: r.groupId, maleMeshIds: ['FJ2810'], sensitive: false,
    });
  }
  expect(byId.get('FMA322817')).toEqual({
    id: 'FMA322817', name: 'Skin of male external genitalia', kind: 'skin', side: 'midline', region: 'Pelvis', groupId: 'FMA7163',
    maleMeshIds: ['FJ2810'], sensitive: true,
  });
  // Hers has no mesh of his.
  expect(byId.get('FMA322796')).toEqual({
    id: 'FMA322796', name: 'Skin of female external genitalia', kind: 'skin', side: 'midline', region: 'Pelvis', groupId: 'FMA7163',
    maleMeshIds: [], sensitive: true,
  });
  expect(byId.get('FMA54241')).toEqual({
    id: 'FMA54241', name: 'Hair of head', kind: 'hair', side: 'midline', region: 'Head', groupId: 'FMA53667', maleMeshIds: ['FJ2813'], sensitive: false,
  });
  expect(byId.get('FMA54319')).toEqual({
    id: 'FMA54319', name: 'Pubic hair', kind: 'hair', side: 'midline', region: 'Pelvis', groupId: 'FMA53667', maleMeshIds: ['FJ2815'], sensitive: true,
  });
  expect(p.parts.filter((x) => x.sensitive).map((x) => x.id).sort()).toEqual(['FMA322796', 'FMA322817', 'FMA54319']);

  // Two roots: Skin, with the trunk and the four limbs under it, and Hair.
  expect(p.groups).toEqual([
    { id: 'FMA7163', name: 'Skin', parentId: null },
    { id: 'FMA12167', name: 'Skin of trunk', parentId: 'FMA7163' },
    { id: 'FMA23103', name: 'Skin of right upper limb', parentId: 'FMA7163' },
    { id: 'FMA23104', name: 'Skin of left upper limb', parentId: 'FMA7163' },
    { id: 'FMA23105', name: 'Skin of right lower limb', parentId: 'FMA7163' },
    { id: 'FMA23106', name: 'Skin of left lower limb', parentId: 'FMA7163' },
    { id: 'FMA53667', name: 'Hair', parentId: null },
  ]);
  expect(p.excluded).toEqual([]);
}, 120_000);

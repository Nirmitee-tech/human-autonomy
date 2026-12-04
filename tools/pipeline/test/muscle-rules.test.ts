// Imported first on purpose: the rules module must load on its own, before the registry (no import cycle).
import { musclesRules } from '../src/rules/muscles.js';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { CURATION_DIR, loadCuration } from '../src/curation.js';
import { bp3dObjDir } from '../src/fetch.js';
import { loadFmaIndex, type FmaIndex } from '../src/fma.js';
import { generateFromSources, generationErrors } from '../src/generate.js';
import { applyOverrides, formatLayerCsvs } from '../src/layer-curation.js';
import { sortProposal, type LayerPartRow, type MeshInfo, type Proposal } from '../src/layer-rules.js';
import { readMeshHeaders } from '../src/obj.js';
import { LAYER_RULES } from '../src/rules/index.js';
import { skinRules } from '../src/rules/skin.js';

/** Real OBJ headers of 14 BodyParts3D meshes, and the real FMA entries the rules read for them. */
const fixture = JSON.parse(readFileSync(new URL('./fixtures/muscle-headers.json', import.meta.url), 'utf8')) as {
  meshes: MeshInfo[];
  fma: FmaIndex;
};
const propose = (meshes = fixture.meshes): Proposal => sortProposal(musclesRules.propose(meshes, fixture.fma));
const partOf = (p: Proposal, id: string): LayerPartRow | undefined => p.parts.find((x) => x.id === id);
/** Group IDs from the root down to `id`. */
const lineage = (p: Proposal, id: string): string[] => {
  const parent = new Map(p.groups.map((g) => [g.id, g.parentId]));
  const chain: string[] = [];
  for (let cur: string | null = id; cur !== null; cur = parent.get(cur) ?? null) {
    if (!parent.has(cur)) throw new Error(`unknown group ${cur}`);
    chain.unshift(cur);
  }
  return chain;
};

test('the registry holds the muscle and the skin rules when the muscle rules load first', () => {
  expect(LAYER_RULES.muscles).toBe(musclesRules);
  expect(LAYER_RULES.skin).toBe(skinRules);
  expect(musclesRules.layer).toBe('muscles');
});

test('a whole muscle is a part: kind muscle, its side, the region its FMA ancestry names, under Musculature', () => {
  const p = propose();
  expect(partOf(p, 'FMA38928')).toEqual({
    id: 'FMA38928', name: 'Right rectus femoris', kind: 'muscle', side: 'right', region: 'Lower limb', groupId: 'FMA22470',
    maleMeshIds: ['FJ1433'], sensitive: false,
  });
  // Muscle of limb → Muscle of thigh: what is left of its is-a chain once single-child groups are gone.
  expect(lineage(p, 'FMA22470')).toEqual(['FMA32558', 'FMA0328100', 'FMA22470']);
  expect(p.excluded).toEqual([]);
});

test('a muscle head is a part in a group of its whole muscle, which the name rule finds', () => {
  const p = propose();
  expect(partOf(p, 'FMA45888')).toEqual({
    id: 'FMA45888', name: 'Long head of right biceps femoris', kind: 'muscle', side: 'right', region: 'Lower limb', groupId: 'FMA22360',
    maleMeshIds: ['FJ1395'], sensitive: false,
  });
  expect(partOf(p, 'FMA45891')).toMatchObject({ groupId: 'FMA22360', region: 'Lower limb' });
  expect(p.groups.find((g) => g.id === 'FMA22360')).toEqual({ id: 'FMA22360', name: 'Right biceps femoris', parentId: 'FMA22470' });
});

test('a part of a muscle that is no zone in FMA is claimed and grouped by the name rule alone', () => {
  // "Ascending part of right trapezius" is an organ zone, not a Zone of muscle organ: only its name ties it to the muscle.
  const chain = (id: string): string[] => (id ? [id, ...chain(fixture.fma[id]?.isA[0] ?? '')] : []);
  expect(chain('FMA33581')).not.toContain('FMA10474');
  const p = propose();
  expect(partOf(p, 'FMA33581')).toEqual({
    id: 'FMA33581', name: 'Ascending part of right trapezius', kind: 'muscle', side: 'right', region: 'Upper limb', groupId: 'FMA13419',
    maleMeshIds: ['FJ1520'], sensitive: false,
  });
  expect(partOf(p, 'FMA33586')).toMatchObject({ groupId: 'FMA13419' });
  expect(p.groups.find((g) => g.id === 'FMA13419')).toEqual({ id: 'FMA13419', name: 'Right trapezius', parentId: 'FMA0328100' });
});

test('tendons: by name (the calcaneal tendon is a ligament in FMA) or by Tendon ancestry', () => {
  const p = propose();
  expect(partOf(p, 'FMA258847')).toMatchObject({ name: 'Right calcaneal tendon', kind: 'tendon', side: 'right', maleMeshIds: ['FJ1405'] });
  // "Tendinous" does not contain "tendon": its kind comes from FMA9721 Tendon. Unsided, as FMA names it.
  expect(partOf(p, 'FMA46442')).toMatchObject({ name: 'Tendinous arch of levator ani', kind: 'tendon', side: 'midline', maleMeshIds: ['FJ2552'] });
});

test('the tendon of a muscle is grouped under the muscle; when the muscle is a part too, the tendon sits beside it', () => {
  const p = propose();
  const muscle = partOf(p, 'FMA49048')!;
  expect(muscle).toMatchObject({ name: 'Right levator palpebrae superioris', kind: 'muscle', region: 'Head', groupId: 'FMA49041' });
  // Under the group Right levator palpebrae superioris, its one child: that group collapses into Levator palpebrae
  // superioris, so the muscle's id stays a part id only (the catalog needs each id once, part or group).
  expect(partOf(p, 'FMA54159')).toEqual({
    id: 'FMA54159', name: 'Tendon of right levator palpebrae superioris', kind: 'tendon', side: 'right', region: 'Head', groupId: 'FMA49041',
    maleMeshIds: ['FJ1343'], sensitive: false,
  });
  expect(p.groups.map((g) => g.id)).not.toContain('FMA49048');
  expect(p.groups.find((g) => g.id === 'FMA49041')).toEqual({ id: 'FMA49041', name: 'Levator palpebrae superioris', parentId: 'FMA32558' });
});

test('a papillary muscle of the heart is not claimed', () => {
  const p = propose();
  expect(p.parts.flatMap((x) => x.maleMeshIds)).not.toContain('FJ2419');
  expect(partOf(p, 'FMA7260')).toBeUndefined();
});

test('a levator ani portion has no region or group until the overrides give them; one part holds both its meshes', () => {
  const p = propose();
  expect(partOf(p, 'FMA45858')).toEqual({
    id: 'FMA45858', name: 'Right iliococcygeus', kind: 'muscle', side: 'right', region: '', groupId: '', maleMeshIds: ['FJ2549'], sensitive: false,
  });
  expect(partOf(p, 'FMA45859')).toMatchObject({ name: 'Left iliococcygeus', side: 'left', region: '', groupId: '', maleMeshIds: ['FJ1453M', 'FJ2544'] });
  const ov = (field: 'region' | 'group_id', value: string) => ({ target: 'FMA45858', field, value, reason: 'test' });
  const { proposal, unused } = applyOverrides(p, [ov('region', 'Pelvis'), ov('group_id', 'FMA32558')]);
  expect(unused).toEqual([]);
  expect(partOf(proposal, 'FMA45858')).toMatchObject({ region: 'Pelvis', groupId: 'FMA32558' });
});

test('groups with one child collapse into their parent; the root stays', () => {
  expect(propose().groups).toEqual([
    { id: 'FMA13419', name: 'Right trapezius', parentId: 'FMA0328100' },
    { id: 'FMA22360', name: 'Right biceps femoris', parentId: 'FMA22470' },
    { id: 'FMA22470', name: 'Muscle of thigh', parentId: 'FMA0328100' },
    { id: 'FMA32558', name: 'Musculature', parentId: null },
    { id: 'FMA49041', name: 'Levator palpebrae superioris', parentId: 'FMA32558' },
    { id: 'FMA0328100', name: 'Muscle of limb', parentId: 'FMA32558' },
  ]);
  // Without the biceps femoris heads, Muscle of thigh keeps one child and goes: the rectus femoris moves up.
  const p = propose(fixture.meshes.filter((m) => !['FJ1395', 'FJ1444'].includes(m.fileId)));
  expect(p.groups.map((g) => g.id)).not.toContain('FMA22470');
  expect(partOf(p, 'FMA38928')!.groupId).toBe('FMA0328100');
});

test('the generated lists are byte-stable whatever the order of the meshes', () => {
  const csvs = formatLayerCsvs('muscles', propose());
  expect(formatLayerCsvs('muscles', propose([...fixture.meshes].reverse()))).toEqual(csvs);
  const shuffled = [...fixture.meshes].sort((a, b) => (a.name < b.name ? -1 : 1));
  expect(formatLayerCsvs('muscles', propose(shuffled))).toEqual(csvs);
  expect(csvs.parts.split('\n')[2]).toBe('FMA33581,Ascending part of right trapezius,muscle,right,Upper limb,FMA13419,FJ1520,false');
});

test('an FMA concept that would be both a part and a group fails', () => {
  // Synthetic: a mesh of the unsided class "Biceps femoris", whose concept is also an ancestor of both its sides.
  const fma: FmaIndex = { ...fixture.fma, FMA22361: { label: 'Left biceps femoris', isA: ['FMA22356'] } };
  const meshes: MeshInfo[] = [
    { fileId: 'FJ9001', conceptId: 'FMA22356', name: 'Biceps femoris' },
    { fileId: 'FJ9002', conceptId: 'FMA22360', name: 'Right biceps femoris' },
    { fileId: 'FJ9003', conceptId: 'FMA22361', name: 'Left biceps femoris' },
  ];
  expect(() => musclesRules.propose(meshes, fma)).toThrow(/^muscle rules: FMA22356 \(Biceps femoris\) is both a part and a group$/);
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));
const BODY_REGIONS = ['Head', 'Neck', 'Thorax', 'Abdomen', 'Pelvis', 'Back', 'Upper limb', 'Lower limb'];

test.skipIf(!hasCache)('real data, with the committed overrides: every part has a body region and a group; no id clashes', async () => {
  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const skeleton = loadCuration(CURATION_DIR);
  const g = await generateFromSources({ objDir, meshHeaders, fma, skeleton, curationDir: CURATION_DIR });
  const { proposal, unused } = g.layers.muscles!;
  expect(unused).toEqual([]);
  expect(generationErrors(g, CURATION_DIR)).toEqual([]);
  expect(g.assignment).toMatchObject({ doubleAssigned: [], conflicts: [] });

  const groupIds = new Set(proposal.groups.map((x) => x.id));
  for (const part of proposal.parts) {
    expect(BODY_REGIONS, `${part.id} ${part.name}`).toContain(part.region);
    expect(groupIds.has(part.groupId), `${part.id} ${part.name} in ${part.groupId}`).toBe(true);
  }
  expect(proposal.groups.filter((x) => x.parentId === null).map((x) => x.id)).toEqual(['FMA32558']);
  // The catalog needs every part and group id once across the layers.
  const ids = [...proposal.parts.map((x) => x.id), ...groupIds];
  const elsewhere = new Set([
    ...skeleton.parts.map((x) => x.id), ...skeleton.groups.map((x) => x.id),
    ...g.layers.skin!.proposal.parts.map((x) => x.id), ...g.layers.skin!.proposal.groups.map((x) => x.id),
  ]);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.filter((id) => elsewhere.has(id))).toEqual([]);
  // No papillary muscle (cardiac: organs), every claimed mesh a muscle or a tendon.
  expect(proposal.parts.filter((x) => /papillary/i.test(x.name))).toEqual([]);
  expect(new Set(proposal.parts.map((x) => x.kind))).toEqual(new Set(['muscle', 'tendon']));
}, 300_000);

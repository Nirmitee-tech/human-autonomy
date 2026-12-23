// Imported first on purpose: the rules module must load on its own, before the registry (no import cycle).
import { arteriesRules, GENERIC_CLASSES, veinsRules } from '../src/rules/vessels.js';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { partCentroid } from '../src/body-region.js';
import { CURATION_DIR, loadCuration, type GroupRow } from '../src/curation.js';
import { bp3dObjDir } from '../src/fetch.js';
import { loadFmaIndex, type FmaIndex } from '../src/fma.js';
import { generateFromSources, generationErrors } from '../src/generate.js';
import type { Vec3 } from '../src/glb.js';
import { formatLayerCsvs, loadOverrides } from '../src/layer-curation.js';
import { sortProposal, type LayerPartRow, type LayerRules, type MeshInfo, type Proposal, type RuleContext } from '../src/layer-rules.js';
import { readMeshHeaders } from '../src/obj.js';
import { LAYER_RULES } from '../src/rules/index.js';
import type { SkinLandmarks } from '../src/skin/landmarks.js';
import { MIDLINE_TOLERANCE_MM } from './midline-side.js';

/**
 * Real OBJ headers of 43 BodyParts3D meshes (arteries and veins of every subtree, the sided name rule, the vessels the
 * sensitivity rule looks at, a mesh without a concept and its mirror twin, two mislabelled renal branches, and five
 * meshes of other layers), the real FMA entries the rules read for them, each mesh's real centroid and lowest vertex
 * (glTF metres, Y-up, before the offset) and the real skeleton landmarks. Written by a scratch script from the sources.
 */
const fixture = JSON.parse(readFileSync(new URL('./fixtures/vessel-headers.json', import.meta.url), 'utf8')) as {
  meshes: MeshInfo[];
  centroids: Record<string, Vec3>;
  lowest: Record<string, Vec3>;
  landmarks: Pick<SkinLandmarks, 'segments' | 'chestAbdomenY' | 'abdomenPelvisY' | 'pubicSymphysis'>;
  fma: FmaIndex;
};
const landmarks: SkinLandmarks = {
  ...fixture.landmarks,
  cuts: {},
  spineZ: () => {
    throw new Error('the vessel rules do not read spineZ');
  },
};

function fixtureContext(over: { centroids?: Record<string, Vec3>; lowest?: Record<string, Vec3> } = {}): RuleContext {
  const centroids = { ...fixture.centroids, ...over.centroids };
  const lowest = { ...fixture.lowest, ...over.lowest };
  return {
    centroid: (id) => centroids[id] ?? (() => { throw new Error(`fixture context: no centroid for ${id}`); })(),
    lowest: (id) => lowest[id] ?? (() => { throw new Error(`fixture context: no lowest vertex for ${id}`); })(),
    landmarks,
  };
}
const propose = (rules: LayerRules, meshes = fixture.meshes, fma = fixture.fma, ctx = fixtureContext()): Proposal => sortProposal(rules.propose(meshes, fma, ctx));
const arteries = () => propose(arteriesRules);
const veins = () => propose(veinsRules);
const named = (p: Proposal, name: string): LayerPartRow | undefined => p.parts.find((x) => x.name === name);
const claimed = (p: Proposal) => new Set(p.parts.flatMap((x) => x.maleMeshIds));
/** The group ids from the part's group up to the root, nearest first. */
const pathOf = (p: Proposal, groupId: string): string[] => {
  const byId = new Map(p.groups.map((g) => [g.id, g]));
  const path: string[] = [];
  for (let cur: GroupRow | undefined = byId.get(groupId); cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) path.push(cur.id);
  return path;
};

const ARTERIAL_TREE = 'FMA45840';
const SYSTEMIC_ARTERIAL = 'FMA49894';
const PULMONARY_ARTERIAL = 'FMA45842';
const VENOUS_TREE = 'FMA14284';
const SYSTEMIC_VENOUS = 'FMA49895';
const PULMONARY_VENOUS = 'FMA49907';
const PORTAL = 'FMA66645';

test('the registry holds the artery and vein rules', () => {
  expect(LAYER_RULES.arteries).toBe(arteriesRules);
  expect(LAYER_RULES.veins).toBe(veinsRules);
  expect([arteriesRules.layer, veinsRules.layer]).toEqual(['arteries', 'veins']);
});

test('arteries: claimed by class, kind artery, named by FMA, sided by name, under the systemic or pulmonary tree', () => {
  const p = arteries();
  const axillary = named(p, 'Left axillary artery')!;
  expect(axillary).toMatchObject({ id: 'FMA22656', kind: 'artery', side: 'left', maleMeshIds: ['FJ2216'], sensitive: false, region: 'Upper limb' });
  expect(pathOf(p, axillary.groupId).slice(-2)).toEqual([SYSTEMIC_ARTERIAL, ARTERIAL_TREE]);
  expect(pathOf(p, named(p, 'Pulmonary trunk')!.groupId)).toContain(PULMONARY_ARTERIAL);
  expect(pathOf(p, named(p, 'Right pulmonary artery')!.groupId)).toContain(PULMONARY_ARTERIAL);
  for (const name of ['Arch of aorta', 'Celiac trunk', 'Celiac artery', 'Right femoral artery']) {
    expect(pathOf(p, named(p, name)!.groupId), name).toContain(SYSTEMIC_ARTERIAL);
  }
  // A set of arteries is one part (FMA's label, not the mesh header's "Posterior intercostal arteries").
  expect(named(p, 'Set of posterior intercostal arteries')).toMatchObject({ id: 'FMA63822', side: 'midline', maleMeshIds: ['FJ1961', 'FJ1975'] });
  expect(named(p, 'Arch of aorta')!.region).toBe('Thorax');
  expect(named(p, 'Right femoral artery')).toMatchObject({ side: 'right', region: 'Lower limb' });
});

test('veins: claimed by class, kind vein, under the systemic, pulmonary or portal venous tree', () => {
  const p = veins();
  for (const name of ['Superior vena cava', 'Inferior vena cava', 'Coronary sinus', 'Set of perforating veins', 'Left great saphenous vein']) {
    expect(named(p, name), name).toMatchObject({ kind: 'vein' });
    expect(pathOf(p, named(p, name)!.groupId), name).toEqual(expect.arrayContaining([SYSTEMIC_VENOUS, VENOUS_TREE]));
  }
  for (const name of ['Left superior pulmonary vein', 'Trunk of right apical segmental vein']) {
    expect(pathOf(p, named(p, name)!.groupId), name).toContain(PULMONARY_VENOUS);
  }
  for (const name of ['Trunk of left portal vein', 'Left portal vein']) expect(pathOf(p, named(p, name)!.groupId), name).toContain(PORTAL);
  expect(named(p, 'Set of perforating veins')!.maleMeshIds).toEqual(['FJ2100', 'FJ2119']);
  expect(named(p, 'Left superior pulmonary vein')).toMatchObject({ side: 'left', region: 'Thorax' });
});

test('the sided name rule: a part of a right or left artery is an artery part, in a group of its whole vessel', () => {
  const p = arteries();
  const insular = named(p, 'Insular part of right middle cerebral artery')!;
  expect(insular).toMatchObject({ id: 'FMA50369', kind: 'artery', side: 'right', maleMeshIds: ['FJ1660', 'FJ1694'], groupId: 'FMA50082', region: 'Head' });
  expect(named(p, 'Sphenoid part of right middle cerebral artery')!.groupId).toBe('FMA50082');
  const whole = p.groups.find((g) => g.id === 'FMA50082')!;
  expect(whole.name).toBe('Right middle cerebral artery');
  // The whole vessel's own chain (Subdivision of common carotid artery > ... ) holds it, under the systemic tree.
  expect(pathOf(p, 'FMA50082').slice(-2)).toEqual([SYSTEMIC_ARTERIAL, ARTERIAL_TREE]);
});

test('the name rule: a mesh whose concept FMA lacks, labelled "... artery", is an artery named by its header', () => {
  const p = arteries();
  expect(named(p, 'Right anterior spinal artery')).toMatchObject({ id: 'FMA50532', kind: 'artery', side: 'right', groupId: SYSTEMIC_ARTERIAL, maleMeshIds: ['FJ1657'] });
});

test('the name rules on synthetic labels: artery and vein suffixes, venae cavae, venous arches and networks', () => {
  // Synthetic FMA entries, not real concepts: labels the class claims miss.
  const fma: FmaIndex = {
    ...fixture.fma,
    FMA900001: { label: 'Toy arteries', isA: [] },
    FMA900002: { label: 'Toy vein', isA: [] },
    FMA900003: { label: 'Toy veins', isA: [] },
    FMA900004: { label: 'Toy vena cava', isA: [] },
    FMA900005: { label: 'Toy venous arch of foot', isA: [] },
    FMA900006: { label: 'Dorsal venous network of toy', isA: [] },
    FMA900007: { label: 'Toy arterial wall', isA: [] },
  };
  const meshes: MeshInfo[] = Object.keys(fma).filter((id) => id.startsWith('FMA9000')).map((id, i) => ({ fileId: `FJ9${i}`, conceptId: id, name: fma[id]!.label }));
  const c: Vec3 = fixture.centroids.FJ2143!;
  const ctx = fixtureContext({ centroids: Object.fromEntries(meshes.map((m) => [m.fileId, c])), lowest: Object.fromEntries(meshes.map((m) => [m.fileId, c])) });
  expect(propose(arteriesRules, meshes, fma, ctx).parts.map((x) => x.name)).toEqual(['Toy arteries']);
  expect(propose(veinsRules, meshes, fma, ctx).parts.map((x) => x.name).sort()).toEqual([
    'Dorsal venous network of toy', 'Toy vein', 'Toy veins', 'Toy vena cava', 'Toy venous arch of foot',
  ]);
});

// The lungs reach out beside the arms and down behind the liver: a lung vessel's centroid can lie nearest an arm segment
// or below the chest/abdomen level. The pulmonary trees are in the thorax, as the organ rules' lung groups are.
test('regions: a part in a pulmonary tree is Thorax wherever its centroid lies; any other part takes regionAt', () => {
  const arm: Vec3 = fixture.landmarks.segments.leftArm!.b;
  const moved = fixtureContext({ centroids: { FJ3019: arm, FJ2925: arm, FJ2216: fixture.centroids.FJ3411! } });
  expect(named(propose(arteriesRules, fixture.meshes, fixture.fma, moved), 'Right pulmonary artery')!.region).toBe('Thorax');
  expect(named(propose(veinsRules, fixture.meshes, fixture.fma, moved), 'Left superior pulmonary vein')!.region).toBe('Thorax');
  // A systemic one moves with its centroid: the left axillary artery, moved onto the aortic arch.
  expect(named(propose(arteriesRules, fixture.meshes, fixture.fma, moved), 'Left axillary artery')!.region).toBe('Thorax');
  expect(named(arteries(), 'Left axillary artery')!.region).toBe('Upper limb');
  // The portal vein's tributaries take regionAt too.
  expect(named(propose(veinsRules, fixture.meshes, fixture.fma, fixtureContext({ centroids: { FJ1893: arm } })), 'Left portal vein')!.region).toBe('Upper limb');
});

// BodyParts3D files FJ2041 and FJ2044 under the pulmonary Right anterior segmental artery (FMA8620), but both lie in the
// right renal hilum, between the right kidney's superior (FJ2042) and inferior (FJ2043) segmental branches; the right
// lung holds no mesh of that concept. As ruling C11 did for the stria terminalis, the rules file them under their own
// FMA concepts: the higher one under the anterior superior, the lower under the anterior inferior segmental branch.
test('the two right renal branches filed as a pulmonary artery are filed under their renal concepts', () => {
  const p = arteries();
  expect(p.parts.find((x) => x.id === 'FMA8620')).toBeUndefined();
  expect(named(p, 'Anterior superior segmental branch of right renal artery')).toMatchObject({
    id: 'FMA86342', side: 'right', region: 'Abdomen', maleMeshIds: ['FJ2041'], sensitive: false,
  });
  expect(named(p, 'Anterior inferior segmental branch of right renal artery')).toMatchObject({ id: 'FMA86344', side: 'right', region: 'Abdomen', maleMeshIds: ['FJ2044'] });
  // In the systemic tree with the superior segmental branch, not in the pulmonary tree.
  const where = (name: string) => pathOf(p, named(p, name)!.groupId);
  expect(where('Anterior superior segmental branch of right renal artery')).toEqual(where('Superior segmental branch of right renal artery'));
  expect(where('Anterior superior segmental branch of right renal artery')).toContain(SYSTEMIC_ARTERIAL);
  // The higher of the two is the superior one.
  expect(fixture.centroids.FJ2041![1]).toBeGreaterThan(fixture.centroids.FJ2044![1]!);
});

test('nothing is claimed twice, and the meshes of other layers are left alone', () => {
  const a = claimed(arteries());
  const v = claimed(veins());
  expect([...a].filter((id) => v.has(id))).toEqual([]);
  // Hepatovenous segment II, a heart valve cusp, the hyoid bone, a nerve, a testis; and the mesh without a concept.
  for (const id of ['FJ2818', 'FJ2435', 'FJ3201', 'FJ1313', 'FJ3142', 'FJ1656']) {
    expect(a.has(id) || v.has(id), id).toBe(false);
  }
  expect(arteries().excluded).toEqual([]);
  expect(veins().excluded).toEqual([]);
  // Every other fixture mesh is a vessel.
  const others = ['FJ2818', 'FJ2435', 'FJ3201', 'FJ1313', 'FJ3142', 'FJ1656'];
  expect([...a, ...v].sort()).toEqual(fixture.meshes.map((m) => m.fileId).filter((id) => !others.includes(id)).sort());
});

// Spec §9.5a and ruling C13: a vessel is sensitive when its label names the penis, a testis, the scrotum, the spermatic
// cord or the pampiniform plexus, or when it dangles in front of the groin: its lowest point more than 0.02 m below the
// pubic symphysis (and no more than 0.10 m, the pelvis's reach), within 0.06 m of the midline, in front of the symphysis.
test('sensitive by label: the penis, testicular, scrotal, spermatic and pampiniform vessels', () => {
  const a = arteries();
  const v = veins();
  expect(a.parts.filter((x) => x.sensitive).map((x) => x.name).sort()).toEqual(['Left dorsal artery of penis', 'Right testicular artery']);
  expect(v.parts.filter((x) => x.sensitive).map((x) => x.name).sort()).toEqual(['Deep dorsal vein of penis', 'Left testicular vein']);
  // Synthetic labels, placed high in the chest so that only the label can make them sensitive.
  const fma: FmaIndex = {
    ...fixture.fma,
    FMA900011: { label: 'Toy scrotal artery', isA: ['FMA66464'] },
    FMA900012: { label: 'Toy artery of spermatic cord', isA: ['FMA66464'] },
    FMA900013: { label: 'Toy pampiniform artery', isA: ['FMA66464'] },
    FMA900014: { label: 'Toy artery of left testis', isA: ['FMA66464'] },
    FMA900015: { label: 'Toy artery of scrotum', isA: ['FMA66464'] },
    FMA900016: { label: 'Toy penile artery', isA: ['FMA66464'] },
    FMA900017: { label: 'Toy artery of left lung', isA: ['FMA66464'] },
  };
  const meshes: MeshInfo[] = Object.keys(fma).filter((id) => id.startsWith('FMA9000')).map((id, i) => ({ fileId: `FJ9${i}`, conceptId: id, name: fma[id]!.label }));
  const high: Vec3 = fixture.centroids.FJ3411!;
  const ctx = fixtureContext({ centroids: Object.fromEntries(meshes.map((m) => [m.fileId, high])), lowest: Object.fromEntries(meshes.map((m) => [m.fileId, high])) });
  const p = propose(arteriesRules, meshes, fma, ctx);
  expect(p.parts.filter((x) => x.sensitive).map((x) => x.name).sort()).toEqual([
    'Toy artery of left testis', 'Toy artery of scrotum', 'Toy artery of spermatic cord', 'Toy pampiniform artery', 'Toy penile artery', 'Toy scrotal artery',
  ]);
});

test('sensitive by where it reaches: below the symphysis, near the midline, in front of it; not the knees or the buttock', () => {
  const s = fixture.landmarks.pubicSymphysis;
  // The right femoral artery, its lowest point moved (synthetic) to the places the rule tells apart.
  const at = (x: number, below: number, dz = 0.04) => {
    const ctx = fixtureContext({ lowest: { FJ2143: [x, s[1] - below, s[2] + dz] } });
    return named(propose(arteriesRules, fixture.meshes, fixture.fma, ctx), 'Right femoral artery')!.sensitive;
  };
  expect(at(-0.02, 0.05)).toBe(true); // in the scrotum
  expect(at(0.059, 0.021)).toBe(true);
  expect(at(-0.02, 0.099)).toBe(true); // just within the pelvis's reach
  expect(at(-0.02, 0.019)).toBe(false); // not 0.02 m below the symphysis
  expect(at(-0.061, 0.05)).toBe(false); // too far from the midline
  expect(at(-0.02, 0.11)).toBe(false); // lower than the pelvis reaches: a knee, not the groin
  expect(at(-0.02, 0.05, -0.01)).toBe(false); // behind the symphysis: the buttock or the perineum
  // Real lowest points: a medial knee artery (0.44 m below, 0.046 m from the midline) and the left inferior gluteal
  // vein (0.023 m below, 0.052 m from the midline, 0.09 m behind the symphysis) are not sensitive.
  expect(named(arteries(), 'Left inferior medial genicular artery')!.sensitive).toBe(false);
  expect(named(veins(), 'Left inferior gluteal vein')!.sensitive).toBe(false);
  // Any mesh of the part may reach down: the lowest of them counts.
  const two = fixtureContext({ lowest: { FJ1961: [0.01, s[1] - 0.05, s[2] + 0.04] } });
  expect(named(propose(arteriesRules, fixture.meshes, fixture.fma, two), 'Set of posterior intercostal arteries')!.sensitive).toBe(true);
});

test('groups: FMA branch classes, cut at the generic classes, at most three below the subtree root', () => {
  const p = arteries();
  // Right medial frontobasal artery: six classes below Systemic artery; the three nearest the root are kept (Subdivision
  // of common carotid artery > of internal carotid artery > of cerebral part of internal carotid artery), and the part
  // sits in the third. Here the first has a single child and is removed (real data keeps it: see below).
  const frontobasal = named(p, 'Right medial frontobasal artery')!;
  expect(pathOf(p, frontobasal.groupId).map((id) => p.groups.find((g) => g.id === id)!.name)).toEqual([
    'Subdivision of cerebral part of internal carotid artery',
    'Subdivision of internal carotid artery',
    'Systemic arterial tree',
    'Arterial tree organ',
  ]);
  for (const deeper of ['FMA50031', 'FMA79615', 'FMA50328']) expect(p.groups.map((g) => g.id)).not.toContain(deeper);
  // A part whose nearest class is generic goes straight into its subtree root.
  expect(named(p, 'Celiac artery')!.groupId).toBe(SYSTEMIC_ARTERIAL);
  expect(named(veins(), 'Superior vena cava')!.groupId).toBe(SYSTEMIC_VENOUS);
  // The filler classes are generic, listed with their labels.
  expect(GENERIC_CLASSES).toMatchObject({
    FMA86254: 'Segment of systemic arterial tree',
    FMA3711: 'Regional segment of arterial tree',
    FMA78049: 'Subdivision of inferior systemic venous tree',
    FMA78048: 'Subdivision of superior systemic venous tree',
  });
  for (const [id, label] of Object.entries(GENERIC_CLASSES)) if (fixture.fma[id]) expect(fixture.fma[id]!.label, id).toBe(label);
  // The great saphenous vein skips "Subdivision of inferior systemic venous tree".
  expect(pathOf(veins(), named(veins(), 'Left great saphenous vein')!.groupId)).not.toContain('FMA78049');
});

test('no group is deeper than 4 below the layer root; the roots are FMA concepts, each group named by FMA', () => {
  for (const [rules, root] of [[arteriesRules, ARTERIAL_TREE], [veinsRules, VENOUS_TREE]] as const) {
    const p = propose(rules);
    expect(p.groups.filter((g) => g.parentId === null).map((g) => g.id)).toEqual([root]);
    for (const g of p.groups) {
      expect(pathOf(p, g.id).length - 1, `${g.id} ${g.name}`).toBeLessThanOrEqual(4);
      expect(g.name, g.id).toBe(fixture.fma[g.id]!.label);
    }
    // Every part is in a group of its layer; no id is both a part and a group.
    const ids = new Set(p.groups.map((g) => g.id));
    for (const part of p.parts) expect(ids.has(part.groupId), part.name).toBe(true);
    expect(p.parts.filter((x) => ids.has(x.id))).toEqual([]);
  }
  expect(propose(arteriesRules).groups.filter((g) => g.parentId === ARTERIAL_TREE).map((g) => g.id).sort()).toEqual([PULMONARY_ARTERIAL, SYSTEMIC_ARTERIAL].sort());
  expect(propose(veinsRules).groups.filter((g) => g.parentId === VENOUS_TREE).map((g) => g.id).sort()).toEqual([PORTAL, PULMONARY_VENOUS, SYSTEMIC_VENOUS].sort());
});

// BodyParts3D files some meshes under a branch class (FJ1867 is "Tributary of middle hepatic vein", whose subclasses
// are parts too): a class that is a part is never a group, so it sits beside its subclasses.
test('a class that is itself a part is left out of the group chains: it sits beside its subclasses', () => {
  // Synthetic: a mesh of Axillary artery (FMA22654), the class both axillary arteries are filed under.
  const meshes: MeshInfo[] = [...fixture.meshes, { fileId: 'FJ9001', conceptId: 'FMA22654', name: 'Axillary artery' }];
  const p = propose(arteriesRules, meshes, fixture.fma, fixtureContext({ centroids: { FJ9001: fixture.centroids.FJ2216! }, lowest: { FJ9001: fixture.lowest.FJ2216! } }));
  const where = (name: string) => named(p, name)!.groupId;
  expect(where('Axillary artery')).toBe('FMA82594'); // Segment of subclavian artery
  expect([where('Left axillary artery'), where('Right axillary artery')]).toEqual(['FMA82594', 'FMA82594']);
  expect(p.groups.map((g) => g.id)).not.toContain('FMA22654');
});

test('a group with a single child is removed; the layer root and the subtree roots stay', () => {
  // Only the left axillary artery: its classes each have one child and collapse into the systemic tree.
  const meshes = fixture.meshes.filter((m) => m.fileId === 'FJ2216' || m.fileId === 'FJ2966');
  const p = propose(arteriesRules, meshes);
  expect(p.groups.map((g) => g.id).sort()).toEqual([ARTERIAL_TREE, SYSTEMIC_ARTERIAL, PULMONARY_ARTERIAL].sort());
  expect(p.parts.map((x) => [x.name, x.groupId])).toEqual([['Pulmonary trunk', PULMONARY_ARTERIAL], ['Left axillary artery', SYSTEMIC_ARTERIAL]]);
});

test('the generated lists are byte-stable whatever the order of the meshes', () => {
  for (const [layer, rules] of [['arteries', arteriesRules], ['veins', veinsRules]] as const) {
    const csvs = formatLayerCsvs(layer, propose(rules));
    expect(formatLayerCsvs(layer, propose(rules, [...fixture.meshes].reverse()))).toEqual(csvs);
    const shuffled = [...fixture.meshes].sort((a, b) => (a.name < b.name ? -1 : 1));
    expect(formatLayerCsvs(layer, propose(rules, shuffled))).toEqual(csvs);
  }
  expect(formatLayerCsvs('arteries', propose(arteriesRules)).parts.split('\n')).toContain(
    'FMA50369,Insular part of right middle cerebral artery,artery,right,Head,FMA50082,FJ1660 FJ1694,false',
  );
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));
const BODY_REGIONS = ['Head', 'Neck', 'Thorax', 'Abdomen', 'Pelvis', 'Back', 'Upper limb', 'Lower limb'];

test.skipIf(!hasCache)('real data, with the committed overrides: every vessel mesh is claimed once; the lists are fresh', async () => {
  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const skeleton = loadCuration(CURATION_DIR);
  let ctx: RuleContext | undefined;
  const g = await generateFromSources({
    objDir, meshHeaders, fma, skeleton, curationDir: CURATION_DIR,
    rulesOverride: { ...LAYER_RULES, arteries: { ...arteriesRules, propose: (m, f, c) => ((ctx = c), arteriesRules.propose(m, f, c)) } },
  });
  expect(generationErrors(g, CURATION_DIR)).toEqual([]);
  expect(g.assignment).toMatchObject({ doubleAssigned: [], conflicts: [] });
  // Every BodyParts3D mesh is claimed or excluded (Task 9 excludes the two near-copies FJ1450 and FJ1465).
  expect(g.assignment.unassigned).toEqual([]);

  for (const [layer, root, kind] of [['arteries', ARTERIAL_TREE, 'artery'], ['veins', VENOUS_TREE, 'vein']] as const) {
    const { proposal, unused, redundant } = g.layers[layer]!;
    expect([unused, redundant]).toEqual([[], []]);
    const groupIds = new Set(proposal.groups.map((x) => x.id));
    for (const part of proposal.parts) {
      expect(BODY_REGIONS, `${part.id} ${part.name}`).toContain(part.region);
      expect(groupIds.has(part.groupId), `${part.id} ${part.name} in ${part.groupId}`).toBe(true);
      expect(part.kind, part.name).toBe(kind);
    }
    expect(proposal.groups.filter((x) => x.parentId === null).map((x) => x.id)).toEqual([root]);
    const byId = new Map(proposal.groups.map((x) => [x.id, x]));
    const depth = (id: string): number => (byId.get(id)!.parentId ? 1 + depth(byId.get(id)!.parentId!) : 0);
    expect(Math.max(...proposal.groups.map((x) => depth(x.id))), layer).toBeLessThanOrEqual(4);
    expect(proposal.excluded, layer).toEqual([]);
  }

  // The three classes kept above the right medial frontobasal artery (the fixture test drops the first, a single child).
  const arteryGroups = new Map(g.layers.arteries!.proposal.groups.map((x) => [x.id, x]));
  const pathNames = (id: string): string[] => (arteryGroups.get(id) ? [arteryGroups.get(id)!.name, ...pathNames(arteryGroups.get(id)!.parentId ?? '')] : []);
  expect(pathNames(g.layers.arteries!.proposal.parts.find((p) => p.name === 'Right medial frontobasal artery')!.groupId)).toEqual([
    'Subdivision of cerebral part of internal carotid artery', 'Subdivision of internal carotid artery', 'Subdivision of common carotid artery',
    'Systemic arterial tree', 'Arterial tree organ',
  ]);

  // The catalog needs every part and group id once across all layers.
  const ids = (l: keyof typeof g.layers) => [...g.layers[l]!.proposal.parts.map((x) => x.id), ...g.layers[l]!.proposal.groups.map((x) => x.id)];
  const all = [...skeleton.parts.map((x) => x.id), ...skeleton.groups.map((x) => x.id), ...(['skin', 'muscles', 'organs', 'arteries', 'veins'] as const).flatMap(ids)];
  expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);

  // Ruling C13: the sensitive vessels are those of the penis and the testes; none is sensitive by place alone.
  const sensitive = (l: 'arteries' | 'veins') => g.layers[l]!.proposal.parts.filter((p) => p.sensitive).map((p) => p.name).sort();
  expect(sensitive('arteries')).toEqual(['Left dorsal artery of penis', 'Left testicular artery', 'Right dorsal artery of penis', 'Right testicular artery']);
  expect(sensitive('veins')).toEqual([
    'Deep dorsal vein of penis', 'Left superficial dorsal vein of penis', 'Left testicular vein', 'Right superficial dorsal vein of penis',
    'Right testicular vein', 'Superficial dorsal vein of penis',
  ]);
  // Each of them also reaches into the scrotum or the penis: below the symphysis, near the midline, in front of it.
  const s = ctx!.landmarks.pubicSymphysis;
  for (const l of ['arteries', 'veins'] as const) {
    for (const p of g.layers[l]!.proposal.parts.filter((x) => x.sensitive)) {
      const low = p.maleMeshIds.map((id) => ctx!.lowest(id)).reduce((a, b) => (b[1] < a[1] ? b : a));
      expect(s[1] - low[1], p.name).toBeGreaterThan(0.02);
      expect(Math.abs(low[0]), p.name).toBeLessThan(0.06);
      expect(low[2], p.name).toBeGreaterThan(s[2]);
    }
  }

  // The concept-less meshes at head level join their mirror twins' unsided arteries (add_mesh, as ruling R13' did).
  const holder = (mesh: string) => g.layers.arteries!.proposal.parts.find((p) => p.maleMeshIds.includes(mesh));
  expect(holder('FJ1656')).toMatchObject({ id: 'FMA50544', maleMeshIds: ['FJ1656', 'FJ1656M'], side: 'midline' });
  expect(holder('FJ1664')).toMatchObject({ id: 'FMA77439', maleMeshIds: ['FJ1664', 'FJ1664M', 'FJ1665', 'FJ1665M'], side: 'midline' });
  expect(holder('FJ1719')).toMatchObject({ id: 'FMA71502', maleMeshIds: ['FJ1719', 'FJ1719M'], side: 'midline' });
  expect(loadOverrides('arteries', CURATION_DIR).filter((o) => o.field === 'add_mesh').map((o) => o.target)).toEqual(['FJ1656', 'FJ1664', 'FJ1665', 'FJ1719']);

  // Ruling R18 for the vessels: every right or left part lies on its own side (BodyParts3D's right is -x), once the
  // overrides move the meshes BodyParts3D files under the wrong vein. The heart's, the liver's and the stomach's vessels
  // are named for the heart's chambers, the liver's lobes and the stomach's curvatures, not the body's sides (as ruling
  // C10 found for the heart's parts): the right coronary artery's branches and the right gastric vessels lie left of
  // the midline, the left hepatic and portal branches right of it.
  const ORGAN_SIDE = /coronary|interventricular|marginal vein|hepatic|portal|gastric|gastro-?epiploic/i;
  for (const l of ['arteries', 'veins'] as const) {
    // Hers alone, the uterine vessels, have no mesh of his to place.
    const parts = g.layers[l]!.proposal.parts;
    const uterine = l === 'arteries' ? [['FMA18830', 'Right uterine artery'], ['FMA18831', 'Left uterine artery']] : [['FMA18897', 'Right uterine vein'], ['FMA18898', 'Left uterine vein']];
    expect(parts.filter((p) => p.maleMeshIds.length === 0).map((p) => [p.id, p.name])).toEqual(uterine);
    const sided = parts.filter((p) => p.maleMeshIds.length > 0 && p.side !== 'midline' && !ORGAN_SIDE.test(p.name));
    expect(sided.length, l).toBeGreaterThan(l === 'arteries' ? 250 : 120);
    // A centroid within MIDLINE_TOLERANCE_MM of the midline is on neither side (the left and right superficial dorsal
    // veins of the penis are both centred on it, |x| < 0.1 mm).
    const across = (p: LayerPartRow) => (p.side === 'right' ? 1 : -1) * partCentroid(p.maleMeshIds, ctx!)[0];
    const wrongSide = sided.filter((p) => across(p) > MIDLINE_TOLERANCE_MM / 1000).map((p) => p.name);
    expect(wrongSide, l).toEqual([]);
  }
}, 300_000);

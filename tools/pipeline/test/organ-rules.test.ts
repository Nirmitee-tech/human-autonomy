// Imported first on purpose: the rules module must load on its own, before the registry (no import cycle).
import { nervousRules } from '../src/rules/nervous.js';
import { organsRules } from '../src/rules/organs.js';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { partCentroid, regionAt } from '../src/body-region.js';
import { CURATION_DIR, loadCuration } from '../src/curation.js';
import { bp3dObjDir } from '../src/fetch.js';
import { loadFmaIndex, type FmaIndex } from '../src/fma.js';
import { generateFromSources, generationErrors } from '../src/generate.js';
import type { Vec3 } from '../src/glb.js';
import { formatLayerCsvs } from '../src/layer-curation.js';
import { readPartMeshes } from '../src/layer-input.js';
import { compareIds, isRegisteredMesh, sortProposal, type LayerPartRow, type MeshInfo, type Proposal, type RuleContext } from '../src/layer-rules.js';
import { LOBE_NODES } from '../src/lungs/hubmap.js';
import { readMeshHeaders } from '../src/obj.js';
import { LAYER_RULES } from '../src/rules/index.js';
import { isAChains, sidedWholeByName } from '../src/rules/shared.js';
import type { SkinLandmarks } from '../src/skin/landmarks.js';

/**
 * Real OBJ headers of 76 BodyParts3D meshes (organs of every group, every exclusion class, and one mesh each of the
 * skeleton, muscles, arteries and skin), the real FMA entries the rules read for them, each mesh's real centroid
 * (glTF metres, Y-up, before the offset) and the real skeleton landmarks `regionAt` reads.
 */
const fixture = JSON.parse(readFileSync(new URL('./fixtures/organ-headers.json', import.meta.url), 'utf8')) as {
  meshes: MeshInfo[];
  centroids: Record<string, Vec3>;
  landmarks: Pick<SkinLandmarks, 'segments' | 'chestAbdomenY' | 'abdomenPelvisY' | 'pubicSymphysis'>;
  fma: FmaIndex;
};
const landmarks: SkinLandmarks = {
  ...fixture.landmarks,
  cuts: {},
  spineZ: () => {
    throw new Error('the organ rules do not read spineZ');
  },
};

/** A context over the fixture's centroids (or `centroids`) and landmarks; `looked` lists every centroid lookup. */
function fixtureContext(centroids: Record<string, Vec3> = fixture.centroids): { ctx: RuleContext; looked: string[] } {
  const looked: string[] = [];
  const ctx: RuleContext = {
    centroid(meshId) {
      looked.push(meshId);
      const c = centroids[meshId];
      if (!c) throw new Error(`fixture context: no centroid for ${meshId}`);
      return c;
    },
    lowest(meshId) {
      throw new Error(`fixture context: the organ rules do not read lowest (${meshId})`);
    },
    landmarks,
  };
  return { ctx, looked };
}
const propose = (meshes = fixture.meshes, ctx = fixtureContext().ctx): Proposal => sortProposal(organsRules.propose(meshes, fixture.fma, ctx));
const named = (p: Proposal, name: string): LayerPartRow | undefined => p.parts.find((x) => x.name === name);
const claimed = (p: Proposal) => new Set(p.parts.flatMap((x) => x.maleMeshIds));

const ORGAN = 'FMA67498';

test('the registry holds the organ rules', () => {
  expect(LAYER_RULES.organs).toBe(organsRules);
  expect(organsRules.layer).toBe('organs');
});

// Spec §9.2 and the brief's table: each row's labels land in its group as organs, with their side and sensitive flag.
type Case = [name: string, side: LayerPartRow['side'], sensitive?: boolean];
const PLACEMENTS: [row: string, group: string, cases: Case[]][] = [
  ['Heart', 'FMA7088', [
    // Ruling C10: chambers, not body sides, so every heart part is midline.
    ['Wall of left atrium', 'midline'], ['Anterior papillary muscle of right ventricle', 'midline'],
    ['Anterior leaflet of mitral valve', 'midline'], ['Anterior cusp of aortic valve', 'midline'],
  ]],
  ['Brain', 'FMA50801', [
    ['Left angular gyrus', 'left'], ['Pons', 'midline'], ['Left thalamus', 'left'], ['Optic chiasm', 'midline'],
    ['Right optic tract', 'right'], ['Pineal body', 'midline'], ['Choroid plexus of cerebral hemisphere', 'midline'],
  ]],
  ['Respiratory system', 'FMA7158', [
    ['Trachea', 'midline'], ['Left main bronchus', 'left'], ['Thyroid cartilage', 'midline'], ['Epiglottis', 'midline'],
    ['Septal nasal cartilage', 'midline'],
  ]],
  // The unsided trees go by centroid (x < 0 is right) and take their lung's side.
  ['Right lung', 'FMA7309', [['Right apical segmental bronchial tree', 'right'], ['Lateral segmental bronchial tree', 'right']]],
  ['Left lung', 'FMA7310', [['Left apical segmental bronchial tree', 'left'], ['Superior lingular bronchial tree', 'left']]],
  ['Alimentary system', 'FMA7152', [
    ['Tongue', 'midline'], ['Stomach', 'midline'], ['Right submandibular gland', 'right'], ['Common hepatic duct', 'midline'],
    ['Pancreas', 'midline'],
  ]],
  ['Liver', 'FMA7197', [
    ['Hepatovenous segment II', 'midline'], ['Caudate lobe of liver', 'midline'], ['Right hepatic duct', 'right'],
    ['Anterior inferior tributary of right hepatic biliary tree', 'right'],
  ]],
  ['Small intestine', 'FMA7200', [['Distal part of ileum', 'midline'], ['Ileocecal junction', 'midline']]],
  ['Large intestine', 'FMA7201', [['Appendix', 'midline'], ['Transverse colon', 'midline'], ['Taenia libera', 'midline']]],
  // The urethra runs into the penis (ruling in the Task 3 report: 0.0675 m below the pubic symphysis).
  ['Urinary system', 'FMA7159', [['Left kidney', 'left'], ['Urinary bladder', 'midline'], ['Urethra', 'midline', true]]],
  ['Genital system', 'FMA7160', [
    ['Prostate', 'midline'], ['Left testis', 'left', true], ['Right epididymis', 'right', true], ['Glans penis', 'midline', true],
    ['Corpus cavernosum of penis', 'midline', true], ['Corpus spongiosum of penis', 'midline', true],
  ]],
  ['Visual system', 'FMA7191', [
    ['Right cornea', 'right'], ['Left lens', 'left'], ['Right lacrimal sac', 'right'], ['Tarsal plate of left upper eyelid', 'left'],
  ]],
  ['Endocrine system', 'FMA9668', [['Right adrenal gland', 'right'], ['Pituitary gland', 'midline']]],
  ['Thymus', 'FMA9607', [['Left lobe of thymus', 'left']]],
  // Lymphatic organs never get the lymphatic system as a group; the skin mesh has no auricle (ruling in the report).
  ['the root, as a part', ORGAN, [['Spleen', 'midline'], ['External ear', 'midline']]],
];

test.each(PLACEMENTS)('%s: its labels are organ parts in group %s', (_row, group, cases) => {
  const p = propose();
  for (const [name, side, sensitive = false] of cases) {
    expect(named(p, name), name).toMatchObject({ kind: 'organ', groupId: group, side, sensitive });
  }
});

test('ruling C11: the stria terminalis mesh FJ1825 is the Right stria terminalis (FMA72939), as the right-sided mesh it is', () => {
  const fma: FmaIndex = { ...fixture.fma, FMA72939: { label: 'Right stria terminalis', isA: ['FMA61974'] }, FMA61974: { label: 'Stria terminalis', isA: ['FMA83143'] } };
  const meshes: MeshInfo[] = [{ fileId: 'FJ1825', conceptId: 'FMA61974', name: 'Stria terminalis' }];
  const p = sortProposal(organsRules.propose(meshes, fma, fixtureContext({ FJ1825: [-0.012, 1.5, 0] }).ctx));
  expect(p.parts).toMatchObject([{ id: 'FMA72939', name: 'Right stria terminalis', side: 'right', groupId: 'FMA50801', maleMeshIds: ['FJ1825'] }]);
});

test('ruling C8: the duodenum is in the Small intestine group, not directly in the Alimentary system', () => {
  const fma: FmaIndex = { ...fixture.fma, FMA7206: { label: 'Duodenum', isA: ['FMA7200'] } };
  const meshes: MeshInfo[] = [{ fileId: 'FJ2573', conceptId: 'FMA7206', name: 'Duodenum' }];
  const p = organsRules.propose(meshes, fma, fixtureContext({ FJ2573: fixture.centroids.FJ2564! }).ctx);
  expect(p.parts).toMatchObject([{ id: 'FMA7206', name: 'Duodenum', groupId: 'FMA7200', side: 'midline' }]);
});

test('ruling C12: both deferent ducts are sensitive', () => {
  const fma: FmaIndex = { ...fixture.fma, FMA19235: { label: 'Right deferent duct', isA: ['FMA19234'] }, FMA19236: { label: 'Left deferent duct', isA: ['FMA19234'] } };
  const meshes: MeshInfo[] = [{ fileId: 'FJ9101', conceptId: 'FMA19235', name: 'Right deferent duct' }, { fileId: 'FJ9102', conceptId: 'FMA19236', name: 'Left deferent duct' }];
  const c = fixture.centroids.FJ2564!;
  const p = organsRules.propose(meshes, fma, fixtureContext({ FJ9101: c, FJ9102: c }).ctx);
  expect(p.parts).toMatchObject([{ name: 'Right deferent duct', sensitive: true }, { name: 'Left deferent duct', sensitive: true }]);
});

// Spec §9.4: the lungs are HuBMAP's five lobes, parts whose meshes come from HuBMAP's lung (ids `hubmap:<node>`).
test('the lobes: five registered parts, one per HuBMAP lobe node, in their lung group, in the Thorax', () => {
  const fma: FmaIndex = {
    FMA7333: { label: 'Upper lobe of right lung', isA: [] }, FMA7383: { label: 'Middle lobe of right lung', isA: [] },
    FMA7337: { label: 'Lower lobe of right lung', isA: [] }, FMA7370: { label: 'Upper lobe of left lung', isA: [] },
    FMA7371: { label: 'Lower lobe of left lung', isA: [] },
  };
  const lobe = (id: string, name: string, side: 'right' | 'left', node: string): LayerPartRow => ({
    id, name, kind: 'organ', side, region: 'Thorax', groupId: side === 'right' ? 'FMA7309' : 'FMA7310', maleMeshIds: [`hubmap:${node}`], sensitive: false,
  });
  expect(organsRules.registered!(fma)).toEqual([
    lobe('FMA7333', 'Upper lobe of right lung', 'right', 'VH_M_lungs_R_upper_lobe'),
    lobe('FMA7383', 'Middle lobe of right lung', 'right', 'VH_M_lungs_R_middle_lobe'),
    lobe('FMA7337', 'Lower lobe of right lung', 'right', 'VH_M_lungs_R_lower_lobe'),
    lobe('FMA7370', 'Upper lobe of left lung', 'left', 'VH_M_lungs_L_upper_lobe'),
    lobe('FMA7371', 'Lower lobe of left lung', 'left', 'VH_M_lungs_L_lower_lobe'),
  ]);
  // Names are FMA's labels, never written by hand.
  expect(() => organsRules.registered!({})).toThrow(/^organ rules: lobe FMA7333 is not in the FMA index$/);
  // The rules' own proposal claims no lung surface: BodyParts3D has none.
  expect(propose().parts.flatMap((x) => x.maleMeshIds).filter((id) => id.startsWith('hubmap:'))).toEqual([]);
});

test('one part per FMA concept, named by its FMA label, holding every mesh of it', () => {
  const p = propose();
  expect(named(p, 'Pons')).toMatchObject({ id: 'FMA67943', maleMeshIds: ['FJ1775', 'FJ1822'] });
  expect(named(p, 'Optic chiasm')).toMatchObject({ id: 'FMA62045', maleMeshIds: ['FJ1771', 'FJ1818'] });
  expect(named(p, 'Spleen')).toEqual({
    id: 'FMA7196', name: 'Spleen', kind: 'organ', side: 'midline', region: 'Abdomen', groupId: ORGAN, maleMeshIds: ['FJ2561'], sensitive: false,
  });
});

const exclusionCase = (meshId: string, reason: RegExp | string) => ({ meshId, reason });
const EXCLUSIONS: [cls: string, cases: { meshId: string; reason: RegExp | string }[]][] = [
  ['spaces and cavities', [
    exclusionCase('FJ2422', 'Cavity of left ventricle: an anatomical space or cavity, not tissue (spec §9.1)'),
    exclusionCase('FJ1332', /^Anterior chamber of right eyeball: an anatomical space/),
    exclusionCase('FJ1731', /^Fourth ventricle: an anatomical space/),
    exclusionCase('FJ1352', /^Right lacrimal lake: an anatomical space/),
  ]],
  ['ligaments, membranes, fasciae and the like', [
    exclusionCase('FJ1371', 'Suspensory ligament of right lens: a ligament, membrane, fascia, retinaculum, raphe or mesentery (spec §9.1)'),
    ...['FJ2786', 'FJ2794', 'FJ1448', 'FJ1423', 'FJ1342', 'FJ1843', 'FJ3396', 'FJ1471', 'FJ2749'].map((id) =>
      exclusionCase(id, /: a ligament, membrane, fascia, retinaculum, raphe or mesentery \(spec §9\.1\)$/),
    ),
  ]],
  ['facial hair', [exclusionCase('FJ2812', 'Eyebrow: facial hair: the skin layer ships hair of head and pubic hair only')]],
];

test.each(EXCLUSIONS)('excluded before the table: %s', (_cls, cases) => {
  const p = propose();
  for (const { meshId, reason } of cases) {
    const e = p.excluded.find((x) => x.meshId === meshId);
    expect(e, meshId).toBeDefined();
    if (typeof reason === 'string') expect(e!.reason).toBe(reason);
    else expect(e!.reason).toMatch(reason);
    expect(claimed(p).has(meshId), meshId).toBe(false);
  }
});

test('the optic chiasm and the optic tracts are brain, though FMA files them under Segment of neural tree organ', () => {
  const ancestors = isAChains(fixture.fma);
  for (const id of ['FMA62045', 'FMA62382']) expect(ancestors(id), id).toContain('FMA11195');
  const p = propose();
  expect(p.excluded.map((e) => e.meshId)).not.toContain('FJ1771');
  expect(named(p, 'Right optic tract')).toMatchObject({ groupId: 'FMA50801', maleMeshIds: ['FJ1820'] });
});

test('nerves and ganglia are left to the nervous layer, which claims them all', () => {
  const p = propose();
  const nervous = nervousRules.propose(fixture.meshes, fixture.fma, fixtureContext().ctx);
  // A cranial nerve is not under FMA's Nerve: its label decides (FJ1381).
  for (const [id, name] of [['FJ1313', 'Left optic nerve'], ['FJ1339', 'Right ciliary ganglion'], ['FJ1381', 'Right trochlear nerve']]) {
    expect(claimed(p).has(id!), id).toBe(false);
    expect(p.excluded.map((e) => e.meshId), id).not.toContain(id);
    expect(nervous.parts.find((x) => x.maleMeshIds.includes(id!))?.name).toBe(name);
  }
  expect(nervous.excluded).toEqual([]);
  expect(nervous.parts.flatMap((x) => x.maleMeshIds).filter((id) => claimed(p).has(id))).toEqual([]);
});

test('every fixture mesh of the organs is claimed or excluded once; nothing else is excluded', () => {
  const p = propose();
  const nerves = nervousRules.propose(fixture.meshes, fixture.fma, fixtureContext().ctx).parts.flatMap((x) => x.maleMeshIds);
  const others = ['FJ3201', 'FJ1438', 'FJ3411', 'FJ2810', ...nerves];
  const handled = [...claimed(p), ...p.excluded.map((e) => e.meshId)].sort();
  expect(handled).toEqual(fixture.meshes.map((m) => m.fileId).filter((id) => !others.includes(id)).sort());
  expect(new Set(handled).size).toBe(handled.length);
});

test('no double claims: the hyoid bone, a muscle named "fasciae", an artery and the skin are left alone', () => {
  const p = propose();
  // Hyoid bone (skeleton), Right tensor fasciae latae (muscles), Arch of aorta (arteries), Skin.
  for (const id of ['FJ3201', 'FJ1438', 'FJ3411', 'FJ2810']) {
    expect(claimed(p).has(id), id).toBe(false);
    expect(p.excluded.map((e) => e.meshId), id).not.toContain(id);
  }
});

test('regions: the heart, lungs, brain, visual system and liver take their group region without a centroid lookup', () => {
  const { ctx, looked } = fixtureContext();
  const p = propose(fixture.meshes, ctx);
  for (const [name, region] of [
    ['Wall of left atrium', 'Thorax'], ['Right apical segmental bronchial tree', 'Thorax'], ['Left apical segmental bronchial tree', 'Thorax'],
    ['Left angular gyrus', 'Head'], ['Right cornea', 'Head'], ['Hepatovenous segment II', 'Abdomen'],
  ] as const) {
    const part = named(p, name)!;
    expect(part.region, name).toBe(region);
    for (const id of part.maleMeshIds) expect(looked, `${name} ${id}`).not.toContain(id);
  }
  // An unsided bronchial tree is looked up for its side only: its region is still the lung's.
  expect(looked).toContain('FJ2449');
  expect(named(p, 'Lateral segmental bronchial tree')!.region).toBe('Thorax');
});

test('regions: any other part takes regionAt of its centroid, from the context', () => {
  const stomach = fixture.centroids.FJ2564!;
  expect(regionAt(stomach, landmarks)).toBe('Abdomen');
  expect(named(propose(), 'Stomach')!.region).toBe('Abdomen');
  // The same mesh, moved by the context to the front of the pelvis.
  const moved: Vec3 = [0, 0.9, 0.05];
  expect(regionAt(moved, landmarks)).toBe('Pelvis');
  const p = propose(fixture.meshes, fixtureContext({ ...fixture.centroids, FJ2564: moved }).ctx);
  expect(named(p, 'Stomach')!.region).toBe('Pelvis');
});

test('groups: the organ tree under Organ, named by FMA; a group with one part (Thymus) is kept', () => {
  const p = propose();
  expect(p.groups).toEqual([
    { id: 'FMA7088', name: 'Heart', parentId: ORGAN },
    { id: 'FMA7152', name: 'Alimentary system', parentId: ORGAN },
    { id: 'FMA7158', name: 'Respiratory system', parentId: ORGAN },
    { id: 'FMA7159', name: 'Urinary system', parentId: ORGAN },
    { id: 'FMA7160', name: 'Genital system', parentId: ORGAN },
    { id: 'FMA7191', name: 'Visual system', parentId: ORGAN },
    { id: 'FMA7197', name: 'Liver', parentId: 'FMA7152' },
    { id: 'FMA7200', name: 'Small intestine', parentId: 'FMA7152' },
    { id: 'FMA7201', name: 'Large intestine', parentId: 'FMA7152' },
    { id: 'FMA7309', name: 'Right lung', parentId: 'FMA7158' },
    { id: 'FMA7310', name: 'Left lung', parentId: 'FMA7158' },
    { id: 'FMA9607', name: 'Thymus', parentId: ORGAN },
    { id: 'FMA9668', name: 'Endocrine system', parentId: ORGAN },
    { id: 'FMA50801', name: 'Brain', parentId: ORGAN },
    { id: ORGAN, name: 'Organ', parentId: null },
  ]);
  expect(p.parts.filter((x) => x.groupId === 'FMA9607').map((x) => x.name)).toEqual(['Left lobe of thymus']);
});

test('a group gets in only when a part sits in it or below it', () => {
  const p = propose(fixture.meshes.filter((m) => !['FJ3150', 'FJ2444', 'FJ2476'].includes(m.fileId)));
  expect(p.groups.map((g) => g.id)).not.toContain('FMA9607');
  expect(p.groups.map((g) => g.id)).not.toContain('FMA7310');
  // The respiratory system keeps its own parts and the right lung.
  expect(p.groups.find((g) => g.id === 'FMA7309')).toEqual({ id: 'FMA7309', name: 'Right lung', parentId: 'FMA7158' });
});

test('the palette: the Global Constraints colours by group id', () => {
  expect(organsRules.palette).toEqual({
    FMA7088: '#a8322d', FMA50801: '#e8c4c0', FMA7158: '#d9a3a0', FMA7309: '#e3a6a1', FMA7310: '#e3a6a1', FMA7152: '#d8a07a',
    FMA7197: '#7a2e22', FMA7159: '#9c4a3c', FMA7160: '#c98b7d', FMA7191: '#f0ece4', FMA9668: '#d6a245', FMA7196: '#6e2b3a',
    FMA9607: '#e0c8a0', FMA52781: '#e0b49a', FMA286454: '#e6c792', FMA286456: '#e6c792',
  });
});

test('the thyroid gland is listed as missing, with its FMA id, name and reason (spec §4)', () => {
  expect(organsRules.missing).toEqual([{ id: 'FMA9603', name: 'Thyroid gland', reason: 'not in BodyParts3D 4.0' }]);
});

test('the generated lists are byte-stable whatever the order of the meshes', () => {
  const csvs = formatLayerCsvs('organs', propose());
  expect(formatLayerCsvs('organs', propose([...fixture.meshes].reverse()))).toEqual(csvs);
  const shuffled = [...fixture.meshes].sort((a, b) => (a.name < b.name ? -1 : 1));
  expect(formatLayerCsvs('organs', propose(shuffled))).toEqual(csvs);
  expect(csvs.parts.split('\n')).toContain('FMA7196,Spleen,organ,midline,Abdomen,FMA67498,FJ2561,false');
  expect(csvs.excluded.split('\n')).toContain('FJ2812,Eyebrow: facial hair: the skin layer ships hair of head and pubic hair only');
});

test('an FMA concept that would be both a part and a group fails', () => {
  // Synthetic: a mesh of Thymus itself, filed (wrongly) as a lobe of thymus.
  const fma: FmaIndex = { ...fixture.fma, FMA9607: { label: 'Thymus', isA: ['FMA71193'] } };
  const meshes: MeshInfo[] = [{ fileId: 'FJ9001', conceptId: 'FMA9607', name: 'Thymus' }, fixture.meshes.find((m) => m.fileId === 'FJ3150')!];
  const ctx = fixtureContext({ ...fixture.centroids, FJ9001: fixture.centroids.FJ3150! }).ctx;
  expect(() => organsRules.propose(meshes, fma, ctx)).toThrow(/^organ rules: FMA9607 \(Thymus\) is both a part and a group$/);
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));
const BODY_REGIONS = ['Head', 'Neck', 'Thorax', 'Abdomen', 'Pelvis', 'Back', 'Upper limb', 'Lower limb'];

/** Task 7's vessel claims (ruling C1): the artery and vein classes, and the vessel name rules. */
const ARTERY_CLASSES = ['FMA50720', 'FMA86187', 'FMA30313', 'FMA86256', 'FMA63812', 'FMA3728'];
const VEIN_CLASSES = ['FMA50723', 'FMA86188', 'FMA30314', 'FMA279937', 'FMA3729', 'FMA14284'];
const VESSEL_NAME = /(?:arter(?:y|ies)|veins?|vena cava)$|venous (?:arch|network)/i;

test.skipIf(!hasCache)('real data, with the committed overrides: every non-vascular mesh is claimed or excluded; no clashes', async () => {
  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const skeleton = loadCuration(CURATION_DIR);
  let ctx: RuleContext | undefined;
  const g = await generateFromSources({
    objDir, meshHeaders, fma, skeleton, curationDir: CURATION_DIR,
    rulesOverride: { ...LAYER_RULES, organs: { ...organsRules, propose: (m, f, c) => ((ctx = c), organsRules.propose(m, f, c)) } },
  });
  const { proposal, unused } = g.layers.organs!;
  expect(unused).toEqual([]);
  expect(generationErrors(g, CURATION_DIR)).toEqual([]);
  expect(g.assignment).toMatchObject({ doubleAssigned: [], conflicts: [] });

  const groupIds = new Set(proposal.groups.map((x) => x.id));
  for (const part of proposal.parts) {
    expect(BODY_REGIONS, `${part.id} ${part.name}`).toContain(part.region);
    expect(groupIds.has(part.groupId), `${part.id} ${part.name} in ${part.groupId}`).toBe(true);
    expect(part.kind, part.name).toBe('organ');
  }
  expect(proposal.groups.filter((x) => x.parentId === null).map((x) => x.id)).toEqual([ORGAN]);
  // The catalog needs every part and group id once across the layers.
  const ids = [...proposal.parts.map((x) => x.id), ...groupIds];
  const elsewhere = new Set([
    ...skeleton.parts.map((x) => x.id), ...skeleton.groups.map((x) => x.id),
    ...(['skin', 'muscles'] as const).flatMap((l) => [...g.layers[l]!.proposal.parts.map((x) => x.id), ...g.layers[l]!.proposal.groups.map((x) => x.id)]),
  ]);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.filter((id) => elsewhere.has(id))).toEqual([]);

  // Vascular meshes are the arteries' and veins' (Task 7): the organ rules neither claim nor exclude any; every other
  // mesh no layer claims is excluded, but for the meshes without a concept.
  const ancestors = isAChains(fma);
  const sidedArtery = sidedWholeByName(fma, ancestors, ARTERY_CLASSES);
  const vascular = (id: string) => {
    const h = meshHeaders.get(id)!;
    const label = fma[h.conceptId]?.label ?? h.name;
    return ancestors(h.conceptId).some((a) => [...ARTERY_CLASSES, ...VEIN_CLASSES].includes(a)) || VESSEL_NAME.test(label) || sidedArtery(label) !== undefined;
  };
  // The lobes' meshes are HuBMAP's (spec §9.4), not source meshes: five registered ids, on the five lobes.
  const registered = proposal.parts.filter((p) => p.maleMeshIds.some(isRegisteredMesh));
  expect(registered.map((p) => [p.id, p.maleMeshIds])).toEqual(Object.entries(LOBE_NODES).map(([id, node]) => [id, [`hubmap:${node}`]]).sort((a, b) => compareIds(a[0] as string, b[0] as string)));
  const organMeshes = [...proposal.parts.flatMap((p) => p.maleMeshIds).filter((id) => !isRegisteredMesh(id)), ...proposal.excluded.map((e) => e.meshId)];
  expect(organMeshes.filter(vascular)).toEqual([]);
  expect(g.assignment.unassigned.filter((id) => !vascular(id))).toEqual([]);

  // Sensitive (spec §9.5a, rulings C5 and the urethra's): the penis, testes, epididymides and the urethra; and hers.
  expect(proposal.parts.filter((p) => p.sensitive).map((p) => p.name).sort()).toEqual([
    'Corpus cavernosum of penis', 'Corpus spongiosum of penis', 'Glans penis', 'Left deferent duct', 'Left epididymis', 'Left testis', 'Right deferent duct', 'Right epididymis',
    'Right testis', 'Urethra', 'Vagina',
  ]);
  // Hers alone: no mesh of his, under the genital organs, the mammary glands beside them.
  expect(proposal.parts.filter((p) => p.maleMeshIds.length === 0).map((p) => [p.id, p.name, p.side, p.groupId])).toEqual([
    ['FMA7213', 'Right ovary', 'right', 'FMA7160'], ['FMA7214', 'Left ovary', 'left', 'FMA7160'], ['FMA17558', 'Uterus', 'midline', 'FMA7160'],
    ['FMA17740', 'Cervix of uterus', 'midline', 'FMA7160'], ['FMA18483', 'Right uterine tube', 'right', 'FMA7160'],
    ['FMA18484', 'Left uterine tube', 'left', 'FMA7160'], ['FMA19949', 'Vagina', 'midline', 'FMA7160'],
    ['FMA286454', 'Right mammary gland', 'right', 'FMA67498'], ['FMA286456', 'Left mammary gland', 'left', 'FMA67498'],
  ]);
  // The urethra ruling rests on this: its mesh reaches more than 0.02 m below the pubic symphysis, into the penis.
  const [urethra] = await readPartMeshes(objDir, ['FJ3148']);
  let lowest = Infinity;
  for (let i = 1; i < urethra!.positions.length; i += 3) lowest = Math.min(lowest, urethra!.positions[i]!);
  expect(ctx!.landmarks.pubicSymphysis[1] - lowest).toBeGreaterThan(0.02);

  // Each bronchial tree lies on its lung's side (x < 0 is right), sided name or not.
  for (const part of proposal.parts.filter((p) => (p.groupId === 'FMA7309' || p.groupId === 'FMA7310') && !registered.includes(p))) {
    const x = partCentroid(part.maleMeshIds, ctx!)[0];
    expect(part.groupId === 'FMA7309' ? x < 0 : x > 0, `${part.name} x ${x}`).toBe(true);
    expect(part.side, part.name).toBe(part.groupId === 'FMA7309' ? 'right' : 'left');
  }
  // Ruling R18, for the organs: every other right or left part lies on its own side, once the overrides move the meshes
  // BodyParts3D labels with the wrong side. The heart's and the liver's parts are named for the heart's chambers and the
  // liver's halves, not the body's sides: the right ventricle lies left of the midline.
  const sided = proposal.parts.filter((p) => p.maleMeshIds.length > 0 && p.side !== 'midline' && !['FMA7088', 'FMA7197', 'FMA7309', 'FMA7310'].includes(p.groupId));
  expect(sided.length).toBeGreaterThan(100);
  const wrongSide = sided.filter((p) => (p.side === 'right') !== partCentroid(p.maleMeshIds, ctx!)[0] < 0).map((p) => p.name);
  expect(wrongSide).toEqual([]);
}, 300_000);

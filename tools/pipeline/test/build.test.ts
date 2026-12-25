import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import type { BodyPart, CatalogData } from '../../../packages/human-body/src/core/types.js';
import {
  assembleCatalog,
  BUILT_LAYERS,
  boundsGate,
  boundsGateError,
  build,
  catalogPath,
  duplicateIdError,
  LAYER_BUILD_SETTINGS,
  MUSCLE_SPECKS,
  prepareBuild,
  CATALOG_GZIP_BUDGET_BYTES,
  formatDataIndex,
  GLB_BUDGET_BYTES,
  formatCatalog,
  glbPath,
  parseBuildArgs,
  parseCatalogModule,
  REPORT_PATH,
  type BuildReport,
  type LayerReport,
} from '../src/build.js';
import { AGED } from '../src/ages/build.js';
import { CURATION_DIR, loadCuration, type Curation } from '../src/curation.js';
import { bp3dObjDir, pinnedSha256, sourceAvailable, type Source } from '../src/fetch.js';
import { FEMALE_PROVENANCE, loadFemaleMeshRows } from '../src/female-source.js';
import { formatLayerCsvs, writeLayerCsvs } from '../src/layer-curation.js';
import { fakeRuleContext } from './fake-context.js';
import { buildLayerGlb, inspectLayerGlb, layerIo, type LayerId, type LayerPart } from '../src/layer-glb.js';
import { readPartMeshes, splitLayerParts } from '../src/layer-input.js';
import { ALL_LAYERS, compareIds, NEUTRAL_SUFFIX, type Exclusion, type LayerPartRow, type LayerRules, type SplitContext } from '../src/layer-rules.js';
import type { ObjMesh } from '../src/obj.js';
import { FEMALE_GENITAL_SKIN_ID, GENITAL_SKIN_ID, NEUTRAL_REGION_ID, SKIN_REGIONS } from '../src/skin/regions.js';
import { isGeneratedDefinition } from '../src/text.js';

const readFullReport = (): BuildReport => JSON.parse(readFileSync(REPORT_PATH, 'utf8'));
const readReport = (): LayerReport => readFullReport().layers.skeleton!;
const readLayerCatalog = (layer: LayerId): CatalogData => parseCatalogModule(readFileSync(catalogPath(layer), 'utf8'));
const readCatalog = () => readLayerCatalog('skeleton');

const part = (id: string, name: string, groupId: string, maleMeshIds: string[]) => ({
  id, name, kind: 'bone' as const, side: 'midline' as const, region: 'Skull' as const,
  groupId, standardBoneId: id, maleMeshIds, idOverrideReason: null,
});
const curation: Curation = {
  groups: [
    { id: 'FMA23881', name: 'Skeleton', parentId: null },
    { id: 'FMA71221', name: 'Axial skeleton', parentId: 'FMA23881' },
    { id: 'FMA46565', name: 'Skull', parentId: 'FMA71221' },
    { id: 'FMA13478', name: 'Vertebral column', parentId: 'FMA71221' },
  ],
  parts: [
    part('FMA52749', 'Hyoid bone', 'FMA71221', ['FJ3201']),
    part('FMA52734', 'Occipital bone', 'FMA46565', ['FJ3155', 'FJ3156']),
    part('FMA20229', 'Coccyx', 'FMA13478', []),
  ],
};
const text = (id: string) =>
  id === 'FMA52749' ? { description: 'A U-shaped bone.', synonyms: ['os hyoideum'] } : { synonyms: [] };

/** Whether the adult's body has the part: all but the pieces a child's bones are in. */
const isAdults = (p: BodyPart) => p.ageGroups?.includes('young') ?? true;

test('assembleCatalog builds paths, child lists and models', () => {
  const data = assembleCatalog(curation, text);
  expect(data.version).toBe(1);
  expect(data.models.filter((m) => m.ageGroup === 'young')).toEqual([{ sex: 'male', ageGroup: 'young', system: 'skeleton', file: 'male/young/skeleton.glb', representsAge: 30 }]);
  expect(data.parts.map((p) => [p.id, p.path])).toEqual([
    ['FMA52749', ['FMA23881', 'FMA71221']],
    ['FMA52734', ['FMA23881', 'FMA71221', 'FMA46565']],
    ['FMA75439', ['FMA23881', 'FMA71221', 'FMA46565']], // the baby's soft spot, after the frontal bone
    ['FMA20229', ['FMA23881', 'FMA71221', 'FMA13478']],
  ]);
  expect(data.groups.map((g) => [g.id, g.path, g.childIds])).toEqual([
    ['FMA23881', [], ['FMA71221']],
    ['FMA71221', ['FMA23881'], ['FMA46565', 'FMA13478', 'FMA52749']],
    ['FMA46565', ['FMA23881', 'FMA71221'], ['FMA52734', 'FMA75439']],
    ['FMA13478', ['FMA23881', 'FMA71221'], ['FMA20229']],
  ]);
  expect(parseCatalogModule(formatCatalog(data))).toEqual(data);
  expect(data.groups[1]).toEqual({
    id: 'FMA71221', name: 'Axial skeleton', system: 'skeleton', path: ['FMA23881'],
    childIds: ['FMA46565', 'FMA13478', 'FMA52749'],
  });
});

test('formatCatalog writes a typed module with one part or group per line', () => {
  const data = assembleCatalog(curation, text);
  const source = formatCatalog(data);
  expect(catalogPath('skeleton')).toMatch(/packages\/human-body\/src\/data\/skeleton\.ts$/);
  expect(source).toContain("import type { CatalogData } from '../core/types';\n\nconst data: CatalogData = {\n");
  expect(source.endsWith('\n};\n\nexport default data;\n')).toBe(true);
  expect(source).toContain(`\n    ${JSON.stringify(data.parts[0])},\n`);
  expect(formatCatalog(structuredClone(data))).toBe(source); // same data, same text
  expect(() => parseCatalogModule(JSON.stringify(data))).toThrow(/not a catalog module/);
});

test('assembleCatalog sets male models only for parts with meshes and omits empty text', () => {
  const [hyoid, occipital, , coccyx] = assembleCatalog(curation, text).parts;
  expect(hyoid).toEqual({
    id: 'FMA52749', name: 'Hyoid bone', system: 'skeleton', kind: 'bone', side: 'midline', region: 'Skull',
    path: ['FMA23881', 'FMA71221'],
    models: { male: { dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0', sourceIds: ['FJ3201'] } },
    description: 'A U-shaped bone.',
    synonyms: ['os hyoideum'],
  });
  expect(occipital!.models.male!.sourceIds).toEqual(['FJ3155', 'FJ3156']);
  expect(occipital).not.toHaveProperty('description');
  expect(occipital).not.toHaveProperty('synonyms');
  expect(coccyx!.models).toEqual({});
  expect(coccyx).not.toHaveProperty('variant');
});

test('parseBuildArgs reads defaults and flags, and rejects bad values', () => {
  expect(parseBuildArgs([])).toEqual({ outSuffix: '' });
  expect(parseBuildArgs(['--layer', 'skeleton', '--ratio', '0.1', '--error', '0.004', '--out-suffix', '-mobile'])).toEqual({
    layer: 'skeleton', ratio: 0.1, error: 0.004, outSuffix: '-mobile',
  });
  expect(parseBuildArgs(['--', '--out-suffix=-lite', '--layer=skeleton', '--ratio=0.5'])).toEqual({ layer: 'skeleton', ratio: 0.5, outSuffix: '-lite' });
  // A variant of every built layer, each with its own settings.
  expect(parseBuildArgs(['--out-suffix', '-lite'])).toEqual({ outSuffix: '-lite' });
  expect(parseBuildArgs(['--out-suffix', ''])).toMatchObject({ outSuffix: '' });
  expect(() => parseBuildArgs(['--ratios', '1'])).toThrow(/unknown argument/);
  expect(() => parseBuildArgs(['--error'])).toThrow(/needs a value/);
  expect(() => parseBuildArgs(['--layer', 'skeleton', '--ratio', '2'])).toThrow(/--ratio must be a number in \(0, 1\], got "2"/);
  expect(() => parseBuildArgs(['--layer', 'skeleton', '--error', 'x'])).toThrow(/--error must be a number/);
  expect(() => parseBuildArgs(['--out-suffix', '/../x'])).toThrow(/out-suffix/);
  expect(glbPath('-mobile')).toMatch(/packages\/human-body\/assets\/male\/young\/skeleton-mobile\.glb$/);
  expect(glbPath('', 'skeleton', 'female')).toMatch(/packages\/human-body\/assets\/female\/young\/skeleton\.glb$/);
});

test('CLI: --ratio and --error need --layer, whose settings they override for the run', async () => {
  expect(() => parseBuildArgs(['--ratio', '0.1'])).toThrow(/^--ratio needs --layer: it overrides that layer's LAYER_BUILD_SETTINGS for the run$/);
  expect(() => parseBuildArgs(['--error', '0.004', '--out-suffix', '-mobile'])).toThrow(/^--error needs --layer/);
  // build() checks the same before reading anything.
  await expect(build({ outSuffix: '', ratio: 0.1 })).rejects.toThrow(/^--ratio needs --layer/);
  await expect(build({ outSuffix: '', error: 0.1 })).rejects.toThrow(/^--error needs --layer/);
  await expect(build({ outSuffix: '', layer: 'liver' as never })).rejects.toThrow(/^--layer must be one of skeleton, skin, muscles, organs, arteries, veins, nervous, lymphatic, got "liver"$/);
});

test('LAYER_BUILD_SETTINGS: one row per layer; the skeleton keeps 0.15 / 0.002, the skin locks its borders, only the muscles are welded and despeckled', () => {
  expect(Object.keys(LAYER_BUILD_SETTINGS)).toEqual([...ALL_LAYERS]);
  expect(LAYER_BUILD_SETTINGS.skeleton).toEqual({ ratio: 0.15, error: 0.002, lockBorder: false });
  expect(LAYER_BUILD_SETTINGS.skin.lockBorder).toBe(true);
  expect(LAYER_BUILD_SETTINGS.muscles).toMatchObject({ lockBorder: false, weld: true, specks: MUSCLE_SPECKS });
  expect(MUSCLE_SPECKS).toEqual({ maxTriangles: 50, minGapM: 0.008 });
  for (const layer of ALL_LAYERS.filter((l) => l !== 'muscles')) {
    expect(LAYER_BUILD_SETTINGS[layer]).not.toHaveProperty('weld');
    expect(LAYER_BUILD_SETTINGS[layer]).not.toHaveProperty('specks');
  }
  for (const s of Object.values(LAYER_BUILD_SETTINGS)) {
    expect(s.ratio).toBeGreaterThan(0);
    expect(s.ratio).toBeLessThanOrEqual(1);
    expect(s.error).toBeGreaterThan(0);
    expect(s.error).toBeLessThanOrEqual(1);
  }
});

// Reads only committed files, so it runs without the download cache (CI included): a change in the
// counts fails here (spec §9.6).
test('committed report: counts and budgets', () => {
  const full = readFullReport();
  expect(full.reportVersion).toBe(2);
  expect(Object.keys(full.layers)).toEqual(BUILT_LAYERS);
  expect(full.catalog.budgetGzipBytes).toBe(CATALOG_GZIP_BUDGET_BYTES);
  expect(full.catalog.totalGzipBytes).toBeGreaterThan(0);
  expect(full.catalog.totalGzipBytes).toBeLessThan(CATALOG_GZIP_BUDGET_BYTES);
  expect(full.catalog.modules['skeleton.ts']!.gzipBytes).toBeGreaterThan(0);
  const r = readReport();
  expect(r.glbBudgetBytes).toBe(GLB_BUDGET_BYTES.skeleton);
  // The male curation's 275 parts, the female's two variants (plan Task 7) and a child's 126: pieces of bone and the soft spot.
  expect(r.parts).toBe(277 + 126);
  expect(r.partsWithMaleModel).toBe(268);
  expect(r.heightM).toBeGreaterThan(1.5);
  expect(r.heightM).toBeLessThan(1.9);
  expect(r.glbBytes).toBeLessThan(GLB_BUDGET_BYTES.skeleton);
  expect(r.missingMale.sort()).toEqual([
    'FMA20229', 'FMA74048', 'FMA74049', 'FMA74050', 'FMA74051', 'FMA74052', 'FMA74053',
    'variant:intervertebral-disk-of-sixth-lumbar-vertebra', 'variant:sixth-lumbar-vertebra',
  ]);
  expect(r.curationWarnings).toBe(32);
  // FMA, Uberon and NCIt have no concept for the variants, so no text: they ship without a description.
  expect(r.withoutDescription).toEqual([
    { id: 'variant:intervertebral-disk-of-sixth-lumbar-vertebra', name: 'Intervertebral disk of sixth lumbar vertebra' },
    { id: 'variant:sixth-lumbar-vertebra', name: 'Sixth lumbar vertebra' },
  ]);
  expect(r.descriptionSources).toEqual({ ncit: 270, uberon: 5, none: 2 });
  // The 0.2% error bound of Phase 1; the ratio target is what keeps the chunked layer inside the budget.
  expect(r.simplification).toMatchObject({ ratio: 0.15, error: 0.002, lockBorder: false });
});

// Every BodyParts3D mesh is assigned to one layer or excluded with a reason: the 'fail' gate (Plan C Task 9).
test('committed report: mesh assignment', () => {
  const a = readFullReport().assignment;
  expect(a.gate).toBe('fail');
  expect(a.meshes).toBe(2234);
  // The nervous layer claims the nerves round the eyes; its other parts and all the lymphatic layer's have no BodyParts3D mesh.
  expect(a.claimed).toEqual({ skeleton: 270, skin: 3, muscles: 425, organs: 396, arteries: 636, veins: 395, nervous: 36, lymphatic: 0 });
  expect(a.assigned + a.excluded + a.unassigned).toBe(a.meshes);
  expect(a.doubleAssigned).toEqual([]);
  // The skeleton's FJ3201 is the hyoid; its byte-identical copy is excluded (Phase 1 left it out by hand).
  expect(a.duplicates).toContainEqual({ meshId: 'FJ2772', reason: 'duplicate of FJ3201' });
  // Besides the duplicates, the muscle overrides exclude six ligaments and six mirrored copies (curation/muscles-excluded.csv),
  // and the organ rules 58 spaces, ligaments and the like (curation/organs-excluded.csv), four of them the
  // muscles' check ligaments again.
  // and the muscle overrides exclude two near-copies of FJ2548 and FJ2553 without a concept (exclude_mesh rows).
  expect(a.excluded).toBe(a.duplicates.length + 12 + 54 + 2);
  expect(a.unassigned).toBe(0);
  expect(a.firstUnassigned).toEqual([]);
  expect(a.assigned + a.excluded).toBe(2234);
});

// The CI guard for spec §9.2's plain wording: no Uberon text generated from logical axioms ships.
test('committed catalog: no generated description ships', () => {
  for (const layer of BUILT_LAYERS) {
    const generated = readLayerCatalog(layer).parts.filter((p) => p.description && isGeneratedDefinition(p.description));
    expect(generated.map((p) => `${p.name}: ${p.description}`)).toEqual([]);
  }
});

// The skin layer as committed (spec §9.5, §9.5a): within its budget, and its report, catalog and GLB table agree.
test('committed skin: 23 parts, three of them sensitive; the GLB table is the catalog order plus the neutral patch', async () => {
  const r = readFullReport().layers.skin!;
  const data = readLayerCatalog('skin');
  const bytes = readFileSync(glbPath('', 'skin'));
  expect(bytes.byteLength).toBe(r.glbBytes);
  expect(r.glbBytes).toBeLessThanOrEqual(GLB_BUDGET_BYTES.skin);
  expect(r).toMatchObject({ parts: 23, groups: 7, partsWithMaleModel: 22, maleMeshes: 3, missingMale: ['FMA322796'], curationWarnings: 0, glbBudgetBytes: GLB_BUDGET_BYTES.skin });
  expect(r.simplification).toMatchObject(LAYER_BUILD_SETTINGS.skin);
  // Her genital skin's only text was that of skin of trunk, a broader region: dropped.
  expect(r.generation!.excluded).toEqual([]);
  expect(r.generation!.overrides.map((o) => [o.target, o.field, o.value])).toEqual([['FMA322796', 'description', ''], ['FMA322796', 'synonyms', '']]);
  const hers = data.parts.find((p) => p.id === 'FMA322796')!;
  expect(hers).not.toHaveProperty('description');
  expect(hers).not.toHaveProperty('synonyms');

  // The catalog: parts in id order (the generated lists' order); the genital skin and pubic hair are sensitive.
  const ids = data.parts.map((p) => p.id);
  expect(ids).toEqual([...ids].sort(compareIds));
  expect(data.parts.filter((p) => p.sensitive).map((p) => p.id)).toEqual(['FMA54319', 'FMA322796', 'FMA322817']);
  expect(data.parts.filter((p) => p.kind === 'hair').map((p) => p.id)).toEqual(['FMA54241', 'FMA54319']);
  expect(data.groups.filter((g) => g.path.length === 0).map((g) => g.id)).toEqual(['FMA7163', 'FMA53667']);
  expect(data.models.filter((m) => m.ageGroup === 'young')).toEqual([
    { sex: 'male', ageGroup: 'young', system: 'skin', file: 'male/young/skin.glb', representsAge: 30 },
    { sex: 'female', ageGroup: 'young', system: 'skin', file: 'female/young/skin.glb', representsAge: 59 },
  ]);
  expect(data.parts.filter((p) => !p.description).map((p) => p.id)).toEqual(r.withoutDescription.map((p) => p.id));

  // The GLB: every part he has, in catalog order, then the neutral patch; uint16 chunks; the skin's soles on the floor.
  const info = await inspectLayerGlb(bytes);
  expect(info.layer).toBe('skin');
  const his = data.parts.filter((p) => p.models.male).map((p) => p.id);
  expect(ids.filter((id) => !his.includes(id))).toEqual(['FMA322796']);
  expect(info.parts.map((p) => p.id)).toEqual([...his, 'FMA22984~neutral']);
  expect(info.triangles).toBe(r.triangles);
  expect(info.chunks).toHaveLength(r.chunks);
  for (const c of info.chunks) expect(c.vertices).toBeLessThanOrEqual(65_535);
  expect(info.bounds.min[1]).toBeCloseTo(0, 3);
}, 60_000);

// The muscles layer as committed (spec §9.1, §9.6): within its budget, and its report, catalog and GLB table agree.
test('committed muscles: 403 parts under Musculature; the GLB table is the catalog order', async () => {
  const r = readFullReport().layers.muscles!;
  const data = readLayerCatalog('muscles');
  const bytes = readFileSync(glbPath('', 'muscles'));
  expect(bytes.byteLength).toBe(r.glbBytes);
  expect(r.glbBytes).toBeLessThanOrEqual(GLB_BUDGET_BYTES.muscles);
  expect(r).toMatchObject({ parts: 403, groups: 271, partsWithMaleModel: 403, maleMeshes: 425, missingMale: [], curationWarnings: 0, glbBudgetBytes: GLB_BUDGET_BYTES.muscles });
  expect(r.simplification).toMatchObject(LAYER_BUILD_SETTINGS.muscles);
  // The generated lists: six ligaments, six mirrored copies and two near-copies (exclude_mesh) excluded; every override row applied.
  expect(r.generation!.excluded).toHaveLength(14);
  expect(r.generation!.overrides).toHaveLength(84);
  // Specks removed before simplification (MUSCLE_SPECKS): tiny pieces of nine muscles, each far from the rest of its part.
  expect(r.removedSpecks!.map((x) => `${x.id} ${x.name}`)).toEqual([
    'FMA13352 Right thyrohyoid',
    'FMA13408 Right sternocleidomastoid',
    'FMA22851 Medial lumbar intertransversarius',
    'FMA45854 Right pubococcygeus',
    'FMA45856 Right puborectalis',
    'FMA45858 Right iliococcygeus',
    'FMA46313 Right rectus capitis anterior',
    'FMA46604 Right aryepiglotticus',
    'FMA46611 Straight part of right cricothyroid',
  ]);
  for (const x of r.removedSpecks!) {
    expect(x.triangles).toBeLessThan(x.pieces * MUSCLE_SPECKS.maxTriangles);
    expect(x.minGapMm).toBeGreaterThan(MUSCLE_SPECKS.minGapM * 1000);
  }

  // The catalog: parts in id order, muscles and tendons, nothing sensitive, one root (Musculature, Groups.musculature).
  const ids = data.parts.map((p) => p.id);
  expect(ids).toEqual([...ids].sort(compareIds));
  expect(data.parts.filter((p) => p.kind === 'tendon')).toHaveLength(5);
  expect(data.parts.filter((p) => p.kind !== 'tendon').every((p) => p.kind === 'muscle')).toBe(true);
  expect(data.parts.filter((p) => p.sensitive)).toEqual([]);
  expect(data.groups.filter((g) => g.path.length === 0).map((g) => g.id)).toEqual(['FMA32558']);
  expect(data.models.filter((m) => m.ageGroup === 'young')).toEqual([
    { sex: 'male', ageGroup: 'young', system: 'muscles', file: 'male/young/muscles.glb', representsAge: 30 },
    { sex: 'female', ageGroup: 'young', system: 'muscles', file: 'female/young/muscles.glb', representsAge: 59 },
  ]);
  expect(data.parts.filter((p) => !p.description).map((p) => p.id)).toEqual(r.withoutDescription.map((p) => p.id));
  // Labels fixed by overrides: a tendon whose FMA label names no muscle, and a group's FMA typo ("radiali"). The
  // tendon's only description, Uberon tendon's, said it joins bone to muscle: it joins the digastric's two bellies.
  const tendon = data.parts.find((p) => p.id === 'FMA258850')!;
  expect(tendon).toMatchObject({ name: 'Intermediate tendon of right digastric', kind: 'tendon', synonyms: ['tendon'] });
  expect(tendon).not.toHaveProperty('description');
  expect(r.withoutDescription).toContainEqual({ id: 'FMA258850', name: 'Intermediate tendon of right digastric' });
  expect(data.groups.find((g) => g.id === 'FMA323234')!.name).toBe('Extensor carpi radialis muscle');

  // The GLB: every part in catalog order (no variants); uint16 chunks; on the shared placement, nothing below the soles.
  const info = await inspectLayerGlb(bytes);
  expect(info.layer).toBe('muscles');
  expect(info.parts.map((p) => p.id)).toEqual(ids);
  expect(info.triangles).toBe(r.triangles);
  expect(info.chunks).toHaveLength(r.chunks);
  for (const c of info.chunks) expect(c.vertices).toBeLessThanOrEqual(65_535);
  expect(info.bounds.min[1]).toBeGreaterThan(0);
}, 60_000);

/** Pieces in a part's GLB geometry smaller than this are checked for lying near a piece at least this large. */
const SPECK_CHECK_TRIANGLES = 20;
/** How far (metres) a small piece may lie from the part's large pieces: focus frames the part's table box. */
const SPECK_CHECK_REACH_M = 0.01;

// Focus frames a part's table box, so a speck far from its part would stretch the box (BodyParts3D's right
// sternocleidomastoid carries one 11 cm off, across the midline). Every small piece of a muscle part, as committed,
// lies within 1 cm of a large piece of the same part; a part may have several large pieces (a set of lumbricals).
// The organs as committed (spec §9.4, Task 6): HuBMAP's five lobes among BodyParts3D's organs, fitted, gated and shipped
// unsimplified, within the organs budget and the skin's box.
test('committed organs: 266 parts, 257 of them his, five of those HuBMAP lobes (registered-mesh), unsimplified; the lung gates passed', async () => {
  const full = readFullReport();
  const r = full.layers.organs!;
  const data = readLayerCatalog('organs');
  const bytes = readFileSync(glbPath('', 'organs'));
  expect(bytes.byteLength).toBe(r.glbBytes);
  expect(r.glbBytes).toBeLessThanOrEqual(GLB_BUDGET_BYTES.organs);
  // 252 BodyParts3D parts on 396 meshes, and the five lobes; the nine others are hers alone.
  expect(r).toMatchObject({ parts: 266, groups: 15, partsWithMaleModel: 257, maleMeshes: 396 });
  expect(r.missingMale).toEqual(['FMA7213', 'FMA7214', 'FMA17558', 'FMA17740', 'FMA18483', 'FMA18484', 'FMA19949', 'FMA286454', 'FMA286456']);
  // Spec §4: the thyroid gland has no BodyParts3D mesh, so the report lists it as missing; the lymphatic layer lists two of the tonsils.
  expect(r.missing).toEqual([{ id: 'FMA9603', name: 'Thyroid gland', reason: 'not in BodyParts3D 4.0' }]);
  expect(Object.entries(full.layers).filter(([l, v]) => l !== 'organs' && v!.missing !== undefined).map(([l]) => l)).toEqual(['lymphatic']);
  // The external ear has no group palette entry: its own, a skin tone.
  expect(data.parts.find((p) => p.id === 'FMA52781')!.defaultColor).toBe('#e0b49a');

  const LOBES = [
    ['FMA7333', 'Upper lobe of right lung', 'right', 'FMA7309'],
    ['FMA7337', 'Lower lobe of right lung', 'right', 'FMA7309'],
    ['FMA7370', 'Upper lobe of left lung', 'left', 'FMA7310'],
    ['FMA7371', 'Lower lobe of left lung', 'left', 'FMA7310'],
    ['FMA7383', 'Middle lobe of right lung', 'right', 'FMA7309'],
  ];
  const lobes = data.parts.filter((p) => p.models.male?.method === 'registered-mesh');
  expect(lobes.map((p) => [p.id, p.name, p.side, p.path.at(-1)])).toEqual(LOBES);
  for (const p of lobes) {
    expect(p).toMatchObject({ system: 'organs', kind: 'organ', region: 'Thorax', defaultColor: '#e3a6a1' });
    expect(p.path).toEqual(['FMA67498', 'FMA7158', p.side === 'right' ? 'FMA7309' : 'FMA7310']);
    expect(p.models.male).toMatchObject({ dataset: 'HuBMAP VH_M Lung v1.4', method: 'registered-mesh', licence: 'CC BY 4.0' });
    // The HuBMAP nodes merged into the lobe: its segment surfaces and its hilum piece.
    const lungs = r.lungs!.lobes.find((l) => l.id === p.id)!;
    expect(p.models.male!.sourceIds).toEqual(lungs.sourceIds);
    expect(lungs.sourceIds.filter((n) => /^VH_M_hilum_(upper|middle|lower)_[RL]$/.test(n))).toHaveLength(1);
    expect(lungs.sourceIds.filter((n) => /_bronchopulmonary_segment$/.test(n)).length).toBe(lungs.sourceIds.length - 1);
  }
  const his = data.parts.filter((p) => p.models.male);
  expect(his.filter((p) => !lobes.includes(p)).every((p) => p.models.male?.method === 'source-mesh' && p.models.male.dataset === 'BodyParts3D 4.0')).toBe(true);
  expect(data.groups.find((g) => g.id === 'FMA7309')!.childIds).toEqual(expect.arrayContaining(['FMA7333', 'FMA7383', 'FMA7337']));
  expect(data.groups.find((g) => g.id === 'FMA7310')!.childIds).toEqual(expect.arrayContaining(['FMA7370', 'FMA7371']));

  // The lung gates (spec §9.4), on each side's fitted lobes, all passed; the fit kept ruling C14's bounds.
  const lungs = r.lungs!;
  expect(lungs.source).toEqual({ id: 'hubmap-lung-male', dataset: 'HuBMAP VH_M Lung v1.4', sha256: 'bba95516fa993ac45c3b1c53f32b58d97232ffd78ae56397e5a2589c6ce4903d' });
  expect(lungs.gates).toEqual({ airwayInside: 0.95, penetration: 0.005 });
  expect(lungs.checks.map((c) => c.side)).toEqual(['right', 'left']);
  for (const c of lungs.checks) {
    expect(c.pass).toBe(true);
    expect(c.airwayInside).toBeGreaterThanOrEqual(0.95);
    for (const k of ['ribs', 'heart', 'diaphragm'] as const) expect(c[k]).toBeLessThanOrEqual(0.005);
  }
  for (const side of ['right', 'left'] as const) {
    const f = lungs.fit[side];
    for (const a of f.axisScale) expect(a >= 0.75 && a <= 1.25).toBe(true);
    expect(f.warp.maxDisplacementM).toBeLessThanOrEqual(0.04);
    expect(f.warp.radiusM).toBeGreaterThanOrEqual(0.08);
    expect(f.warp.flipped).toBe(0);
  }

  // ATTRIBUTION.md records the fit as a change made to the data: its numbers are this build's.
  const attribution = readFileSync(new URL('../../../packages/human-body/ATTRIBUTION.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const fit = lungs.fit;
  const fixed = (v: number, d: number) => v.toFixed(d);
  const factors = (f: (typeof fit)['right']) => f.axisScale.map((a) => fixed(a, 3)).join(', ').replace(/, ([^,]*)$/, ' and $1');
  expect(attribution).toContain(`${fixed(fit.right.poseRotationDeg, 1)}° on the right and ${fixed(fit.left.poseRotationDeg, 1)}° on the left`);
  expect(attribution).toContain(`are ${factors(fit.right)} for the right lung and ${factors(fit.left)} for the left`);
  expect(attribution).toContain(`${fixed(fit.right.warp.maxDisplacementM * 1000, 1)} mm on the right and ${fixed(fit.left.warp.maxDisplacementM * 1000, 1)} mm on the left`);
  const moved = Math.max(...[...fit.right.axisShiftM, ...fit.left.axisShiftM].map(Math.abs));
  expect(attribution).toContain(`moved by at most ${Math.ceil(moved * 1000)} mm`);
  const pct = (c: (typeof lungs.checks)[number]) => `${(c.airwayInside * 100).toFixed(1)}%, deepest ${(Math.max(c.ribs, c.heart, c.diaphragm) * 1000).toFixed(1)} mm`;
  expect(attribution).toContain(`right ${pct(lungs.checks[0]!)}; left ${pct(lungs.checks[1]!)}`);
  expect(attribution).toContain(`(${lungs.lobes.reduce((n, l) => n + l.triangles, 0).toLocaleString('en-US')} in all)`);

  // The GLB: each lobe with every triangle of its HuBMAP surfaces (not simplified), inside the skin's box.
  const glb = await inspectLayerGlb(bytes);
  expect(glb.parts.map((p) => p.id)).toEqual(his.map((p) => p.id));
  for (const l of lungs.lobes) {
    const part = glb.parts.find((p) => p.id === l.id)!;
    expect([part.triangles, part.vertices], l.id).toEqual([l.triangles, l.vertices]);
  }
  expect(boundsGateError('organs', r.bounds, full.layers.skin!.bounds)).toBeUndefined();
});

test('committed muscles: every triangle of a part lies within 1 cm of a piece of it with 20 triangles or more', async () => {
  const doc = await (await layerIo()).readBinary(readFileSync(glbPath('', 'muscles')));
  const node = doc.getRoot().listNodes()[0]!;
  const ids = (node.getExtras() as { humanBody: { parts: string[] } }).humanBody.parts;
  // Each part's triangles as position keys (the quantised integers) and its vertices in metres.
  const parts = ids.map(() => ({ triangles: [] as string[][], at: new Map<string, number[]>() }));
  const m = node.getWorldMatrix();
  const q = [0, 0, 0];
  for (const prim of node.getMesh()!.listPrimitives()) {
    const position = prim.getAttribute('POSITION')!;
    const part = prim.getAttribute('_PART')!;
    const index = prim.getIndices()!.getArray()!;
    const keys = Array.from({ length: position.getCount() }, (_, i) => position.getElement(i, q).join());
    for (let t = 0; t < index.length; t += 3) {
      const p = parts[part.getScalar(index[t]!)]!;
      p.triangles.push([0, 1, 2].map((k) => keys[index[t + k]!]!));
      for (let k = 0; k < 3; k++) {
        const i = index[t + k]!;
        position.getElement(i, q);
        p.at.set(keys[i]!, [0, 1, 2].map((a) => m[a]! * q[0]! + m[a + 4]! * q[1]! + m[a + 8]! * q[2]! + m[a + 12]!));
      }
    }
  }
  const far: string[] = [];
  parts.forEach((p, n) => {
    // Pieces: triangles connected through shared positions, largest first.
    const id = new Map([...p.at.keys()].map((k, i) => [k, i]));
    const parent = Array.from({ length: id.size }, (_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
      return x;
    };
    for (const t of p.triangles) for (const k of t) parent[find(id.get(k)!)] = find(id.get(t[0]!)!);
    const pieces = new Map<number, string[][]>();
    for (const t of p.triangles) {
      const root = find(id.get(t[0]!)!);
      if (!pieces.has(root)) pieces.set(root, []);
      pieces.get(root)!.push(t);
    }
    const sorted = [...pieces.values()].sort((x, y) => y.length - x.length);
    const large = sorted.filter((x, i) => i === 0 || x.length >= SPECK_CHECK_TRIANGLES);
    const largeAt = [...new Set(large.flat(2))].map((k) => p.at.get(k)!);
    for (const piece of sorted.filter((x) => !large.includes(x))) {
      for (const k of new Set(piece.flat())) {
        const v = p.at.get(k)!;
        if (!largeAt.some((w) => Math.hypot(w[0]! - v[0]!, w[1]! - v[1]!, w[2]! - v[2]!) <= SPECK_CHECK_REACH_M)) {
          far.push(`${ids[n]}: a piece of ${piece.length} triangles reaches (${v.map((x) => x.toFixed(3)).join(', ')})`);
          break;
        }
      }
    }
  });
  expect(far).toEqual([]);
}, 60_000);

test('committed catalog, GLB and report agree', async () => {
  const r = readReport();
  const data = readCatalog();
  const bytes = readFileSync(glbPath(''));
  expect(statSync(glbPath('')).size).toBe(r.glbBytes);
  expect(readFullReport().placement).toEqual({ offset: expect.any(Array), floorMeshId: 'FJ2810' });
  expect(data.parts).toHaveLength(r.parts);

  const withModel = data.parts.filter((p) => p.models.male && isAdults(p));
  expect(withModel).toHaveLength(r.partsWithMaleModel);
  const glb = await inspectLayerGlb(bytes);
  expect(glb.parts.map((p) => p.id)).toEqual(withModel.map((p) => p.id));
  expect(glb.triangles).toBe(r.triangles);
  expect(glb.vertices).toBe(r.vertices);
  expect(glb.chunks).toHaveLength(r.chunks);
  expect(glb.parts.reduce((n, p) => n + p.triangles, 0)).toBe(r.triangles);
  expect(data.parts.filter((p) => !p.description).map((p) => p.id)).toEqual(r.withoutDescription.map((p) => p.id));

  // Every path and child id resolves; every part sits in its last path group's childIds.
  const groups = new Map(data.groups.map((g) => [g.id, g]));
  const ids = new Set([...data.parts.map((p) => p.id), ...data.groups.map((g) => g.id)]);
  expect(ids.size).toBe(data.parts.length + data.groups.length);
  for (const g of data.groups) g.childIds.forEach((c) => expect(ids.has(c)).toBe(true));
  for (const p of data.parts) {
    p.path.forEach((g) => expect(groups.has(g)).toBe(true));
    expect(groups.get(p.path.at(-1)!)!.childIds).toContain(p.id);
  }
}, 60_000);

// The committed model is one merged skeleton layer (spec §9.6), placed with the skin's soles on the floor.
test('committed GLB: one skeleton layer node, modelled parts in curation order, placed on the skin floor', async () => {
  const r = readReport();
  const bytes = readFileSync(glbPath(''));
  const doc = await (await layerIo()).readBinary(bytes);
  expect(doc.getRoot().listNodes().map((n) => n.getName())).toEqual(['skeleton']);

  const modelled = loadCuration(CURATION_DIR).parts.filter((p) => p.maleMeshIds.length > 0).map((p) => p.id);
  expect(modelled).toHaveLength(268);
  const info = await inspectLayerGlb(bytes);
  expect(info.layer).toBe('skeleton');
  expect(info.parts.map((p) => p.id)).toEqual(modelled);
  // Chunks of at most 65,535 vertices, so every index is uint16.
  expect(info.chunks.length).toBeGreaterThan(1);
  for (const c of info.chunks) expect(c.vertices).toBeLessThanOrEqual(65_535);
  for (const prim of doc.getRoot().listMeshes()[0]!.listPrimitives()) expect(prim.getIndices()!.getArray()).toBeInstanceOf(Uint16Array);

  const { placement } = readFullReport();
  expect(placement.floorMeshId).toBe('FJ2810');
  expect(placement.offset).toHaveLength(3);
  // The height is the skeleton's own extent: the shared offset only translates it.
  expect(Math.abs(r.heightM - 1.7067)).toBeLessThanOrEqual(0.001);
  // The skin's soles are lower than the skeleton's, so the skeleton now stands just above y = 0.
  expect(r.bounds.min[1]).toBeGreaterThan(0);
  expect(info.bounds.min[1]).toBeCloseTo(r.bounds.min[1], 3);
}, 60_000);

// Plan Task 7: her skeleton, built from tools/female's source (sources.json vhf-skeleton), as committed. The GLB table
// is the curation's parts she has a mesh for (curation/female-skeleton-meshes.csv), in curation order, built with
// the male skeleton's settings within the skeleton budget; the catalog gives each its female model and lists
// her file.
test('committed female skeleton: the GLB table is the female modelled rows, within the skeleton budget; the catalog lists her models', async () => {
  const f = readFullReport().female!.skeleton;
  const data = readCatalog();
  const mapped = new Map(loadFemaleMeshRows().map((r) => [r.partId, r.meshIds]));
  const modelled = loadCuration(CURATION_DIR).parts.filter((p) => mapped.has(p.id)).map((p) => p.id);
  expect(modelled).toHaveLength(270);
  expect(mapped.size).toBe(270);

  const bytes = readFileSync(glbPath('', 'skeleton', 'female'));
  expect(bytes.byteLength).toBe(f.bytes);
  expect(f.bytes).toBeLessThanOrEqual(GLB_BUDGET_BYTES.skeleton);
  expect(f).toMatchObject({ file: 'female/young/skeleton.glb', parts: 270, meshes: 270, glbBudgetBytes: GLB_BUDGET_BYTES.skeleton });
  expect(f.source).toEqual({ id: 'vhf-skeleton', sha256: await pinnedSha256('vhf-skeleton') });
  // The same settings as his, within his budget.
  expect(f.simplification).toMatchObject(LAYER_BUILD_SETTINGS.skeleton);
  expect(f.glbBudgetBytes).toBe(GLB_BUDGET_BYTES.skeleton);
  // She has no ear ossicles (too small for 1 mm CT, as in the male) and no xiphoid process; she has the coccyx he lacks.
  expect([...f.missing].sort()).toEqual(['FMA74048', 'FMA74049', 'FMA74050', 'FMA74051', 'FMA74052', 'FMA74053', 'FMA7488']);

  const info = await inspectLayerGlb(bytes);
  expect(info.layer).toBe('skeleton');
  expect(info.parts.map((p) => p.id)).toEqual(modelled);
  expect([info.triangles, info.vertices]).toEqual([f.triangles, f.vertices]);
  expect(info.chunks).toHaveLength(f.chunks);
  for (const c of info.chunks) expect(c.vertices).toBeLessThanOrEqual(65_535);

  // The catalog: the male and female model files, and each of her parts' model from the manifest.
  expect(data.models.filter((m) => m.ageGroup === 'young')).toEqual([
    { sex: 'male', ageGroup: 'young', system: 'skeleton', file: 'male/young/skeleton.glb', representsAge: 30 },
    { sex: 'female', ageGroup: 'young', system: 'skeleton', file: 'female/young/skeleton.glb', representsAge: 59 },
  ]);
  const hers = data.parts.filter((p) => p.models.female && isAdults(p));
  expect(hers.map((p) => p.id)).toEqual(modelled);
  // Ruling R43: each model names the dataset its geometry comes from, with that dataset's licence: the male templates
  // fitted to her CT are BodyParts3D's; the complete hip bones are direct CT surfaces.
  const triples: Record<string, number> = {};
  for (const p of hers) {
    const m = p.models.female!;
    const key = `${m.dataset} / ${m.method} / ${m.licence}`;
    triples[key] = (triples[key] ?? 0) + 1;
  }
  expect(triples).toEqual({
    'HuBMAP VH_F v1.10 / registered-mesh / CC BY 4.0': 61,
    'VHF CT / ct-segmentation / NLM Terms and Conditions': 2,
    'BodyParts3D 4.0 / template-fit / CC BY 4.0': 207,
  });
  expect(f.models).toEqual(triples);
  // Her sourceIds are the source data's own IDs (FEMALE_PROVENANCE), not the export's File IDs: a template's are the
  // male part's BodyParts3D meshes, a HuBMAP bone's the united GLB's nodes, and a CT surface's its label.
  const maleMeshes = new Map(loadCuration(CURATION_DIR).parts.map((p) => [p.id, p.maleMeshIds]));
  for (const p of hers) {
    const m = p.models.female!;
    expect(m.sourceIds.length, p.id).toBeGreaterThan(0);
    for (const id of m.sourceIds) expect(id, p.id).toMatch(FEMALE_PROVENANCE[m.dataset]!.ids);
    expect(m.sourceIds.some((id) => mapped.get(p.id)!.includes(id)), p.id).toBe(false);
    if (m.dataset === 'BodyParts3D 4.0') expect([...m.sourceIds].sort(), p.id).toEqual([...maleMeshes.get(p.id)!].sort());
  }
  const model = (id: string) => data.parts.find((p) => p.id === id)!.models.female!;
  const hips = ['FMA16586', 'FMA16587'].map(id => info.parts.find(p => p.id === id)!.box);
  // Ilium-only surfaces leave ~80 mm open across the pubic arch in this donor.
  expect(Math.abs(hips[1]!.min[0] - hips[0]!.max[0])).toBeLessThan(0.015);
  expect(model('FMA16586').sourceIds).toEqual(['TotalSegmentator:hip_right']);
  expect(model('FMA16587').sourceIds).toEqual(['TotalSegmentator:hip_left']);
  expect(model('FMA45097').sourceIds).toEqual(['FJ3372', 'FJ3376']); // sesamoid bones of the right foot: two male meshes
  expect(model('FMA20229').sourceIds).toEqual(['VH_F_coccyx']);
  expect(model('FMA24475').sourceIds).toEqual([
    'VH_F_femur_L',
    'VH_F_distal_most_point_of_medial_condyle_L',
    'VH_F_lateral_condyle_of_femur_frontal_L',
    'VH_F_lateral_condyle_of_femur_inf_L',
    'VH_F_lateral_condyle_of_femur_sup_L',
    'VH_F_medial_condyle_of_left_femur_inf',
    'VH_F_medial_condyle_of_left_femur_sup',
  ]); // her left femur, with the condyle patches merged into it
  // The ribs, costal cartilages, clavicles, scapulae and humeri are BodyParts3D template fits now (a right rib: FJ...).
  expect(model('FMA7857')).toMatchObject({ dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0' });
  expect(model('FMA7913')).toMatchObject({ dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0' });
  expect(model('FMA23130')).toEqual({ dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0', sourceIds: ['FJ3368'] });
  expect(Object.keys(data.parts.find((p) => p.id === 'FMA20229')!.models)).toEqual(['female']);
  // His parts and models are unchanged by hers: every male model is still BodyParts3D's.
  expect(data.parts.filter((p) => p.models.male && isAdults(p)).length).toBe(268);
}, 60_000);

// Her muscles, organs, arteries and veins as committed: her own parts first, his carried onto her for the rest (never
// one that is his alone), each of them inside her skin, on its own side and near where its like lies in him.
const HER_LAYERS = [
  { layer: 'muscles', parts: 403, own: 6, notHers: 0 },
  { layer: 'organs', parts: 252, own: 14, notHers: 14 },
  { layer: 'arteries', parts: 422, own: 2, notHers: 4 },
  { layer: 'veins', parts: 213, own: 2, notHers: 6 },
] as const;
test.each(HER_LAYERS)('committed female $layer: $parts parts, $own her own and the rest his fitted, inside her skin', async ({ layer, parts: count, own, notHers }) => {
  const bytes = readFileSync(glbPath('', layer, 'female'));
  expect(bytes.byteLength).toBeLessThanOrEqual(GLB_BUDGET_BYTES[layer]);
  const glb = await inspectLayerGlb(bytes);
  const all = readLayerCatalog(layer).parts;
  const hers = all.filter((p) => p.models.female);
  const report = readFullReport().female![layer]!;
  expect(report).toMatchObject({ file: `female/young/${layer}.glb`, parts: count, own, fitted: count - own, triangles: glb.triangles, bytes: bytes.length });
  expect(report.notHers).toEqual(all.filter((p) => !p.models.female).map((p) => p.id));
  expect(report.notHers).toHaveLength(notHers);
  expect(report.outsideSkin.mm).toBeLessThanOrEqual(20);
  expect(glb.layer).toBe(layer);
  expect(glb.parts.map((p) => p.id)).toEqual(hers.map((p) => p.id));
  for (const c of glb.chunks) expect(c.vertices).toBeLessThanOrEqual(65_535);

  // Whose each part is: hers has her sources; his carries his own mesh ids, and is his part in the male model too.
  const fitted = hers.filter((p) => p.models.female!.method === 'template-fit');
  expect(fitted).toHaveLength(count - own);
  for (const p of fitted) {
    expect(p.models.female, p.name).toEqual({ dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0', sourceIds: p.models.male!.sourceIds });
  }
  for (const p of hers.filter((q) => !fitted.includes(q))) {
    const m = p.models.female!;
    if (layer === 'muscles') {
      expect(m).toEqual({ dataset: 'VHF CT', method: 'ct-segmentation', licence: 'NLM Terms and Conditions',
        sourceIds: [`TotalSegmentator:${p.name.toLowerCase().split(' ').slice(1).join('_')}_${p.side}`] });
      expect(p.name).toMatch(/^(Right|Left) gluteus (maximus|medius|minimus)$/);
    } else {
      expect(m, p.name).toMatchObject({ dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0' });
      expect(m.sourceIds.length).toBeGreaterThan(0);
      for (const id of m.sourceIds) expect(id).toMatch(/^VH_F_/);
    }
  }
  for (const p of hers) expect(p.name).not.toMatch(/prostat|testi|penis|epididym|seminal|scrot|deferent|bulb/i);

  // Where: inside her skin's box, and each sided part of a size with his on the same side of the midline.
  const skin = await inspectLayerGlb(readFileSync(glbPath('', 'skin', 'female')));
  for (const axis of [0, 1, 2] as const) {
    expect(glb.bounds.min[axis]).toBeGreaterThan(skin.bounds.min[axis] - 1e-3);
    expect(glb.bounds.max[axis]).toBeLessThan(skin.bounds.max[axis] + 1e-3);
  }
  const his = new Map((await inspectLayerGlb(readFileSync(glbPath('', layer)))).parts.map((p) => [p.id, p.box]));
  const middle = (b: { min: readonly number[]; max: readonly number[] }) => (b.min[0]! + b.max[0]!) / 2;
  // (A part of no side can cross: her liver reaches 35 mm further left than his, and its middle vein with it.)
  const sided = new Set(hers.filter((p) => p.side !== 'midline').map((p) => p.id));
  for (const g of glb.parts) {
    const like = his.get(g.id);
    expect(g.triangles, g.id).toBeGreaterThan(0);
    if (like && sided.has(g.id) && Math.abs(middle(like)) > 0.03) expect(Math.sign(middle(g.box)), g.id).toBe(Math.sign(middle(like)));
  }
}, 120_000);

// The nerves and lymph vessels are drawn for this package in each body, along its own bones and vessels, and every drawn
// part says so. What is real is counted here part by part: his eyes' nerves (BodyParts3D, carried onto her), and each
// body's own spinal cord and tonsils (HuBMAP).
const DRAWN_LAYERS = [
  {
    layer: 'nervous', root: 'FMA7157', drawn: 342, missing: undefined, sizes: { nerve: 304, ganglion: 71, 'spinal-cord': 30 },
    male: { 'BodyParts3D 4.0 / source-mesh': 33, 'HuBMAP VH_M Spinal Cord v1.1 / registered-mesh': 30 },
    female: { 'BodyParts3D 4.0 / template-fit': 33, 'HuBMAP VH_F Spinal Cord v1.1 / registered-mesh': 29 },
    hisAlone: ['S5 segment of spinal cord'],
  },
  {
    layer: 'lymphatic', root: 'FMA7162', drawn: 122, missing: ['Pharyngeal tonsil', 'Lingual tonsil'], sizes: { 'lymph-vessel': 42, 'lymph-node': 80, organ: 2 },
    male: { 'HuBMAP VH_M Palatine Tonsil v1.2 / registered-mesh': 2 },
    female: { 'HuBMAP VH_F Palatine Tonsil v1.2 / registered-mesh': 2 },
    hisAlone: [],
  },
] as const;
test.each(DRAWN_LAYERS)('committed $layer: $drawn drawn parts in each body, all marked as drawn; the real ones name their source', async (d) => {
  const { layer } = d;
  const data = readLayerCatalog(layer);
  const report = readFullReport();
  const count = <T>(of: readonly T[], key: (x: T) => string) => of.reduce<Record<string, number>>((n, x) => ({ ...n, [key(x)]: (n[key(x)] ?? 0) + 1 }), {});
  expect(data.groups.filter((g) => g.path.length === 0).map((g) => g.id)).toEqual([d.root]);
  expect(count(data.parts, (p) => p.kind)).toEqual(d.sizes);
  expect(data.parts.some((p) => p.sensitive || p.variant)).toBe(false);
  // An id is FMA's, or this package's own where FMA has no concept: `own:` and the name.
  for (const { id, name } of [...data.parts, ...data.groups]) expect(id, name).toMatch(/^(FMA\d+|own:[a-z0-9-]+)$/);
  expect(report.layers[layer]!.missing?.map((m) => m.name)).toEqual(d.missing);
  expect(data.parts.filter((p) => !p.models.female).map((p) => p.name)).toEqual(d.hisAlone);

  const middles: Record<string, Map<string, number>> = {};
  for (const sex of ['male', 'female'] as const) {
    const parts = data.parts.filter((p) => p.models[sex]);
    expect(count(parts, (p) => `${p.models[sex]!.dataset} / ${p.models[sex]!.method}`), sex).toEqual({ 'Drawn for this package / drawn': d.drawn, ...d[sex] });
    for (const p of parts) {
      const m = p.models[sex]!;
      expect(m.licence, p.name).toBe('CC BY 4.0');
      expect(m.sourceIds.every((id) => id.startsWith('drawn:')), p.name).toBe(m.method === 'drawn');
      if (m.method === 'registered-mesh') expect(m.sourceIds[0], p.name).toMatch(sex === 'male' ? /^VH_M_/ : /^VH_F_/);
    }
    const bytes = readFileSync(glbPath('', layer, sex));
    expect(bytes.byteLength).toBeLessThanOrEqual(GLB_BUDGET_BYTES[layer]);
    const glb = await inspectLayerGlb(bytes);
    expect(glb.layer).toBe(layer);
    expect(glb.parts.map((p) => p.id)).toEqual(parts.map((p) => p.id));
    // In the body: within its skin's box, and each sided part on its own side (+x is the left).
    const skin = await inspectLayerGlb(readFileSync(glbPath('', 'skin', sex)));
    for (const axis of [0, 1, 2] as const) {
      expect(glb.bounds.min[axis]).toBeGreaterThan(skin.bounds.min[axis]);
      expect(glb.bounds.max[axis]).toBeLessThan(skin.bounds.max[axis]);
    }
    middles[sex] = new Map(glb.parts.map((p) => [p.id, (p.box.min[0]! + p.box.max[0]!) / 2]));
    for (const p of parts) {
      const x = middles[sex]!.get(p.id)!;
      // (One of no side can lie to a side: the splenic nodes are by the spleen.)
      if (p.side !== 'midline') expect(x * (p.side === 'left' ? 1 : -1), `${sex} ${p.name}`).toBeGreaterThan(-0.012); // hers leans; the thoracic duct's side trunks start beside the midline
    }
  }
  // Every right part has its left, but for the lymph ducts.
  const names = new Set(data.parts.map((p) => p.name));
  const alone = data.parts.filter((p) => p.side !== 'midline' && !names.has(p.name.replace(/\b(right|left)\b/gi, (w) => ({ right: 'left', Right: 'Left', left: 'right', Left: 'Right' })[w]!)));
  expect(alone.map((p) => p.name)).toEqual(layer === 'nervous' ? [] : ['Right lymphatic duct']);
  expect(report.layers[layer]).toMatchObject({ drawn: d.drawn, partsWithMaleModel: data.parts.length });
  expect(report.female![layer]).toMatchObject({ drawn: d.drawn, parts: data.parts.length - d.hisAlone.length, outsideSkin: { mm: 0 } });
}, 60_000);

test('her gluteal muscles overlap the same-side hip bone', async () => {
  const glb = await inspectLayerGlb(readFileSync(glbPath('', 'muscles', 'female')));
  const bones = await inspectLayerGlb(readFileSync(glbPath('', 'skeleton', 'female')));
  const parts = readLayerCatalog('muscles').parts.filter((p) => p.models.female?.method === 'ct-segmentation');
  expect(parts).toHaveLength(6);
  for (const p of parts) {
    const { box } = glb.parts.find((g) => g.id === p.id)!;
    expect(box.min[0] + box.max[0] > 0).toBe(p.side === 'left');
    const hip = bones.parts.find((b) => b.id === (p.side === 'left' ? 'FMA16587' : 'FMA16586'))!.box;
    for (const axis of [0, 1, 2] as const) {
      expect(box.min[axis]).toBeLessThan(hip.max[axis]);
      expect(box.max[axis]).toBeGreaterThan(hip.min[axis]);
    }
  }
});

// The belly: the two external obliques meet in front. Between them his leave 6 to 17 mm, on the midline; hers do much
// the same on hers, which leans: her sternum lies some 13 mm to the side of where her pubic bones meet.
test('committed female muscles: the belly is closed in front as his is, its gap narrow and on her midline', async () => {
  const gaps = async (sex: 'male' | 'female') => {
    const doc = await (await layerIo()).readBinary(readFileSync(glbPath('', 'muscles', sex)));
    const node = doc.getRoot().listNodes()[0]!;
    const ids = (node.getExtras() as { humanBody: { parts: string[] } }).humanBody.parts;
    const side = new Map([[ids.indexOf('FMA13336'), 'right'], [ids.indexOf('FMA13337'), 'left']]);
    const m = node.getWorldMatrix();
    // Where each muscle's triangles cross a height, the point nearest the other muscle.
    const edge = new Map<number, { right: number; left: number }>();
    const q = [0, 0, 0];
    for (const prim of node.getMesh()!.listPrimitives()) {
      const [position, part, index] = [prim.getAttribute('POSITION')!, prim.getAttribute('_PART')!, prim.getIndices()!.getArray()!];
      const at = (i: number) => (position.getElement(i, q), [0, 1, 2].map((a) => m[a]! * q[0]! + m[a + 4]! * q[1]! + m[a + 8]! * q[2]! + m[a + 12]!));
      for (let t = 0; t < index.length; t += 3) {
        const which = side.get(part.getScalar(index[t]!));
        if (!which) continue;
        const v = [0, 1, 2].map((k) => at(index[t + k]!));
        for (let k = 0; k < 3; k++) {
          const [a, b] = [v[k]!, v[(k + 1) % 3]!];
          for (let cm = Math.ceil(Math.min(a[1]!, b[1]!) * 100); cm <= Math.max(a[1]!, b[1]!) * 100; cm++) {
            const s = b[1] === a[1] ? 0 : (cm / 100 - a[1]!) / (b[1]! - a[1]!);
            const x = a[0]! + s * (b[0]! - a[0]!);
            const e = edge.get(cm) ?? edge.set(cm, { right: -Infinity, left: Infinity }).get(cm)!;
            if (which === 'right') e.right = Math.max(e.right, x);
            else e.left = Math.min(e.left, x);
          }
        }
      }
    }
    return [...edge].map(([cm, e]) => ({ cm, wide: (e.left - e.right) * 1000, middle: (e.left + e.right) * 500 }));
  };
  const [his, hers] = [await gaps('male'), await gaps('female')];
  // From the groin to the ribs, where the two run beside each other (over the last 2 cm they part).
  const belly = (g: typeof his) => g.filter((e) => e.wide < 60).sort((a, b) => a.cm - b.cm).slice(0, -2);
  expect(Math.max(...belly(his).map((e) => e.wide))).toBeLessThan(20);
  const up = belly(hers);
  expect(up.length).toBeGreaterThan(35);
  const [low, high] = [up[0]!, up[up.length - 1]!];
  expect(Math.abs(high.middle - low.middle)).toBeLessThan(20);
  for (const e of up) {
    expect(e.wide, `${e.cm} cm up`).toBeLessThan(23);
    const line = low.middle + ((high.middle - low.middle) * (e.cm - low.cm)) / (high.cm - low.cm);
    expect(Math.abs(e.middle - line), `${e.cm} cm up`).toBeLessThan(12);
  }
});

// The shoulders: her two blades are mirror images in the scan (within 5 degrees), so posed they stand alike.
test('committed female skeleton: her shoulder blades are as tall and as low as each other, within 2 cm', async () => {
  const bones = await inspectLayerGlb(readFileSync(glbPath('', 'skeleton', 'female')));
  const names = new Map(readLayerCatalog('skeleton').parts.map((p) => [p.name, p.id]));
  const [right, left] = ['Right scapula', 'Left scapula'].map((n) => bones.parts.find((b) => b.id === names.get(n))!.box);
  expect(Math.abs(right!.max[1] - right!.min[1] - (left!.max[1] - left!.min[1]))).toBeLessThan(0.02);
  expect(Math.abs(right!.min[1] - left!.min[1])).toBeLessThan(0.02);
});

// Her skin as committed: 20 of the layer's parts (no hair, and her own genital skin), her feet's his (BodyParts3D),
// fitted, and the rest HuBMAP's; on the floor her skeleton stands on, and round it.
test('committed female skin: 20 parts with their provenance, the neutral patch last, soles on the floor, her skeleton inside', async () => {
  const bytes = readFileSync(glbPath('', 'skin', 'female'));
  const glb = await inspectLayerGlb(bytes);
  const parts = readLayerCatalog('skin').parts;
  const hers = parts.filter((p) => p.models.female);
  expect(bytes.byteLength).toBeLessThanOrEqual(GLB_BUDGET_BYTES.skin);
  expect(readFullReport().female!.skin).toMatchObject({ file: 'female/young/skin.glb', parts: 20, triangles: glb.triangles, bytes: bytes.length });
  expect(glb.layer).toBe('skin');
  expect(glb.parts.map((p) => p.id)).toEqual([...hers.map((p) => p.id), `${NEUTRAL_REGION_ID}${NEUTRAL_SUFFIX}`]);
  expect(parts.filter((p) => !p.models.female).map((p) => p.id)).toEqual(['FMA54241', 'FMA54319', GENITAL_SKIN_ID]);
  for (const p of hers) {
    expect(p.models.female, p.name).toEqual(p.name.endsWith(' foot')
      ? { dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0', sourceIds: ['FJ2810'] }
      : { dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_F_skin'] });
    const { box } = glb.parts.find((g) => g.id === p.id)!;
    if (p.side !== 'midline') expect(box.min[0] + box.max[0] > 0, p.name).toBe(p.side === 'left');
  }
  expect(Math.abs(glb.bounds.min[1])).toBeLessThan(0.006);
  const bones = await inspectLayerGlb(readFileSync(glbPath('', 'skeleton', 'female')));
  for (const axis of [0, 1, 2] as const) {
    expect(glb.bounds.min[axis]).toBeLessThan(bones.bounds.min[axis]);
    expect(glb.bounds.max[axis]).toBeGreaterThan(bones.bounds.max[axis]);
  }
}, 60_000);

// Review focus 3: on the female body her feet are on the floor. Her offset is her own: centred on her box in x and z,
// and in y her lowest bone (a foot bone) stands the male's sole thickness (his skin's soles to his calcanei) above
// y = 0, as his skeleton stands on his skin's soles. So both bodies stand on the same floor.
test('committed female placement: her box centred in x and z, her lowest bone the male sole thickness above the floor', async () => {
  const full = readFullReport();
  const { placement } = full.female!.skeleton;
  expect(placement).toEqual({ offset: expect.any(Array), floorMeshId: 'FJ2810', lowestPartId: expect.any(String), soleM: expect.any(Number) });
  expect(loadCuration(CURATION_DIR).parts.find((p) => p.id === placement.lowestPartId)!.region).toBe('Lower limb');
  const her = await inspectLayerGlb(readFileSync(glbPath('', 'skeleton', 'female')));
  // Her union box grown down by the sole: min y at 0, centred in x and z (within the simplification's shifts).
  expect(her.bounds.min[1] - placement.soleM).toBeCloseTo(0, 3);
  expect(Math.abs(her.bounds.min[0] + her.bounds.max[0])).toBeLessThanOrEqual(0.002);
  expect(Math.abs(her.bounds.min[2] + her.bounds.max[2])).toBeLessThanOrEqual(0.002);
  // The sole is his: his calcanei stand that far above his skin's soles, which are on y = 0.
  const him = await inspectLayerGlb(readFileSync(glbPath('')));
  const heel = Math.min(...him.parts.filter((p) => ['FMA24497', 'FMA24498'].includes(p.id)).map((p) => p.box.min[1]));
  expect(heel).toBeCloseTo(placement.soleM, 3);
  expect(placement.soleM).toBeGreaterThan(0.005);
  expect(placement.soleM).toBeLessThan(0.015);
  // Her own height, from the floor of her lowest bone to the top of her skull.
  expect(full.female!.skeleton.heightM).toBeGreaterThan(1.5);
  expect(full.female!.skeleton.heightM).toBeLessThan(1.75);
}, 60_000);

// Review focus 4: no left/right swap. Every sided bone of hers lies on its own side of her midline (+X is the patient's
// left, as in BodyParts3D); her offset is taken off first, since centring her box moved her midline. Ruling R30 lets a
// bone beside the midline (an incisor) reach 2 mm across it; a swapped bone would be centimetres across.
test('committed female skeleton: each sided bone lies on its own side of her midline', async () => {
  const { offset } = readFullReport().female!.skeleton.placement;
  const side = new Map(loadCuration(CURATION_DIR).parts.map((p) => [p.id, p.side]));
  const her = await inspectLayerGlb(readFileSync(glbPath('', 'skeleton', 'female')));
  const sided = her.parts.filter((p) => side.get(p.id) !== 'midline');
  expect(sided.length).toBeGreaterThan(200);
  const across = sided.flatMap((p) => {
    const x = (p.box.min[0] + p.box.max[0]) / 2 - offset[0];
    return (side.get(p.id) === 'left' ? -x : x) > 0.002 ? [`${p.id} (${side.get(p.id)}): centre x ${(x * 1000).toFixed(1)} mm`] : [];
  });
  expect(across).toEqual([]);
}, 60_000);

// Global constraints: the female's sixth lumbar vertebra and its disc have no FMA concept, so they carry namespaced
// `variant:` IDs and `variant: true`, as bone and disc of the lumbar vertebral column (review focus 2).
test('committed variant parts: the sixth lumbar vertebra and its disc, female only, in the lumbar vertebral column', () => {
  const data = readCatalog();
  const pieces = data.parts.filter((p) => p.variant && p.partOf);
  expect(new Set(pieces.map((p) => p.partOf))).toEqual(new Set(['variant:sixth-lumbar-vertebra'])); // in the baby
  for (const p of pieces) expect(Object.keys(p.models)).toEqual(['female']);
  const variants = data.parts.filter((p) => p.variant && !p.partOf);
  expect(variants.map((p) => [p.id, p.name, p.kind, p.side, p.region, p.path, Object.keys(p.models), p.variant])).toEqual([
    ['variant:intervertebral-disk-of-sixth-lumbar-vertebra', 'Intervertebral disk of sixth lumbar vertebra', 'disc', 'midline', 'Vertebral column', ['FMA23881', 'FMA71221', 'FMA13478', 'FMA16203'], ['female'], true],
    ['variant:sixth-lumbar-vertebra', 'Sixth lumbar vertebra', 'bone', 'midline', 'Vertebral column', ['FMA23881', 'FMA71221', 'FMA13478', 'FMA16203'], ['female'], true],
  ]);
  expect(data.parts.filter((p) => p.id.startsWith('variant:') && !p.partOf)).toEqual(variants);
  expect(data.groups.find((g) => g.id === 'FMA16203')!.childIds).toEqual(expect.arrayContaining(variants.map((p) => p.id)));
  for (const p of variants) {
    expect(p).not.toHaveProperty('description');
    expect(p).not.toHaveProperty('synonyms');
  }
});

test('budgets: per-layer GLB limits and the catalog gzip limit', () => {
  expect(GLB_BUDGET_BYTES).toEqual({
    skeleton: 1_900_000, skin: 600_000, muscles: 3_100_000, organs: 3_000_000, arteries: 1_800_000, veins: 1_300_000, nervous: 1_100_000, lymphatic: 500_000,
  });
  expect(CATALOG_GZIP_BUDGET_BYTES).toBe(350_000);
  expect(BUILT_LAYERS).toEqual(['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']);
});

test('formatDataIndex writes a typed module that imports each layer', () => {
  expect(formatDataIndex(['skeleton'])).toBe(
    [
      '// Generated by tools/pipeline (`pnpm pipeline:build`). Do not edit by hand.',
      "import type { CatalogData } from '../core/types';",
      "import skeleton from './skeleton';",
      '',
      'export const layers: CatalogData[] = [skeleton];',
      '',
    ].join('\n'),
  );
});

// A failed budget gate writes nothing: the model, the catalog modules and the report stay byte-identical.
// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl', '../.cache/uberon-basic', '../.cache/ncit-obo'].every((d) =>
  existsSync(new URL(d, import.meta.url)),
);
/**
 * The female skeleton's source, sources.json's `vhf-skeleton`: a zip that tools/female builds (`python -m female
 * export`) and does not commit (`localPath`), or, once it is hosted, a download (`url`). A build that writes the
 * skeleton (every full build) needs it, and fails without it, naming tools/female. The tests that run such a build (the
 * budget gates, the end-to-end build and the freshness check) are skipped without it, as every build test is without
 * the downloads; the committed-file checks above always run. Whether it is there is fetch.ts's own resolution (the local
 * file, or the cached download), which throws on an entry with neither a url nor a localPath.
 */
const sources = JSON.parse(readFileSync(new URL('../sources.json', import.meta.url), 'utf8')) as Record<string, Source>;
const hasSources = hasCache && sourceAvailable('vhf-skeleton', sources['vhf-skeleton']!);
const dataDir = dirname(catalogPath('skeleton'));
const outputs = () => ({
  glbs: { ...Object.fromEntries(BUILT_LAYERS.map((l) => [l, readFileSync(glbPath('', l))])), ...Object.fromEntries(BUILT_LAYERS.map((l) => [`female/${l}`, readFileSync(glbPath('', l, 'female'))])) } as Record<string, Buffer>,
  report: readFileSync(REPORT_PATH),
  data: Object.fromEntries(readdirSync(dataDir).sort().map((f) => [f, readFileSync(join(dataDir, f))])),
});
const sameFiles = (a: Record<string, Buffer>, b: Record<string, Buffer>) =>
  Object.keys(a).join() === Object.keys(b).join() && Object.keys(a).every((f) => a[f]!.equals(b[f]!));
const sameOutputs = (a: ReturnType<typeof outputs>, b: ReturnType<typeof outputs>) =>
  sameFiles(a.glbs, b.glbs) && a.report.equals(b.report) && sameFiles(a.data, b.data);

test.skipIf(!hasSources)('a GLB over its layer budget fails the build and writes nothing', async () => {
  const before = outputs();
  await expect(build({ outSuffix: '', budgetOverride: { skeleton: 1000 } })).rejects.toThrow(
    /over the 1000-byte budget/,
  );
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

test.skipIf(!hasSources)('a catalog over its gzip budget fails the build, tells the user to decide, and writes nothing', async () => {
  const before = outputs();
  const run = build({ outSuffix: '', catalogBudgetOverride: 1000 });
  await expect(run).rejects.toThrow(/over the 1000-byte budget.*user must decide/);
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

// The lung gates run in the build, on the lobes from the cache or a fresh fit (spec §9.4): a failing gate (forced here
// by the test hook's stricter threshold) fails the build before anything is written.
const hasLungSources = hasCache && existsSync(new URL('../.cache/hubmap-lung-male', import.meta.url));
test.skipIf(!hasLungSources)('a failing lung gate fails the build and writes nothing', async () => {
  const before = outputs();
  await expect(build({ outSuffix: '', layer: 'organs', lungGatesOverride: { airwayInside: 1.01 } })).rejects.toThrow(
    /^lung gates fail \(spec §9\.4\): right airway inside 0\.\d{4} < 1\.01; left airway inside 0\.\d{4} < 1\.01$/,
  );
  expect(sameOutputs(before, outputs())).toBe(true);
}, 600_000);

// A toy rule that claims a fixture mesh nobody else claims, and a stale override: the build fails and writes nothing.
test.skipIf(!hasCache)('a stale override of a generated layer fails the build and writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'curation-'));
  writeFileSync(join(dir, 'skin-overrides.csv'), '# toy\ntarget,field,value,reason\nFMA99999,name,Nothing,stale on purpose\n');
  const toy: LayerRules = {
    layer: 'skin',
    propose: () => ({
      groups: [{ id: 'FMA7163', name: 'Skin', parentId: null }],
      parts: [{ id: 'FMA7163~toy', name: 'Toy skin', kind: 'skin', side: 'midline', region: 'Head', groupId: 'FMA7163', maleMeshIds: ['FJ2810'], sensitive: false }],
      excluded: [],
    }),
  };
  const before = outputs();
  await expect(
    build({ outSuffix: '', rulesOverride: { skin: toy }, curationDirOverride: dir }),
  ).rejects.toThrow(/override on FMA99999 matches nothing/);
  expect(sameOutputs(before, outputs())).toBe(true);

  // A leftover list of a layer with no rules (here, every layer but the toy skin) fails too.
  writeFileSync(join(dir, 'arteries-parts.csv'), 'x\n');
  await expect(build({ outSuffix: '', rulesOverride: { skin: toy }, curationDirOverride: dir })).rejects.toThrow(
    /curation\/arteries-parts\.csv belongs to arteries, which has no rules/,
  );
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

test('parseBuildArgs --layer: a built layer is accepted, an unknown or empty one rejected', () => {
  expect(parseBuildArgs(['--layer', 'skeleton'])).toMatchObject({ layer: 'skeleton' });
  expect(parseBuildArgs(['--layer=skeleton']).layer).toBe('skeleton');
  expect(parseBuildArgs([])).not.toHaveProperty('layer');
  expect(parseBuildArgs(['--layer', 'skin'])).toMatchObject({ layer: 'skin' });
  expect(parseBuildArgs(['--layer', 'muscles'])).toMatchObject({ layer: 'muscles' });
  expect(parseBuildArgs(['--layer', 'organs'])).toMatchObject({ layer: 'organs' });
  expect(() => parseBuildArgs(['--layer', 'liver'])).toThrow(/--layer must be one of skeleton, skin, muscles, organs, arteries, veins, nervous, lymphatic, got "liver"/);
  expect(parseBuildArgs(['--layer', 'arteries'])).toMatchObject({ layer: 'arteries' });
  expect(parseBuildArgs(['--layer', 'veins'])).toMatchObject({ layer: 'veins' });
  expect(parseBuildArgs(['--layer', 'nervous'])).toMatchObject({ layer: 'nervous' });
  expect(parseBuildArgs(['--layer', 'lymphatic'])).toMatchObject({ layer: 'lymphatic' });
  expect(() => parseBuildArgs(['--layer='])).toThrow(/--layer must be one of skeleton, skin, muscles, organs, arteries, veins, nervous, lymphatic, got ""/);
  expect(() => parseBuildArgs(['--layer', ''])).toThrow(/--layer must be one of/);
});

// ---------------------------------------------------------------- generated layers: split pieces and variant entries

/** Synthetic: `n` separate triangles, named after `name` so a test can tell meshes and pieces apart. */
function triangles(name: string, n: number): ObjMesh {
  const positions = new Float32Array(n * 9);
  for (let t = 0; t < n; t++) positions.set([t, 0, 0, t + 0.5, 0, 0, t, 0.5, 0], t * 9);
  const normals = new Float32Array(n * 9).map((_, i) => (i % 3 === 2 ? 1 : 0));
  return { fileId: name, conceptId: name, name, positions, normals, indices: Uint32Array.from({ length: n * 3 }, (_, i) => i) };
}
const layerRow = (id: string, maleMeshIds: string[]): LayerPartRow => ({
  id, name: id, kind: 'skin', side: 'midline', region: 'Pelvis', groupId: 'FMA7163', maleMeshIds, sensitive: false,
});
const noSkeleton: SplitContext = { skeletonMesh: (id) => { throw new Error(`unexpected skeletonMesh(${id})`); } };
const meshNames = (parts: LayerPart[]) => parts.map((p) => [p.id, p.meshes.map((m) => m.name)]);

test('splitLayerParts: a shared mesh is cut once, each part gets its piece, and variant entries come last', () => {
  // Synthetic: FJ1 is shared by FMA1 and FMA2; FJ5 and FJ7 belong to one part each; FMA4 has no mesh.
  const meshes = new Map(['FJ1', 'FJ5', 'FJ7'].map((id) => [id, triangles(id, 4)]));
  const calls: string[] = [];
  const split: LayerRules['split'] = (meshId, mesh, ctx) => {
    calls.push(meshId);
    expect(mesh).toBe(meshes.get(meshId));
    expect(ctx).toBe(noSkeleton);
    return new Map([
      ['FMA2~neutral', triangles(`${meshId}/FMA2~neutral`, 1)],
      ['FMA1', triangles(`${meshId}/FMA1`, 2)],
      ['FMA2', triangles(`${meshId}/FMA2`, 2)],
    ]);
  };
  const rows = [layerRow('FMA1', ['FJ1', 'FJ5']), layerRow('FMA2', ['FJ1']), layerRow('FMA3', ['FJ7']), layerRow('FMA4', [])];
  expect(meshNames(splitLayerParts(rows, meshes, split, noSkeleton))).toEqual([
    ['FMA1', ['FJ1/FMA1', 'FJ5']],
    ['FMA2', ['FJ1/FMA2']],
    ['FMA3', ['FJ7']],
    ['FMA2~neutral', ['FJ1/FMA2~neutral']],
  ]);
  expect(calls).toEqual(['FJ1']);
  // Without shared meshes, split is never called and parts keep their whole meshes.
  expect(meshNames(splitLayerParts([layerRow('FMA3', ['FJ7'])], meshes, undefined, noSkeleton))).toEqual([['FMA3', ['FJ7']]]);
});

test('splitLayerParts: an unknown piece key, a part left empty, or a shared mesh without split fail', () => {
  const meshes = new Map([['FJ1', triangles('FJ1', 4)]]);
  const rows = [layerRow('FMA1', ['FJ1']), layerRow('FMA2', ['FJ1'])];
  const returning = (pieces: [string, ObjMesh][]): LayerRules['split'] => () => new Map(pieces);
  const piece = triangles('piece', 1);
  expect(() => splitLayerParts(rows, meshes, returning([['FMA1', piece], ['FMA2', piece], ['FMA9', piece]]), noSkeleton)).toThrow(
    /^FJ1: split returned "FMA9", which is neither a part sharing the mesh \(FMA1, FMA2\) nor the ~neutral variant of one$/,
  );
  expect(() => splitLayerParts(rows, meshes, returning([['FMA1', piece], ['FMA2', piece], ['FMA9~neutral', piece]]), noSkeleton)).toThrow(
    /split returned "FMA9~neutral"/,
  );
  expect(() => splitLayerParts(rows, meshes, returning([['FMA1', piece]]), noSkeleton)).toThrow(/^FJ1: split left FMA2 empty$/);
  expect(() => splitLayerParts(rows, meshes, returning([['FMA1', piece], ['FMA2', triangles('empty', 0)]]), noSkeleton)).toThrow(
    /^FJ1: split left FMA2 empty$/,
  );
  expect(() => splitLayerParts(rows, meshes, returning([['FMA1', piece], ['FMA2', piece], ['FMA1~neutral', triangles('empty', 0)]]), noSkeleton)).toThrow(
    /^FJ1: split left FMA1~neutral empty$/,
  );
  expect(() => splitLayerParts(rows, meshes, undefined, noSkeleton)).toThrow(/^mesh FJ1 is in parts FMA1, FMA2, but the rules define no split$/);
});

test('splitLayerParts: a part that lists a mesh twice fails, shared or not', () => {
  const meshes = new Map(['FJ1', 'FJ5'].map((id) => [id, triangles(id, 4)]));
  const split: LayerRules['split'] = () => new Map([['FMA1', triangles('a', 1)], ['FMA2', triangles('b', 1)]]);
  expect(() => splitLayerParts([layerRow('FMA1', ['FJ5', 'FJ5'])], meshes, undefined, noSkeleton)).toThrow(/^part FMA1 lists mesh FJ5 twice$/);
  expect(() => splitLayerParts([layerRow('FMA1', ['FJ1', 'FJ1']), layerRow('FMA2', ['FJ1'])], meshes, split, noSkeleton)).toThrow(
    /^part FMA1 lists mesh FJ1 twice$/,
  );
});

// Real data, synthetic toy rules: the whole-body skin FJ2810 shared by two parts, cut at the hyoid's height.
const HYOID = 'FMA52749';
/** The triangles of `mesh` that `keep` accepts (by triangle index), with only the vertices they use. */
function subMesh(mesh: ObjMesh, name: string, keep: (t: number) => boolean): ObjMesh {
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    if (!keep(t)) continue;
    for (let c = 0; c < 3; c++) {
      const v = mesh.indices[t * 3 + c]!;
      if (!remap.has(v)) {
        remap.set(v, positions.length / 3);
        positions.push(...mesh.positions.subarray(v * 3, v * 3 + 3));
        normals.push(...mesh.normals.subarray(v * 3, v * 3 + 3));
      }
      indices.push(remap.get(v)!);
    }
  }
  return { ...mesh, name, positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}
interface ToySkinOptions { badKey?: string; dropLower?: boolean; excluded?: Exclusion[] }
function toySkin(o: ToySkinOptions = {}): { rules: LayerRules; seen: { hyoid?: ObjMesh; cutY?: number } } {
  const seen: { hyoid?: ObjMesh; cutY?: number } = {};
  const rules: LayerRules = {
    layer: 'skin',
    propose: () => ({
      groups: [{ id: 'FMA7163', name: 'Skin', parentId: null }],
      parts: [
        { id: 'FMA12166', name: 'Toy upper skin', kind: 'skin', side: 'midline', region: 'Head', groupId: 'FMA7163', maleMeshIds: ['FJ2810'], sensitive: false },
        { id: 'FMA22984', name: 'Toy lower skin', kind: 'skin', side: 'midline', region: 'Pelvis', groupId: 'FMA7163', maleMeshIds: ['FJ2810'], sensitive: true },
      ],
      excluded: o.excluded ?? [{ meshId: 'FJ2813', reason: 'toy exclusion' }],
    }),
    split(meshId, mesh, ctx) {
      const hyoid = ctx.skeletonMesh(HYOID);
      let sum = 0;
      for (let i = 1; i < hyoid.positions.length; i += 3) sum += hyoid.positions[i]!;
      const cutY = sum / (hyoid.positions.length / 3);
      Object.assign(seen, { hyoid, cutY });
      /** The height of triangle `t`'s centroid. */
      const y = (t: number) => [0, 1, 2].reduce((n, c) => n + mesh.positions[mesh.indices[t * 3 + c]! * 3 + 1]!, 0) / 3;
      const pieces = new Map<string, ObjMesh>([
        ['FMA12166', subMesh(mesh, `${meshId} upper`, (t) => y(t) >= cutY)],
        ['FMA22984~neutral', subMesh(mesh, `${meshId} neutral`, (t) => y(t) < cutY && y(t) > cutY - 0.3)],
      ]);
      if (!o.dropLower) pieces.set('FMA22984', subMesh(mesh, `${meshId} lower`, (t) => y(t) < cutY));
      if (o.badKey) pieces.set(o.badKey, subMesh(mesh, 'bad', (t) => t < 10));
      return pieces;
    },
  };
  return { rules, seen };
}
/** A fresh curation dir holding the toy skin lists, as `pnpm pipeline:generate skin` would write them. */
function toyCurationDir(rules: LayerRules): string {
  const dir = mkdtempSync(join(tmpdir(), 'curation-'));
  writeLayerCsvs('skin', formatLayerCsvs('skin', rules.propose([], {}, fakeRuleContext)), dir);
  return dir;
}

test.skipIf(!hasSources)('a generated layer builds end to end: split pieces, a variant entry last, its catalog and report section', async () => {
  const { rules, seen } = toySkin();
  const before = outputs();
  const { report, files } = await prepareBuild({
    outSuffix: '', layersOverride: ['skeleton', 'skin'], assignmentGateOverride: 'report', rulesOverride: { skin: rules }, curationDirOverride: toyCurationDir(rules),
  });
  const file = (path: string) => files.find((f) => f.path === path)?.data;
  expect(files.map((f) => f.path)).toEqual([
    glbPath('', 'skeleton'), glbPath('', 'skin'), glbPath('', 'skeleton', 'female'),
    ...AGED.flatMap(({ group }) => (['male', 'female'] as const).map((sex) => glbPath('', 'skeleton', sex, group))),
    join(dataDir, 'skeleton.ts'), join(dataDir, 'skin.ts'), join(dataDir, 'index.ts'), REPORT_PATH,
  ]);
  // prepareBuild writes nothing, and the skeleton, his and hers, comes out exactly as committed.
  expect(sameOutputs(before, outputs())).toBe(true);
  expect(Buffer.from(file(glbPath('', 'skeleton')) as Uint8Array).equals(before.glbs.skeleton!)).toBe(true);
  expect(Buffer.from(file(glbPath('', 'skeleton', 'female')) as Uint8Array).equals(readFileSync(glbPath('', 'skeleton', 'female')))).toBe(true);
  for (const { group } of AGED) {
    for (const sex of ['male', 'female'] as const) {
      const path = glbPath('', 'skeleton', sex, group);
      expect(Buffer.from(file(path) as Uint8Array).equals(readFileSync(path)), path).toBe(true);
    }
  }
  expect(report.female).toEqual({ skeleton: readFullReport().female!.skeleton });
  expect(file(join(dataDir, 'skeleton.ts'))).toBe(before.data['skeleton.ts']!.toString('utf8'));
  expect(file(join(dataDir, 'index.ts'))).toBe(formatDataIndex(['skeleton', 'skin']));
  expect(file(REPORT_PATH)).toBe(`${JSON.stringify(report, null, 2)}\n`);

  // The GLB: one piece per part, the neutral piece as its own entry after the real parts.
  const glb = await inspectLayerGlb(file(glbPath('', 'skin')) as Uint8Array);
  expect(glb.layer).toBe('skin');
  expect(glb.parts.map((p) => p.id)).toEqual(['FMA12166', 'FMA22984', 'FMA22984~neutral']);
  const offsetY = report.placement.offset[1];
  expect(glb.parts[0]!.box.min[1]).toBeGreaterThan(seen.cutY! + offsetY - 0.05);
  expect(glb.parts[1]!.box.max[1]).toBeLessThan(seen.cutY! + offsetY + 0.05);

  // The catalog: the parts, never the variant; the sensitive flag; one model entry.
  const catalog = parseCatalogModule(file(join(dataDir, 'skin.ts')) as string);
  expect(catalog.parts.map((p) => [p.id, p.system, p.sensitive, p.models.male?.sourceIds])).toEqual([
    ['FMA12166', 'skin', undefined, ['FJ2810']],
    ['FMA22984', 'skin', true, ['FJ2810']],
  ]);
  expect(catalog.models.filter((m) => m.ageGroup === 'young')).toEqual([{ sex: 'male', ageGroup: 'young', system: 'skin', file: 'male/young/skin.glb', representsAge: 30 }]);
  expect(JSON.stringify(catalog)).not.toContain('~neutral');

  // The report: a generation section for the ruled layer only; the shared mesh counted once.
  const skin = report.layers.skin!;
  expect(skin.generation).toEqual({ excluded: [{ meshId: 'FJ2813', reason: 'toy exclusion' }], overrides: [] });
  expect(report.layers.skeleton).not.toHaveProperty('generation');
  expect(skin).toMatchObject({ parts: 2, groups: 1, partsWithMaleModel: 2, maleMeshes: 1, glbBudgetBytes: GLB_BUDGET_BYTES.skin, missingMale: [] });
  expect(skin.simplification).toMatchObject({ ratio: LAYER_BUILD_SETTINGS.skin.ratio, error: LAYER_BUILD_SETTINGS.skin.error, lockBorder: true });
  expect(report.layers.skeleton!.simplification).toMatchObject({ ratio: 0.15, error: 0.002, lockBorder: false });
  expect(skin.simplification.largestParts.map((p) => p.name).sort()).toEqual(['Toy lower skin', 'Toy lower skin (neutral)', 'Toy upper skin']);
  expect(report.assignment).toMatchObject({ claimed: { skeleton: 270, skin: 1 }, doubleAssigned: [] });
  expect(report.catalog.modules['skin.ts']!.gzipBytes).toBeGreaterThan(0);

  // SplitContext.skeletonMesh: the hyoid's source meshes in glTF space before the offset (plus the offset, they
  // sit where the committed skeleton GLB has the hyoid).
  const committed = (await inspectLayerGlb(before.glbs.skeleton!)).parts.find((p) => p.id === HYOID)!;
  const ys = Array.from({ length: seen.hyoid!.positions.length / 3 }, (_, i) => seen.hyoid!.positions[i * 3 + 1]!);
  expect(Math.min(...ys) + offsetY).toBeCloseTo(committed.box.min[1], 2);
  expect(Math.max(...ys) + offsetY).toBeCloseTo(committed.box.max[1], 2);
}, 240_000);

// prepareBuild, not build: should the check ever regress, the test still writes no tracked file.
test.skipIf(!hasCache)('a split returning an unknown key or leaving a part empty fails the build', async () => {
  for (const [o, message] of [
    [{ badKey: 'FMA99999' }, /^FJ2810: split returned "FMA99999", which is neither a part sharing the mesh \(FMA12166, FMA22984\)/],
    [{ dropLower: true }, /^FJ2810: split left FMA22984 empty$/],
  ] as [ToySkinOptions, RegExp][]) {
    const { rules } = toySkin(o);
    const run = prepareBuild({ outSuffix: '', layer: 'skin', layersOverride: ['skeleton', 'skin'], assignmentGateOverride: 'report', rulesOverride: { skin: rules }, curationDirOverride: toyCurationDir(rules) });
    await expect(run).rejects.toThrow(message);
  }
}, 240_000);

test.skipIf(!hasCache)('a mesh claimed by one layer and excluded by another fails the build and writes nothing', async () => {
  // The toy skin excludes FJ3201, the skeleton's hyoid.
  const { rules } = toySkin({ excluded: [{ meshId: 'FJ3201', reason: 'toy: a skeleton mesh' }] });
  const before = outputs();
  await expect(build({ outSuffix: '', assignmentGateOverride: 'report', rulesOverride: { skin: rules }, curationDirOverride: toyCurationDir(rules) })).rejects.toThrow(
    /layer generation has 1 error\(s\):\n {2}mesh FJ3201 is claimed by skeleton and excluded by skin$/,
  );
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

test.skipIf(!hasCache)('under the fail gate, a build with unassigned meshes fails, names them and writes nothing', async () => {
  // The toy skin claims a handful of meshes; every other BodyParts3D mesh is unassigned.
  const { rules } = toySkin();
  const before = outputs();
  await expect(build({ outSuffix: '', rulesOverride: { skin: rules }, curationDirOverride: toyCurationDir(rules) })).rejects.toThrow(
    /layer generation has 1 error\(s\):\n {2}\d+ meshes are neither assigned to a layer nor excluded: FJ\d+ /,
  );
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

test('duplicateIdError names the first id two layers share, in layer order', () => {
  expect(duplicateIdError({ skeleton: ['A', 'B'], skin: ['C', 'B'], muscles: ['A'] })).toBe('duplicate id B in layers skeleton and skin');
  expect(duplicateIdError({ skeleton: ['A'], skin: ['C', 'C'], muscles: ['D'] })).toBeUndefined(); // within one layer is the layer's own check
});

test.skipIf(!hasCache)('a group id shared by two layers fails the build before anything is written', async () => {
  // prepareBuild, not build: should the check ever regress, the test still writes no tracked file.
  // Toy skin and toy muscles, both with the group FMA7163 (a real concept, so the lists are valid otherwise).
  const { rules: skin } = toySkin({ excluded: [] });
  const muscles: LayerRules = {
    layer: 'muscles',
    propose: () => ({
      groups: [{ id: 'FMA7163', name: 'Skin', parentId: null }],
      parts: [{ id: 'FMA54319', name: 'Toy muscle', kind: 'muscle', side: 'midline', region: 'Pelvis', groupId: 'FMA7163', maleMeshIds: ['FJ2815'], sensitive: false }],
      excluded: [],
    }),
  };
  const dir = toyCurationDir(skin);
  writeLayerCsvs('muscles', formatLayerCsvs('muscles', muscles.propose([], {}, fakeRuleContext)), dir);
  const before = outputs();
  await expect(
    prepareBuild({ outSuffix: '', layersOverride: ['skeleton', 'skin', 'muscles'], assignmentGateOverride: 'report', rulesOverride: { skin, muscles }, curationDirOverride: dir }),
  ).rejects.toThrow('duplicate id FMA7163 in layers skin and muscles');
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

// The committed catalog modules and report are what the pipeline writes now (the GLBs are checked by the size gates).
test.skipIf(!hasSources)('freshness: the committed src/data modules and report.json equal what the build would write', async () => {
  const { files } = await prepareBuild({ outSuffix: '' });
  const checked = files.filter((f) => f.path.startsWith(dataDir) || f.path === REPORT_PATH);
  expect(checked.map((f) => f.path)).toContain(REPORT_PATH);
  expect(checked.length).toBeGreaterThan(2);
  for (const f of checked) {
    expect(readFileSync(f.path, 'utf8') === (f.data as string), `${f.path} is stale: run pnpm pipeline:build`).toBe(true);
  }
  // Her GLB too: the male GLBs are checked by the end-to-end build above and the size gates.
  for (const layer of ['skeleton', 'muscles'] as const) {
    const hers = files.find((f) => f.path === glbPath('', layer, 'female'))!;
    expect(Buffer.from(hers.data as Uint8Array).equals(readFileSync(hers.path)), hers.path).toBe(true);
  }
  // And the other age groups' bodies, which no other build test looks at: every file of theirs.
  const reshaped = files.filter((f) => f.path.endsWith('.glb') && !f.path.replaceAll('\\', '/').includes('/young/'));
  expect(reshaped).toHaveLength(16 * AGED.length);
  for (const f of reshaped) expect(Buffer.from(f.data as Uint8Array).equals(readFileSync(f.path)), `${f.path} is stale`).toBe(true);
  // No committed module is left over that the build no longer writes.
  expect(readdirSync(dataDir).filter((n) => n.endsWith('.ts')).sort()).toEqual(checked.filter((f) => f.path.startsWith(dataDir)).map((f) => f.path.slice(dataDir.length + 1)).sort());
}, 600_000);

// ---------------------------------------------------------------- the skin's seams (spec §9.5; review focus 3)

/** Edges of each part in a layer GLB, as pairs of quantised positions, with how many of the part's triangles use each. */
async function glbPartEdges(bytes: Uint8Array) {
  const node = (await (await layerIo()).readBinary(bytes)).getRoot().listNodes()[0]!;
  const ids = (node.getExtras() as { humanBody: { parts: string[] } }).humanBody.parts;
  const m = node.getWorldMatrix();
  const edges = new Map(ids.map((id) => [id, new Map<string, number>()]));
  /** World position (metres, after the offset) of each quantised position key. */
  const world = new Map<string, [number, number, number]>();
  const el = [0, 0, 0];
  for (const prim of node.getMesh()!.listPrimitives()) {
    const position = prim.getAttribute('POSITION')!;
    const raw = position.getArray()!;
    const part = prim.getAttribute('_PART')!.getArray()!;
    const index = prim.getIndices()!.getArray()!;
    const keys = Array.from({ length: position.getCount() }, (_, v) => {
      const key = `${raw[v * 3]},${raw[v * 3 + 1]},${raw[v * 3 + 2]}`;
      if (!world.has(key)) {
        position.getElement(v, el);
        world.set(key, [0, 1, 2].map((a) => m[a]! * el[0]! + m[a + 4]! * el[1]! + m[a + 8]! * el[2]! + m[a + 12]!) as [number, number, number]);
      }
      return key;
    });
    for (let t = 0; t < index.length; t += 3) {
      const e = edges.get(ids[part[index[t]!]!]!)!;
      for (let k = 0; k < 3; k++) {
        const a = keys[index[t + k]!]!;
        const b = keys[index[t + ((k + 1) % 3)]!]!;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        e.set(key, (e.get(key) ?? 0) + 1);
      }
    }
  }
  return { edges, world };
}

/** How many triangles of `mesh` use each edge, the edge given by its two vertex positions (welded by position). */
function edgeUses(mesh: ObjMesh): Map<string, number> {
  const at = (v: number) => `${mesh.positions[v * 3]},${mesh.positions[v * 3 + 1]},${mesh.positions[v * 3 + 2]}`;
  const uses = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = at(mesh.indices[t + k]!);
      const b = at(mesh.indices[t + ((k + 1) % 3)]!);
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  return uses;
}

/**
 * The skin's regions and genital skin are cut from one surface and simplified one by one with locked borders, so
 * they must still meet edge to edge: every border edge of a piece is an edge of another piece. That puts both of its
 * vertices in the neighbour too (the brief's "every border vertex appears in a neighbouring region", made stricter).
 * Ruling R2 leaves out the edges FJ2810 itself has open; welded by position it has none (its outer and inner
 * surfaces meet at the eye, nose and mouth openings), so every border edge counts. The neutral patch's rim meets
 * the regions round it the same way. Her skin, one closed surface, likewise. Rebuilds both in memory, and checks that
 * the rebuilt GLBs are the committed ones.
 */
test.skipIf(!hasSources)('skin seams: after simplification the pieces of his skin and of hers, and their neutral patches, still meet edge to edge', async () => {
  const { files, report } = await prepareBuild({ outSuffix: '', layer: 'skin' });
  // A build of one other layer leaves the female skeleton alone: no GLB of hers, and her report section as it was.
  expect(files.some((f) => f.path === glbPath('', 'skeleton', 'female'))).toBe(false);
  expect(report.female).toEqual(readFullReport().female);

  // Ruling R2's exclusions: FJ2810's own open edges. There are none: every edge has a triangle on each side.
  const [source] = await readPartMeshes(await bp3dObjDir(), ['FJ2810']);
  expect([...edgeUses(source!).values()].filter((n) => n !== 2)).toEqual([]);

  for (const [sex, genitals] of [['male', GENITAL_SKIN_ID], ['female', FEMALE_GENITAL_SKIN_ID]] as const) {
    const path = glbPath('', 'skin', sex);
    const bytes = files.find((f) => f.path === path)!.data as Uint8Array;
    expect(Buffer.from(bytes).equals(readFileSync(path)), sex).toBe(true);
    const { edges, world } = await glbPartEdges(bytes);
    const border = (id: string) => [...edges.get(id)!].filter(([, n]) => n === 1).map(([e]) => e);
    const where = (e: string) => e.split('|').map((k) => world.get(k)!.map((x) => x.toFixed(4)).join(' ')).join(' – ');
    const pieces = [...SKIN_REGIONS.map((r) => r.id), genitals];
    let shared = 0;
    const cracks: string[] = [];
    for (const id of pieces) {
      const others = pieces.filter((o) => o !== id).map((o) => edges.get(o)!);
      for (const e of border(id)) {
        if (others.some((o) => o.has(e))) shared++;
        else cracks.push(`${id}: ${where(e)}`);
      }
    }
    expect(cracks, sex).toEqual([]);
    expect(shared).toBeGreaterThan(1000); // the seams between the regions, and round the genital skin

    // The neutral patch closes the (outer) genital hole: its whole rim lies on region borders (no gap while it is drawn).
    const regionEdges = SKIN_REGIONS.map((r) => edges.get(r.id)!);
    const rim = border(`${NEUTRAL_REGION_ID}${NEUTRAL_SUFFIX}`);
    expect(rim.length).toBeGreaterThan(50);
    expect(rim.filter((e) => !regionEdges.some((r) => r.get(e) === 1)).map(where)).toEqual([]);
  }
}, 300_000);

test('boundsGateError: names the layer and the axis when a layer leaves the skin box grown by 0.01 m', async () => {
  const { boundsGateError } = await import('../src/build.js');
  const skin = { min: [-0.5, 0, -0.1], max: [0.5, 1.7, 0.1] } as const;
  const inside = { min: [-0.505, 0.005, -0.105], max: [0.505, 1.705, 0.105] } as const;
  expect(boundsGateError('organs', inside as never, skin as never)).toBeUndefined();
  expect(boundsGateError('organs', { ...inside, max: [0.505, 1.72, 0.105] } as never, skin as never)).toMatch(/^organs lies outside the skin's box on y: max 1\.7200/);
  expect(boundsGateError('veins', { ...inside, min: [-0.52, 0, -0.1] } as never, skin as never)).toMatch(/^veins lies outside the skin's box on x: min -0\.5200/);
});

// The bounds gate over built layers (named risk 2): a layer outside the skin box fails the build before any write
// (prepareBuild runs it ahead of the file list), and a missing skin box is an error, never a silent skip.
async function toyGlb(layer: 'skin' | 'organs', at: [number, number, number], size = 0.1): Promise<Uint8Array> {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) positions.push(at[0] + (i & 1 ? size : 0), at[1] + (i & 2 ? size : 0), at[2] + (i & 4 ? size : 0));
  const indices = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  const mesh = {
    fileId: 'T', conceptId: 'T', name: 'T', positions: new Float32Array(positions),
    normals: new Float32Array(Array.from({ length: 8 }, () => [0, 0, 1]).flat()), indices: new Uint32Array(indices),
  };
  return buildLayerGlb([{ id: 'FMA1', meshes: [mesh] }], { layer, ratio: 1, error: 0.001, lockBorder: false, offset: [0, 0, 0] });
}

test('boundsGate: a layer inside the skin box passes; one outside throws, naming the layer and axis', async () => {
  const skin = await toyGlb('skin', [0, 0, 0], 1);
  await expect(boundsGate(new Map([['skin', { glb: skin }], ['organs', { glb: await toyGlb('organs', [0.2, 0.2, 0.2]) }]]), undefined, true)).resolves.toBeUndefined();
  await expect(boundsGate(new Map([['skin', { glb: skin }], ['organs', { glb: await toyGlb('organs', [0.2, 0.95, 0.2]) }]]), undefined, true)).rejects.toThrow(
    /^bounds gate: organs lies outside the skin's box on y: max 1\.05/,
  );
});

test('boundsGate: with no skin built this run it uses the last report\'s skin box; with none at all it throws unless skin is not a built layer', async () => {
  const organs = new Map([['organs' as const, { glb: await toyGlb('organs', [0.2, 0.95, 0.2]) }]]);
  const box = { min: [0, 0, 0], max: [1, 1, 1] } as never;
  await expect(boundsGate(organs, box, true)).rejects.toThrow(/organs lies outside the skin's box on y/);
  await expect(boundsGate(organs, undefined, true)).rejects.toThrow(/^bounds gate: no skin box \(build skin first/);
  await expect(boundsGate(organs, undefined, false)).resolves.toBeUndefined();
});

import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { KHRMeshQuantization } from '@gltf-transform/extensions';
import { expect, test } from 'vitest';
import type { CatalogData } from '../../../packages/human-body/src/core/types.js';
import {
  assembleCatalog,
  BUILT_LAYERS,
  build,
  catalogPath,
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
import { CURATION_DIR, loadCuration, type Curation } from '../src/curation.js';
import { inspectLayerGlb } from '../src/layer-glb.js';
import type { LayerRules } from '../src/layer-rules.js';
import { isGeneratedDefinition } from '../src/text.js';

const readFullReport = (): BuildReport => JSON.parse(readFileSync(REPORT_PATH, 'utf8'));
const readReport = (): LayerReport => readFullReport().layers.skeleton!;
const readCatalog = (): CatalogData => parseCatalogModule(readFileSync(catalogPath('skeleton'), 'utf8'));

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

test('assembleCatalog builds paths, child lists and models', () => {
  const data = assembleCatalog(curation, text);
  expect(data.version).toBe(1);
  expect(data.models).toEqual([{ sex: 'male', system: 'skeleton', file: 'male/skeleton.glb', ages: [1, 100], representsAge: 30 }]);
  expect(data.parts.map((p) => [p.id, p.path])).toEqual([
    ['FMA52749', ['FMA23881', 'FMA71221']],
    ['FMA52734', ['FMA23881', 'FMA71221', 'FMA46565']],
    ['FMA20229', ['FMA23881', 'FMA71221', 'FMA13478']],
  ]);
  expect(data.groups.map((g) => [g.id, g.path, g.childIds])).toEqual([
    ['FMA23881', [], ['FMA71221']],
    ['FMA71221', ['FMA23881'], ['FMA46565', 'FMA13478', 'FMA52749']],
    ['FMA46565', ['FMA23881', 'FMA71221'], ['FMA52734']],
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
  const [hyoid, occipital, coccyx] = assembleCatalog(curation, text).parts;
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
  expect(parseBuildArgs([])).toEqual({ ratio: 0.15, error: 0.002, outSuffix: '' });
  expect(parseBuildArgs(['--ratio', '0.1', '--error', '0.004', '--out-suffix', '-mobile'])).toEqual({
    ratio: 0.1, error: 0.004, outSuffix: '-mobile',
  });
  expect(parseBuildArgs(['--', '--out-suffix=-lite', '--ratio=0.5'])).toEqual({ ratio: 0.5, error: 0.002, outSuffix: '-lite' });
  expect(parseBuildArgs(['--out-suffix', ''])).toMatchObject({ outSuffix: '' });
  expect(() => parseBuildArgs(['--ratios', '1'])).toThrow(/unknown argument/);
  expect(() => parseBuildArgs(['--error'])).toThrow(/needs a value/);
  expect(() => parseBuildArgs(['--ratio', '2'])).toThrow(/ratio/);
  expect(() => parseBuildArgs(['--error', 'x'])).toThrow(/error/);
  expect(() => parseBuildArgs(['--out-suffix', '/../x'])).toThrow(/out-suffix/);
  expect(glbPath('-mobile')).toMatch(/packages\/human-body\/assets\/male\/skeleton-mobile\.glb$/);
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
  expect(r.parts).toBe(275);
  expect(r.partsWithMaleModel).toBe(268);
  expect(r.heightM).toBeGreaterThan(1.5);
  expect(r.heightM).toBeLessThan(1.9);
  expect(r.glbBytes).toBeLessThan(5_000_000);
  expect(r.missingMale.sort()).toEqual(['FMA20229', 'FMA74048', 'FMA74049', 'FMA74050', 'FMA74051', 'FMA74052', 'FMA74053']);
  expect(r.curationWarnings).toBe(32);
  expect(r.withoutDescription).toEqual([]);
  expect(r.descriptionSources).toEqual({ ncit: 270, uberon: 5, none: 0 });
  // The 0.2% error bound of Phase 1; the ratio target is what keeps the chunked layer inside the budget.
  expect(r.simplification).toMatchObject({ ratio: 0.15, error: 0.002 });
});

// Every BodyParts3D mesh is assigned, excluded with a reason, or (until every layer exists) reported as unassigned.
test('committed report: mesh assignment', () => {
  const a = readFullReport().assignment;
  expect(a.gate).toBe('report');
  expect(a.meshes).toBe(2234);
  expect(a.claimed).toEqual({ skeleton: 270, skin: 0, muscles: 0, organs: 0, arteries: 0, veins: 0 });
  expect(a.assigned + a.excluded + a.unassigned).toBe(a.meshes);
  expect(a.doubleAssigned).toEqual([]);
  // The skeleton's FJ3201 is the hyoid; its byte-identical copy is excluded (Phase 1 left it out by hand).
  expect(a.duplicates).toContainEqual({ meshId: 'FJ2772', reason: 'duplicate of FJ3201' });
  expect(a.excluded).toBe(a.duplicates.length);
  expect(a.unassigned).toBe(2234 - 270 - a.excluded);
  expect(a.firstUnassigned).toHaveLength(50);
  expect(a.firstUnassigned).toEqual([...a.firstUnassigned].sort((x, y) => Number(x.slice(2)) - Number(y.slice(2))));
});

// The CI guard for spec §9.2's plain wording: no Uberon text generated from logical axioms ships.
test('committed catalog: no generated description ships', () => {
  const generated = readCatalog().parts.filter((p) => p.description && isGeneratedDefinition(p.description));
  expect(generated.map((p) => `${p.name}: ${p.description}`)).toEqual([]);
});

test('committed catalog, GLB and report agree', async () => {
  const r = readReport();
  const data = readCatalog();
  const bytes = readFileSync(glbPath(''));
  expect(statSync(glbPath('')).size).toBe(r.glbBytes);
  expect(readFullReport().placement).toEqual({ offset: expect.any(Array), floorMeshId: 'FJ2810' });
  expect(data.parts).toHaveLength(r.parts);

  const withModel = data.parts.filter((p) => p.models.male).map((p) => p.id);
  expect(withModel).toHaveLength(r.partsWithMaleModel);
  const glb = await inspectLayerGlb(bytes);
  expect(glb.parts.map((p) => p.id)).toEqual(withModel);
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
  const doc = await new NodeIO().registerExtensions([KHRMeshQuantization]).readBinary(bytes);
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

test('budgets: per-layer GLB limits and the catalog gzip limit', () => {
  expect(GLB_BUDGET_BYTES).toEqual({
    skeleton: 5_000_000, skin: 2_000_000, muscles: 8_000_000, organs: 8_000_000, arteries: 5_000_000, veins: 5_000_000,
  });
  expect(CATALOG_GZIP_BUDGET_BYTES).toBe(350_000);
  expect(BUILT_LAYERS).toEqual(['skeleton']);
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
const dataDir = dirname(catalogPath('skeleton'));
const outputs = () => ({
  glb: readFileSync(glbPath('')),
  report: readFileSync(REPORT_PATH),
  data: Object.fromEntries(readdirSync(dataDir).sort().map((f) => [f, readFileSync(join(dataDir, f))])),
});
const sameOutputs = (a: ReturnType<typeof outputs>, b: ReturnType<typeof outputs>) =>
  a.glb.equals(b.glb) && a.report.equals(b.report) && Object.keys(a.data).join() === Object.keys(b.data).join() &&
  Object.keys(a.data).every((f) => a.data[f]!.equals(b.data[f]!));

test.skipIf(!hasCache)('a GLB over its layer budget fails the build and writes nothing', async () => {
  const before = outputs();
  await expect(build({ ratio: 0.15, error: 0.002, outSuffix: '', budgetOverride: { skeleton: 1000 } })).rejects.toThrow(
    /over the 1000-byte budget/,
  );
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

test.skipIf(!hasCache)('a catalog over its gzip budget fails the build, tells the user to decide, and writes nothing', async () => {
  const before = outputs();
  const run = build({ ratio: 0.15, error: 0.002, outSuffix: '', catalogBudgetOverride: 1000 });
  await expect(run).rejects.toThrow(/over the 1000-byte budget.*user must decide/);
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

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
    build({ ratio: 0.15, error: 0.002, outSuffix: '', rulesOverride: { skin: toy }, curationDirOverride: dir }),
  ).rejects.toThrow(/override on FMA99999 matches nothing/);
  expect(sameOutputs(before, outputs())).toBe(true);

  // A leftover list of a layer with no rules fails too.
  writeFileSync(join(dir, 'muscles-parts.csv'), 'x\n');
  await expect(build({ ratio: 0.15, error: 0.002, outSuffix: '', curationDirOverride: dir })).rejects.toThrow(
    /curation\/muscles-parts\.csv belongs to muscles, which has no rules/,
  );
  expect(sameOutputs(before, outputs())).toBe(true);
}, 240_000);

test('parseBuildArgs --layer: a built layer is accepted, an unknown or empty one rejected', () => {
  expect(parseBuildArgs(['--layer', 'skeleton'])).toMatchObject({ layer: 'skeleton' });
  expect(parseBuildArgs(['--layer=skeleton']).layer).toBe('skeleton');
  expect(parseBuildArgs([])).not.toHaveProperty('layer');
  expect(() => parseBuildArgs(['--layer', 'liver'])).toThrow(/--layer must be one of skeleton, got "liver"/);
  expect(() => parseBuildArgs(['--layer', 'skin'])).toThrow(/--layer must be one of/); // a layer id, but not built yet
  expect(() => parseBuildArgs(['--layer='])).toThrow(/--layer must be one of skeleton, got ""/);
  expect(() => parseBuildArgs(['--layer', ''])).toThrow(/--layer must be one of/);
});

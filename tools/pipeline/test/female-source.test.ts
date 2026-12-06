// The female skeleton's source (plan Task 7): tools/female's zip of BodyParts3D-style OBJ files, read through
// sources.json's `localPath` kind, keyed by Concept ID and checked against the mapping CSV and the manifest.
//
// fixtures/female-mini.zip holds three tetrahedra in the export's layout (mm, BodyParts3D frame, `# File ID`,
// `# Concept ID` and `# English name` headers, `f a//a` faces) and its manifest.json:
//   VF0001 FMA24474 Right femur (HuBMAP VH_F v1.10, registered-mesh, VH_F_femur_R), apex at (-100, 0, 400) mm
//   VF0002 FMA24475 Left femur (HuBMAP VH_F v1.10, registered-mesh, VH_F_femur_L), apex at (100, 0, 400) mm
//   VF0003 variant:sixth-lumbar-vertebra (VHF CT, ct-segmentation, TotalSegmentator:vertebrae_L5), apex at (0, 40, 1000) mm
// Each base corner is the apex point; the tetrahedron reaches 10 mm along +x and -y and 50 mm up.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import type { Curation } from '../src/curation.js';
import { fetchAll, prepareSource, sha256Of, sourceAvailable, sourceFile } from '../src/fetch.js';
import {
  FEMALE_MESHES_FILE,
  femaleModel,
  femalePlacement,
  loadFemaleSkeleton,
  parseFemaleMeshRows,
  readFemaleManifest,
  readFemaleMeshes,
  soleThickness,
  type FemaleManifest,
} from '../src/female-source.js';
import type { ObjMesh } from '../src/obj.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const ZIP = 'female-mini.zip';
const PARTS = ['FMA24474', 'FMA24475', 'variant:sixth-lumbar-vertebra'];

/** The fixture zip, checked and unzipped as sources.json's `localPath` kind does it, into a fresh cache. */
async function unzipped(): Promise<string> {
  const sha256 = await sha256Of(join(FIXTURES, ZIP));
  return prepareSource('vhf-skeleton', { localPath: ZIP, sha256, unzip: true }, { root: FIXTURES, cacheDir: mkdtempSync(join(tmpdir(), 'female-cache-')) });
}

test('a local source is checked against its sha256 and unzipped into the cache', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'female-cache-'));
  const sha256 = await sha256Of(join(FIXTURES, ZIP));
  const dir = await prepareSource('vhf-skeleton', { localPath: ZIP, sha256, unzip: true }, { root: FIXTURES, cacheDir });
  expect(dir).toBe(join(cacheDir, 'vhf-skeleton', 'female-mini'));
  expect(readdirSync(dir).sort()).toEqual(['.extracted', 'VF0001.obj', 'VF0002.obj', 'VF0003.obj', 'manifest.json']);
  // A second call finds the extraction done (same sha256) and returns the same directory.
  expect(await prepareSource('vhf-skeleton', { localPath: ZIP, sha256, unzip: true }, { root: FIXTURES, cacheDir })).toBe(dir);
});

test('a local source with another sha256 fails, and the file is left in place', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'female-cache-'));
  const wrong = '0'.repeat(64);
  await expect(prepareSource('vhf-skeleton', { localPath: ZIP, sha256: wrong, unzip: true }, { root: FIXTURES, cacheDir })).rejects.toThrow(
    /^\[vhf-skeleton\] sha256 mismatch for .*female-mini\.zip\n {2}expected 0{64}\n {2}actual {3}[0-9a-f]{64}\n/,
  );
  expect(readdirSync(FIXTURES)).toContain(ZIP);
});

test('a missing local source fails and says how to build it; a source needs a url or a localPath, not both', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'female-cache-'));
  await expect(prepareSource('vhf-skeleton', { localPath: 'nothing.zip', sha256: '0'.repeat(64), unzip: true }, { root: FIXTURES, cacheDir })).rejects.toThrow(
    /^\[vhf-skeleton\] .*nothing\.zip not found: build it with tools\/female \(`python -m female export`/,
  );
  await expect(prepareSource('x', { sha256: '', unzip: false }, { cacheDir })).rejects.toThrow(/^source x needs exactly one of url and localPath$/);
  await expect(prepareSource('x', { url: 'http://127.0.0.1/x', localPath: ZIP, sha256: '', unzip: false }, { cacheDir })).rejects.toThrow(/exactly one of url and localPath/);
});

test('a source is available when its file is there: the local file, or for a url the cached download', () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'female-cache-'));
  const sha256 = '0'.repeat(64);
  // localPath: the file itself, relative to the root.
  expect(sourceFile('vhf-skeleton', { localPath: ZIP, sha256, unzip: true }, { root: FIXTURES, cacheDir })).toBe(join(FIXTURES, ZIP));
  expect(sourceAvailable('vhf-skeleton', { localPath: ZIP, sha256, unzip: true }, { root: FIXTURES, cacheDir })).toBe(true);
  expect(sourceAvailable('vhf-skeleton', { localPath: 'nothing.zip', sha256, unzip: true }, { root: FIXTURES, cacheDir })).toBe(false);
  // url (the zip once it is hosted, with no localPath): where prepareSource downloads it, under <cacheDir>/<id>/.
  const hosted = { url: 'https://example.org/files/vhf-skeleton-v1.zip?download=1', sha256, unzip: true };
  const cached = join(cacheDir, 'vhf-skeleton', 'vhf-skeleton-v1.zip');
  expect(sourceFile('vhf-skeleton', hosted, { cacheDir })).toBe(cached);
  expect(sourceAvailable('vhf-skeleton', hosted, { cacheDir })).toBe(false);
  mkdirSync(dirname(cached), { recursive: true });
  writeFileSync(cached, '');
  expect(sourceAvailable('vhf-skeleton', hosted, { cacheDir })).toBe(false); // an empty file is not a download
  writeFileSync(cached, 'zip');
  expect(sourceAvailable('vhf-skeleton', hosted, { cacheDir })).toBe(true);
  // An entry with neither (or both) is an error, not "unavailable".
  expect(() => sourceAvailable('vhf-skeleton', { sha256, unzip: true }, { cacheDir })).toThrow(/^source vhf-skeleton needs exactly one of url and localPath$/);
  expect(() => sourceFile('x', { ...hosted, localPath: ZIP }, { cacheDir })).toThrow(/exactly one of url and localPath/);
});

test('pipeline:fetch skips a local source that is not built yet, with a notice, and still prepares the others', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'female-cache-'));
  const sha256 = await sha256Of(join(FIXTURES, ZIP));
  const sources = {
    'vhf-skeleton': { localPath: 'not-built-yet.zip', sha256, unzip: true },
    present: { localPath: ZIP, sha256, unzip: true },
  };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const ready = await fetchAll(sources, ['vhf-skeleton', 'present'], { root: FIXTURES, cacheDir });
    expect(ready).toEqual({ 'vhf-skeleton': null, present: join(cacheDir, 'present', 'female-mini') });
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringMatching(/^\[vhf-skeleton\] skipped: .*not-built-yet\.zip is not built yet; build it with tools\/female .*pnpm pipeline:build needs it\.$/),
    ]);
    // A local file that is there but is not the pinned one still fails.
    await expect(fetchAll({ present: { ...sources.present, sha256: '0'.repeat(64) } }, ['present'], { root: FIXTURES, cacheDir })).rejects.toThrow(/sha256 mismatch/);
  } finally {
    warn.mockRestore();
    log.mockRestore();
  }
});

test('the female meshes are keyed by Concept ID, in Y-up metres, in the order of the part ids', async () => {
  const meshes = await readFemaleMeshes(await unzipped(), [...PARTS].reverse());
  expect([...meshes.keys()]).toEqual([...PARTS].reverse());
  expect([...meshes.values()].map((ms) => ms.map((m) => m.fileId))).toEqual([['VF0003'], ['VF0002'], ['VF0001']]);
  const femur = meshes.get('FMA24474')![0]!;
  expect(femur).toMatchObject({ conceptId: 'FMA24474', name: 'Right femur' });
  // (x, y, z) mm, +X left, -Y anterior, +Z up -> (x, z, -y) m.
  expect([...femur.positions.slice(0, 3)]).toEqual([-0.1, 0.4, -0].map(Math.fround));
  expect(femur.indices).toHaveLength(12);
  expect([...femur.normals.slice(0, 3)]).toEqual([0, 1, -0]);
});

test('a mesh whose Concept ID is not in the mapping CSV fails', async () => {
  await expect(readFemaleMeshes(await unzipped(), ['FMA24474', 'FMA24475'])).rejects.toThrow(
    `VF0003.obj: Concept ID variant:sixth-lumbar-vertebra is not a part in ${FEMALE_MESHES_FILE}`,
  );
});

test('a mapped part with no mesh fails', async () => {
  await expect(readFemaleMeshes(await unzipped(), [...PARTS, 'FMA20229'])).rejects.toThrow(`no female mesh for FMA20229 (listed in ${FEMALE_MESHES_FILE})`);
});

test('the mapping CSV: one row per part, each with its meshes, no mesh twice', () => {
  const csv = (rows: string) => `# comment\npart_id,mesh_ids\n${rows}`;
  expect(parseFemaleMeshRows(csv('FMA24474,VF0001\nvariant:sixth-lumbar-vertebra,VF0003 VF0004\n'))).toEqual([
    { partId: 'FMA24474', meshIds: ['VF0001'] },
    { partId: 'variant:sixth-lumbar-vertebra', meshIds: ['VF0003', 'VF0004'] },
  ]);
  expect(() => parseFemaleMeshRows('id,mesh_ids\n')).toThrow(/header must be "part_id,mesh_ids"/);
  expect(() => parseFemaleMeshRows(csv('FMA24474,\n'))).toThrow(`${FEMALE_MESHES_FILE} row 1: FMA24474 lists no meshes`);
  expect(() => parseFemaleMeshRows(csv('FMA24474,VF0001\nFMA24474,VF0002\n'))).toThrow(`${FEMALE_MESHES_FILE}: FMA24474 is listed twice`);
  expect(() => parseFemaleMeshRows(csv('FMA24474,VF0001\nFMA24475,VF0001\n'))).toThrow(`${FEMALE_MESHES_FILE}: mesh VF0001 is listed by FMA24474 and FMA24475`);
});

test('femaleModel: the part\'s dataset, method and licence from the manifest, its source ids the source data\'s own', async () => {
  const manifest = await readFemaleManifest(await unzipped());
  expect(femaleModel('FMA24474', manifest)).toEqual({ dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_F_femur_R'] });
  expect(femaleModel('variant:sixth-lumbar-vertebra', manifest)).toEqual({
    dataset: 'VHF CT', method: 'ct-segmentation', licence: 'NLM Terms and Conditions', sourceIds: ['TotalSegmentator:vertebrae_L5'],
  });
  expect(() => femaleModel('FMA20229', manifest)).toThrow('FMA20229: no female mesh in the manifest');

  // A part of several meshes lists every mesh's source ids, in File ID order.
  const entry = manifest.VF0001!;
  const two: FemaleManifest = { VF0009: { ...entry, source_ids: ['VH_F_lateral_condyle_of_femur_inf_R'] }, VF0001: { ...entry } };
  expect(femaleModel('FMA24474', two).sourceIds).toEqual(['VH_F_femur_R', 'VH_F_lateral_condyle_of_femur_inf_R']);
  expect(() => femaleModel('FMA24474', { ...two, VF0009: { ...entry, method: 'ct-segmentation', dataset: 'VHF CT', licence: 'NLM Terms and Conditions', source_ids: ['TotalSegmentator:femur_right'] } })).toThrow(
    'FMA24474: its female meshes differ in dataset, method or licence',
  );
  expect(() => femaleModel('FMA24474', { VF0001: { ...entry, dataset: 'Somewhere' } })).toThrow('VF0001: unknown dataset "Somewhere"');
  expect(() => femaleModel('FMA24474', { VF0001: { ...entry, dataset: 'Denver VHF' } })).toThrow('VF0001: unknown dataset "Denver VHF"'); // a follow-up
  expect(() => femaleModel('FMA24474', { VF0001: { ...entry, dataset: 'toString' } })).toThrow('VF0001: unknown dataset "toString"');
  expect(() => femaleModel('FMA24474', { VF0001: { ...entry, method: 'source-mesh' } })).toThrow('VF0001: unknown method "source-mesh"');
  expect(() => femaleModel('FMA24474', { VF0001: { ...entry, licence: 'MIT' } })).toThrow('VF0001: licence "MIT" is not HuBMAP VH_F v1.10\'s (CC BY 4.0)');
  expect(() => femaleModel('FMA24474', { VF0001: { ...entry, source_ids: [] } })).toThrow('VF0001: no source_ids');
  const { source_ids: _ids, ...noIds } = entry;
  expect(() => femaleModel('FMA24474', { VF0001: noIds as typeof entry })).toThrow('VF0001: no source_ids');
  expect(() => femaleModel('FMA24474', { VF0001: { ...entry, source_ids: ['VF0001'] } })).toThrow('VF0001: source id "VF0001" is not a HuBMAP VH_F v1.10 id');
});

test('femaleModel: the only dataset-licence pairs are VHF CT with the NLM terms, HuBMAP and BodyParts3D with CC BY 4.0', () => {
  const at = (dataset: string, method: string, licence: string, source_ids: string[]): FemaleManifest => ({
    VF0001: { part_id: 'FMA24474', source: 'x', source_ids, method, dataset, licence, triangles: 4, sha256: '' },
  });
  const model = (m: FemaleManifest) => femaleModel('FMA24474', m);
  // The allowed pairs, each with the methods its bones are made by and its source ids' form.
  expect(model(at('VHF CT', 'ct-segmentation', 'NLM Terms and Conditions', ['TotalSegmentator:rib_left_1'])).dataset).toBe('VHF CT');
  expect(model(at('VHF CT', 'ct-segmentation', 'NLM Terms and Conditions', ['TotalSegmentator:costal_cartilages#left_3'])).sourceIds).toEqual([
    'TotalSegmentator:costal_cartilages#left_3',
  ]);
  expect(model(at('VHF CT', 'template-fit', 'NLM Terms and Conditions', ['TotalSegmentator:humerus_left'])).method).toBe('template-fit');
  expect(model(at('HuBMAP VH_F v1.10', 'registered-mesh', 'CC BY 4.0', ['VH_F_sacrum'])).licence).toBe('CC BY 4.0');
  expect(model(at('BodyParts3D 4.0', 'template-fit', 'CC BY 4.0', ['FJ3372', 'FJ3376']))).toEqual({
    dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0', sourceIds: ['FJ3372', 'FJ3376'],
  });
  // Any other pairing fails, naming the dataset's own licence.
  expect(() => model(at('VHF CT', 'ct-segmentation', 'CC BY 4.0', ['TotalSegmentator:rib_left_1']))).toThrow(
    'VF0001: licence "CC BY 4.0" is not VHF CT\'s (NLM Terms and Conditions)',
  );
  expect(() => model(at('BodyParts3D 4.0', 'template-fit', 'NLM Terms and Conditions', ['FJ3372']))).toThrow(
    'VF0001: licence "NLM Terms and Conditions" is not BodyParts3D 4.0\'s (CC BY 4.0)',
  );
  expect(() => model(at('HuBMAP VH_F v1.10', 'registered-mesh', 'NLM Terms and Conditions', ['VH_F_sacrum']))).toThrow(/is not HuBMAP VH_F v1\.10's \(CC BY 4\.0\)/);
  // A dataset's bones are made only by its methods: BodyParts3D's are fitted templates, HuBMAP's registered meshes.
  expect(() => model(at('BodyParts3D 4.0', 'ct-segmentation', 'CC BY 4.0', ['FJ3372']))).toThrow(
    'VF0001: method "ct-segmentation" is not one of BodyParts3D 4.0\'s (template-fit)',
  );
  expect(() => model(at('HuBMAP VH_F v1.10', 'template-fit', 'CC BY 4.0', ['VH_F_sacrum']))).toThrow(/method "template-fit" is not one of HuBMAP/);
  expect(() => model(at('VHF CT', 'registered-mesh', 'NLM Terms and Conditions', ['TotalSegmentator:rib_left_1']))).toThrow(/method "registered-mesh" is not one of VHF CT's/);
  // And its source ids are its own: a BodyParts3D file id is not a CT class, nor a File ID a source id.
  expect(() => model(at('VHF CT', 'ct-segmentation', 'NLM Terms and Conditions', ['FJ3372']))).toThrow('VF0001: source id "FJ3372" is not a VHF CT id');
  expect(() => model(at('BodyParts3D 4.0', 'template-fit', 'CC BY 4.0', ['VF0105']))).toThrow('VF0001: source id "VF0105" is not a BodyParts3D 4.0 id');
  expect(() => model(at('VHF CT', 'ct-segmentation', 'NLM Terms and Conditions', ['rib_left_1']))).toThrow(/source id "rib_left_1"/);
});

const box = (min: [number, number, number], max: [number, number, number]) => ({ min, max });

test('the female placement centres her own box in x and z and stands her lowest bone the sole thickness above y = 0', () => {
  const boxes = [box([-0.2, 0.05, -0.1], [0.1, 0.9, 0.05]), box([0.0, 0.02, -0.05], [0.3, 1.6, 0.2])];
  const sole = 0.0096;
  const { offset } = femalePlacement(boxes, sole);
  const moved = boxes.map((b) => ({ min: b.min.map((v, a) => v + offset[a]!), max: b.max.map((v, a) => v + offset[a]!) }));
  const min = [0, 1, 2].map((a) => Math.min(...moved.map((b) => b.min[a]!)));
  const max = [0, 1, 2].map((a) => Math.max(...moved.map((b) => b.max[a]!)));
  // Her union box, grown down to the floor by the sole, has its min y at 0 and is centred in x and z.
  expect(min[1]! - sole).toBeCloseTo(0, 12);
  expect(min[0]! + max[0]!).toBeCloseTo(0, 12);
  expect(min[2]! + max[2]!).toBeCloseTo(0, 12);
  expect(() => femalePlacement(boxes, -0.001)).toThrow('the sole thickness must be a number >= 0, got -0.001');
});

/** A mesh whose vertices sit at the heights `ys` (metres). */
const atHeights = (fileId: string, ys: number[]): ObjMesh => ({
  fileId, conceptId: fileId, name: fileId, positions: Float32Array.from(ys.flatMap((y) => [0, y, 0])),
  normals: new Float32Array(ys.length * 3), indices: new Uint32Array(),
});

test('soleThickness: the male skin\'s soles up to his lowest calcaneus point', () => {
  // Float32 positions, as read from the OBJ files: close to 9.5 mm within a micrometre.
  const skin = atHeights('FJ2810', [-0.078, 1.6]);
  expect(soleThickness(skin, [atHeights('FJ3360', [-0.0685, -0.03]), atHeights('FJ3256', [-0.0684, 0])])).toBeCloseTo(0.0095, 6);
  expect(() => soleThickness(skin, [])).toThrow('soleThickness: no calcaneus mesh');
  expect(() => soleThickness(skin, [atHeights('FJ3360', [-0.08])])).toThrow(/^soleThickness: the calcaneus reaches below the skin's soles/);
});

// The whole source as the build loads it: the mapping checked against the meshes, the manifest and the curation.
const curation: Curation = {
  groups: [{ id: 'FMA23881', name: 'Skeleton', parentId: null }],
  parts: [
    { id: 'FMA20229', name: 'Coccyx', kind: 'bone', side: 'midline', region: 'Vertebral column', groupId: 'FMA23881', standardBoneId: 'FMA20229', maleMeshIds: [], idOverrideReason: null },
    { id: 'variant:sixth-lumbar-vertebra', name: 'Sixth lumbar vertebra', kind: 'bone', side: 'midline', region: 'Vertebral column', groupId: 'FMA23881', standardBoneId: null, maleMeshIds: [], idOverrideReason: null, variant: true },
    { id: 'FMA24474', name: 'Right femur', kind: 'bone', side: 'right', region: 'Lower limb', groupId: 'FMA23881', standardBoneId: 'FMA24474', maleMeshIds: ['FJ3365'], idOverrideReason: null },
    { id: 'FMA24475', name: 'Left femur', kind: 'bone', side: 'left', region: 'Lower limb', groupId: 'FMA23881', standardBoneId: 'FMA24475', maleMeshIds: ['FJ3259'], idOverrideReason: null },
  ],
};
const rows = [
  { partId: 'FMA24474', meshIds: ['VF0001'] },
  { partId: 'FMA24475', meshIds: ['VF0002'] },
  { partId: 'variant:sixth-lumbar-vertebra', meshIds: ['VF0003'] },
];

test('loadFemaleSkeleton: her parts in curation order, their models, the parts she lacks, and her placement', async () => {
  const dir = await unzipped();
  const sole = 0.01;
  const f = await loadFemaleSkeleton(curation, sole, { dir, rows });
  expect(f.parts.map((p) => [p.id, p.meshes.map((m) => m.fileId)])).toEqual([
    ['variant:sixth-lumbar-vertebra', ['VF0003']],
    ['FMA24474', ['VF0001']],
    ['FMA24475', ['VF0002']],
  ]);
  expect(f.models.get('FMA24475')).toEqual({ dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_F_femur_L'] });
  expect([...f.models.keys()]).toEqual(['variant:sixth-lumbar-vertebra', 'FMA24474', 'FMA24475']);
  expect(f.meshes).toBe(3);
  expect(f.missing).toEqual(['FMA20229']);
  // The femurs' bases (z 400 mm) are her lowest points; the first in curation order is named.
  expect(f.lowestPartId).toBe('FMA24474');
  expect(f.soleM).toBe(sole);
  // x from -100 to 110 mm, z from -40 to 10 mm (z = -y), centred; her lowest point at the sole thickness.
  expect(f.offset[0]).toBeCloseTo(-0.005, 6);
  expect(f.offset[1]).toBeCloseTo(-0.4 + sole, 6);
  expect(f.offset[2]).toBeCloseTo(0.015, 6);
});

test('loadFemaleSkeleton: the mapping must name curation parts and exactly the meshes the source has; the manifest must match the meshes', async () => {
  const dir = await unzipped();
  const load = (r: typeof rows, d = dir) => loadFemaleSkeleton(curation, 0.01, { dir: d, rows: r });
  await expect(load([...rows, { partId: 'FMA99999', meshIds: ['VF0009'] }])).rejects.toThrow(`${FEMALE_MESHES_FILE}: FMA99999 is not a skeleton part`);
  await expect(load([rows[0]!, { partId: 'FMA24475', meshIds: ['VF0002', 'VF0009'] }, rows[2]!])).rejects.toThrow(
    `FMA24475: ${FEMALE_MESHES_FILE} lists VF0002 VF0009, the source has VF0002`,
  );
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, VF0002: { ...manifest.VF0002, part_id: 'FMA24474' } }));
  await expect(load(rows)).rejects.toThrow('manifest.json: VF0002 is FMA24474, its OBJ file says FMA24475');
  const { VF0002: _dropped, ...rest } = manifest;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(rest));
  await expect(load(rows)).rejects.toThrow('manifest.json lists VF0001 VF0003, the OBJ files are VF0001 VF0002 VF0003');
});

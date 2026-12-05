import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { bp3dObjDir } from '../src/fetch.js';
import { findDuplicateMeshes, geometryHash, scanMeshes, scanObj } from '../src/mesh-hash.js';
import { readMeshHeaders } from '../src/obj.js';

/** Real BodyParts3D header excerpts with synthetic geometry (each file says so); FJ2013/FJ1846 and FJ2772/FJ3201 share theirs. */
const fixtureDir = fileURLToPath(new URL('./fixtures/layer-objs/', import.meta.url));
const fixtureIds = readdirSync(fixtureDir).filter((f) => f.endsWith('.obj')).map((f) => f.slice(0, -4));
const hasCache = existsSync(new URL('../.cache/bp3d-isa-obj', import.meta.url));
const tempCache = () => join(mkdtempSync(join(tmpdir(), 'mesh-hash-')), 'mesh-hashes.json');

// Synthetic OBJ texts.
const obj = (header: string, x = '0') => `${header}v ${x} 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nvn 0 0 1\nvn 0 0 1\ng grp1\nusemtl mtl1\nf 1//1 2//2 3//3\n`;

test('geometryHash ignores header comments and changes with any vertex', () => {
  const a = obj('#\n# File ID : FJ1\n# Concept ID : FMA1\n#\n');
  const b = obj('# File ID : FJ2\n# English name : Other\n');
  expect(geometryHash(a)).toMatch(/^[0-9a-f]{64}$/);
  expect(geometryHash(b)).toBe(geometryHash(a));
  expect(geometryHash(a.replace(/\n/g, '\r\n'))).toBe(geometryHash(a)); // line endings are not geometry
  expect(geometryHash(obj('# File ID : FJ1\n', '0.5'))).not.toBe(geometryHash(a));
  expect(geometryHash(a.replace('f 1//1 2//2 3//3', 'f 1//1 3//3 2//2'))).not.toBe(geometryHash(a));
  expect(geometryHash(a.replace('vn 0 0 1\ng', 'vn 0 1 0\ng'))).not.toBe(geometryHash(a));
});

test('geometryHash throws on an OBJ with no vertex lines', () => {
  expect(() => geometryHash('# File ID : FJ1\n', 'FJ1')).toThrow('FJ1: no geometry lines');
});

test('findDuplicateMeshes treats a malformed cache as a miss and rejects an OBJ with no geometry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-hash-objs-'));
  cpSync(fixtureDir, dir, { recursive: true });
  const bad = (root: unknown) => {
    const cachePath = tempCache();
    writeFileSync(cachePath, JSON.stringify(root));
    return cachePath;
  };
  for (const root of [null, 5, 'x', [], { version: 1, files: null }, { version: 1, files: [] }]) {
    expect([...(await findDuplicateMeshes(dir, fixtureIds, { cachePath: bad(root) })).keys()]).toEqual(['FJ1846', 'FJ2772']);
  }
  // An entry without a string hash is a miss: the file is hashed again (and the entry rewritten).
  const probe = join(dir, 'FJ2013.obj');
  const { size, mtimeMs } = statSync(probe);
  const entries = Object.fromEntries(fixtureIds.map((id) => [join(dir, `${id}.obj`), { size: statSync(join(dir, `${id}.obj`)).size, mtimeMs: statSync(join(dir, `${id}.obj`)).mtimeMs }]));
  const cachePath = bad({ version: 1, files: { ...entries, [probe]: { size, mtimeMs, hash: 7 } } });
  expect([...(await findDuplicateMeshes(dir, fixtureIds, { cachePath })).keys()]).toEqual(['FJ1846', 'FJ2772']);
  expect(typeof JSON.parse(readFileSync(cachePath, 'utf8')).files[probe].hash).toBe('string');

  writeFileSync(join(dir, 'FJ9999.obj'), '# File ID : FJ9999\n');
  await expect(findDuplicateMeshes(dir, ['FJ9999'], { cachePath: tempCache() })).rejects.toThrow('FJ9999: no geometry lines');
});

test('findDuplicateMeshes groups identical geometry under the lowest FJ id', async () => {
  const dups = await findDuplicateMeshes(fixtureDir, fixtureIds, { cachePath: tempCache() });
  expect([...dups]).toEqual([
    ['FJ1846', ['FJ2013']],
    ['FJ2772', ['FJ3201']],
  ]);
  // Only the meshes asked about are compared.
  expect([...(await findDuplicateMeshes(fixtureDir, ['FJ2013', 'FJ1853', 'FJ3201'], { cachePath: tempCache() }))]).toEqual([]);
});

test('findDuplicateMeshes reuses cached hashes while size and mtime are unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-hash-objs-'));
  cpSync(fixtureDir, dir, { recursive: true });
  const T = 1_700_000_000; // whole seconds: the mtime round-trips exactly
  for (const id of fixtureIds) utimesSync(join(dir, `${id}.obj`), T, T);
  const cachePath = tempCache();
  expect([...(await findDuplicateMeshes(dir, fixtureIds, { cachePath })).keys()]).toEqual(['FJ1846', 'FJ2772']);
  const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
  expect(Object.keys(cache.files)).toHaveLength(fixtureIds.length);

  // Same size, same mtime, different geometry: the cached hash is used, so FJ2013 still looks like a duplicate.
  const file = join(dir, 'FJ2013.obj');
  writeFileSync(file, readFileSync(file, 'utf8').replace('\nv 1 0 0\n', '\nv 9 0 0\n'));
  utimesSync(file, T, T);
  expect([...(await findDuplicateMeshes(dir, fixtureIds, { cachePath })).keys()]).toEqual(['FJ1846', 'FJ2772']);

  // A new mtime invalidates the entry: the file is hashed again.
  utimesSync(file, T + 1, T + 1);
  expect([...(await findDuplicateMeshes(dir, fixtureIds, { cachePath })).keys()]).toEqual(['FJ2772']);
});

test('scanObj: the centroid is the mean vertex, from BodyParts3D mm to metres, Y-up', () => {
  // Synthetic: vertices (0,0,0), (3000,0,0), (0,6000,9000) mm; mean (1000, 2000, 3000) mm -> (x, z, -y) / 1000.
  const text = '# File ID : FJ1\nv 0 0 0\nv 3000 0 0\nv 0 6000 9000\nvn 0 0 1\nf 1//1 2//1 3//1\n';
  const { centroid, hash } = scanObj(text);
  expect(centroid[0]).toBeCloseTo(1, 12);
  expect(centroid[1]).toBeCloseTo(3, 12);
  expect(centroid[2]).toBeCloseTo(-2, 12);
  expect(hash).toBe(geometryHash(text));
});

test('scanObj: the lowest vertex in glTF space (least BodyParts3D z), the first one when several share the height', () => {
  // Synthetic: BodyParts3D z is up, so (1000, 2000, -500) and (4000, 0, -500) mm are the lowest; the first one wins.
  const text = '# File ID : FJ1\nv 0 0 0\nv 1000 2000 -500\nv 4000 0 -500\nv 0 6000 9000\nvn 0 0 1\nf 1//1 2//1 3//1\n';
  const { lowest } = scanObj(text);
  expect(lowest[0]).toBeCloseTo(1, 12);
  expect(lowest[1]).toBeCloseTo(-0.5, 12);
  expect(lowest[2]).toBeCloseTo(-2, 12);
});

test('scanMeshes: centroids round-trip through the cache; an entry without a centroid triple is recomputed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-hash-objs-'));
  cpSync(fixtureDir, dir, { recursive: true });
  const cachePath = tempCache();
  const first = await scanMeshes(dir, fixtureIds, { cachePath });
  expect([...first.centroids.keys()].sort()).toEqual([...fixtureIds].sort());
  const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
  const probe = join(dir, 'FJ2013.obj');
  expect(cache.files[probe].centroid).toEqual(first.centroids.get('FJ2013'));

  // A cached centroid is used as it is while size and mtime are unchanged (made-up here to show it is not recomputed).
  cache.files[probe].centroid = [7, 8, 9];
  writeFileSync(cachePath, JSON.stringify(cache));
  expect((await scanMeshes(dir, fixtureIds, { cachePath })).centroids.get('FJ2013')).toEqual([7, 8, 9]);

  // Without a numeric triple (missing, short, or not numbers) the file is read again.
  for (const bad of [undefined, [1, 2], ['a', 'b', 'c'], null]) {
    const c = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (bad === undefined) delete c.files[probe].centroid;
    else c.files[probe].centroid = bad;
    writeFileSync(cachePath, JSON.stringify(c));
    const again = await scanMeshes(dir, fixtureIds, { cachePath });
    expect(again.centroids.get('FJ2013')).toEqual(first.centroids.get('FJ2013'));
    expect(JSON.parse(readFileSync(cachePath, 'utf8')).files[probe].centroid).toEqual(first.centroids.get('FJ2013'));
  }
  // A cache from before centroids existed (hash only) is a miss for every file.
  const old = tempCache();
  writeFileSync(old, JSON.stringify({ version: 1, files: Object.fromEntries(Object.entries(cache.files).map(([f, e]) => [f, { ...(e as object), centroid: undefined }])) }));
  expect((await scanMeshes(dir, fixtureIds, { cachePath: old })).centroids.get('FJ2013')).toEqual(first.centroids.get('FJ2013'));
});

test('scanMeshes: lowest vertices round-trip through the cache; a cache from before they existed is a miss', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-hash-objs-'));
  cpSync(fixtureDir, dir, { recursive: true });
  const cachePath = tempCache();
  const first = await scanMeshes(dir, fixtureIds, { cachePath });
  expect([...first.lowest.keys()].sort()).toEqual([...fixtureIds].sort());
  const probe = join(dir, 'FJ2013.obj');
  expect(first.lowest.get('FJ2013')).toEqual(scanObj(readFileSync(probe, 'utf8')).lowest);
  const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
  expect(cache.files[probe].lowest).toEqual(first.lowest.get('FJ2013'));
  // Used as it is while size and mtime are unchanged (made-up here to show it is not recomputed).
  cache.files[probe].lowest = [7, 8, 9];
  writeFileSync(cachePath, JSON.stringify(cache));
  expect((await scanMeshes(dir, fixtureIds, { cachePath })).lowest.get('FJ2013')).toEqual([7, 8, 9]);
  // An entry without one (as every entry written before Task 7) is read again.
  delete cache.files[probe].lowest;
  writeFileSync(cachePath, JSON.stringify(cache));
  expect((await scanMeshes(dir, fixtureIds, { cachePath })).lowest.get('FJ2013')).toEqual(first.lowest.get('FJ2013'));
  expect(JSON.parse(readFileSync(cachePath, 'utf8')).files[probe].lowest).toEqual(first.lowest.get('FJ2013'));
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them. Uses the default hash cache.
test.skipIf(!hasCache)('real data: the hyoid meshes FJ2772 and FJ3201 are duplicates', async () => {
  const objDir = await bp3dObjDir();
  const ids = [...(await readMeshHeaders(objDir)).keys()];
  const dups = await findDuplicateMeshes(objDir, ids);
  const hyoid = [...dups].find(([canonical, others]) => [canonical, ...others].includes('FJ3201'));
  expect(hyoid).toBeDefined();
  expect(new Set([hyoid![0], ...hyoid![1]])).toEqual(new Set(['FJ2772', 'FJ3201']));
  // Five byte-identical pairs in BodyParts3D 4.0: the hyoid, the cricoid cartilage, the celiac artery and two hepatic artery branches.
  expect(dups.size).toBe(5);
}, 300_000);

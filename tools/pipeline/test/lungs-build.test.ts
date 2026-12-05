// The lungs in the build (Task 6): the inputs the fit and the gates read (ruling C21), the cache of the fitted lobes
// (ruling C19), and the step that fits or loads them and runs the gates before anything is written.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Vec3 } from '../src/glb.js';
import { lungFitKey, lungSourceText, readLungFitCache, writeLungFitCache, type FittedLungs } from '../src/lungs/cache.js';
import { checkLungs, LUNG_GATES, type LungCheckInput } from '../src/lungs/checks.js';
import { AIRWAY_PAIRS, FIT_METHOD_VERSION, fitLungs } from '../src/lungs/fit.js';
import { DIAPHRAGM_PART, HEART_WALLS, isRib, isSegmentalTree, lungInputMeshIds, lungInputParts, readLungInputs, type LungSourceRows } from '../src/lungs/inputs.js';
import { prepareLungs } from '../src/lungs/prepare.js';
import type { ObjMesh } from '../src/obj.js';
import { box, permuted, syntheticLungs } from './synthetic-lungs.js';

// ---------------------------------------------------------------- the inputs (ruling C21)

/** Synthetic rows in the shape of the layer lists: two trees per side, two ribs and a costal cartilage, the heart walls, the diaphragm. */
const ROWS: LungSourceRows = {
  organs: [
    { name: 'Right apical segmental bronchial tree', side: 'right', maleMeshIds: ['FJ11', 'FJ12'] },
    { name: 'Lateral segmental bronchial tree', side: 'right', maleMeshIds: ['FJ13'] },
    { name: 'Left apical segmental bronchial tree', side: 'left', maleMeshIds: ['FJ21'] },
    { name: 'Superior lingular bronchial tree', side: 'left', maleMeshIds: ['FJ22'] },
    { name: 'Right main bronchus', side: 'right', maleMeshIds: ['FJ30'] },
    { name: 'Wall of left atrium', side: 'midline', maleMeshIds: ['FJ41'] },
    { name: 'Wall of right atrium', side: 'midline', maleMeshIds: ['FJ42'] },
    { name: 'Wall of ventricle', side: 'midline', maleMeshIds: ['FJ43'] },
    { name: 'Upper lobe of right lung', side: 'right', maleMeshIds: ['hubmap:VH_M_lungs_R_upper_lobe'] },
  ],
  muscles: [
    { id: 'FMA13295', name: 'Diaphragm', maleMeshIds: ['FJ50'] },
    { id: 'FMA9', name: 'Right ribcage muscle', maleMeshIds: ['FJ51'] },
  ],
  skeleton: [
    { name: 'Right first rib', maleMeshIds: ['FJ61'] },
    { name: 'Left first rib', maleMeshIds: ['FJ62'] },
    { name: 'Right first costal cartilage', maleMeshIds: ['FJ63'] },
    { name: 'Sternum', maleMeshIds: ['FJ64'] },
  ],
};

test('ruling C21: the lung inputs are defined once: segmental trees by side, ribs by the word "rib", three heart walls, the diaphragm FMA13295', () => {
  expect(HEART_WALLS).toEqual(['Wall of left atrium', 'Wall of right atrium', 'Wall of ventricle']);
  expect(DIAPHRAGM_PART).toBe('FMA13295');
  expect(isRib('Right eighth rib')).toBe(true);
  expect(isRib('Right first costal cartilage')).toBe(false);
  expect(isRib('Ribcage')).toBe(false);
  expect(isSegmentalTree('Superior lingular bronchial tree')).toBe(true);
  expect(isSegmentalTree('Right main bronchus')).toBe(false);

  const parts = lungInputParts(ROWS);
  expect(parts).toEqual({
    trees: [
      { name: 'Right apical segmental bronchial tree', side: 'right', meshIds: ['FJ11', 'FJ12'] },
      { name: 'Lateral segmental bronchial tree', side: 'right', meshIds: ['FJ13'] },
      { name: 'Left apical segmental bronchial tree', side: 'left', meshIds: ['FJ21'] },
      { name: 'Superior lingular bronchial tree', side: 'left', meshIds: ['FJ22'] },
    ],
    ribs: [{ name: 'Right first rib', meshIds: ['FJ61'] }, { name: 'Left first rib', meshIds: ['FJ62'] }],
    heart: [
      { name: 'Wall of left atrium', meshIds: ['FJ41'] }, { name: 'Wall of right atrium', meshIds: ['FJ42'] }, { name: 'Wall of ventricle', meshIds: ['FJ43'] },
    ],
    diaphragm: { name: 'Diaphragm', meshIds: ['FJ50'] },
  });
  expect(lungInputMeshIds(parts)).toEqual(['FJ11', 'FJ12', 'FJ13', 'FJ21', 'FJ22', 'FJ41', 'FJ42', 'FJ43', 'FJ50', 'FJ61', 'FJ62']);

  // Each input must be there.
  const without = (layer: keyof LungSourceRows, name: string): LungSourceRows => ({ ...ROWS, [layer]: ROWS[layer].filter((r) => r.name !== name) });
  expect(() => lungInputParts(without('organs', 'Wall of ventricle'))).toThrow(/heart wall "Wall of ventricle"/);
  expect(() => lungInputParts(without('muscles', 'Diaphragm'))).toThrow(/diaphragm FMA13295/);
  expect(() => lungInputParts({ ...ROWS, skeleton: [] })).toThrow(/no ribs/);
  expect(() => lungInputParts({ ...ROWS, organs: ROWS.organs.filter((r) => !/^(Left|Superior)/.test(r.name)) })).toThrow(/no left segmental/);
  const unsided = { ...ROWS, organs: ROWS.organs.map((r) => (r.name.startsWith('Lateral') ? { ...r, side: 'midline' } : r)) };
  expect(() => lungInputParts(unsided)).toThrow(/Lateral segmental bronchial tree has side midline/);
});

// ---------------------------------------------------------------- the cache key and the cache (ruling C19)

const PARTS = lungInputParts(ROWS);
const HASHES = new Map(lungInputMeshIds(PARTS).map((id) => [id, `hash-of-${id}`]));
const SHA = 'bba95516fa993ac45c3b1c53f32b58d97232ffd78ae56397e5a2589c6ce4903d';

test('ruling C19: the cache key is the HuBMAP sha256, the input meshes\' content by role, and the fit-method version; order does not count', () => {
  const key = lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: HASHES });
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: HASHES, version: FIT_METHOD_VERSION })).toBe(key);

  // The same content in another order: the same key.
  const reversed = {
    trees: [...PARTS.trees].reverse().map((t) => ({ ...t, meshIds: [...t.meshIds].reverse() })),
    ribs: [...PARTS.ribs].reverse(), heart: [...PARTS.heart].reverse(), diaphragm: PARTS.diaphragm,
  };
  expect(lungFitKey({ hubmapSha256: SHA, parts: reversed, hashes: new Map([...HASHES].reverse()) })).toBe(key);

  // Anything else changes it: a mesh's content, the HuBMAP file, the method, a mesh moved to another role or tree,
  // a tree's side.
  const differs = (k: string) => expect(k).not.toBe(key);
  differs(lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: new Map([...HASHES, ['FJ61', 'other']]) }));
  differs(lungFitKey({ hubmapSha256: SHA.replace('b', 'c'), parts: PARTS, hashes: HASHES }));
  differs(lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: HASHES, version: FIT_METHOD_VERSION + 1 }));
  // Ruling C36: the gates, the airway pairs and the text of the lungs code are in the key, so a change refits without a version bump.
  differs(lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: HASHES, gates: { ...LUNG_GATES, penetration: LUNG_GATES.penetration + 0.001 } }));
  differs(lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: HASHES, airwayPairs: AIRWAY_PAIRS.slice(1) }));
  differs(lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: HASHES, sources: `${lungSourceText()} // edited` }));
  expect(lungSourceText()).toContain('export function lungFitKey');
  expect(lungSourceText()).toContain('export function fitLungs');
  differs(lungFitKey({ hubmapSha256: SHA, parts: { ...PARTS, ribs: [...PARTS.ribs, { name: 'x', meshIds: ['FJ50'] }], diaphragm: { name: 'Diaphragm', meshIds: [] } }, hashes: HASHES }));
  const moved = PARTS.trees.map((t, i) => (i === 0 ? { ...t, meshIds: ['FJ11'] } : i === 1 ? { ...t, meshIds: ['FJ12', 'FJ13'] } : t));
  differs(lungFitKey({ hubmapSha256: SHA, parts: { ...PARTS, trees: moved }, hashes: HASHES }));
  differs(lungFitKey({ hubmapSha256: SHA, parts: { ...PARTS, trees: PARTS.trees.map((t, i) => (i === 1 ? { ...t, side: 'left' as const } : t)) }, hashes: HASHES }));
  // A mesh with no hash is an error, not a key.
  expect(() => lungFitKey({ hubmapSha256: SHA, parts: PARTS, hashes: new Map() })).toThrow(/no hash for FJ11/);
});

/** Fitted synthetic lobes: the real fit on the synthetic lung. */
function syntheticFit(): FittedLungs & { input: LungCheckInput } {
  const { lung, trees, input } = syntheticLungs();
  const { lobes, fits } = fitLungs(lung, trees, input);
  return { lobes, fits, sourceIds: new Map([...lung.lobes].map(([id, l]) => [id, l.sourceIds])), input };
}
const tempFile = (name: string) => join(mkdtempSync(join(tmpdir(), 'lung-fit-')), name);
const sameLobes = (a: Map<string, ObjMesh>, b: Map<string, ObjMesh>) => {
  expect([...b.keys()]).toEqual([...a.keys()]);
  for (const [id, m] of a) {
    const n = b.get(id)!;
    expect([n.fileId, n.conceptId, n.name]).toEqual([m.fileId, m.conceptId, m.name]);
    for (const k of ['positions', 'normals', 'indices'] as const) expect(Buffer.from(n[k].buffer).equals(Buffer.from(m[k].buffer)), `${id} ${k}`).toBe(true);
  }
};

test('ruling C19: a cache entry gives back the fitted lobes exactly; a missing, corrupt or other-key entry is a miss', async () => {
  const fit = syntheticFit();
  const path = tempFile('lung-fit.json');
  expect(await readLungFitCache(path, 'k1')).toBeUndefined(); // no file
  await writeLungFitCache(path, 'k1', fit);
  const back = await readLungFitCache(path, 'k1');
  expect(back).toBeDefined();
  sameLobes(fit.lobes, back!.lobes);
  expect(back!.sourceIds).toEqual(fit.sourceIds);
  expect(back!.fits).toEqual(fit.fits);
  expect(await readLungFitCache(path, 'k2')).toBeUndefined(); // another key

  const text = readFileSync(path, 'utf8');
  const corrupt = async (t: string) => {
    writeFileSync(path, t);
    return readLungFitCache(path, 'k1');
  };
  expect(await corrupt(text.slice(0, text.length / 2))).toBeUndefined(); // truncated
  expect(await corrupt('')).toBeUndefined();
  expect(await corrupt('null')).toBeUndefined();
  expect(await corrupt('[1, 2]')).toBeUndefined();
  // One base64 character changed inside the lobes: the entry's checksum no longer matches.
  const at = text.indexOf('"positions":"') + 20;
  expect(await corrupt(text.slice(0, at) + (text[at] === 'A' ? 'B' : 'A') + text.slice(at + 1))).toBeUndefined();
  // Well-formed JSON of the wrong shape, with a matching checksum, is a miss too.
  const entry = JSON.parse(text);
  expect(await corrupt(JSON.stringify({ ...entry, version: 999 }))).toBeUndefined();
  expect(await corrupt(text)).toBeDefined();
});

// ---------------------------------------------------------------- prepareLungs over synthetic OBJ files

/** `m` (glTF space, metres) as a BodyParts3D OBJ (millimetres, Z up: (x, y, z) m → (1000x, −1000z, 1000y) mm). */
function objText(id: string, m: ObjMesh): string {
  const lines = [`# File ID : ${id}`, `# Concept ID : FMA0`, `# English name : ${id}`];
  for (let i = 0; i < m.positions.length; i += 3) lines.push(`v ${m.positions[i]! * 1000} ${-m.positions[i + 2]! * 1000} ${m.positions[i + 1]! * 1000}`);
  for (let i = 0; i < m.positions.length; i += 3) lines.push('vn 0 0 1');
  for (let t = 0; t < m.indices.length; t += 3) lines.push(`f ${[0, 1, 2].map((k) => `${m.indices[t + k]! + 1}//${m.indices[t + k]! + 1}`).join(' ')}`);
  return `${lines.join('\n')}\n`;
}
/** Points as a mesh of one tiny triangle each (an OBJ needs faces only to be a mesh; the gates read vertices). */
function pointMesh(points: Vec3[]): ObjMesh {
  const positions = Float32Array.from(points.flat());
  return { fileId: 'p', conceptId: 'p', name: 'p', positions, normals: new Float32Array(positions.length), indices: Uint32Array.from(points.flatMap((_, i) => [i, i, i])) };
}

/** The synthetic body as BodyParts3D OBJ files in a fresh directory, and the rows that name them. */
function syntheticBody(): { objDir: string; rows: LungSourceRows; fitted: ReturnType<typeof syntheticLungs> } {
  const fitted = syntheticLungs();
  const objDir = mkdtempSync(join(tmpdir(), 'lung-objs-'));
  const organs: { name: string; side: string; maleMeshIds: string[] }[] = [];
  let n = 1000;
  const write = (m: ObjMesh) => {
    const id = `FJ${n++}`;
    writeFileSync(join(objDir, `${id}.obj`), objText(id, m));
    return id;
  };
  for (const p of AIRWAY_PAIRS) organs.push({ name: p.bp3d, side: p.side, maleMeshIds: fitted.trees.get(p.bp3d)!.map(write) });
  const { input } = fitted;
  const heart = [input.heart.slice(0, 48), input.heart.slice(48, 96), input.heart.slice(96)].map((pts) => write(pointMesh(pts)));
  HEART_WALLS.forEach((name, i) => organs.push({ name, side: 'midline', maleMeshIds: [heart[i]!] }));
  const half = input.ribs.length / 2;
  const rows: LungSourceRows = {
    organs,
    muscles: [{ id: DIAPHRAGM_PART, name: 'Diaphragm', maleMeshIds: [write(pointMesh(input.diaphragm))] }],
    skeleton: [
      { name: 'Right first rib', maleMeshIds: [write(pointMesh(input.ribs.slice(0, half)))] },
      { name: 'Left first rib', maleMeshIds: [write(pointMesh(input.ribs.slice(half)))] },
      { name: 'Right first costal cartilage', maleMeshIds: [write(box('cc', [-0.5, 0, 0], [-0.4, 0.1, 0.1]))] },
    ],
  };
  return { objDir, rows, fitted };
}

test('readLungInputs reads the trees by FMA label and the gate points, in glTF space before the offset', async () => {
  const { objDir, rows, fitted } = syntheticBody();
  const { trees, input } = await readLungInputs(objDir, lungInputParts(rows));
  expect([...trees.keys()]).toEqual(AIRWAY_PAIRS.map((p) => p.bp3d));
  const near = (a: Vec3[], b: Vec3[]) => {
    expect(a).toHaveLength(b.length);
    a.forEach((p, i) => p.forEach((x, k) => expect(x).toBeCloseTo(b[i]![k]!, 6)));
  };
  near(input.airway.right, fitted.input.airway.right);
  near(input.ribs, fitted.input.ribs);
  near(input.heart, fitted.input.heart);
  near(input.diaphragm, fitted.input.diaphragm);
});

test('ruling C19: prepareLungs fits on a miss and caches; a hit gives the same lobes without fitting; a corrupt entry refits; the gates run every time', async () => {
  const { objDir, rows, fitted } = syntheticBody();
  const cachePath = tempFile('lung-fit.json');
  const meshHashCachePath = tempFile('mesh-hashes.json');
  let fits = 0;
  const fit = async (trees: ReadonlyMap<string, ObjMesh[]>, input: LungCheckInput): Promise<FittedLungs> => {
    fits++;
    const { lobes, fits: sides } = fitLungs(fitted.lung, trees, input);
    return { lobes, fits: sides, sourceIds: new Map([...fitted.lung.lobes].map(([id, l]) => [id, l.sourceIds])) };
  };
  // Lenient gates: the synthetic lungs are not built to pass the real ones.
  const gates = { airwayInside: 0, penetration: 1 };
  const options = { objDir, rows, cachePath, meshHashCachePath, fit, gates };

  const first = await prepareLungs(options);
  expect([fits, first.cached]).toEqual([1, false]);
  expect(first.key).toMatch(/^[0-9a-f]{64}$/);
  const parts = lungInputParts(rows);
  const { input } = await readLungInputs(objDir, parts);
  expect(first.checks).toEqual(checkLungs(first.lobes, input, gates));
  expect(first.checks.map((c) => c.pass)).toEqual([true, true]);

  const second = await prepareLungs(options);
  expect([fits, second.cached, second.key]).toEqual([1, true, first.key]);
  sameLobes(first.lobes, second.lobes);
  expect(second.checks).toEqual(first.checks);
  expect(second.fits).toEqual(first.fits);

  // The rows in another order: the same key, still a hit.
  const shuffled: LungSourceRows = { organs: permuted([...rows.organs]), muscles: rows.muscles, skeleton: [...rows.skeleton].reverse() };
  expect(await prepareLungs({ ...options, rows: shuffled })).toMatchObject({ cached: true, key: first.key });
  expect(fits).toBe(1);

  // A corrupt entry is a miss: the lobes are fitted again, to the same result.
  writeFileSync(cachePath, '{"version":1,');
  const third = await prepareLungs(options);
  expect([fits, third.cached]).toEqual([2, false]);
  sameLobes(first.lobes, third.lobes);

  // The gates run on cached lobes too: stricter thresholds fail before anything else happens, naming the numbers.
  await expect(prepareLungs({ ...options, gates: { airwayInside: 1.01, penetration: 1 } })).rejects.toThrow(
    /^lung gates fail \(spec §9\.4\): right airway inside \d\.\d{4} < 1\.01; left airway inside \d\.\d{4} < 1\.01$/,
  );
  expect(fits).toBe(2);
}, 60_000);

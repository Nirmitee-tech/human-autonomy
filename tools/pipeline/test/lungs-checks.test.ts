import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CURATION_DIR, loadCuration, readTable } from '../src/curation.js';
import { bp3dObjDir, fetchSource } from '../src/fetch.js';
import type { Vec3 } from '../src/glb.js';
import { LAYER_PART_COLUMNS } from '../src/layer-curation.js';
import { readPartMeshes } from '../src/layer-input.js';
import { checkLungs, insideFraction, LUNG_GATES, maxPenetration, SurfaceUnion, type LungCheckInput } from '../src/lungs/checks.js';
import { fitLungs, isSegmentalTree } from '../src/lungs/fit.js';
import { readHubmapLung } from '../src/lungs/hubmap.js';
import type { ObjMesh } from '../src/obj.js';

/** A mesh from quads given as 4 corners each (split into 2 triangles, winding kept). */
function quads(id: string, faces: Vec3[][]): ObjMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const p of f) positions.push(...p);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { fileId: id, conceptId: id, name: id, positions: Float32Array.from(positions), normals: new Float32Array(positions.length), indices: Uint32Array.from(indices) };
}
/** The 6 outward-wound faces of the box [lo, hi]^3 shifted by `o`. */
function boxFaces(lo: number, hi: number, o: Vec3 = [0, 0, 0]): Vec3[][] {
  const v = (x: number, y: number, z: number): Vec3 => [x + o[0], y + o[1], z + o[2]];
  const [a, b] = [lo, hi];
  return [
    [v(a, a, a), v(a, b, a), v(b, b, a), v(b, a, a)], // z = lo, normal -z
    [v(a, a, b), v(b, a, b), v(b, b, b), v(a, b, b)], // z = hi, normal +z
    [v(a, a, a), v(b, a, a), v(b, a, b), v(a, a, b)], // y = lo, normal -y
    [v(a, b, a), v(a, b, b), v(b, b, b), v(b, b, a)], // y = hi, normal +y
    [v(a, a, a), v(a, a, b), v(a, b, b), v(a, b, a)], // x = lo, normal -x
    [v(b, a, a), v(b, b, a), v(b, b, b), v(b, a, b)], // x = hi, normal +x
  ];
}
const cube = (id = 'cube', lo = 0, hi = 1, o?: Vec3) => quads(id, boxFaces(lo, hi, o));
/** The same cube as 6 separate open meshes, one per face. */
const cubeFaces = (lo = 0, hi = 1) => boxFaces(lo, hi).map((f, i) => quads(`face${i}`, [f]));

/** A deterministic spread of points strictly inside (margin > 0) or around the unit cube. */
function interior(n: number, margin = 0.01): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const fraction = (k: number) => ((((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1) + 1) % 1);
    const f = (k: number) => margin + (1 - 2 * margin) * fraction(k);
    out.push([f(1), f(2), f(3)]);
  }
  return out;
}
const exterior = (): Vec3[] => [
  [-0.5, 0.5, 0.5], [1.5, 0.5, 0.5], [0.5, -0.2, 0.5], [0.5, 1.3, 0.5], [0.5, 0.5, -0.01], [0.5, 0.5, 1.01],
  [2, 2, 2], [-1, -1, -1], [1.2, 0.3, 0.7], [0.25, 0.75, 1.5],
  // On the lines of the cube's edges and corners, outside: a ray along an axis grazes an edge.
  [2, 1, 1], [-3, 0, 0], [0, 2, 0], [1, 1, -4],
];

test('insideFraction: points inside a unit cube give 1, points outside give 0', () => {
  expect(insideFraction(interior(200), [cube()])).toBe(1);
  expect(insideFraction(exterior(), [cube()])).toBe(0);
});

test('insideFraction: the same holds for a cube built from 6 separate face meshes (open pieces whose union is closed)', () => {
  expect(insideFraction(interior(200), cubeFaces())).toBe(1);
  expect(insideFraction(exterior(), cubeFaces())).toBe(0);
  // Points level with the faces' shared edges (a ray along an axis meets the edge between two pieces).
  expect(insideFraction([[0.5, 0.5, 0.5], [0.25, 0.5, 0.5], [0.5, 0.25, 0.25]], cubeFaces())).toBe(1);
});

test('insideFraction: a piece repeated exactly (same winding) does not flip the test; overlapping shells are both inside', () => {
  const doubled = [...cubeFaces(), cubeFaces()[5]!]; // HuBMAP's lung-level hilum repeats its lobes' hilum pieces
  expect(insideFraction(interior(100), doubled)).toBe(1);
  expect(insideFraction([[-0.5, 0.5, 0.5], [-0.5, 0.25, 0.75], [0.5, 0.5, -2]], doubled)).toBe(0);
  const two = [cube('a'), cube('b', 0, 1, [0.5, 0, 0])];
  expect(insideFraction([[0.75, 0.5, 0.5], [0.25, 0.5, 0.5], [1.25, 0.5, 0.5]], two)).toBe(1);
  expect(insideFraction([[1.75, 0.5, 0.5], [-0.25, 0.5, 0.5]], two)).toBe(0);
});

test('insideFraction needs points', () => {
  expect(() => insideFraction([], [cube()])).toThrow(/no points/);
});

test('maxPenetration: a point 3 mm inside a face reports 0.003; points outside report 0', () => {
  expect(maxPenetration([[0.5, 0.5, 0.997]], [cube()])).toBeCloseTo(0.003, 9);
  expect(maxPenetration([[0.5, 0.5, 0.997], [0.5, 0.5, 0.999]], cubeFaces())).toBeCloseTo(0.003, 9);
  expect(maxPenetration([[0.5, 0.5, 1.2], [3, 3, 3]], [cube()])).toBe(0);
  expect(maxPenetration([], [cube()])).toBe(0);
});

test('depth is to the outer surface of the union: faces with the inside on both sides (fissures) do not count (C17)', () => {
  // Two touching boxes (their shared faces coincide), a point deep inside near the shared face: 0.5 m deep, not 0.01.
  const touching = [cube('a'), cube('b', 0, 1, [1, 0, 0])];
  expect(maxPenetration([[0.99, 0.5, 0.5]], touching)).toBeCloseTo(0.5, 9);
  expect(maxPenetration([[1.01, 0.5, 0.5]], touching)).toBeCloseTo(0.5, 9);
  // Overlapping by 0.1 m, and apart by a 1 mm gap: the same.
  expect(maxPenetration([[0.97, 0.5, 0.5]], [cube('a'), cube('b', 0, 1, [0.9, 0, 0])])).toBeCloseTo(0.5, 9);
  expect(maxPenetration([[0.99, 0.5, 0.5]], [cube('a'), cube('b', 0, 1, [1.001, 0, 0])])).toBeCloseTo(0.5, 9);
  // Near an outer face the depth is still the distance to it.
  expect(maxPenetration([[1.2, 0.5, 0.997]], touching)).toBeCloseTo(0.003, 9);
  // Inside tests are unchanged by the shared faces.
  expect(insideFraction([[0.99, 0.5, 0.5], [1.5, 0.2, 0.8], [1, 0.5, 0.5]], touching)).toBe(1);
});

test('SurfaceUnion.distance is the exact distance to the nearest face, near and far (a finely cut cube)', () => {
  // Each face cut into 20×20 quads, so the distance search has many triangles to skip.
  const faces: Vec3[][] = [];
  for (const f of boxFaces(0, 1)) {
    const [a, b, , d] = f as [Vec3, Vec3, Vec3, Vec3];
    const at = (s: number, t: number): Vec3 => [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * s + (d[k]! - a[k]!) * t) as Vec3;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) faces.push([at(i / 20, j / 20), at((i + 1) / 20, j / 20), at((i + 1) / 20, (j + 1) / 20), at(i / 20, (j + 1) / 20)]);
  }
  const union = new SurfaceUnion([quads('fine', faces)]);
  for (const p of interior(300, 0.001)) {
    expect(union.distance(p)).toBeCloseTo(Math.min(p[0], 1 - p[0], p[1], 1 - p[1], p[2], 1 - p[2]), 6);
  }
  expect(union.distance([0.5, 0.5, 4])).toBeCloseTo(3, 6);
  expect(union.distance([3, 4, 0.5])).toBeCloseTo(Math.hypot(2, 3), 6);
  const { point, distance } = union.closestPoint([0.5, 0.3, 0.02]);
  expect(distance).toBeCloseTo(0.02, 6);
  point.forEach((x, k) => expect(x).toBeCloseTo([0.5, 0.3, 0][k]!, 6));
});

test('checkLungs: per side, the airway inside fraction and the deepest rib, heart and diaphragm points, against the gates', () => {
  // Right lung: two lobes side by side at x 0..1 and 1..2 (a 1 m cube each); left lung: one lobe at x 3..4.
  const lobes = new Map<string, ObjMesh>([
    ['FMA7333', cube('ru')],
    ['FMA7337', cube('rl', 0, 1, [1, 0, 0])],
    ['FMA7370', cube('lu', 0, 1, [3, 0, 0])],
  ]);
  const input: LungCheckInput = {
    airway: { right: [[0.5, 0.5, 0.5], [1.5, 0.5, 0.5], [2.5, 0.5, 0.5]], left: [[3.5, 0.5, 0.5], [3.5, 0.2, 0.8]] },
    ribs: [[1.5, 0.5, 0.996]], // 4 mm into the right lower lobe
    heart: [[3.5, 0.5, 0.99]], // 10 mm into the left lobe
    diaphragm: [[0.5, -0.1, 0.5]],
  };
  const [right, left] = checkLungs(lobes, input);
  expect(right!.side).toBe('right');
  expect(right!.airwayInside).toBeCloseTo(2 / 3, 12);
  expect(right!.ribs).toBeCloseTo(0.004, 6);
  expect([right!.heart, right!.diaphragm]).toEqual([0, 0]);
  expect(right!.pass).toBe(false); // 2/3 < 0.95
  expect(left!.side).toBe('left');
  expect(left!.airwayInside).toBe(1);
  expect(left!.heart).toBeCloseTo(0.01, 6);
  expect(left!.pass).toBe(false); // 10 mm > 5 mm
  expect(LUNG_GATES).toEqual({ airwayInside: 0.95, penetration: 0.005 });

  const ok = checkLungs(lobes, { ...input, airway: { right: [[0.5, 0.5, 0.5]], left: [[3.5, 0.5, 0.5]] }, heart: [] });
  expect(ok.map((c) => c.pass)).toEqual([true, true]);
  expect(() => checkLungs(new Map([['FMA7333', cube()]]), input)).toThrow(/left/);
  expect(() => checkLungs(new Map([...lobes, ['FMA9999', cube()]]), input)).toThrow(/FMA9999/);
});

// ---------------------------------------------------------------- real data

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/hubmap-lung-male'].every((d) => existsSync(new URL(d, import.meta.url)));

/** The BodyParts3D parts the lung checks read, from the committed lists, in glTF space before the offset. */
async function bp3dLungInputs() {
  const objDir = await bp3dObjDir();
  const organs = readTable(readFileSync(join(CURATION_DIR, 'organs-parts.csv'), 'utf8'), LAYER_PART_COLUMNS, 'organs-parts.csv');
  const muscles = readTable(readFileSync(join(CURATION_DIR, 'muscles-parts.csv'), 'utf8'), LAYER_PART_COLUMNS, 'muscles-parts.csv');
  const ids = (s: string) => s.split(' ').filter(Boolean);
  const read = async (meshIds: string[]) => readPartMeshes(objDir, meshIds);
  const vertices = (meshes: ObjMesh[]): Vec3[] =>
    meshes.flatMap((m) => Array.from({ length: m.positions.length / 3 }, (_, i): Vec3 => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!]));

  const treeRows = organs.filter((r) => isSegmentalTree(r.name));
  const trees = new Map<string, ObjMesh[]>();
  for (const r of treeRows) trees.set(r.name, await read(ids(r.male_mesh_ids)));
  const airway = { right: [] as Vec3[], left: [] as Vec3[] };
  for (const r of treeRows) airway[r.side as 'right' | 'left'].push(...vertices(trees.get(r.name)!));

  const ribs = loadCuration(CURATION_DIR).parts.filter((p) => /\brib\b/i.test(p.name));
  const heart = organs.filter((r) => ['Wall of left atrium', 'Wall of right atrium', 'Wall of ventricle'].includes(r.name));
  const diaphragm = muscles.find((r) => r.id === 'FMA13295')!;
  const input: LungCheckInput = {
    airway,
    ribs: vertices(await read(ribs.flatMap((p) => p.maleMeshIds))),
    heart: vertices(await read(heart.flatMap((r) => ids(r.male_mesh_ids)))),
    diaphragm: vertices(await read(ids(diaphragm.male_mesh_ids))),
  };
  return { treeRows, trees, ribs, heart, diaphragm, input };
}

test.skipIf(!hasCache)('real data: the checks read 20 segmental trees, 24 ribs, 3 heart walls and the diaphragm FJ3131', async () => {
  const { treeRows, ribs, heart, diaphragm } = await bp3dLungInputs();
  expect(treeRows).toHaveLength(20);
  expect(treeRows.filter((r) => r.side === 'right')).toHaveLength(10);
  expect(treeRows.every((r) => r.group_id === (r.side === 'right' ? 'FMA7309' : 'FMA7310'))).toBe(true);
  expect(ribs).toHaveLength(24);
  expect(ribs.some((p) => /costal/i.test(p.name))).toBe(false);
  expect(heart.map((r) => r.male_mesh_ids).sort()).toEqual(['FJ2428', 'FJ2438', 'FJ2439']);
  expect(diaphragm.male_mesh_ids).toBe('FJ3131');
}, 120_000);

test.skipIf(!hasCache)('real data: the fitted HuBMAP lobes pass the lung gates on each side (ruling C14: pose, axes, warp)', async () => {
  const { trees, input } = await bp3dLungInputs();
  const lung = await readHubmapLung(await fetchSource('hubmap-lung-male'));
  const { lobes, fits } = fitLungs(lung, trees, input);
  expect([...lobes.keys()]).toEqual(['FMA7333', 'FMA7383', 'FMA7337', 'FMA7370', 'FMA7371']);
  const checks = checkLungs(lobes, input);
  expect(checks.map((c) => c.side)).toEqual(['right', 'left']);
  for (const c of checks) {
    expect(c.airwayInside, `${c.side} airway inside`).toBeGreaterThanOrEqual(LUNG_GATES.airwayInside);
    for (const k of ['ribs', 'heart', 'diaphragm'] as const) expect(c[k], `${c.side} ${k}`).toBeLessThanOrEqual(LUNG_GATES.penetration);
    expect(c.pass).toBe(true);
    // The method's bounds (ruling C14): a rigid pose; axis factors within 0.75–1.25; a warp of at most 0.04 m with a
    // support radius of at least 0.08 m and no flipped triangle.
    const f = fits[c.side];
    expect(f.pose.scale).toBe(1);
    for (const a of f.axisScale) expect(a >= 0.75 && a <= 1.25).toBe(true);
    expect(f.warp.maxDisplacement).toBeLessThanOrEqual(0.04);
    expect(f.warp.radius).toBeGreaterThanOrEqual(0.08);
    expect(f.warp.flipped).toBe(0);
    expect(f.checks.warp).toEqual(c);
  }
}, 600_000);

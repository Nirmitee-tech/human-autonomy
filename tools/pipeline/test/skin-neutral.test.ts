import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { SKIN_MESH_ID, toYUpMeters, toYUpNormals } from '../src/coords.js';
import { CURATION_DIR, loadCuration } from '../src/curation.js';
import { bp3dObjDir, fetchSource, sourceAvailable, type Source } from '../src/fetch.js';
import { femaleSkinContext } from '../src/female-skin.js';
import { loadFemaleSkeleton } from '../src/female-source.js';
import { mergeMeshes } from '../src/glb.js';
import { readPartMeshes } from '../src/layer-input.js';
import { NEUTRAL_SUFFIX, type SplitContext } from '../src/layer-rules.js';
import { parseObj, type ObjMesh } from '../src/obj.js';
import { SKIN_LANDMARK_PARTS, skinLandmarks } from '../src/skin/landmarks.js';
import { femaleGenitalZone, femaleLandmarks, genitalZone, neutralPatch, splitSkin } from '../src/skin/neutral-patch.js';
import { FEMALE_GENITAL_SKIN_ID, GENITAL_SKIN_ID, NEUTRAL_REGION_ID, SKIN_REGIONS } from '../src/skin/regions.js';
import { surfaces } from '../src/skin/surface.js';

// ---------------------------------------------------------------- helpers

const posKey = (p: Float32Array, v: number) => `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`;
const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Edges (as position pairs) between a triangle with `inside(t)` and one without: the rim of the `inside` set. */
function rimEdges(m: ObjMesh, inside: (t: number) => boolean): Set<string> {
  const uses = new Map<string, [number, number]>();
  for (let t = 0; t < m.indices.length / 3; t++) {
    for (let k = 0; k < 3; k++) {
      const e = edgeKey(posKey(m.positions, m.indices[t * 3 + k]!), posKey(m.positions, m.indices[t * 3 + ((k + 1) % 3)]!));
      const u = uses.get(e) ?? [0, 0];
      u[inside(t) ? 0 : 1]++;
      uses.set(e, u);
    }
  }
  return new Set([...uses].filter(([, [i, o]]) => i === 1 && o === 1).map(([e]) => e));
}

/** Edges (as position pairs) used by exactly one triangle: the open border of a mesh. */
function borderEdges(m: ObjMesh): Set<string> {
  const uses = new Map<string, number>();
  for (let t = 0; t < m.indices.length / 3; t++) {
    for (let k = 0; k < 3; k++) {
      const e = edgeKey(posKey(m.positions, m.indices[t * 3 + k]!), posKey(m.positions, m.indices[t * 3 + ((k + 1) % 3)]!));
      uses.set(e, (uses.get(e) ?? 0) + 1);
    }
  }
  return new Set([...uses].filter(([, n]) => n === 1).map(([e]) => e));
}

/** Closed loops formed by a set of edges (each vertex on a loop has exactly two of them). */
function loopCount(edges: Set<string>): number {
  const nbrs = new Map<string, string[]>();
  for (const e of edges) {
    const [a, b] = e.split('|') as [string, string];
    nbrs.set(a, [...(nbrs.get(a) ?? []), b]);
    nbrs.set(b, [...(nbrs.get(b) ?? []), a]);
  }
  if ([...nbrs.values()].some((n) => n.length !== 2)) return -1;
  const seen = new Set<string>();
  let loops = 0;
  for (const start of nbrs.keys()) {
    if (seen.has(start)) continue;
    loops++;
    const stack = [start];
    while (stack.length) {
      const v = stack.pop()!;
      if (seen.has(v)) continue;
      seen.add(v);
      stack.push(...nbrs.get(v)!);
    }
  }
  return loops;
}

/** Edge-connected components of the triangles with `inside(t)`. */
function components(m: ObjMesh, inside: (t: number) => boolean): number[][] {
  const byEdge = new Map<string, number[]>();
  const tris: number[] = [];
  for (let t = 0; t < m.indices.length / 3; t++) {
    if (!inside(t)) continue;
    tris.push(t);
    for (let k = 0; k < 3; k++) {
      const e = edgeKey(posKey(m.positions, m.indices[t * 3 + k]!), posKey(m.positions, m.indices[t * 3 + ((k + 1) % 3)]!));
      byEdge.set(e, [...(byEdge.get(e) ?? []), t]);
    }
  }
  const parent = new Map(tris.map((t) => [t, t]));
  const find = (t: number): number => {
    while (parent.get(t) !== t) t = parent.get(t)!;
    return t;
  };
  for (const ts of byEdge.values()) for (const t of ts.slice(1)) parent.set(find(t), find(ts[0]!));
  const groups = new Map<number, number[]>();
  for (const t of tris) groups.set(find(t), [...(groups.get(find(t)) ?? []), t]);
  return [...groups.values()];
}

function faceNormal(m: ObjMesh, t: number): [number, number, number] {
  const p = (k: number, a: number) => m.positions[m.indices[t * 3 + k]! * 3 + a]!;
  const u = [0, 1, 2].map((a) => p(1, a) - p(0, a));
  const v = [0, 1, 2].map((a) => p(2, a) - p(0, a));
  return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
}

// ---------------------------------------------------------------- synthetic plane with a bump

/**
 * Synthetic: a 0.2 m square grid on the plane z = 0 (5 mm spacing, normals +z), with a cylindrical bump (radius
 * 0.03 m, height 0.04 m) at the centre. The zone is the bump: every triangle with a raised vertex.
 */
function bumpedPlane(): { mesh: ObjMesh; zone: Uint8Array } {
  const N = 41;
  const step = 0.005;
  const positions = new Float32Array(N * N * 3);
  const normals = new Float32Array(N * N * 3);
  const raised = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const x = (c - (N - 1) / 2) * step;
      const y = (r - (N - 1) / 2) * step;
      const up = Math.hypot(x, y) < 0.03;
      raised[r * N + c] = up ? 1 : 0;
      positions.set([x, y, up ? 0.04 : 0], (r * N + c) * 3);
      normals.set([0, 0, 1], (r * N + c) * 3);
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < N - 1; r++) {
    for (let c = 0; c < N - 1; c++) {
      const v = r * N + c;
      idx.push(v, v + 1, v + N, v + 1, v + N + 1, v + N); // counter-clockwise seen from +z
    }
  }
  const indices = new Uint32Array(idx);
  const zone = new Uint8Array(indices.length / 3);
  for (let t = 0; t < zone.length; t++) zone[t] = [0, 1, 2].some((k) => raised[indices[t * 3 + k]!]) ? 1 : 0;
  return { mesh: { fileId: 'SYN2', conceptId: 'SYN2', name: 'synthetic bumped plane', positions, normals, indices }, zone };
}

test('neutralPatch (synthetic plane with a bump): a flat fill, its rim exactly the hole, facing the plane normal', () => {
  const { mesh, zone } = bumpedPlane();
  const patch = neutralPatch(mesh, zone);
  expect(patch.indices.length).toBeGreaterThan(0);
  expect(patch.normals).toHaveLength(patch.positions.length);

  // Every patch vertex lies within 1 mm of the plane.
  for (let v = 0; v < patch.positions.length / 3; v++) expect(Math.abs(patch.positions[v * 3 + 2]!)).toBeLessThanOrEqual(0.001);

  // The patch's open border is exactly the hole's rim, position for position.
  const hole = rimEdges(mesh, (t) => zone[t] === 1);
  expect(hole.size).toBeGreaterThan(0);
  expect(borderEdges(patch)).toEqual(hole);

  // No patch normal, by winding or per vertex, faces against the plane's normal (+z).
  for (let t = 0; t < patch.indices.length / 3; t++) expect(faceNormal(patch, t)[2]).toBeGreaterThan(0);
  for (let v = 0; v < patch.normals.length / 3; v++) expect(patch.normals[v * 3 + 2]).toBeGreaterThan(0);
});

test('neutralPatch in place (synthetic plane with a bump): the bump\'s own triangles, smoothed flat, on the same rim', () => {
  const { mesh, zone } = bumpedPlane();
  const patch = neutralPatch(mesh, zone, true);
  expect(patch.indices.length / 3).toBe(zone.reduce((n, z) => n + z, 0));
  expect(borderEdges(patch)).toEqual(rimEdges(mesh, (t) => zone[t] === 1));
  for (let v = 0; v < patch.positions.length / 3; v++) expect(Math.abs(patch.positions[v * 3 + 2]!)).toBeLessThanOrEqual(0.001);
  for (let t = 0; t < patch.indices.length / 3; t++) expect(faceNormal(patch, t)[2]).toBeGreaterThan(0);
});

// ---------------------------------------------------------------- real data

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = existsSync(new URL('../.cache/bp3d-isa-obj', import.meta.url));

async function readGltfMesh(objDir: string, id: string): Promise<ObjMesh> {
  const m = parseObj(await readFile(join(objDir, `${id}.obj`), 'utf8'));
  return { ...m, positions: toYUpMeters(m.positions), normals: toYUpNormals(m.normals) };
}

/** A `SplitContext` over just the skeleton parts the skin landmarks use (as the build gives them: glTF space, merged). */
async function landmarkContext(objDir: string): Promise<SplitContext> {
  const rows = new Map(loadCuration(CURATION_DIR).parts.map((p) => [p.id, p]));
  const merged = new Map<string, ObjMesh>();
  for (const id of SKIN_LANDMARK_PARTS) {
    const row = rows.get(id);
    if (!row || row.maleMeshIds.length === 0) throw new Error(`${id} is not a modelled skeleton part`);
    const meshes = await Promise.all(row.maleMeshIds.map((m) => readGltfMesh(objDir, m)));
    merged.set(id, { fileId: row.maleMeshIds.join('+'), conceptId: id, name: row.name, ...mergeMeshes(meshes, [0, 0, 0]) });
  }
  return {
    skeletonMesh(id) {
      const m = merged.get(id);
      if (!m) throw new Error(`skeletonMesh: ${id} is not in SKIN_LANDMARK_PARTS`);
      return m;
    },
  };
}

/** FJ2810, its landmark context and its split, read and cut once for the real-data tests. */
let real: Promise<{ skin: ObjMesh; ctx: SplitContext; pieces: Map<string, ObjMesh> }> | undefined;
const realSplit = () =>
  (real ??= (async () => {
    const objDir = await bp3dObjDir();
    const skin = await readGltfMesh(objDir, SKIN_MESH_ID);
    const ctx = await landmarkContext(objDir);
    return { skin, ctx, pieces: splitSkin(skin, ctx) };
  })());

test.skipIf(!hasCache)('real data: splitSkin cuts FJ2810 into the 19 regions, the genital skin and the neutral patch', async () => {
  const { skin, ctx, pieces } = await realSplit();

  const variant = `${NEUTRAL_REGION_ID}${NEUTRAL_SUFFIX}`;
  expect([...pieces.keys()].sort()).toEqual([...SKIN_REGIONS.map((r) => r.id), GENITAL_SKIN_ID, variant].sort());
  for (const [id, piece] of pieces) {
    expect(piece.indices.length, id).toBeGreaterThan(0);
    expect(piece.normals.length, id).toBe(piece.positions.length);
  }

  // Sides: right regions sit at −x, left ones at +x (mean vertex x).
  const meanX = (m: ObjMesh) => {
    let s = 0;
    for (let v = 0; v < m.positions.length / 3; v++) s += m.positions[v * 3]!;
    return s / (m.positions.length / 3);
  };
  for (const r of SKIN_REGIONS) {
    if (r.side === 'right') expect(meanX(pieces.get(r.id)!), r.key).toBeLessThan(0);
    if (r.side === 'left') expect(meanX(pieces.get(r.id)!), r.key).toBeGreaterThan(0);
  }

  // The source is a 2 mm thick shell: an outer and an inner surface. On each, the genital zone is one connected
  // component with one boundary loop against the rest of the skin.
  const zone = genitalZone(skin, skinLandmarks(ctx));
  const parts = components(skin, (t) => zone[t] === 1);
  expect(parts).toHaveLength(2);
  for (const part of parts) {
    const inPart = new Set(part);
    expect(loopCount(rimEdges(skin, (t) => inPart.has(t)))).toBe(1);
  }

  // The patch fills the outer surface's hole exactly (its border is that hole's rim), and no patch triangle is folded
  // against its vertices' normals (the rim's are the skin's own).
  const { of, outward } = surfaces(skin);
  const patch = pieces.get(variant)!;
  expect(borderEdges(patch)).toEqual(rimEdges(skin, (t) => zone[t] === 1 && outward[of[t]!] === 1));
  for (let t = 0; t < patch.indices.length / 3; t++) {
    const n = faceNormal(patch, t);
    const v = [0, 1, 2].map((a) => [0, 1, 2].reduce((s, k) => s + patch.normals[patch.indices[t * 3 + k]! * 3 + a]!, 0));
    expect(n[0] * v[0]! + n[1] * v[1]! + n[2] * v[2]!, `patch triangle ${t}`).toBeGreaterThan(0);
  }

  // Every source triangle is in exactly one non-variant piece.
  const total = [...pieces].filter(([id]) => id !== variant).reduce((n, [, m]) => n + m.indices.length / 3, 0);
  expect(total).toBe(skin.indices.length / 3);
}, 120_000);

/** Vertex-connected pieces of a mesh (vertices at one position count as one), largest first, as triangle lists. */
function pieces(m: ObjMesh): number[][] {
  const id = new Map<string, number>();
  const at = Array.from({ length: m.positions.length / 3 }, (_, v) => {
    const key = posKey(m.positions, v);
    if (!id.has(key)) id.set(key, id.size);
    return id.get(key)!;
  });
  const parent = Array.from({ length: id.size }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  for (let t = 0; t < m.indices.length / 3; t++) {
    for (let k = 1; k < 3; k++) parent[find(at[m.indices[t * 3 + k]!]!)] = find(at[m.indices[t * 3]!]!);
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < m.indices.length / 3; t++) {
    const r = find(at[m.indices[t * 3]!]!);
    groups.set(r, [...(groups.get(r) ?? []), t]);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

// A region is one place on the body: stray skin fragments (FJ2810 has about a hundred, of 1–6 triangles) must take the
// region they lie on, not one across the body (such as pelvis specks on the hands).
test.skipIf(!hasCache)('real data: every triangle of a skin region lies within 3 cm of that region\'s largest piece', async () => {
  const { pieces: split } = await realSplit();
  const NEAR = 0.03;
  for (const r of SKIN_REGIONS) {
    const m = split.get(r.id)!;
    const [main, ...rest] = pieces(m);
    // The largest piece's vertices, bucketed in NEAR-sized cells.
    const cell = (x: number) => Math.floor(x / NEAR);
    const grid = new Map<string, number[]>();
    for (const t of main!) {
      for (let k = 0; k < 3; k++) {
        const v = m.indices[t * 3 + k]!;
        const key = [0, 1, 2].map((a) => cell(m.positions[v * 3 + a]!)).join();
        grid.set(key, [...(grid.get(key) ?? []), v]);
      }
    }
    const nearMain = (p: number[]) => {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const key = [cell(p[0]!) + dx, cell(p[1]!) + dy, cell(p[2]!) + dz].join();
        for (const v of grid.get(key) ?? []) {
          if (Math.hypot(p[0]! - m.positions[v * 3]!, p[1]! - m.positions[v * 3 + 1]!, p[2]! - m.positions[v * 3 + 2]!) <= NEAR) return true;
        }
      }
      return false;
    };
    for (const t of rest.flat()) {
      const c = [0, 1, 2].map((a) => [0, 1, 2].reduce((s, k) => s + m.positions[m.indices[t * 3 + k]! * 3 + a]! / 3, 0));
      expect(nearMain(c), `${r.key} triangle at ${c.map((x) => x.toFixed(3)).join(', ')}`).toBe(true);
    }
  }
}, 120_000);

// ---------------------------------------------------------------- her skin

// Needs her skeleton's zip (built by tools/female, not committed) as well; her skin's is committed.
const sources = JSON.parse(readFileSync(new URL('../sources.json', import.meta.url), 'utf8')) as Record<string, Source>;
const hasHers = sourceAvailable('vhf-skeleton', sources['vhf-skeleton']!);

test.skipIf(!hasHers)('her skin: the same 19 regions cut by her own bones, her genital skin, and a smooth patch on its rim', async () => {
  const curation = loadCuration(CURATION_DIR);
  const ctx = femaleSkinContext(curation, await loadFemaleSkeleton(curation, 0.0096));
  const [skin] = await readPartMeshes(await fetchSource('vhf-skin'), ['skin']);
  const pieces = splitSkin(skin!, ctx, 'female');
  const variant = `${NEUTRAL_REGION_ID}${NEUTRAL_SUFFIX}`;
  expect([...pieces.keys()].sort()).toEqual([...SKIN_REGIONS.map((r) => r.id), FEMALE_GENITAL_SKIN_ID, variant].sort());
  const total = [...pieces].filter(([id]) => id !== variant).reduce((n, [, m]) => n + m.indices.length / 3, 0);
  expect(total).toBe(skin!.indices.length / 3);

  // Her skin is one closed surface. The zone is one piece with one rim, and the patch has exactly that rim.
  expect(borderEdges(skin!).size).toBe(0);
  const lm = femaleLandmarks(skinLandmarks(ctx));
  const zone = femaleGenitalZone(skin!, lm);
  expect(components(skin!, (t) => zone[t] === 1)).toHaveLength(1);
  const rim = rimEdges(skin!, (t) => zone[t] === 1);
  expect(loopCount(rim)).toBe(1);
  const patch = pieces.get(variant)!;
  expect(borderEdges(patch)).toEqual(rim);

  // It is smooth, and meets the skin around it smoothly: no fold over 30 degrees within it or across its rim.
  const normals = new Map<string, number[][]>();
  const add = (m: ObjMesh, t: number, only?: Set<string>) => {
    const n = faceNormal(m, t);
    const size = Math.hypot(...n);
    for (let k = 0; k < 3; k++) {
      const e = edgeKey(posKey(m.positions, m.indices[t * 3 + k]!), posKey(m.positions, m.indices[t * 3 + ((k + 1) % 3)]!));
      if (!only || only.has(e)) normals.set(e, [...(normals.get(e) ?? []), n.map((x) => x / size)]);
    }
  };
  for (let t = 0; t < patch.indices.length / 3; t++) add(patch, t);
  for (let t = 0; t < zone.length; t++) if (!zone[t]) add(skin!, t, rim);
  let sharpest = 1;
  for (const [a, b] of normals.values()) sharpest = Math.min(sharpest, a![0]! * b![0]! + a![1]! * b![1]! + a![2]! * b![2]!);
  expect((Math.acos(sharpest) * 180) / Math.PI).toBeLessThan(30);

  // Her chest holds the breasts (its lowest skin is below her breastbone), and her feet hold the whole heel.
  const lowest = (id: string) => pieces.get(id)!.positions.reduce((y, v, i) => (i % 3 === 1 ? Math.min(y, v) : y), Infinity);
  expect(lowest('FMA10461')).toBeLessThan(skinLandmarks(ctx).chestAbdomenY - 0.05);
  for (const leg of ['FMA37829', 'FMA37830']) expect(lowest(leg)).toBeGreaterThan(lowest('FMA37835') + 0.05);
}, 120_000);

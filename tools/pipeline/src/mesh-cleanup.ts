// Per-layer clean-up of a part's source meshes before simplification (LAYER_BUILD_SETTINGS): welding the normal
// seams that stop the simplifier, and removing specks that would stretch a part's box.
import type { ObjMesh } from './obj.js';

const positionKey = (p: Float32Array, v: number) => `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`;

/**
 * The mesh with one vertex per position. BodyParts3D gives a vertex one copy per normal along creases (the muscle
 * meshes hold about 30% such copies), and the simplifier cannot collapse an edge across them, so those meshes barely
 * simplify. Each welded vertex takes the area-weighted normal of the triangles around it (the copies' own normals
 * point different ways), so creases are shaded smooth. Triangles keep their corners and their order.
 */
export function weldByPosition(mesh: ObjMesh): ObjMesh {
  const count = mesh.positions.length / 3;
  const slot = new Map<string, number>();
  const to = new Uint32Array(count);
  const positions: number[] = [];
  for (let v = 0; v < count; v++) {
    const key = positionKey(mesh.positions, v);
    let w = slot.get(key);
    if (w === undefined) {
      w = slot.size;
      slot.set(key, w);
      positions.push(mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!);
    }
    to[v] = w;
  }
  const indices = Uint32Array.from(mesh.indices, (v) => to[v]!);
  const normals = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
    const e1 = [0, 1, 2].map((k) => positions[b + k]! - positions[a + k]!);
    const e2 = [0, 1, 2].map((k) => positions[c + k]! - positions[a + k]!);
    // The cross product's length is twice the triangle's area: summing it weights each face by its area.
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) normals[v + k]! += n[k]!;
  }
  for (let w = 0; w < normals.length; w += 3) {
    const len = Math.hypot(normals[w]!, normals[w + 1]!, normals[w + 2]!);
    if (len > 0) for (let k = 0; k < 3; k++) normals[w + k]! /= len;
  }
  // A vertex whose triangles cancel out (or that no triangle uses) keeps a source normal.
  for (let v = 0; v < count; v++) {
    const w = to[v]! * 3;
    if (normals[w] === 0 && normals[w + 1] === 0 && normals[w + 2] === 0) normals.set(mesh.normals.subarray(v * 3, v * 3 + 3), w);
  }
  return { ...mesh, positions: Float32Array.from(positions), normals, indices };
}

/** What counts as a speck (LAYER_BUILD_SETTINGS). */
export interface SpeckSettings {
  /** A piece (triangles connected through shared positions) with fewer triangles than this may be a speck. */
  maxTriangles: number;
  /** ... when every vertex of it lies more than this (metres) from every vertex of the part's larger pieces. */
  minGapM: number;
}

export interface RemovedSpeck {
  meshId: string;
  triangles: number;
  /** The shortest distance (metres) from the speck to the part's larger pieces, measured vertex to vertex. */
  gapM: number;
}

/**
 * A part's meshes without their specks: pieces of fewer than `maxTriangles` triangles lying more than `minGapM` from
 * every larger piece of the part (one of at least `maxTriangles` triangles, or else its largest piece), in any of its
 * meshes. A part may have several larger pieces far apart (the muscles of a set) and keeps them all. A mesh left
 * empty is dropped; a mesh with nothing removed comes back as the same object.
 */
export function removeSpecks(meshes: ObjMesh[], settings: SpeckSettings): { meshes: ObjMesh[]; removed: RemovedSpeck[] } {
  const pieces = meshes.flatMap((mesh, m) => piecesOf(mesh).map((triangles) => ({ m, triangles })));
  if (pieces.length < 2) return { meshes, removed: [] };
  const largest = pieces.reduce((a, b) => (b.triangles.length > a.triangles.length ? b : a));
  const large = pieces.filter((p) => p === largest || p.triangles.length >= settings.maxTriangles);

  // The larger pieces' vertices, bucketed in cells of minGapM: a vertex within minGapM lies in a neighbouring cell.
  const cell = (x: number) => Math.floor(x / settings.minGapM);
  const grid = new Map<string, number[]>();
  for (const p of large) {
    const mesh = meshes[p.m]!;
    for (const v of verticesOf(mesh, p.triangles)) {
      const at = [0, 1, 2].map((a) => mesh.positions[v * 3 + a]!);
      const key = at.map(cell).join();
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(...at);
    }
  }
  /** Distance from a point to the nearest larger-piece vertex, or Infinity when none lies within minGapM. */
  const near = (q: number[]): number => {
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = grid.get([cell(q[0]!) + dx, cell(q[1]!) + dy, cell(q[2]!) + dz].join()) ?? [];
      for (let i = 0; i < list.length; i += 3) best = Math.min(best, Math.hypot(list[i]! - q[0]!, list[i + 1]! - q[1]!, list[i + 2]! - q[2]!));
    }
    return best;
  };
  /** Distance from a point to the nearest larger-piece vertex, at any range (only for the specks found). */
  const gap = (q: number[]): number => {
    let best = Infinity;
    for (const list of grid.values()) {
      for (let i = 0; i < list.length; i += 3) best = Math.min(best, Math.hypot(list[i]! - q[0]!, list[i + 1]! - q[1]!, list[i + 2]! - q[2]!));
    }
    return best;
  };

  const removed: RemovedSpeck[] = [];
  const drop = meshes.map(() => new Set<number>());
  for (const p of pieces) {
    if (large.includes(p)) continue;
    const mesh = meshes[p.m]!;
    const points = verticesOf(mesh, p.triangles).map((v) => [0, 1, 2].map((a) => mesh.positions[v * 3 + a]!));
    if (points.some((q) => near(q) <= settings.minGapM)) continue;
    for (const t of p.triangles) drop[p.m]!.add(t);
    removed.push({ meshId: mesh.fileId, triangles: p.triangles.length, gapM: Math.min(...points.map(gap)) });
  }
  const kept = meshes.flatMap((mesh, m) => {
    if (drop[m]!.size === 0) return [mesh];
    const keep = [...Array(mesh.indices.length / 3).keys()].filter((t) => !drop[m]!.has(t));
    return keep.length > 0 ? [subMesh(mesh, keep)] : [];
  });
  return { meshes: kept, removed };
}

/** A mesh's pieces: its triangles grouped by connection through shared positions, each in triangle order. */
function piecesOf(mesh: ObjMesh): number[][] {
  const count = mesh.positions.length / 3;
  const slot = new Map<string, number>();
  const at = Array.from({ length: count }, (_, v) => {
    const key = positionKey(mesh.positions, v);
    if (!slot.has(key)) slot.set(key, slot.size);
    return slot.get(key)!;
  });
  const parent = Array.from({ length: slot.size }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  const triangles = mesh.indices.length / 3;
  for (let t = 0; t < triangles; t++) {
    for (let k = 1; k < 3; k++) parent[find(at[mesh.indices[t * 3 + k]!]!)] = find(at[mesh.indices[t * 3]!]!);
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < triangles; t++) {
    const root = find(at[mesh.indices[t * 3]!]!);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(t);
  }
  return [...groups.values()];
}

/** The distinct vertex indices the given triangles use. */
function verticesOf(mesh: ObjMesh, triangles: number[]): number[] {
  return [...new Set(triangles.flatMap((t) => [mesh.indices[t * 3]!, mesh.indices[t * 3 + 1]!, mesh.indices[t * 3 + 2]!]))];
}

/** The given triangles of a mesh, in order, with only the vertices they use. */
function subMesh(mesh: ObjMesh, triangles: number[]): ObjMesh {
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const t of triangles) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[t * 3 + k]!;
      let w = remap.get(v);
      if (w === undefined) {
        w = remap.size;
        remap.set(v, w);
        positions.push(...mesh.positions.subarray(v * 3, v * 3 + 3));
        normals.push(...mesh.normals.subarray(v * 3, v * 3 + 3));
      }
      indices.push(w);
    }
  }
  return { ...mesh, positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

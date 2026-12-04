// Per-layer clean-up of a part's source meshes before simplification (LAYER_BUILD_SETTINGS): welding the normal
// seams that stop the simplifier (within a crease angle), and removing specks that would stretch a part's box.
import type { ObjMesh } from './obj.js';

const positionKey = (p: Float32Array, v: number) => `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`;

/**
 * The crease angle of `weldByPosition`: copies of a vertex whose normals lie within it of each other are merged.
 * BodyParts3D's muscle meshes split a vertex along every crease, most of them 30° to 60° (292,777 of 527,043 copies),
 * and merging those lets the simplifier work. Sharper folds stay split: on a knife edge (a thin muscle's rim, or two
 * sheets back to back) one merged normal would point away from one face, which is then shaded inside out.
 */
export const WELD_CREASE_ANGLE_DEG = 60;

/**
 * The mesh with the copies of a vertex merged where their normals agree. BodyParts3D gives a vertex one copy per
 * normal along creases (the muscle meshes hold about 30% such copies), and the simplifier cannot collapse an edge
 * across them, so those meshes barely simplify. At each position, a copy joins the first merged vertex whose mean
 * normal lies within WELD_CREASE_ANGLE_DEG of its own, else starts one. A merged vertex takes the mean of its copies'
 * normals, so a crease within the angle is shaded smooth and one beyond it stays sharp; a vertex with one copy keeps
 * its normal. Triangles keep their corners and their order.
 */
export function weldByPosition(mesh: ObjMesh): ObjMesh {
  const minDot = Math.cos((WELD_CREASE_ANGLE_DEG * Math.PI) / 180);
  const count = mesh.positions.length / 3;
  /** Position key → the merged vertices there (their slots in the output). */
  const at = new Map<string, number[]>();
  const to = new Uint32Array(count);
  const positions: number[] = [];
  /** Per merged vertex, the sum of its copies' unit normals. */
  const sums: number[] = [];
  for (let v = 0; v < count; v++) {
    const n = [0, 1, 2].map((k) => mesh.normals[v * 3 + k]!);
    const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    for (let k = 0; k < 3; k++) n[k]! /= len;
    const key = positionKey(mesh.positions, v);
    const here = at.get(key) ?? [];
    let w = here.find((u) => {
      const sum = [sums[u * 3]!, sums[u * 3 + 1]!, sums[u * 3 + 2]!];
      const mean = Math.hypot(sum[0]!, sum[1]!, sum[2]!) || 1;
      return (sum[0]! * n[0]! + sum[1]! * n[1]! + sum[2]! * n[2]!) / mean >= minDot;
    });
    if (w === undefined) {
      w = positions.length / 3;
      positions.push(mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!);
      sums.push(0, 0, 0);
      at.set(key, [...here, w]);
    }
    for (let k = 0; k < 3; k++) sums[w * 3 + k]! += n[k]!;
    to[v] = w;
  }
  const normals = new Float32Array(sums.length);
  for (let w = 0; w < sums.length; w += 3) {
    // Each copy joined within the crease angle (under 90°) of the running mean, so the sum never cancels out.
    const len = Math.hypot(sums[w]!, sums[w + 1]!, sums[w + 2]!) || 1;
    for (let k = 0; k < 3; k++) normals[w + k] = sums[w + k]! / len;
  }
  return { ...mesh, positions: Float32Array.from(positions), normals, indices: Uint32Array.from(mesh.indices, (v) => to[v]!) };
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

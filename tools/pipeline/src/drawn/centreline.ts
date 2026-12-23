// The middle line of a vessel, from its tube mesh: the guide a drawn nerve or lymph vessel follows.
import { add, dist, mid, scale, vertexAt, type Vec3 } from '../skin/vec.js';
import { relax, resample } from './curve.js';
import type { Shape } from './shapes.js';

/** The length of vessel whose wall is averaged into one point of its middle line (metres). */
const BIN_M = 0.002;
/** The longest edge the wall is measured over (metres). */
const EDGE_M = 0.002;

interface Graph {
  points: Vec3[];
  next: number[][];
}

/**
 * The edge graph of a mesh, vertices at one place merged. Edges longer than EDGE_M are halved first (each by its own
 * length, so the triangles on both sides agree): distances over the edges then follow the wall evenly.
 */
function graphOf(m: Shape): Graph {
  const at = new Map<string, number>();
  const points: Vec3[] = [];
  const next: Set<number>[] = [];
  const vertex = (p: Vec3): number => {
    const key = p.join();
    let v = at.get(key);
    if (v === undefined) {
      v = points.length;
      at.set(key, v);
      points.push(p);
      next.push(new Set());
    }
    return v;
  };
  const add3 = (a: Vec3, b: Vec3, c: Vec3): void => {
    const [ab, bc, ca] = [dist(a, b), dist(b, c), dist(c, a)];
    const longest = Math.max(ab, bc, ca);
    if (longest > EDGE_M) {
      if (longest === bc) return add3(b, c, a);
      if (longest === ca) return add3(c, a, b);
      const m = mid(a, b);
      add3(a, m, c);
      return add3(m, b, c);
    }
    const v = [vertex(a), vertex(b), vertex(c)];
    for (let k = 0; k < 3; k++) {
      const [p, q] = [v[k]!, v[(k + 1) % 3]!];
      if (p === q) continue;
      next[p]!.add(q);
      next[q]!.add(p);
    }
  };
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => vertexAt(m.positions, m.indices[t + k]!)) as [Vec3, Vec3, Vec3];
    add3(a, b, c);
  }
  return { points, next: next.map((s) => [...s]) };
}

/** Distances over the edges from `from` (Infinity where it cannot reach), and each vertex's way back. */
function distances(g: Graph, from: number): { d: Float64Array; back: Int32Array } {
  const d = new Float64Array(g.points.length).fill(Infinity);
  const back = new Int32Array(d.length).fill(-1);
  d[from] = 0;
  const heap: [number, number][] = [[0, from]];
  const swap = (i: number, j: number) => ([heap[i], heap[j]] = [heap[j]!, heap[i]!]);
  while (heap.length > 0) {
    const [far, v] = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const least = [l, l + 1].reduce((b, j) => (j < heap.length && heap[j]![0] < heap[b]![0] ? j : b), i);
        if (least === i) break;
        swap(i, least);
        i = least;
      }
    }
    if (far > d[v]!) continue;
    for (const w of g.next[v]!) {
      const there = far + dist(g.points[v]!, g.points[w]!);
      if (there >= d[w]!) continue;
      d[w] = there;
      back[w] = v;
      heap.push([there, w]);
      for (let i = heap.length - 1; i > 0; ) {
        const up = (i - 1) >> 1;
        if (heap[up]![0] <= heap[i]![0]) break;
        swap(i, up);
        i = up;
      }
    }
  }
  return { d, back };
}

const furthest = (d: Float64Array): number => d.reduce((best, x, i) => (x !== Infinity && x > d[best]! ? i : best), d.findIndex((x) => x !== Infinity));

/**
 * The middle line of the longest run through a vessel's largest connected mesh. Rings of its wall at equal distance
 * from one end are averaged; only the ring the run passes through counts, so side branches do not pull it.
 */
export function centreline(meshes: readonly Shape[]): Vec3[] {
  let best: { g: Graph; start: number; length: number } | undefined;
  for (const m of meshes) {
    const g = graphOf(m);
    const seen = new Uint8Array(g.points.length);
    for (let v = 0; v < seen.length; v++) {
      if (seen[v]) continue;
      const { d } = distances(g, v);
      d.forEach((x, i) => x !== Infinity && (seen[i] = 1));
      const start = furthest(d);
      const across = distances(g, start).d;
      const length = across[furthest(across)]!;
      if (!best || length > best.length) best = { g, start, length };
    }
  }
  if (!best || best.length === 0) throw new Error('a vessel mesh with no length');
  const { g, start } = best;
  const { d, back } = distances(g, start);
  const run: number[] = [];
  for (let v = furthest(d); v !== -1; v = back[v]!) run.push(v);
  run.reverse();
  const line: Vec3[] = [];
  let i = 0;
  for (let from = 0; from < best.length; from += BIN_M) {
    while (i < run.length - 1 && d[run[i]!]! < from + BIN_M / 2) i++;
    // The ring: what the run's vertex reaches without leaving this stretch of the wall.
    const ring = new Set([run[i]!]);
    for (const v of ring) for (const w of g.next[v]!) if (Math.abs(d[w]! - (from + BIN_M / 2)) <= BIN_M * 1.5) ring.add(w);
    let sum: Vec3 = [0, 0, 0];
    for (const v of ring) sum = add(sum, g.points[v]!);
    line.push(scale(sum, 1 / ring.size));
  }
  return line.length < 2 ? [g.points[run[0]!]!, g.points[run.at(-1)!]!] : relax(resample(line, BIN_M), 6);
}

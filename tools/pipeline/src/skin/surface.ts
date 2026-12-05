// Connectivity of the skin mesh, and graph tools over its triangles: label smoothing, distance across the skin and
// a max-flow for cutting it.
import type { ObjMesh } from '../obj.js';
import { dist, type Vec3 } from './vec.js';

/** Vertex ids with vertices at the same position merged. */
export function weld(positions: Float32Array): Uint32Array {
  const ids = new Uint32Array(positions.length / 3);
  const seen = new Map<string, number>();
  for (let v = 0; v < ids.length; v++) {
    const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`;
    const at = seen.get(key);
    if (at === undefined) seen.set(key, v);
    ids[v] = at ?? v;
  }
  return ids;
}

/**
 * The skin's surfaces and their connectivity. FJ2810 is a 2 mm thick shell: an outer surface facing out and an inner
 * one facing in, which meet only at duplicated vertices around the openings (eyes, mouth, …). A surface is a set of
 * triangles connected through shared vertex indices; neighbours are found over welded positions, within a surface.
 */
export interface Surfaces {
  /** Per triangle: its surface. */
  of: Int32Array;
  /** Per surface: 1 if its winding faces out (positive enclosed volume), −1 if in (the skin's inner surface). */
  outward: Int8Array;
  /** Per triangle, its three edge-neighbours on the same surface (−1 for an open edge). */
  neighbours: Int32Array;
}

export function surfaces(mesh: ObjMesh): Surfaces {
  const P = mesh.positions;
  const I = mesh.indices;
  const nt = I.length / 3;
  const parent = Int32Array.from({ length: P.length / 3 }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  for (let t = 0; t < nt; t++) {
    const r = find(I[t * 3]!);
    for (let k = 1; k < 3; k++) parent[find(I[t * 3 + k]!)] = r;
  }
  const roots = new Map<number, number>();
  const of = new Int32Array(nt);
  for (let t = 0; t < nt; t++) {
    const r = find(I[t * 3]!);
    if (!roots.has(r)) roots.set(r, roots.size);
    of[t] = roots.get(r)!;
  }
  // Six times the signed volume each surface encloses: positive when its triangles wind outwards.
  const volume = new Float64Array(roots.size);
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [I[t * 3]! * 3, I[t * 3 + 1]! * 3, I[t * 3 + 2]! * 3];
    volume[of[t]!] =
      volume[of[t]!]! +
      P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) -
      P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) +
      P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!);
  }
  const outward = Int8Array.from(volume, (v) => (v < 0 ? -1 : 1));
  const id = weld(P);
  const neighbours = new Int32Array(nt * 3).fill(-1);
  const open = new Map<string, number>();
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const p = id[I[t * 3 + k]!]!;
      const q = id[I[t * 3 + ((k + 1) % 3)]!]!;
      const key = `${of[t]}:${p < q ? `${p},${q}` : `${q},${p}`}`;
      const other = open.get(key);
      if (other === undefined) {
        open.set(key, t * 3 + k);
      } else {
        neighbours[t * 3 + k] = Math.floor(other / 3);
        if (neighbours[other] === -1) neighbours[other] = t;
      }
    }
  }
  return { of, outward, neighbours };
}

/**
 * Majority smoothing of per-triangle labels, `rounds` times: a triangle with two neighbours of one other label takes
 * that label (unless `locked`). Straightens zigzag borders and removes one-triangle spikes.
 */
export function smoothLabels(labels: Uint8Array | Uint16Array, neighbours: Int32Array, rounds: number, locked?: (t: number) => boolean): void {
  for (let round = 0; round < rounds; round++) {
    const changes: [number, number][] = [];
    for (let t = 0; t < labels.length; t++) {
      if (locked?.(t)) continue;
      const [a, b, c] = [0, 1, 2].map((k) => (neighbours[t * 3 + k]! < 0 ? -1 : labels[neighbours[t * 3 + k]!]!)) as [number, number, number];
      const own = labels[t]!;
      const to = a >= 0 && a !== own && (a === b || a === c) ? a : b >= 0 && b !== own && b === c ? b : -1;
      if (to >= 0) changes.push([t, to]);
    }
    if (changes.length === 0) return;
    for (const [t, to] of changes) labels[t] = to;
  }
}

/**
 * Distance across the skin from the `from` triangles: Dijkstra over triangle centres, stepping to edge-neighbours,
 * followed up to `limit` (further triangles stay at Infinity).
 */
export function skinDistance(from: (i: number) => boolean, neighbours: Int32Array, centres: Vec3[], limit: number): Float64Array {
  const d = new Float64Array(centres.length).fill(Infinity);
  const heap: [number, number][] = []; // [distance, triangle], a binary min-heap
  const push = (i: number, v: number) => {
    heap.push([v, i]);
    for (let c = heap.length - 1; c > 0; ) {
      const p = (c - 1) >> 1;
      if (heap[p]![0] <= heap[c]![0]) break;
      [heap[p], heap[c]] = [heap[c]!, heap[p]!];
      c = p;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let p = 0; ; ) {
        const [l, r] = [p * 2 + 1, p * 2 + 2];
        let m = p;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === p) break;
        [heap[p], heap[m]] = [heap[m]!, heap[p]!];
        p = m;
      }
    }
    return top;
  };
  for (let i = 0; i < centres.length; i++) {
    if (!from(i)) continue;
    d[i] = 0;
    push(i, 0);
  }
  while (heap.length) {
    const [v, i] = pop();
    if (v > d[i]! || v > limit) continue;
    for (let k = 0; k < 3; k++) {
      const n = neighbours[i * 3 + k]!;
      if (n < 0) continue;
      const w = v + dist(centres[i]!, centres[n]!);
      if (w < d[n]!) {
        d[n] = w;
        push(n, w);
      }
    }
  }
  return d;
}

/** Maximum flow (Dinic) on a small graph, for a minimum cut: arcs added with `add`, each with its reverse. */
export class FlowGraph {
  private readonly head: number[];
  private readonly to: number[] = [];
  private readonly cap: number[] = [];
  private readonly next: number[] = [];

  constructor(private readonly n: number) {
    this.head = new Array<number>(n).fill(-1);
  }

  /** An arc u→v of capacity `c`, and v→u of capacity `back`. */
  add(u: number, v: number, c: number, back = 0): void {
    for (const [a, b, k] of [[u, v, c], [v, u, back]] as const) {
      this.to.push(b);
      this.cap.push(k);
      this.next.push(this.head[a]!);
      this.head[a] = this.to.length - 1;
    }
  }

  maxFlow(s: number, t: number): number {
    let flow = 0;
    const level = new Int32Array(this.n);
    const it = new Int32Array(this.n);
    const push = (u: number, f: number): number => {
      if (u === t) return f;
      for (; it[u] !== -1; it[u] = this.next[it[u]!]!) {
        const e = it[u]!;
        const v = this.to[e]!;
        if (this.cap[e]! <= 1e-12 || level[v] !== level[u]! + 1) continue;
        const got = push(v, Math.min(f, this.cap[e]!));
        if (got > 0) {
          this.cap[e] = this.cap[e]! - got;
          this.cap[e ^ 1] = this.cap[e ^ 1]! + got;
          return got;
        }
      }
      return 0;
    };
    for (;;) {
      level.fill(-1);
      level[s] = 0;
      const q = [s];
      for (let i = 0; i < q.length; i++) {
        for (let e = this.head[q[i]!]!; e !== -1; e = this.next[e]!) {
          if (this.cap[e]! > 1e-12 && level[this.to[e]!] === -1) {
            level[this.to[e]!] = level[q[i]!]! + 1;
            q.push(this.to[e]!);
          }
        }
      }
      if (level[t] === -1) return flow;
      for (let i = 0; i < this.n; i++) it[i] = this.head[i]!;
      for (let f = push(s, Infinity); f > 0; f = push(s, Infinity)) flow += f;
    }
  }

  /** After `maxFlow`: the nodes still reachable from `s` (the source side of the minimum cut). */
  sourceSide(s: number): number[] {
    const seen = new Uint8Array(this.n);
    seen[s] = 1;
    const q = [s];
    for (let i = 0; i < q.length; i++) {
      for (let e = this.head[q[i]!]!; e !== -1; e = this.next[e]!) {
        if (this.cap[e]! > 1e-12 && !seen[this.to[e]!]) {
          seen[this.to[e]!] = 1;
          q.push(this.to[e]!);
        }
      }
    }
    return q;
  }
}

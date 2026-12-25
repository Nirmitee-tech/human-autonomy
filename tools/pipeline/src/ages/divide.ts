// Cutting a closed mesh along planes, each cut closed with a flat cap: how a child's bones that are still in pieces are made
// from the whole ones.
import earcut from 'earcut';
import type { Vec3 } from '../glb.js';
import type { SimplifiedPart } from '../layer-glb.js';
import { cross, dot, sub, unit, vertexAt } from '../skin/vec.js';

/** Keeps the points with p · normal ≥ at (metres). The normal is of unit length. */
export interface Plane {
  normal: Vec3;
  at: number;
}

/**
 * A convex region: inside every plane. `caps` close the mesh where they cut it. `seams` leave it open: they part two cells
 * of one piece, whose cut edges then meet point for point.
 */
export interface Cell {
  caps: readonly Plane[];
  seams?: readonly Plane[];
}

/** The plane through `point` keeping the side `towards` points to, moved `by` that way. */
export const plane = (point: Vec3, towards: Vec3, by = 0): Plane => {
  const normal = unit(towards);
  return { normal, at: dot(point, normal) + by };
};
/** The same side of a plane, from `by` further in (or, below zero, out). */
export const inset = ({ normal, at }: Plane, by: number): Plane => ({ normal, at: at + by });
/** The other side of a plane, from `gap` beyond it. */
export const beyond = ({ normal, at }: Plane, gap = 0): Plane => ({ normal: [-normal[0], -normal[1], -normal[2]], at: gap - at });

/** Points this near one another are one place (metres). */
const SAME_M = 0.00002;

/** A mesh whose vertices know their place, so that it holds together over the seams in its shading. */
interface Solid {
  positions: number[];
  normals: number[];
  place: number[];
  indices: number[];
  places: number;
}

function solid(p: SimplifiedPart): Solid {
  const ids = new Map<string, number>();
  const place = Array.from({ length: p.positions.length / 3 }, (_, v) => {
    const key = [0, 1, 2].map((a) => Math.round(p.positions[v * 3 + a]! / SAME_M)).join();
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key)!;
  });
  return { positions: [...p.positions], normals: [...p.normals], place, indices: Array.from(p.indices), places: ids.size };
}

/** The part of `m` inside the plane, closed with a cap if `cap`. */
function clip(m: Solid, { normal, at }: Plane, cap: boolean): Solid {
  // One depth per place, so that every triangle round it agrees on its side; exactly on the plane counts as inside.
  const spot: number[] = [];
  m.place.forEach((q, v) => (spot[q] ??= v));
  const depth = spot.map((v) => dot(vertexAt(m.positions, v), normal) - at);
  const out: Solid = { positions: [], normals: [], place: [], indices: [], places: m.places };
  const add = (p: number[], n: number[], place: number) => {
    out.positions.push(...p);
    out.normals.push(...n);
    return out.place.push(place) - 1;
  };
  const kept = new Map<number, number>();
  const keep = (v: number) => {
    if (!kept.has(v)) kept.set(v, add(m.positions.slice(v * 3, v * 3 + 3), m.normals.slice(v * 3, v * 3 + 3), m.place[v]!));
    return kept.get(v)!;
  };
  /** Per edge crossed (by its places): the new place on it, and where. */
  const crossed = new Map<string, { place: number; p: Vec3 }>();
  const between = new Map<string, number>();
  const cut = (a: number, b: number) => {
    const [i, o] = depth[m.place[a]!]! >= 0 ? [a, b] : [b, a];
    const key = `${m.place[i]}_${m.place[o]}`;
    const [di, dout] = [depth[m.place[i]!]!, depth[m.place[o]!]!];
    const t = di / (di - dout);
    if (!crossed.has(key)) {
      const [si, so] = [spot[m.place[i]!]!, spot[m.place[o]!]!];
      crossed.set(key, { place: out.places++, p: [0, 1, 2].map((r) => m.positions[si * 3 + r]! * (1 - t) + m.positions[so * 3 + r]! * t) as Vec3 });
    }
    const own = `${i}_${o}`;
    if (!between.has(own)) {
      const n = [0, 1, 2].map((r) => m.normals[i * 3 + r]! * (1 - t) + m.normals[o * 3 + r]! * t);
      const length = Math.hypot(...n) || 1;
      const { place, p } = crossed.get(key)!;
      between.set(own, add(p, n.map((x) => x / length), place));
    }
    return between.get(own)!;
  };
  /** The cap's border: from each new place to those after it, the way the cap goes round. */
  const after = new Map<number, number[]>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const tri = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!];
    if (new Set(tri.map((v) => m.place[v])).size < 3) continue;
    const inside = tri.map((v) => depth[m.place[v]!]! >= 0);
    const count = inside.filter(Boolean).length;
    if (count === 0) continue;
    if (count === 3) {
      out.indices.push(...tri.map(keep));
      continue;
    }
    const lone = inside.findIndex((s) => s === (count === 1));
    const [a, b, c] = [tri[lone]!, tri[(lone + 1) % 3]!, tri[(lone + 2) % 3]!];
    const ab = cut(a, b);
    const ca = cut(c, a);
    if (count === 1) out.indices.push(keep(a), ab, ca);
    else out.indices.push(ab, keep(b), keep(c), ab, keep(c), ca);
    const [from, to] = count === 1 ? [ca, ab] : [ab, ca];
    const list = after.get(out.place[from]!) ?? [];
    list.push(out.place[to]!);
    after.set(out.place[from]!, list);
  }
  if (cap && after.size > 0) close(out, after, new Map([...crossed.values()].map((c) => [c.place, c.p])), normal);
  return out;
}

/** Fills the cut's outlines (`after`: place to next place) with flat triangles facing out of the piece. */
function close(out: Solid, after: Map<number, number[]>, where: ReadonlyMap<number, Vec3>, inward: Vec3): void {
  const normal: Vec3 = [-inward[0], -inward[1], -inward[2]];
  const u = unit(cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], normal));
  const v = cross(normal, u);
  const loops: { places: number[]; flat: [number, number][]; area: number }[] = [];
  for (const start of after.keys()) {
    while (after.get(start)!.length > 0) {
      const places: number[] = [];
      for (let q = start; ; ) {
        const next = after.get(q)?.pop();
        if (next === undefined) throw new Error('a cut through a mesh that is not closed');
        places.push(q);
        q = next;
        if (q === start) break;
      }
      const flat = places.map((q): [number, number] => [dot(where.get(q)!, u), dot(where.get(q)!, v)]);
      const area = flat.reduce((sum, [x, y], i) => sum + (x * flat[(i + 1) % flat.length]![1] - flat[(i + 1) % flat.length]![0] * y) / 2, 0);
      loops.push({ places, flat, area });
    }
  }
  const holds = (outer: [number, number][], [x, y]: [number, number]) =>
    outer.reduce((odd, [x0, y0], i) => {
      const [x1, y1] = outer[(i + 1) % outer.length]!;
      return y0 > y !== y1 > y && x < x0 + ((y - y0) / (y1 - y0)) * (x1 - x0) ? !odd : odd;
    }, false);
  const outers = loops.filter((l) => l.area > 0).sort((a, b) => a.area - b.area);
  const holes = new Map(outers.map((l) => [l, [] as typeof loops]));
  for (const hole of loops.filter((l) => l.area < 0)) {
    const outer = outers.find((l) => l.area > -hole.area && holds(l.flat, hole.flat[0]!));
    if (outer) holes.get(outer)!.push(hole);
  }
  for (const outer of outers) {
    const rings = [outer, ...holes.get(outer)!];
    const at = rings.flatMap((r) => r.places).map((q) => {
      out.positions.push(...where.get(q)!);
      out.normals.push(...normal);
      return out.place.push(q) - 1;
    });
    let start = 0;
    const starts = rings.slice(1).map((_, i) => (start += rings[i]!.places.length));
    const flat = rings.flatMap((r) => r.flat);
    const tris = earcut(flat.flat(), starts);
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [tris[t]!, tris[t + 1]!, tris[t + 2]!];
      const turn = (flat[b]![0] - flat[a]![0]) * (flat[c]![1] - flat[a]![1]) - (flat[c]![0] - flat[a]![0]) * (flat[b]![1] - flat[a]![1]);
      out.indices.push(at[a]!, ...(turn > 0 ? [at[b]!, at[c]!] : [at[c]!, at[b]!]));
    }
  }
}

/** The part of `whole` inside any of the cells, as the part `id`. The cells must not overlap. */
export function piece(id: string, whole: SimplifiedPart | readonly SimplifiedPart[], cells: readonly Cell[]): SimplifiedPart {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const w of Array.isArray(whole) ? (whole as readonly SimplifiedPart[]) : [whole as SimplifiedPart]) {
    const from = solid(w);
    for (const { caps, seams = [] } of cells) {
      // The seams last: a cap needs a closed mesh to close.
      const capped = caps.reduce((m, p) => clip(m, p, true), from);
      const m = seams.reduce((s, p) => clip(s, p, false), capped);
      const base = positions.length / 3;
      for (const x of m.positions) positions.push(x);
      for (const x of m.normals) normals.push(x);
      for (const i of m.indices) indices.push(base + i);
    }
  }
  return { id, positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

/** What a closed mesh holds (cubic metres). */
export function volume(p: Pick<SimplifiedPart, 'positions' | 'indices'>): number {
  const origin = vertexAt(p.positions, 0);
  const from = (i: number): Vec3 => sub(vertexAt(p.positions, i), origin);
  let six = 0;
  for (let t = 0; t < p.indices.length; t += 3) six += dot(from(p.indices[t]!), cross(from(p.indices[t + 1]!), from(p.indices[t + 2]!)));
  return six / 6;
}

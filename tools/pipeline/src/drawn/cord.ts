// The spinal cord (HuBMAP's reference organs "Spinal Cord, Male" and "Spinal Cord, Female" v1.1), one part per segment.
// Each was modelled in its own donor's spine, so it is laid along the canal of the spine it goes into: every point
// keeps its place across the cord, and its segment keeps its share of the cord's length.
import type { ObjMesh } from '../obj.js';
import { add, cross, dot, scale, sub, unit, vertexAt, type Vec3 } from '../skin/vec.js';
import { pointAt, resample, through, type Curve } from './curve.js';
import type { Spine } from './spine.js';

/** The segments from the top, and each one's length in HuBMAP's male cord (mm). */
const LENGTH_MM: Readonly<Record<string, number>> = {
  C1: 4, C2: 6.5, C3: 15.5, C4: 15.5, C5: 18.5, C6: 15, C7: 12, C8: 15.5,
  T1: 17, T2: 23, T3: 19.5, T4: 26, T5: 23, T6: 26.5, T7: 27.5, T8: 24.5, T9: 19.5, T10: 25.5, T11: 16.5, T12: 16,
  L1: 16, L2: 14.5, L3: 10, L4: 10, L5: 9.5, S1: 6.5, S2: 8.5, S3: 10.5, S4: 9.5, S5: 11.5,
};
export const SEGMENTS: readonly string[] = Object.keys(LENGTH_MM);
const TOTAL = Object.values(LENGTH_MM).reduce((a, b) => a + b, 0);

/** Where a segment starts and ends along the cord, as shares of its length. `Co` is the cord's tip. */
export function segmentSpan(segment: string): [number, number] {
  if (segment === 'Co') return [0.97, 1];
  const at = SEGMENTS.indexOf(segment);
  if (at < 0) throw new Error(`no spinal cord segment ${segment}`);
  const start = SEGMENTS.slice(0, at).reduce((sum, s) => sum + LENGTH_MM[s]!, 0);
  return [start / TOTAL, (start + LENGTH_MM[segment]!) / TOTAL];
}

/** The brainstem ends about where the canal of the atlas is measured: a place less than this below the last would bend the line (metres). */
const STEP_DOWN_M = 0.005;

/** The cord's line in a spine: from `top`, the brainstem's lower end, down the canal to the disc below the first lumbar vertebra. */
export function cordLine(top: Vec3, spine: Spine): Curve {
  const places: Vec3[] = [top];
  for (const [name, { at }] of spine.canal) {
    if (name === 'Second lumbar vertebra') {
      const last = places.at(-1)!;
      places.push(add(last, scale(sub(at, last), 0.4)));
      break;
    }
    if (at[1] < places.at(-1)![1] - STEP_DOWN_M) places.push(at);
  }
  return through(places, 0.002);
}

/** The middle of a segment on the cord's line. */
export const segmentAt = (line: Curve, segment: string): Vec3 => {
  const [a, b] = segmentSpan(segment);
  return pointAt(line, (a + b) / 2);
};

/** A point's frame on a line: along it, to the body's left, and forward. */
function frames(line: Curve): { p: Vec3; left: Vec3; front: Vec3; along: Vec3 }[] {
  return line.map((p, i) => {
    const along = unit(sub(line[Math.min(i + 3, line.length - 1)]!, line[Math.max(i - 3, 0)]!));
    const front = unit(cross(along, [1, 0, 0]));
    const f: Vec3 = front[2] < 0 ? scale(front, -1) : front;
    return { p, along, front: f, left: unit(sub([1, 0, 0], scale(along, along[0]))) };
  });
}

/**
 * The cord's segments (by name, as HuBMAP has them) laid along `line`, `across` times as wide as its donor's.
 */
export function layCord(segments: ReadonlyMap<string, ObjMesh>, line: Curve, across = 1): Map<string, ObjMesh> {
  const names = SEGMENTS.filter((s) => segments.has(s));
  if (names.length !== segments.size) throw new Error(`unknown spinal cord segments: ${[...segments.keys()].filter((s) => !names.includes(s)).join(', ')}`);
  const middle = (m: ObjMesh, from: number, to: number): Vec3 | undefined => {
    let sum: Vec3 = [0, 0, 0];
    let n = 0;
    for (let v = 0; v < m.positions.length; v += 3) {
      if (m.positions[v + 1]! < from || m.positions[v + 1]! > to) continue;
      sum = add(sum, vertexAt(m.positions, v / 3));
      n++;
    }
    return n > 0 ? scale(sum, 1 / n) : undefined;
  };
  // Its own line: through the middle of every segment, and out to both ends.
  const middles = names.map((s) => middle(segments.get(s)!, -Infinity, Infinity)!);
  const extent = (m: ObjMesh) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (let v = 1; v < m.positions.length; v += 3) [lo, hi] = [Math.min(lo, m.positions[v]!), Math.max(hi, m.positions[v]!)];
    return { lo, hi };
  };
  const [first, last] = [segments.get(names[0]!)!, segments.get(names.at(-1)!)!];
  const top = middle(first, extent(first).hi - 0.002, Infinity)!;
  const tip = middle(last, -Infinity, extent(last).lo + 0.002)!;
  const own = resample(through([top, ...middles, tip], 0.002), 0.001);
  const from = frames(own);
  const place = (p: Vec3): number => {
    let best = 0;
    let least = Infinity;
    for (let i = 0; i < own.length; i++) {
      const d = Math.hypot(p[0] - own[i]![0], p[1] - own[i]![1], p[2] - own[i]![2]);
      if (d < least) [best, least] = [i, d];
    }
    return Math.max(0, Math.min(own.length - 1, best + dot(sub(p, own[best]!), from[best]!.along) / 0.001));
  };
  // Neighbouring segments meet halfway between their edges; the last one she has runs to the cord's tip.
  const edges = names.slice(1).map((s, i) => {
    const [a, b] = [extent(segments.get(names[i]!)!).lo, extent(segments.get(s)!).hi];
    const at = (a + b) / 2;
    let k = 0;
    while (k < own.length - 1 && own[k]![1] > at) k++;
    return k;
  });
  const cuts = [0, ...edges, own.length - 1];
  const ends = [0, ...names.slice(1).map((s) => segmentSpan(s)[0]), 1];
  const to = resample(line, 0.001);
  const target = frames(to);
  return new Map(
    names.map((s) => {
      const m = segments.get(s)!;
      const positions = new Float32Array(m.positions.length);
      const normals = new Float32Array(m.normals.length);
      for (let v = 0; v < positions.length; v += 3) {
        const p = vertexAt(m.positions, v / 3);
        const t = place(p);
        let k = 0;
        while (k < cuts.length - 2 && t > cuts[k + 1]!) k++;
        const share = ends[k]! + ((ends[k + 1]! - ends[k]!) * (t - cuts[k]!)) / (cuts[k + 1]! - cuts[k]!);
        const a = from[Math.round(t)]!;
        const b = target[Math.round(share * (target.length - 1))]!;
        const d = sub(p, pointAt(own, t / (own.length - 1)));
        const q = add(pointAt(to, share), add(scale(b.left, dot(d, a.left) * across), scale(b.front, dot(d, a.front) * across)));
        const n = vertexAt(m.normals, v / 3);
        const turned = unit(add(add(scale(b.left, dot(n, a.left)), scale(b.front, dot(n, a.front))), scale(b.along, dot(n, a.along))));
        positions.set(q, v);
        normals.set(turned, v);
      }
      return [s, { ...m, positions, normals }];
    }),
  );
}

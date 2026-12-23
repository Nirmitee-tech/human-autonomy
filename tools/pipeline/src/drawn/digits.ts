// Along the edges of the fingers and toes: where their nerves and lymph vessels run.
import { add, scale, type Vec3 } from '../skin/vec.js';
import { relax, resample } from './curve.js';
import type { Offset, Side } from './kit.js';

export type Finger = 'thumb' | 'index finger' | 'middle finger' | 'ring finger' | 'little finger';
export type Toe = 'big toe' | 'second toe' | 'third toe' | 'fourth toe' | 'little toe';
/** The edge away from the midline (the thumb's side in his pose; the little toe's side), or the one towards it. */
export type Edge = 'outer' | 'inner';

export const METACARPAL: Record<Finger, string> = {
  thumb: 'Right first metacarpal bone',
  'index finger': 'Right second metacarpal bone',
  'middle finger': 'Right third metacarpal bone',
  'ring finger': 'Right fourth metacarpal bone',
  'little finger': 'Right fifth metacarpal bone',
};
export const METATARSAL: Record<Toe, string> = {
  'big toe': 'Right first metatarsal bone',
  'second toe': 'Right second metatarsal bone',
  'third toe': 'Right third metatarsal bone',
  'fourth toe': 'Right fourth metatarsal bone',
  'little toe': 'Right fifth metatarsal bone',
};

/** Without the bulge at every joint. */
const eased = (points: Vec3[]): Vec3[] => relax(resample(points, 0.004), 8);

export interface Branches<D> {
  /** The edges a nerve reaches, neighbours sharing a cleft next to each other: [digit, edge]. */
  edges: readonly (readonly [D, Edge])[];
  /** The edge that faces the next digit in order: the inner one in the hand, held palm forward, the outer one in the foot. */
  next: Edge;
  /** Where a cleft's trunk runs and divides, along the two bones beside it: the thumb's cleft divides early. */
  divide?(digit: D): number;
  /** Beside a digit's metacarpal or metatarsal bone, `f` along it, on an edge. */
  beside(digit: D, edge: Edge, f: number): Vec3;
  /** Along a digit's edge. */
  along(digit: D, edge: Edge): Vec3[];
}

/**
 * The digital branches of a nerve or vessel from `from`: one trunk for every cleft between two digits, dividing before
 * it, and one for an edge that shares none.
 */
export function branches<D extends string, J>(from: J, order: readonly D[], b: Branches<D>, mm: readonly [number, number, number]): { path: (J | Vec3 | Vec3[])[]; mm: readonly [number, number] }[] {
  const lines: { path: (J | Vec3 | Vec3[])[]; mm: readonly [number, number] }[] = [];
  const done = new Set<string>();
  for (const [digit, edge] of b.edges) {
    if (done.has(`${digit}:${edge}`)) continue;
    const mate = b.edges.find(([d, e]) => e !== edge && Math.abs(order.indexOf(d) - order.indexOf(digit)) === 1 && (order.indexOf(d) > order.indexOf(digit)) === (edge === b.next));
    if (!mate) {
      lines.push({ path: [from, b.beside(digit, edge, 0.68), b.along(digit, edge)], mm: [mm[1], mm[2]] });
      continue;
    }
    done.add(`${mate[0]}:${mate[1]}`);
    const cleft = (f: number) => scale(add(b.beside(digit, edge, f), b.beside(mate[0], mate[1], f)), 0.5);
    const at = b.divide?.(digit) ?? 0.78;
    const fork = cleft(at);
    lines.push({ path: [from, cleft(at * 0.64), fork], mm: [mm[0], mm[1]] });
    for (const [d, e] of [[digit, edge], mate] as const) lines.push({ path: [fork, b.along(d, e)], mm: [mm[1], mm[2]] });
  }
  return lines;
}

/** Along an edge of a finger from its base to `to` phalanges on, on the palm's side or the back's. The thumb is turned. */
export function finger(s: Side, name: Finger, edge: Edge, face: 'palm' | 'back', to = 3): Vec3[] {
  const e = edge === 'outer' ? 1 : -1;
  const f = face === 'palm' ? 0.75 : -0.75;
  const way: Offset = name === 'thumb' ? [0.8 * e - 0.6 * f, 0, 0.6 * e + 0.8 * f] : [e, 0, f];
  const bones = name === 'thumb' ? ['Proximal', 'Distal'] : ['Proximal', 'Middle', 'Distal'];
  return eased(bones.slice(0, to).flatMap((b) => (b === 'Distal' ? [0.3, 0.75] : [0.12, 0.5, 0.88]).map((at) => s.beside(`${b} phalanx of right ${name}`, at, way, 2))));
}

/** Along an edge of a toe, on the sole's side or the top. */
export function toe(s: Side, name: Toe, edge: Edge, face: 'sole' | 'top', to = 3): Vec3[] {
  const way: Offset = [edge === 'outer' ? 1 : -1, face === 'sole' ? -0.6 : 0.8, 0];
  const bones = name === 'big toe' ? ['Proximal', 'Distal'] : ['Proximal', 'Middle', 'Distal'];
  return eased(bones.slice(0, to).flatMap((b) => (b === 'Proximal' ? [0.1, 0.5, 0.9] : [0.5]).map((at) => s.beside(`${b} phalanx of right ${name}`, at, way, 1.5))));
}

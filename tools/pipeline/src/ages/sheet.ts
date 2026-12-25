// The male skin is a double sheet: a second surface a few millimetres in, facing the flesh, which is never seen. Reshaped, it
// would show through the outer one wherever the two are thinner than the change of shape, so a new body goes without it.
import type { SimplifiedPart } from '../layer-glb.js';

/** Points this near one another are one point (metres). */
const SAME_M = 0.00005;
/** What a whole sheet holds at least (cubic metres). */
const SHEET_M3 = 0.01;

/**
 * The parts without the inner sheet, where there is one. The two sheets meet at the eyes and nostrils, so the head (part
 * `head`) is left as it is, and without it they are separate; the inner one, facing inwards, holds a negative volume.
 */
export function outerSheet(parts: readonly SimplifiedPart[], head: string): SimplifiedPart[] {
  const rest = parts.filter((p) => p.id !== head);
  // Every place on the skin, and which places the triangles join (union-find).
  const places = new Map<string, number>();
  const up: number[] = [];
  const root = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]!]!;
    return i;
  };
  const at = rest.map((p) => Array.from({ length: p.positions.length / 3 }, (_, v) => {
    const key = [0, 1, 2].map((a) => Math.round(p.positions[v * 3 + a]! / SAME_M)).join();
    let place = places.get(key);
    if (place === undefined) places.set(key, (place = up.push(up.length) - 1));
    return place;
  }));
  rest.forEach((p, k) => {
    for (let t = 0; t < p.indices.length; t++) if (t % 3 > 0) up[root(at[k]![p.indices[t]!]!)] = root(at[k]![p.indices[t - 1]!]!);
  });
  // Six times the volume each sheet holds, seen from the middle of the body.
  const middle = [0, 1, 2].map((a) => {
    let sum = 0;
    let n = 0;
    for (const p of rest) for (let v = a; v < p.positions.length; v += 3, n++) sum += p.positions[v]!;
    return sum / n;
  });
  const volume = new Map<number, number>();
  rest.forEach((p, k) => {
    for (let t = 0; t < p.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((e) => [0, 1, 2].map((r) => p.positions[p.indices[t + e]! * 3 + r]! - middle[r]!)) as [number[], number[], number[]];
      const six = a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
      const sheet = root(at[k]![p.indices[t]!]!);
      volume.set(sheet, (volume.get(sheet) ?? 0) + six);
    }
  });
  const inner = new Set([...volume].filter(([, six]) => six / 6 < -SHEET_M3).map(([sheet]) => sheet));
  if (inner.size === 0) return [...parts];
  return parts.map((p) => {
    const k = rest.indexOf(p);
    return k < 0 ? p : only(p, (t) => !inner.has(root(at[k]![p.indices[t]!]!)));
  });
}

/** The part with only the triangles (by their first index) that pass, and their points. */
function only(p: SimplifiedPart, keep: (t: number) => boolean): SimplifiedPart {
  const to = new Map<number, number>();
  const indices: number[] = [];
  for (let t = 0; t < p.indices.length; t += 3) {
    if (!keep(t)) continue;
    for (let e = 0; e < 3; e++) {
      const v = p.indices[t + e]!;
      if (!to.has(v)) to.set(v, to.size);
      indices.push(to.get(v)!);
    }
  }
  const pick = (from: Float32Array) => Float32Array.from([...to.keys()].flatMap((v) => [from[v * 3]!, from[v * 3 + 1]!, from[v * 3 + 2]!]));
  return { id: p.id, positions: pick(p.positions), normals: pick(p.normals), indices: Uint32Array.from(indices) };
}

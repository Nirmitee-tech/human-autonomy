// Shading for skin whose shape was made anew.
import type { SimplifiedPart } from '../layer-glb.js';

/** Points this near one another are one point (metres). */
const SAME_M = 0.00005;

/** A triangle this thin (its height over its longest side) faces anywhere: it has no say in the shading. */
const SLIVER = 0.03;

/**
 * Shades the parts as one smooth surface where `share` says (per part and point, 0 to 1): the point's normal from the
 * triangles round it, over the seams too. In place.
 */
export function smoothNormals(parts: readonly SimplifiedPart[], share: readonly ArrayLike<number>[]): void {
  const sums = new Map<string, number[]>();
  const key = (p: SimplifiedPart, v: number) => [0, 1, 2].map((a) => Math.round(p.positions[v * 3 + a]! / SAME_M)).join();
  for (const part of parts) {
    const keys = Array.from({ length: part.positions.length / 3 }, (_, v) => key(part, v));
    for (let t = 0; t < part.indices.length; t += 3) {
      const [i, j, k] = [part.indices[t]!, part.indices[t + 1]!, part.indices[t + 2]!];
      const [a, b, c] = [i, j, k].map((v) => [0, 1, 2].map((r) => part.positions[v * 3 + r]!)) as [number[], number[], number[]];
      const u = b.map((x, r) => x - a[r]!), v = c.map((x, r) => x - a[r]!);
      const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const length = Math.hypot(...n);
      const longest = Math.max(...[u, v, c.map((x, r) => x - b[r]!)].map((s) => Math.hypot(...s)));
      if (length <= SLIVER * longest * longest) continue;
      const corners: [number, number[], number[], number[]][] = [[i, a, b, c], [j, b, c, a], [k, c, a, b]];
      for (const [at, o, p, q] of corners) {
        const s = p.map((x, r) => x - o[r]!), w = q.map((x, r) => x - o[r]!);
        const cos = (s[0]! * w[0]! + s[1]! * w[1]! + s[2]! * w[2]!) / ((Math.hypot(...s) * Math.hypot(...w)) || 1);
        const angle = Math.acos(Math.min(1, Math.max(-1, cos)));
        const sum = sums.get(keys[at]!) ?? [0, 0, 0];
        for (let r = 0; r < 3; r++) sum[r]! += (n[r]! / length) * angle;
        sums.set(keys[at]!, sum);
      }
    }
    for (let v = 0; v < keys.length; v++) if (!sums.has(keys[v]!)) sums.set(keys[v]!, [0, 0, 0]);
  }
  parts.forEach((part, k) => {
    for (let v = 0; v < part.positions.length / 3; v++) {
      const w = share[k]![v]!;
      const sum = sums.get(key(part, v))!;
      const length = Math.hypot(...sum);
      if (w === 0 || length === 0) continue;
      const n = sum.map((c, r) => (w * c) / length + (1 - w) * part.normals[v * 3 + r]!);
      const size = Math.hypot(...n) || 1;
      for (let r = 0; r < 3; r++) part.normals[v * 3 + r] = n[r]! / size;
    }
  });
}

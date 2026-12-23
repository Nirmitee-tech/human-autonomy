// Polylines for the drawn nerves and lymph vessels (glTF space, metres): measuring, sampling and smoothing them.
import { add, dist, scale, sub, type Vec3 } from '../skin/vec.js';

/** A polyline of at least two points. `t` along it runs from 0 at its first point to 1 at its last, by length. */
export type Curve = readonly Vec3[];

export function curveLength(c: Curve): number {
  let n = 0;
  for (let i = 1; i < c.length; i++) n += dist(c[i - 1]!, c[i]!);
  return n;
}

const lerp = (a: Vec3, b: Vec3, s: number): Vec3 => add(a, scale(sub(b, a), s));

/** Where `t` falls: the segment it is on and how far along that. */
function locate(c: Curve, t: number): { i: number; s: number } {
  let left = Math.max(0, Math.min(1, t)) * curveLength(c);
  for (let i = 1; i < c.length; i++) {
    const d = dist(c[i - 1]!, c[i]!);
    if (left <= d && d > 0) return { i: i - 1, s: left / d };
    left -= d;
  }
  return { i: c.length - 2, s: 1 };
}

/** The point at `t`, clamped to the ends. */
export function pointAt(c: Curve, t: number): Vec3 {
  const { i, s } = locate(c, t);
  return s === 1 ? [...c[i + 1]!] : lerp(c[i]!, c[i + 1]!, s);
}

/** The piece from `from` to `to`; backwards when `from` is the larger. */
export function slice(c: Curve, from: number, to: number): Vec3[] {
  if (from > to) return slice(c, to, from).reverse();
  const a = locate(c, from);
  const b = locate(c, to);
  const inner = c.slice(a.i + 1, b.i + 1).map((p): Vec3 => [...p]);
  const out = [pointAt(c, from), ...inner, pointAt(c, to)];
  return out.filter((p, i) => i === 0 || dist(p, out[i - 1]!) > 1e-9);
}

/** The same path with points at even steps of at most `step`, both ends kept. */
export function resample(c: Curve, step: number): Vec3[] {
  const n = Math.max(1, Math.ceil(curveLength(c) / step - 1e-9));
  const out: Vec3[] = [[...c[0]!]];
  const total = curveLength(c);
  let i = 1;
  let done = 0;
  for (let k = 1; k < n; k++) {
    const want = (k / n) * total;
    while (i < c.length - 1 && done + dist(c[i - 1]!, c[i]!) < want) done += dist(c[i - 1]!, c[i++]!);
    out.push(lerp(c[i - 1]!, c[i]!, (want - done) / (dist(c[i - 1]!, c[i]!) || 1)));
  }
  out.push([...c.at(-1)!]);
  return out;
}

/** A smooth curve through `points` (centripetal Catmull–Rom, which makes no loops), sampled about every `step`. */
export function through(points: Curve, step: number): Vec3[] {
  const p = points.filter((q, i) => i === 0 || dist(q, points[i - 1]!) > 1e-6);
  if (p.length < 2) throw new Error('a curve needs two different points');
  if (p.length === 2) return resample(p, step);
  const before = add(p[0]!, sub(p[0]!, p[1]!));
  const after = add(p.at(-1)!, sub(p.at(-1)!, p.at(-2)!));
  const all = [before, ...p, after];
  const out: Vec3[] = [];
  for (let i = 1; i < all.length - 2; i++) {
    const [a, b, c, d] = [all[i - 1]!, all[i]!, all[i + 1]!, all[i + 2]!];
    const t1 = Math.sqrt(dist(a, b));
    const t2 = t1 + Math.sqrt(dist(b, c));
    const t3 = t2 + Math.sqrt(dist(c, d));
    const n = Math.max(1, Math.ceil(dist(b, c) / step));
    for (let k = 0; k < n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const mix = (u: Vec3, v: Vec3, s: number, e: number): Vec3 => lerp(u, v, (t - s) / (e - s));
      const [ab, bc, cd] = [mix(a, b, 0, t1), mix(b, c, t1, t2), mix(c, d, t2, t3)];
      out.push(mix(mix(ab, bc, 0, t2), mix(bc, cd, t1, t3), t1, t2));
    }
  }
  out.push([...p.at(-1)!]);
  return out;
}

/** The place on `c` nearest to `p`. */
export function nearestOn(c: Curve, p: Vec3): { t: number; point: Vec3; distance: number } {
  let best = { at: 0, point: c[0]!, distance: dist(c[0]!, p) };
  let done = 0;
  for (let i = 1; i < c.length; i++) {
    const [a, b] = [c[i - 1]!, c[i]!];
    const d = dist(a, b);
    if (d === 0) continue;
    const ab = sub(b, a);
    const ap = sub(p, a);
    const s = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (d * d)));
    const q = lerp(a, b, s);
    const away = dist(q, p);
    if (away < best.distance) best = { at: done + s * d, point: q, distance: away };
    done += d;
  }
  return { t: done === 0 ? 0 : best.at / done, point: [...best.point], distance: best.distance };
}

/** Each point moved towards its neighbours' middle, `rounds` times; the ends stay. */
export function relax(c: Curve, rounds: number): Vec3[] {
  let now = c.map((p): Vec3 => [...p]);
  for (let r = 0; r < rounds; r++) {
    now = now.map((p, i) => (i === 0 || i === now.length - 1 ? p : lerp(p, scale(add(now[i - 1]!, now[i + 1]!), 0.5), 0.5)));
  }
  return now;
}

// The meshes of the drawn nerves and lymph vessels: tubes along curves, and lymph nodes. Closed, wound outwards, with
// smooth normals, and no finer than they need to be: they are written as made, not simplified.
import type { ObjMesh } from '../obj.js';
import { add, cross, dist, dot, scale, sub, unit, type Vec3 } from '../skin/vec.js';
import { curveLength, type Curve } from './curve.js';

export type Shape = Pick<ObjMesh, 'positions' | 'normals' | 'indices'>;

/** How far a tube's rings may cut the corner of its curve, and the longest gap between two of them (metres). */
const RING_ERROR_M = 0.00025;
const RING_GAP_M = 0.02;

/** The indices of `c` to put a ring at: its ends, and between them as many as keep within RING_ERROR_M of it. */
function ringsOf(c: Curve): number[] {
  const kept = [0];
  const visit = (a: number, b: number): void => {
    let worst = -1;
    let far = RING_ERROR_M;
    const ab = sub(c[b]!, c[a]!);
    const len2 = dot(ab, ab) || 1;
    for (let i = a + 1; i < b; i++) {
      const s = Math.max(0, Math.min(1, dot(sub(c[i]!, c[a]!), ab) / len2));
      const d = dist(c[i]!, add(c[a]!, scale(ab, s)));
      if (d > far) [worst, far] = [i, d];
    }
    if (worst < 0 && dist(c[a]!, c[b]!) > RING_GAP_M && b - a > 1) worst = (a + b) >> 1;
    if (worst >= 0) {
      visit(a, worst);
      visit(worst, b);
    } else {
      kept.push(b);
    }
  };
  visit(0, c.length - 1);
  return kept;
}

const sidesFor = (radius: number): number => (radius < 0.0009 ? 6 : radius < 0.0025 ? 8 : 12);

/** A round tube along `c`, its radius running from `from` to `to`, with rounded ends. */
export function tube(c: Curve, from: number, to = from): Shape {
  const line = c.filter((p, i) => i === 0 || dist(p, c[i - 1]!) > 1e-7);
  if (line.length < 2) throw new Error('a tube needs a curve of some length');
  const at = ringsOf(line);
  const total = curveLength(line);
  const along: number[] = [0];
  for (let i = 1; i < line.length; i++) along.push(along[i - 1]! + dist(line[i - 1]!, line[i]!));
  const sides = sidesFor(Math.max(from, to));
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const put = (p: Vec3, n: Vec3) => {
    positions.push(...p);
    normals.push(...unit(n));
  };
  /** The direction of travel at ring k: the mean of the way in and the way out. */
  const tangent = (k: number): Vec3 => {
    const p = line[at[k]!]!;
    const back = k > 0 ? unit(sub(p, line[at[k - 1]!]!)) : undefined;
    const on = k < at.length - 1 ? unit(sub(line[at[k + 1]!]!, p)) : undefined;
    const mean = back && on ? add(back, on) : (back ?? on)!;
    return dot(mean, mean) > 1e-8 ? unit(mean) : (on ?? back)!;
  };
  let u: Vec3 = [0, 0, 0];
  const ring = (centre: Vec3, radius: number, dir: Vec3, lean: number) => {
    const v = cross(dir, u);
    for (let s = 0; s < sides; s++) {
      const a = (2 * Math.PI * s) / sides;
      const out = add(scale(u, Math.cos(a)), scale(v, Math.sin(a)));
      put(add(centre, scale(out, radius)), add(out, scale(dir, lean)));
    }
  };
  let rings = 0;
  for (let k = 0; k < at.length; k++) {
    const dir = tangent(k);
    // Carry the last ring's frame along, so the tube does not twist.
    let side = sub(u, scale(dir, dot(u, dir)));
    if (dot(side, side) < 1e-8) side = cross(dir, Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    u = unit(side);
    const p = line[at[k]!]!;
    const radius = from + ((to - from) * along[at[k]!]!) / total;
    if (k === 0) {
      put(sub(p, scale(dir, radius)), scale(dir, -1));
      ring(sub(p, scale(dir, radius * 0.7)), radius * 0.7, dir, -1);
      rings++;
    }
    ring(p, radius, dir, 0);
    rings++;
    if (k === at.length - 1) {
      ring(add(p, scale(dir, radius * 0.7)), radius * 0.7, dir, 1);
      rings++;
      put(add(p, scale(dir, radius)), dir);
    }
  }
  const first = 1;
  const last = first + (rings - 1) * sides;
  for (let s = 0; s < sides; s++) {
    const n = (s + 1) % sides;
    indices.push(0, first + n, first + s);
    for (let r = 0; r < rings - 1; r++) {
      const [a, b] = [first + r * sides + s, first + r * sides + n];
      indices.push(a, b, b + sides, a, b + sides, a + sides);
    }
    indices.push(last + s, last + n, last + sides);
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

const NODE_ROWS = 6;
const NODE_SIDES = 9;

/** A lymph node: a bean about `radius` across its middle, half as long again along `axis`, a little dented on one side. */
export function node(centre: Vec3, radius: number, axis: Vec3): Shape {
  const y = unit(axis);
  const x = unit(cross(y, Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const z = cross(x, y);
  const place = (lat: number, lon: number): Vec3 => {
    const [c, s] = [Math.cos(lat), Math.sin(lat)];
    const dent = 1 - 0.28 * Math.max(0, Math.cos(lon)) ** 2 * c ** 2;
    const [a, b, h] = [radius * c * Math.cos(lon) * dent, radius * 0.85 * c * Math.sin(lon), radius * 1.45 * s];
    return add(centre, add(scale(x, a), add(scale(z, b), scale(y, h))));
  };
  const at = (row: number, side: number): Vec3 => place(-Math.PI / 2 + (Math.PI * row) / NODE_ROWS, (2 * Math.PI * side) / NODE_SIDES);
  const points: Vec3[] = [at(0, 0)];
  for (let r = 1; r < NODE_ROWS; r++) for (let s = 0; s < NODE_SIDES; s++) points.push(at(r, s));
  points.push(at(NODE_ROWS, 0));
  const indices: number[] = [];
  const top = points.length - 1;
  const last = top - NODE_SIDES;
  for (let s = 0; s < NODE_SIDES; s++) {
    const n = (s + 1) % NODE_SIDES;
    indices.push(0, 1 + s, 1 + n);
    for (let r = 0; r < NODE_ROWS - 2; r++) {
      const [a, b] = [1 + r * NODE_SIDES + s, 1 + r * NODE_SIDES + n];
      indices.push(a, a + NODE_SIDES, b + NODE_SIDES, a, b + NODE_SIDES, b);
    }
    indices.push(last + s, top, last + n);
  }
  const sum = points.map((): Vec3 => [0, 0, 0]);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    const n = cross(sub(points[b]!, points[a]!), sub(points[c]!, points[a]!));
    for (const v of [a, b, c]) sum[v] = add(sum[v]!, n);
  }
  return { positions: Float32Array.from(points.flat()), normals: Float32Array.from(sum.flatMap((n) => unit(n))), indices: Uint32Array.from(indices) };
}

/** Several shapes as one mesh. */
export function joined(shapes: readonly Shape[], id: string, name: string): ObjMesh {
  const positions = new Float32Array(shapes.reduce((n, s) => n + s.positions.length, 0));
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array(shapes.reduce((n, s) => n + s.indices.length, 0));
  let v = 0;
  let k = 0;
  for (const s of shapes) {
    positions.set(s.positions, v);
    normals.set(s.normals, v);
    for (const i of s.indices) indices[k++] = i + v / 3;
    v += s.positions.length;
  }
  return { fileId: id, conceptId: '', name, positions, normals, indices };
}

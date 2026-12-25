// The map from his body to hers (tools/female's `body` step): radial-basis maps applied one after another, from
// BodyParts3D's millimetres in his standing pose to the same frame in hers; and the last touch that keeps what it
// carries under her skin.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Vec3 } from './glb.js';
import { closestOnTriangle, SurfaceUnion } from './lungs/checks.js';
import type { ObjMesh } from './obj.js';

/** One map: p → p + Σ −|q − cᵢ| wᵢ + (1, q)·A, with q = (p − centre) / size. */
export interface RadialMap {
  centre: Vec3;
  size: number;
  /** cᵢ: x, y, z per centre. */
  centres: Float64Array;
  /** wᵢ (x, y, z per centre), then the affine part's four rows: constant, x, y, z. */
  weights: Float64Array;
}

export interface BodyMap {
  maps: RadialMap[];
  /** Added at the end (mm). */
  shift: Vec3;
}

/** A map in `map.json`; its numbers follow in `centres.f32` and `weights.f64`, in the order the maps are listed. */
export interface RadialHead {
  centres: number;
  centre: Vec3;
  size: number;
}

/** Reads the unzipped map source. */
export async function readBodyMap(dir: string): Promise<BodyMap> {
  const head = JSON.parse(await readFile(join(dir, 'map.json'), 'utf8')) as { maps: RadialHead[]; shift: Vec3 };
  return { maps: await readRadialMaps(dir, head.maps), shift: head.shift };
}

/** The numbers of the maps `heads` lists, which must be all the unzipped source holds. */
export async function readRadialMaps(dir: string, heads: readonly RadialHead[]): Promise<RadialMap[]> {
  const values = async (file: string, bytes: 4 | 8): Promise<Float64Array> => {
    const data = await readFile(join(dir, file));
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return Float64Array.from({ length: data.byteLength / bytes }, (_, i) => (bytes === 4 ? view.getFloat32(i * 4, true) : view.getFloat64(i * 8, true)));
  };
  const [centres, weights] = await Promise.all([values('centres.f32', 4), values('weights.f64', 8)]);
  let c = 0;
  let w = 0;
  const maps = heads.map((m): RadialMap => ({
    centre: m.centre,
    size: m.size,
    centres: centres.subarray(c, (c += m.centres * 3)),
    weights: weights.subarray(w, (w += (m.centres + 4) * 3)),
  }));
  if (c !== centres.length || w !== weights.length || maps.length === 0) throw new Error('the body map\'s files do not match its map.json');
  return maps;
}

/** Moves `p` (x, y, z triples) by one map, and turns the normals `n` with it (by the cofactors of its gradient), in place. */
export function applyMap(map: RadialMap, p: Float64Array, n: Float64Array): void {
  const count = map.centres.length / 3;
  const { size, weights } = map;
  const [ox, oy, oz] = map.centre;
  const cx = new Float64Array(count), cy = new Float64Array(count), cz = new Float64Array(count);
  const wx = new Float64Array(count), wy = new Float64Array(count), wz = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    cx[i] = map.centres[i * 3]!;
    cy[i] = map.centres[i * 3 + 1]!;
    cz[i] = map.centres[i * 3 + 2]!;
    wx[i] = weights[i * 3]!;
    wy[i] = weights[i * 3 + 1]!;
    wz[i] = weights[i * 3 + 2]!;
  }
  const A = weights.subarray(count * 3);
  for (let v = 0; v < p.length; v += 3) {
    const x = (p[v]! - ox) / size, y = (p[v + 1]! - oy) / size, z = (p[v + 2]! - oz) / size;
    let sx = 0, sy = 0, sz = 0;
    let xx = 0, xy = 0, xz = 0, yx = 0, yy = 0, yz = 0, zx = 0, zy = 0, zz = 0;
    for (let i = 0; i < count; i++) {
      const dx = x - cx[i]!, dy = y - cy[i]!, dz = z - cz[i]!;
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const a = wx[i]!, b = wy[i]!, c = wz[i]!;
      sx -= r * a;
      sy -= r * b;
      sz -= r * c;
      const k = r > 1e-12 ? 1 / r : 0;
      const ux = dx * k, uy = dy * k, uz = dz * k;
      xx -= a * ux;
      xy -= a * uy;
      xz -= a * uz;
      yx -= b * ux;
      yy -= b * uy;
      yz -= b * uz;
      zx -= c * ux;
      zy -= c * uy;
      zz -= c * uz;
    }
    p[v]! += sx + A[0]! + x * A[3]! + y * A[6]! + z * A[9]!;
    p[v + 1]! += sy + A[1]! + x * A[4]! + y * A[7]! + z * A[10]!;
    p[v + 2]! += sz + A[2]! + x * A[5]! + y * A[8]! + z * A[11]!;
    const a = 1 + (xx + A[3]!) / size, b = (xy + A[6]!) / size, c = (xz + A[9]!) / size;
    const d = (yx + A[4]!) / size, e = 1 + (yy + A[7]!) / size, f = (yz + A[10]!) / size;
    const g = (zx + A[5]!) / size, h = (zy + A[8]!) / size, i = 1 + (zz + A[11]!) / size;
    const nx = n[v]!, ny = n[v + 1]!, nz = n[v + 2]!;
    const tx = (e * i - f * h) * nx + (f * g - d * i) * ny + (d * h - e * g) * nz;
    const ty = (c * h - b * i) * nx + (a * i - c * g) * ny + (b * g - a * h) * nz;
    const tz = (b * f - c * e) * nx + (c * d - a * f) * ny + (a * e - b * d) * nz;
    const len = Math.hypot(tx, ty, tz);
    if (len > 0) {
      n[v] = tx / len;
      n[v + 1] = ty / len;
      n[v + 2] = tz / len;
    }
  }
}

/** How a carried part's arrays look: glTF space (metres, Y-up) with a placement offset added. */
export interface Placed {
  positions: Float32Array;
  normals: Float32Array;
}

/** His geometry (placed at `from`, his offset) carried onto her body and placed at `to`, her offset. New arrays. */
export function carry(map: BodyMap, his: Placed, from: Vec3, to: Vec3): Placed {
  const p = new Float64Array(his.positions.length);
  const n = new Float64Array(p.length);
  // glTF (x, y, z) metres is BodyParts3D (x, −z, y) millimetres (coords.ts).
  for (let v = 0; v < p.length; v += 3) {
    p[v] = (his.positions[v]! - from[0]) * 1000;
    p[v + 1] = -(his.positions[v + 2]! - from[2]) * 1000;
    p[v + 2] = (his.positions[v + 1]! - from[1]) * 1000;
    n[v] = his.normals[v]!;
    n[v + 1] = -his.normals[v + 2]!;
    n[v + 2] = his.normals[v + 1]!;
  }
  for (const m of map.maps) applyMap(m, p, n);
  const positions = new Float32Array(p.length);
  const normals = new Float32Array(p.length);
  for (let v = 0; v < p.length; v += 3) {
    positions[v] = (p[v]! + map.shift[0]) / 1000 + to[0];
    positions[v + 1] = (p[v + 2]! + map.shift[2]) / 1000 + to[1];
    positions[v + 2] = -(p[v + 1]! + map.shift[1]) / 1000 + to[2];
    normals[v] = n[v]!;
    normals[v + 1] = n[v + 2]!;
    normals[v + 2] = -n[v + 1]!;
  }
  return { positions, normals };
}

/** Where `carryAll` keeps what it carried: some two minutes' work for all her layers. */
const CACHE_DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), '.cache', 'female-carried');

/**
 * `carry` for a layer's parts, kept in `<cacheDir>/<name>.bin` under a hash of all it depends on: the map (its pinned
 * sha256), this file, the offsets and his geometry. A missing or other entry is carried again and replaced.
 */
export async function carryAll(name: string, map: BodyMap, mapSha: string, his: readonly Placed[], from: Vec3, to: Vec3, cacheDir = CACHE_DIR): Promise<Placed[]> {
  return keptCarry(join(cacheDir, `${name}.bin`), [mapSha, await readFile(fileURLToPath(import.meta.url)), JSON.stringify([from, to])], his, (p) => carry(map, p, from, to));
}

/** `move` for each part, kept in `file` under a hash of the parts and of `on`: all else that the result depends on. */
export async function keptCarry(file: string, on: readonly (string | Uint8Array)[], his: readonly Placed[], move: (part: Placed) => Placed): Promise<Placed[]> {
  const hash = createHash('sha256');
  for (const x of on) hash.update(x);
  const bytes = (a: Float32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  for (const p of his) hash.update(`${p.positions.length},`).update(bytes(p.positions)).update(bytes(p.normals));
  const key = hash.digest();
  const floats = his.reduce((n, p) => n + p.positions.length * 2, 0);
  const held = await readFile(file).catch(() => undefined);
  let all: Float32Array;
  if (held?.length === key.length + floats * 4 && held.subarray(0, key.length).equals(key)) {
    all = new Float32Array(Uint8Array.from(held.subarray(key.length)).buffer);
  } else {
    all = new Float32Array(floats);
    let k = 0;
    for (const p of his) {
      const c = move(p);
      all.set(c.positions, k);
      all.set(c.normals, k + c.positions.length);
      k += c.positions.length * 2;
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, Buffer.concat([key, bytes(all)]));
    await rename(`${file}.tmp`, file);
  }
  let k = 0;
  return his.map((p) => {
    const n = p.positions.length;
    k += n * 2;
    return { positions: all.slice(k - n * 2, k - n), normals: all.slice(k - n, k) };
  });
}

/** What lies less than TUCK_FROM_M under her skin, or outside it, is moved in, no nearer than TUCK_TO_M (metres). */
export const TUCK_FROM_M = 0.008;
export const TUCK_TO_M = 0.0012;

/** The depth something at depth `d` (negative outside) goes to: smooth, in the same order, and unchanged from `from` on. */
export function tuckedDepth(d: number, from = TUCK_FROM_M, to = TUCK_TO_M): number {
  if (d >= from) return d;
  const span = from - to;
  return to + span * Math.exp((d - from) / span);
}

/** Her skin, for `tuck`: whether a point is inside it, and the nearest point of it when that is within TUCK_FROM_M. */
export class SkinBand {
  private readonly surface: SurfaceUnion;
  /** 9 coordinates per triangle. */
  private readonly triangles: Float64Array;
  /** Cell (TUCK_FROM_M wide) → the triangles whose box, grown by TUCK_FROM_M, meets it. */
  private readonly cells = new Map<number, number[]>();

  constructor(meshes: ObjMesh[]) {
    this.surface = new SurfaceUnion(meshes);
    this.triangles = new Float64Array(meshes.reduce((n, m) => n + m.indices.length, 0) * 3);
    let k = 0;
    for (const m of meshes) for (const i of m.indices) for (let a = 0; a < 3; a++) this.triangles[k++] = m.positions[i * 3 + a]!;
    for (let t = 0; t < this.triangles.length; t += 9) {
      const [lo, hi] = [Math.min, Math.max].map((f, end) =>
        [0, 1, 2].map((a) => cellOf(f(this.triangles[t + a]!, this.triangles[t + a + 3]!, this.triangles[t + a + 6]!) + (end ? TUCK_FROM_M : -TUCK_FROM_M))),
      ) as [number[], number[]];
      for (let x = lo[0]!; x <= hi[0]!; x++)
        for (let y = lo[1]!; y <= hi[1]!; y++)
          for (let z = lo[2]!; z <= hi[2]!; z++) {
            const key = cellKey(x, y, z);
            const held = this.cells.get(key);
            if (held) held.push(t);
            else this.cells.set(key, [t]);
          }
    }
  }

  contains(p: Vec3): boolean {
    return this.surface.contains(p);
  }

  /** The nearest point of the skin, or undefined when it is further than TUCK_FROM_M (always given with `anywhere`). */
  nearest(p: Vec3, anywhere = false): { point: Vec3; distance: number } | undefined {
    const out = [0, 0, 0];
    const best: Vec3 = [0, 0, 0];
    let least = TUCK_FROM_M ** 2;
    let found = false;
    for (const t of this.cells.get(cellKey(cellOf(p[0]), cellOf(p[1]), cellOf(p[2]))) ?? []) {
      const d = closestOnTriangle(this.triangles, t, p[0], p[1], p[2], out);
      if (d >= least) continue;
      least = d;
      found = true;
      for (let a = 0; a < 3; a++) best[a] = out[a]!;
    }
    if (found) return { point: best, distance: Math.sqrt(least) };
    return anywhere ? this.surface.closestPoint(p) : undefined;
  }
}

const cellOf = (x: number): number => Math.floor(x / TUCK_FROM_M);
/** One number for a cell within 4 m of the origin. */
const cellKey = (x: number, y: number, z: number): number => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);

/**
 * Moves `positions` (placed at `offset`) under `skin` (before any offset), in place; returns the most any was outside it (m).
 * `from` (at most TUCK_FROM_M) and `to` as for `tuckedDepth`.
 */
export function tuck(positions: Float32Array, skin: SkinBand, offset: Vec3, from = TUCK_FROM_M, to = TUCK_TO_M): number {
  let worst = 0;
  for (let v = 0; v < positions.length; v += 3) {
    const p: Vec3 = [positions[v]! - offset[0], positions[v + 1]! - offset[1], positions[v + 2]! - offset[2]];
    const inside = skin.contains(p);
    const near = skin.nearest(p, !inside);
    if (!near) continue;
    const { point, distance } = near;
    if (!inside) worst = Math.max(worst, distance);
    if (distance < 1e-7) continue; // on the skin: no way in to go by
    // The way in, and how far: along the line to the nearest point of the skin.
    const s = inside ? 1 : -1;
    const move = tuckedDepth(s * distance, from, to) - s * distance;
    for (let a = 0; a < 3; a++) positions[v + a]! += ((s * (p[a]! - point[a]!)) / distance) * move;
  }
  return worst;
}

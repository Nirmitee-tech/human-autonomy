// The map from an adult body to another age group's (tools/ages), from the packaged adult's own space (metres, Y-up, on
// the floor) to the same in the new body: one map for the body, one for the lower arms and hands, which may slide past
// the thighs where one smooth map could not, and a last one for the skin alone.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMap, keptCarry, readRadialMaps, type Placed, type RadialHead, type RadialMap } from '../female-map.js';
import type { Vec3 } from '../glb.js';

/** One arm's part of space: along it, 0 is the elbow and 1 the wrist; up to `until` along, points with p · normal > off are the arm's. */
export interface Reach {
  elbow: Vec3;
  wrist: Vec3;
  planes: { until: number; normal: Vec3; off: number }[];
}

export interface AgeMap {
  body: RadialMap;
  arms: RadialMap;
  /** Where along the lower arm the body's map gives way to the arms'. */
  blend: [number, number];
  reach: Reach[];
  /** After the others, for the skin only. */
  skin?: RadialMap;
}

/** Reads the unzipped map source; `group` and `sex` must be those it was made for. */
export async function readAgeMap(dir: string, group: string, sex: string): Promise<AgeMap> {
  const head = JSON.parse(await readFile(join(dir, 'map.json'), 'utf8')) as {
    maps: RadialHead[];
    arms: RadialHead & { blend: [number, number]; reach: Reach[] };
    skin?: RadialHead;
    group: string;
    sex: string;
  };
  if (head.group !== group || head.sex !== sex) throw new Error(`the ${sex} ${group}'s map was made for the ${head.sex} ${head.group}`);
  const [body, arms, skin] = await readRadialMaps(dir, [...head.maps, head.arms, ...(head.skin ? [head.skin] : [])]);
  return { body: body!, arms: arms!, blend: head.arms.blend, reach: head.arms.reach, ...(skin ? { skin } : {}) };
}

/** How far a point (the map's millimetres) goes by the arms' map: 0 for the body, 1 from the wrist on. */
export function armShare(map: Pick<AgeMap, 'blend' | 'reach'>, x: number, y: number, z: number): number {
  let share = 0;
  for (const { elbow, wrist, planes } of map.reach) {
    const ax = wrist[0] - elbow[0], ay = wrist[1] - elbow[1], az = wrist[2] - elbow[2];
    const along = ((x - elbow[0]) * ax + (y - elbow[1]) * ay + (z - elbow[2]) * az) / (ax * ax + ay * ay + az * az);
    const s = Math.min(1, Math.max(0, (along - map.blend[0]) / (map.blend[1] - map.blend[0])));
    if (s === 0) continue;
    const plane = planes.find((p) => along <= p.until);
    if (plane && x * plane.normal[0] + y * plane.normal[1] + z * plane.normal[2] > plane.off) share = Math.max(share, s * s * (3 - 2 * s));
  }
  return share;
}

/** Moves `p` by the body's and arms' maps, each point by its share; turns `n` with it. In place. */
function applySplit(map: AgeMap, p: Float64Array, n: Float64Array): void {
  const count = p.length / 3;
  const share = Float64Array.from({ length: count }, (_, i) => armShare(map, p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!));
  const run = (by: RadialMap, pick: number[]): void => {
    const q = Float64Array.from(pick.flatMap((i) => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!]));
    const m = Float64Array.from(pick.flatMap((i) => [n[i * 3]!, n[i * 3 + 1]!, n[i * 3 + 2]!]));
    applyMap(by, q, m);
    pick.forEach((i, k) => {
      for (let a = 0; a < 3; a++) {
        p[i * 3 + a] = q[k * 3 + a]!;
        n[i * 3 + a] = m[k * 3 + a]!;
      }
    });
  };
  const body: number[] = [], arms: number[] = [], mixed: number[] = [];
  for (let i = 0; i < count; i++) (share[i] === 0 ? body : share[i] === 1 ? arms : mixed).push(i);
  if (mixed.length > 0) blend(map, p, n, mixed);
  run(map.body, body);
  run(map.arms, arms);
}

/** Between the two maps: each point by both, and its normal by the slope of the mix, measured over STEP. */
const STEP = 0.5; // mm
function blend(map: AgeMap, p: Float64Array, n: Float64Array, pick: readonly number[]): void {
  const steps: Vec3[] = [[0, 0, 0], [STEP, 0, 0], [0, STEP, 0], [0, 0, STEP]];
  const from = Float64Array.from(pick.flatMap((i) => steps.flatMap((s) => [p[i * 3]! + s[0], p[i * 3 + 1]! + s[1], p[i * 3 + 2]! + s[2]])));
  const a = from.slice(), b = from.slice();
  applyMap(map.body, a, new Float64Array(a.length));
  applyMap(map.arms, b, new Float64Array(b.length));
  for (let v = 0; v < from.length; v += 3) {
    const w = armShare(map, from[v]!, from[v + 1]!, from[v + 2]!);
    for (let k = 0; k < 3; k++) a[v + k] = (1 - w) * a[v + k]! + w * b[v + k]!;
  }
  pick.forEach((i, k) => {
    const o = k * 12;
    const [u, v, w] = [3, 6, 9].map((s) => [0, 1, 2].map((r) => (a[o + s + r]! - a[o + r]!) / STEP)) as [number[], number[], number[]];
    const [nx, ny, nz] = [n[i * 3]!, n[i * 3 + 1]!, n[i * 3 + 2]!];
    const cross = (s: number[], t: number[], r: number) => s[(r + 1) % 3]! * t[(r + 2) % 3]! - s[(r + 2) % 3]! * t[(r + 1) % 3]!;
    const turned = [0, 1, 2].map((r) => cross(v, w, r) * nx + cross(w, u, r) * ny + cross(u, v, r) * nz);
    const length = Math.hypot(...turned) || 1;
    for (let r = 0; r < 3; r++) {
      p[i * 3 + r] = a[o + r]!;
      n[i * 3 + r] = turned[r]! / length;
    }
  });
}

/** The adult's geometry as the new body has it; `skin` also applies the skin's own map. New arrays. */
export function reshape(map: AgeMap, adult: Placed, skin: boolean): Placed {
  // Metres, (x, y, z), to the map's millimetres, (x, −z, y), and back.
  const swap = (from: ArrayLike<number>, scale: number) => {
    const out = new Float64Array(from.length);
    for (let v = 0; v < from.length; v += 3) {
      out[v] = from[v]! * scale;
      out[v + 1] = -from[v + 2]! * scale;
      out[v + 2] = from[v + 1]! * scale;
    }
    return out;
  };
  const back = (from: Float64Array, scale: number) => {
    const out = new Float32Array(from.length);
    for (let v = 0; v < from.length; v += 3) {
      out[v] = from[v]! * scale;
      out[v + 1] = from[v + 2]! * scale;
      out[v + 2] = -from[v + 1]! * scale;
    }
    return out;
  };
  const p = swap(adult.positions, 1000);
  const n = swap(adult.normals, 1);
  applySplit(map, p, n);
  if (skin && map.skin) applyMap(map.skin, p, n);
  return { positions: back(p, 0.001), normals: back(n, 1) };
}

/** `reshape` for a layer's parts, kept in `file` (some seconds' work a layer) until the map, this code or the adult changes. */
export async function reshapeAll(file: string, map: AgeMap, mapSha: string, adult: readonly Placed[], skin: boolean): Promise<Placed[]> {
  const code = await Promise.all(['./map.ts', '../female-map.ts'].map((f) => readFile(fileURLToPath(new URL(f, import.meta.url)))));
  return keptCarry(file, [mapSha, String(skin), ...code], adult, (p) => reshape(map, p, skin));
}

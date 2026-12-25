// The other age groups' bodies, reshaped from the packaged adults by tools/ages' maps. They need only the adults' models
// and the maps, so any machine can build them.
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgeGroup, Sex } from '../../../../packages/human-body/src/core/types.js';
import { SkinBand, tuck } from '../female-map.js';
import { fetchSource, pinnedSha256, type SourceId } from '../fetch.js';
import { inspectLayerGlb, packLayerGlb, type LayerId, type SimplifiedPart } from '../layer-glb.js';
import { NEUTRAL_SUFFIX } from '../layer-rules.js';
import { unpackParts } from '../unpack.js';
import { GROWING, inPieces } from './growing.js';
import { readAgeMap, reshapeAll, type AgeMap } from './map.js';
import { isLeftOut } from './parts.js';
import { smoothNormals } from './shading.js';
import { outerSheet } from './sheet.js';

/** The groups built from the adults: the age each is modelled on, its maps, and its height: a child's published one (WHO, median), an old body's our adult's less the published loss. */
export const AGED: readonly { group: AgeGroup; age: number; child: boolean; maps: Record<Sex, SourceId>; heightM: Record<Sex, number> }[] = [
  { group: 'baby', age: 1, child: true, maps: { male: 'baby-male-map', female: 'baby-female-map' }, heightM: { male: 0.757, female: 0.74 } },
  { group: 'kid', age: 8, child: true, maps: { male: 'kid-male-map', female: 'kid-female-map' }, heightM: { male: 1.2727, female: 1.2656 } },
  { group: 'old', age: 75, child: false, maps: { male: 'old-male-map', female: 'old-female-map' }, heightM: { male: 1.679, female: 1.622 } },
];

/**
 * A child's plain skin lies closer than the adult's did, so what runs just under it is tucked in after it: from this
 * depth on nothing moves, and nothing ends nearer the skin than the second (metres). Further outside than the third, the
 * maps are wrong.
 */
const TUCK_FROM_M = 0.004;
const TUCK_TO_M = 0.001;
const MAX_OUTSIDE_M = 0.012;

/** How far the skin's soles may lie from the floor, and its height from the published one (metres). */
const FLOOR_TOLERANCE_M = 0.003;
const HEIGHT_TOLERANCE_M = 0.006;

/** His head hair, which a person's height leaves out. */
const HEAD_HAIR = 'FMA54241';
const HEAD_SKIN = 'FMA12166';

const CACHE_DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), '.cache', 'reshaped');

export interface AgedLayerReport {
  file: string;
  map: { id: SourceId; sha256: string };
  parts: number;
  /** The adult's parts this body leaves out. */
  leftOut: string[];
  /** The bones it has in pieces, by the whole bone's id. */
  inPieces?: string[];
  triangles: number;
  bytes: number;
  heightM: number;
  /** The furthest any part lay outside the skin before it was tucked in (mm), and the part. */
  outsideSkin?: { mm: number; part: string };
}

/** A child's body has the plain skin of the hips where the adult's can be switched: that piece joins the skin round it. */
function joinNeutral(parts: readonly SimplifiedPart[]): SimplifiedPart[] {
  const pieces = new Map(parts.filter((p) => p.id.endsWith(NEUTRAL_SUFFIX)).map((p) => [p.id.slice(0, -NEUTRAL_SUFFIX.length), p]));
  return parts.filter((p) => !p.id.endsWith(NEUTRAL_SUFFIX)).map((p) => {
    const piece = pieces.get(p.id);
    if (!piece) return p;
    const base = p.positions.length / 3;
    return {
      id: p.id,
      positions: Float32Array.from([...p.positions, ...piece.positions]),
      normals: Float32Array.from([...p.normals, ...piece.normals]),
      indices: Uint32Array.from([...Array.from(p.indices), ...Array.from(piece.indices, (i) => i + base)]),
    };
  });
}

const once = new Map<string, Promise<unknown>>();
/** `make`'s result, made once per key. */
const kept = <T>(key: string, make: () => Promise<T>): Promise<T> => {
  if (!once.has(key)) once.set(key, make());
  return once.get(key) as Promise<T>;
};

/** Per point, how much of its shading must be made anew: none where it lies within 0.3 mm of `before`, all from 1.5 mm on. */
function laidAnew(after: Float32Array, before: Float32Array): Float32Array {
  return Float32Array.from({ length: after.length / 3 }, (_, v) => {
    const far = Math.hypot(after[v * 3]! - before[v * 3]!, after[v * 3 + 1]! - before[v * 3 + 1]!, after[v * 3 + 2]! - before[v * 3 + 2]!);
    return Math.min(1, Math.max(0, (far - 0.0003) / 0.0012));
  });
}

/** The adult's parts of a layer that this body has, reshaped, and the ids of those it leaves out. */
async function reshaped({ group, child, maps }: (typeof AGED)[number], sex: Sex, layer: LayerId, adult: Uint8Array): Promise<{ parts: SimplifiedPart[]; leftOut: string[] }> {
  const map = await kept(maps[sex], async (): Promise<AgeMap> => readAgeMap(await fetchSource(maps[sex]), group, sex));
  const all = await unpackParts(adult);
  const own = child ? joinNeutral(all.filter((p) => !isLeftOut(p.id, group))) : all;
  const has = child && layer === 'skeleton' ? inPieces(own, sex, group) : own;
  // His hair is a surface of its own, on the head's.
  const hair = has.filter((p) => p.id === HEAD_HAIR);
  const bare = layer === 'skin' ? new Map(outerSheet(has.filter((p) => !hair.includes(p)), HEAD_SKIN).map((p) => [p.id, p])) : undefined;
  const from = has.map((p) => bare?.get(p.id) ?? p);
  const sha256 = await pinnedSha256(maps[sex]);
  const file = join(CACHE_DIR, `${group}-${sex}-${layer}`);
  const moved = await reshapeAll(`${file}.bin`, map, sha256, from, false);
  const plain = layer === 'skin' && map.skin ? await reshapeAll(`${file}-plain.bin`, map, sha256, from, true) : moved;
  const parts = from.map((p, i): SimplifiedPart => ({ id: p.id, indices: p.indices, ...plain[i]! }));
  // Where the plain skin was laid anew, the adult's shading would still show the adult's shape.
  if (plain !== moved) smoothNormals(parts, parts.map((p, i) => laidAnew(p.positions, moved[i]!.positions)));
  return { parts, leftOut: child ? all.map((p) => p.id).filter((id) => isLeftOut(id, group)) : [] };
}

/**
 * One layer of an age group's body, from the adult's models of it and of the skin. Throws over `budget`, when the skin is
 * off the floor or its height, and when a part lies well outside the skin.
 */
export async function buildAgedLayer(aged: (typeof AGED)[number], sex: Sex, layer: LayerId, adult: Uint8Array, adultSkin: Uint8Array, budget: number): Promise<{ glb: Uint8Array; report: AgedLayerReport }> {
  const { group } = aged;
  const name = `${sex} ${group} ${layer}`;
  const { parts, leftOut } = await reshaped(aged, sex, layer, adult);
  // Her skin is one closed surface. His is a double sheet, which has no inside to test for; his plain skin moves far less.
  let outsideSkin: AgedLayerReport['outsideSkin'];
  if (layer !== 'skin' && aged.child && sex === 'female') {
    const band = await kept(`${group}/${sex}/${createHash('sha256').update(adultSkin).digest('hex')}`, async () =>
      new SkinBand((await reshaped(aged, sex, 'skin', adultSkin)).parts.map((p) => ({ fileId: p.id, conceptId: p.id, name: p.id, positions: p.positions, normals: p.normals, indices: Uint32Array.from(p.indices) }))));
    outsideSkin = { mm: 0, part: '' };
    for (const p of parts) {
      const outside = tuck(p.positions, band, [0, 0, 0], TUCK_FROM_M, TUCK_TO_M);
      if (outside > MAX_OUTSIDE_M) throw new Error(`${name}: ${p.id} lies ${(outside * 1000).toFixed(1)} mm outside the skin`);
      if (outside * 1000 > outsideSkin.mm) outsideSkin = { mm: Math.round(outside * 1e4) / 10, part: p.id };
    }
  }
  const glb = await packLayerGlb(parts, layer);
  if (glb.byteLength > budget) throw new Error(`${name} GLB is ${glb.byteLength} bytes, over the ${budget}-byte budget`);
  const info = await inspectLayerGlb(glb);
  const top = Math.max(...info.parts.filter((p) => p.id !== HEAD_HAIR).map((p) => p.box.max[1]));
  const heightM = Math.round((top - info.bounds.min[1]) * 1e4) / 1e4;
  if (layer === 'skin') {
    if (Math.abs(info.bounds.min[1]) > FLOOR_TOLERANCE_M) throw new Error(`${name}: the soles are ${(info.bounds.min[1] * 1000).toFixed(1)} mm from the floor`);
    if (Math.abs(heightM - aged.heightM[sex]) > HEIGHT_TOLERANCE_M) throw new Error(`${name} is ${heightM} m tall, not ${aged.heightM[sex]} m`);
  }
  const cut = layer === 'skeleton' ? GROWING.filter((g) => g.groups.includes(group) && parts.some((p) => p.id === g.pieces[0]!.id)).map((g) => g.whole) : [];
  const map = { id: aged.maps[sex], sha256: await pinnedSha256(aged.maps[sex]) };
  return {
    glb,
    report: { file: `${sex}/${group}/${layer}.glb`, map, parts: parts.length, leftOut, ...(cut.length > 0 ? { inPieces: cut } : {}), triangles: info.triangles, bytes: glb.byteLength, heightM, ...(outsideSkin ? { outsideSkin } : {}) },
  };
}

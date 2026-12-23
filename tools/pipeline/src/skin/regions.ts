// The skin's regional parts (spec §9.5): FMA "Skin of …" concepts, and which one each skin triangle belongs to.
import type { ObjMesh } from '../obj.js';
import type { Plane, Segment, SkinLandmarks } from './landmarks.js';
import { smoothLabels, surfaces, type Surfaces } from './surface.js';
import { centroid, dist, dot, faceNormal, scale, sub, type Vec3 } from './vec.js';

export interface SkinRegion {
  /** The landmark segment (limbs, head, neck) or trunk zone the region is cut from. */
  key: string;
  id: string;
  name: string;
  side: 'left' | 'right' | 'midline';
  region: string;
  groupId: string;
}

const SKIN = 'FMA7163';
const TRUNK = 'FMA12167';
const RIGHT_UPPER = 'FMA23103';
const LEFT_UPPER = 'FMA23104';
const RIGHT_LOWER = 'FMA23105';
const LEFT_LOWER = 'FMA23106';

const row = (key: string, id: string, name: string, side: SkinRegion['side'], region: string, groupId: string): SkinRegion => ({
  key,
  id,
  name,
  side,
  region,
  groupId,
});

/** In this order: ties between equally near limb segments go to the earlier region. */
export const SKIN_REGIONS: readonly SkinRegion[] = [
  row('head', 'FMA12166', 'Skin of head', 'midline', 'Head', SKIN),
  row('neck', 'FMA23021', 'Skin of neck', 'midline', 'Neck', SKIN),
  row('chest', 'FMA10461', 'Skin of anterior chest', 'midline', 'Thorax', TRUNK),
  row('abdomen', 'FMA22988', 'Skin of abdomen', 'midline', 'Abdomen', TRUNK),
  row('back', 'FMA10462', 'Skin of back', 'midline', 'Back', TRUNK),
  row('pelvis', 'FMA22984', 'Skin of pelvis', 'midline', 'Pelvis', TRUNK),
  row('buttock', 'FMA45285', 'Skin of buttock', 'midline', 'Pelvis', TRUNK),
  row('rightArm', 'FMA37722', 'Skin of right arm', 'right', 'Upper limb', RIGHT_UPPER),
  row('rightForearm', 'FMA38266', 'Skin of right forearm', 'right', 'Upper limb', RIGHT_UPPER),
  row('rightHand', 'FMA38296', 'Skin of right hand', 'right', 'Upper limb', RIGHT_UPPER),
  row('leftArm', 'FMA37723', 'Skin of left arm', 'left', 'Upper limb', LEFT_UPPER),
  row('leftForearm', 'FMA38267', 'Skin of left forearm', 'left', 'Upper limb', LEFT_UPPER),
  row('leftHand', 'FMA38297', 'Skin of left hand', 'left', 'Upper limb', LEFT_UPPER),
  row('rightThigh', 'FMA37791', 'Skin of right thigh', 'right', 'Lower limb', RIGHT_LOWER),
  row('rightLeg', 'FMA37829', 'Skin of right leg', 'right', 'Lower limb', RIGHT_LOWER),
  row('rightFoot', 'FMA37835', 'Skin of right foot', 'right', 'Lower limb', RIGHT_LOWER),
  row('leftThigh', 'FMA37792', 'Skin of left thigh', 'left', 'Lower limb', LEFT_LOWER),
  row('leftLeg', 'FMA37830', 'Skin of left leg', 'left', 'Lower limb', LEFT_LOWER),
  row('leftFoot', 'FMA37836', 'Skin of left foot', 'left', 'Lower limb', LEFT_LOWER),
];

/** Skin of male external genitalia: cut out of the pelvis region, and sensitive (spec §9.5a). */
export const GENITAL_SKIN_ID = 'FMA322817';
/** Skin of female external genitalia: hers, likewise. */
export const FEMALE_GENITAL_SKIN_ID = 'FMA322796';
/** Skin of pelvis: the region whose neutral variant fills the genital zone. */
export const NEUTRAL_REGION_ID = 'FMA22984';

const indexOf = (key: string): number => {
  const i = SKIN_REGIONS.findIndex((r) => r.key === key);
  if (i < 0) throw new Error(`no skin region ${key}`);
  return i;
};

const LIMB_PARTS = ['Arm', 'Forearm', 'Hand', 'Thigh', 'Leg', 'Foot'] as const;
/**
 * How far from its landmark segment a limb's skin may lie (metres). Generous: where a limb touches another part (the
 * inner arm against the chest wall, a hand against the thigh), the facing test decides, not the distance.
 */
const REACH: Record<(typeof LIMB_PARTS)[number], number> = { Arm: 0.09, Forearm: 0.07, Hand: 0.1, Thigh: 0.14, Leg: 0.09, Foot: 0.09 };
/** Skin above the neck's cut and this close to the neck segment is neck; further out (the shoulders) it is trunk. */
const NECK_REACH = 0.075;
/** Rounds of majority smoothing along the region borders. */
const BORDER_ROUNDS = 4;

/** Closest point to `p` on the segment. */
function closest(p: Vec3, { a, b }: Segment): Vec3 {
  const d = sub(b, a);
  const len2 = dot(d, d);
  const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / len2)) : 0;
  return [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
}

/** On the near side (the normal's side) of every cut. */
const within = (p: Vec3, cuts: readonly Plane[]) => cuts.every((c) => dot(sub(p, c.point), c.normal) >= 0);

/**
 * Each triangle's region, as an index into `SKIN_REGIONS`:
 * 1. Limbs: the nearest limb segment, relative to its reach, among those the triangle faces away from (skin faces out
 *    from its own bone, so the inner arm and the chest wall beside it part ways) and is on the near side of the limb's
 *    root cuts.
 * 2. Otherwise the axial skin: head above the head cut; neck above the neck cut and near the neck segment; else trunk,
 *    split by the spine (back and buttock behind it) and the trunk levels.
 * 3. Borders: a few rounds of majority smoothing (a triangle with two neighbours of one other region joins it), so
 *    region edges follow the cut instead of the mesh's zigzag.
 * 4. Islands: on each connected surface, every region keeps its largest connected piece; smaller pieces join the
 *    neighbouring region they share most edges with.
 * 5. Fragments: a stray surface (under FRAGMENT_SHARE of the largest one's triangles) has no inside or outside, so
 *    the facing test means nothing there; each of its triangles takes the region of the nearest triangle on a main
 *    surface.
 */
export function classifySkin(mesh: ObjMesh, lm: SkinLandmarks): Uint16Array {
  const limbs = SKIN_REGIONS.flatMap((r, index) => {
    const part = LIMB_PARTS.find((l) => r.key.endsWith(l));
    if (!part) return [];
    const segment = lm.segments[r.key];
    if (!segment) throw new Error(`skin landmarks have no ${r.key} segment`);
    return [{ index, segment, cuts: lm.cuts[r.key] ?? [], reach: REACH[part] }];
  });
  const neck = lm.segments.neck;
  const { head: headCuts, neck: neckCuts } = lm.cuts;
  if (!neck || !headCuts || !neckCuts) throw new Error('skin landmarks need a neck segment and head and neck cuts');
  const [head, neckRegion, chest, abdomen, back, pelvis, buttock] = ['head', 'neck', 'chest', 'abdomen', 'back', 'pelvis', 'buttock'].map(
    indexOf,
  ) as [number, number, number, number, number, number, number];
  const surface = surfaces(mesh);
  const out = new Uint16Array(mesh.indices.length / 3);
  for (let t = 0; t < out.length; t++) {
    const c = centroid(mesh.positions, mesh.indices, t);
    const n = scale(faceNormal(mesh.positions, mesh.indices, t), surface.outward[surface.of[t]!]!);
    let best = -1;
    let bestScore = 1;
    for (const limb of limbs) {
      if (!within(c, limb.cuts)) continue;
      const off = sub(c, closest(c, limb.segment));
      const score = Math.hypot(...off) / limb.reach;
      if (score < bestScore && dot(off, n) > 0) [best, bestScore] = [limb.index, score];
    }
    if (best >= 0) out[t] = best;
    else if (within(c, headCuts)) out[t] = head;
    else if (within(c, neckCuts) && dist(c, closest(c, neck)) < NECK_REACH) out[t] = neckRegion;
    else if (c[2] < lm.spineZ(c[1])) out[t] = c[1] > lm.abdomenPelvisY ? back : buttock;
    else out[t] = c[1] > lm.chestAbdomenY ? chest : c[1] > lm.abdomenPelvisY ? abdomen : pelvis;
  }
  smoothLabels(out, surface.neighbours, BORDER_ROUNDS);
  mergeIslands(out, surface);
  labelFragments(mesh, out, surface);
  return out;
}

/** A surface with fewer triangles than this share of the largest surface's is a stray fragment. */
const FRAGMENT_SHARE = 0.01;

/** Gives each fragment triangle the label of the nearest (by centroid) triangle on a main surface. */
function labelFragments(mesh: ObjMesh, labels: Uint16Array, { of }: Surfaces): void {
  const size = new Map<number, number>();
  for (const s of of) size.set(s, (size.get(s) ?? 0) + 1);
  const largest = Math.max(...size.values());
  const fragment = (t: number) => size.get(of[t]!)! < largest * FRAGMENT_SHARE;
  const centres = new Float64Array(labels.length * 3);
  for (let t = 0; t < labels.length; t++) centres.set(centroid(mesh.positions, mesh.indices, t), t * 3);
  const main = [...labels.keys()].filter((t) => !fragment(t));
  for (let t = 0; t < labels.length; t++) {
    if (!fragment(t)) continue;
    let best = -1;
    let bestD = Infinity;
    for (const u of main) {
      const d = (centres[u * 3]! - centres[t * 3]!) ** 2 + (centres[u * 3 + 1]! - centres[t * 3 + 1]!) ** 2 + (centres[u * 3 + 2]! - centres[t * 3 + 2]!) ** 2;
      if (d < bestD) [best, bestD] = [u, d];
    }
    if (best >= 0) labels[t] = labels[best]!;
  }
}

/** Per surface, keeps each label's largest connected piece and hands smaller pieces to their main neighbour. */
function mergeIslands(labels: Uint16Array, { neighbours, of }: Surfaces): void {
  for (let round = 0; round < 10; round++) {
    const piece = new Int32Array(labels.length).fill(-1);
    const pieces: { label: number; tris: number[] }[] = [];
    for (let t = 0; t < labels.length; t++) {
      if (piece[t] !== -1) continue;
      const p = { label: labels[t]!, tris: [t] };
      piece[t] = pieces.length;
      for (let i = 0; i < p.tris.length; i++) {
        for (let k = 0; k < 3; k++) {
          const n = neighbours[p.tris[i]! * 3 + k]!;
          if (n >= 0 && piece[n] === -1 && labels[n] === p.label) {
            piece[n] = pieces.length;
            p.tris.push(n);
          }
        }
      }
      pieces.push(p);
    }
    const keyOf = (p: { label: number; tris: number[] }) => `${of[p.tris[0]!]}:${p.label}`;
    const largest = new Map<string, number>();
    pieces.forEach((p, i) => {
      const at = largest.get(keyOf(p));
      if (at === undefined || pieces[at]!.tris.length < p.tris.length) largest.set(keyOf(p), i);
    });
    let changed = false;
    pieces.forEach((p, i) => {
      if (largest.get(keyOf(p)) === i) return;
      const votes = new Map<number, number>();
      for (const t of p.tris) {
        for (let k = 0; k < 3; k++) {
          const n = neighbours[t * 3 + k]!;
          if (n >= 0 && piece[n] !== i) votes.set(labels[n]!, (votes.get(labels[n]!) ?? 0) + 1);
        }
      }
      const to = [...votes].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0];
      if (!to) return; // a piece with no neighbours (a stray fragment) keeps its label
      for (const t of p.tris) labels[t] = to[0];
      changed = true;
    });
    if (!changed) return;
  }
}

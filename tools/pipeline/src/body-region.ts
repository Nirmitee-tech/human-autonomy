// Where a point of the body sits, by the skeleton's landmarks (the same segments the skin split cuts by): the body
// region of a generated part from where its meshes lie.
import type { BodyRegion, RuleContext } from './layer-rules.js';
import type { Segment, SkinLandmarks } from './skin/landmarks.js';
import { add, dot, scale, sub, type Vec3 } from './skin/vec.js';

/** The segment keys of `SkinLandmarks.segments`, and the region each stands for ('trunk' is cut by height). */
const REGION_OF_SEGMENT: Record<string, BodyRegion | 'trunk'> = {
  head: 'Head',
  neck: 'Neck',
  trunk: 'trunk',
  rightArm: 'Upper limb',
  rightForearm: 'Upper limb',
  rightHand: 'Upper limb',
  leftArm: 'Upper limb',
  leftForearm: 'Upper limb',
  leftHand: 'Upper limb',
  rightThigh: 'Lower limb',
  rightLeg: 'Lower limb',
  rightFoot: 'Lower limb',
  leftThigh: 'Lower limb',
  leftLeg: 'Lower limb',
  leftFoot: 'Lower limb',
};

function distanceToSegment(p: Vec3, { a, b }: Segment): number {
  const d = sub(b, a);
  const len2 = dot(d, d);
  const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / len2)) : 0;
  const q = add(a, scale(d, t));
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** How far below the pubic symphysis the pelvis reaches in front of the thighs (ruling C9): the scrotum lies within it. */
export const PELVIS_BELOW_SYMPHYSIS_M = 0.1;

/**
 * The body region at `p` (glTF space, metres, Y-up, before the placement offset): the region of the nearest landmark
 * segment, except that a point lower than the head segment's lower end is never `Head`, and one lower than the neck
 * segment's lower end (the base of the neck) is never `Neck`; it falls to the next nearest segment. Otherwise
 * structures behind the manubrium, such as the aortic arch, would be called neck. A trunk point is `Thorax` from the
 * chest/abdomen level up, `Abdomen` from the abdomen/pelvis level up, else `Pelvis`. Never `Back`.
 *
 * Ruling C9: in front of the pelvis the top of a thigh segment lies nearer than the trunk segment, which runs back
 * along the spine. A point nearest a thigh segment that lies medial to that side's hip joint (the segment's upper end:
 * |x| smaller than the joint's) and no lower than PELVIS_BELOW_SYMPHYSIS_M below the pubic symphysis is `Pelvis`.
 */
export function regionAt(p: Vec3, lm: SkinLandmarks): BodyRegion {
  const lowestEnd = (key: string) => Math.min(lm.segments[key]!.a[1], lm.segments[key]!.b[1]);
  const candidates = Object.entries(REGION_OF_SEGMENT)
    .filter(([key, region]) => {
      if (!lm.segments[key]) throw new Error(`skin landmarks have no ${key} segment`);
      if (region === 'Head' || region === 'Neck') return p[1] >= lowestEnd(key);
      return true;
    })
    .map(([key, region]) => ({ key, region, d: distanceToSegment(p, lm.segments[key]!) }))
    .sort((x, y) => x.d - y.d);
  const { key, region } = candidates[0]!;
  if (key === 'rightThigh' || key === 'leftThigh') {
    const { a, b } = lm.segments[key]!;
    const hip = a[1] >= b[1] ? a : b;
    if (Math.abs(p[0]) < Math.abs(hip[0]) && p[1] >= lm.pubicSymphysis[1] - PELVIS_BELOW_SYMPHYSIS_M) return 'Pelvis';
  }
  if (region !== 'trunk') return region;
  return p[1] >= lm.chestAbdomenY ? 'Thorax' : p[1] >= lm.abdomenPelvisY ? 'Abdomen' : 'Pelvis';
}

/** The mean of the meshes' centroids. */
export function partCentroid(meshIds: string[], ctx: RuleContext): Vec3 {
  if (meshIds.length === 0) throw new Error('partCentroid: no meshes');
  const sum: Vec3 = [0, 0, 0];
  for (const id of meshIds) {
    const c = ctx.centroid(id);
    for (let a = 0; a < 3; a++) sum[a]! += c[a]!;
  }
  return [sum[0]! / meshIds.length, sum[1]! / meshIds.length, sum[2]! / meshIds.length];
}

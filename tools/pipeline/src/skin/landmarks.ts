// Skeleton landmarks for cutting the skin into regions (spec §9.5): limb joints, the axial line, and trunk levels.
// Everything is in glTF space (metres, Y-up, facing +Z, person's left at +X), before the placement offset.
import type { SplitContext } from '../layer-rules.js';
import type { ObjMesh } from '../obj.js';
import { add, cross, dot, mid, scale, sub, unit, vertexAt, type Vec3 } from './vec.js';

export interface Segment {
  a: Vec3;
  b: Vec3;
}

/** A plane through `point`; `normal` (unit) points to the side the plane keeps. */
export interface Plane {
  point: Vec3;
  normal: Vec3;
}

export interface SkinLandmarks {
  /**
   * Keyed `head`, `neck`, `trunk` and the limb regions' keys (`rightArm` … `leftFoot`). The limbs are cut by nearness
   * to their segments, and the neck by nearness to its segment (its centre line); `head` and `trunk` are recorded for
   * reference, as the head, neck and trunk are told apart by their cuts.
   */
  segments: Record<string, Segment>;
  /**
   * Cut planes at joints, keyed by the region on their normal side: `head` (above the jaw line), `neck` (above the
   * neck's base), the arms (below the top of the humerus) and the thighs (below the groin crease in front and the
   * gluteal fold behind). A region takes no skin on the far side of any of its cuts.
   */
  cuts: Record<string, Plane[]>;
  /** Below this height the front of the trunk is abdomen, above it chest. */
  chestAbdomenY: number;
  /** Below this height the trunk is pelvis (front) or buttock (back). */
  abdomenPelvisY: number;
  /** The z of the vertebral column at height y: trunk skin behind it is back or buttock. */
  spineZ: (y: number) => number;
  pubicSymphysis: Vec3;
}

/** Skeleton part ids (FMA) the landmarks are taken from. */
const BONES = {
  rightHumerus: 'FMA23130',
  leftHumerus: 'FMA23131',
  rightRadius: 'FMA23464',
  leftRadius: 'FMA23465',
  rightThirdMetacarpal: 'FMA24468',
  leftThirdMetacarpal: 'FMA24469',
  rightFemur: 'FMA24474',
  leftFemur: 'FMA24475',
  rightTibia: 'FMA24477',
  leftTibia: 'FMA24478',
  rightSecondMetatarsal: 'FMA24509',
  leftSecondMetatarsal: 'FMA24510',
  rightHipBone: 'FMA16586',
  leftHipBone: 'FMA16587',
  mandible: 'FMA52748',
  occipital: 'FMA52735',
  manubrium: 'FMA7486',
  xiphoid: 'FMA7488',
  sacrum: 'FMA16202',
  seventhCervical: 'FMA12525',
} as const;

/** The bones whose highest point is the top of the skull. */
const SKULL_TOP = ['FMA52734', 'FMA52788', 'FMA52789', 'FMA52735']; // frontal, right and left parietal, occipital

/** The vertebral column, top to bottom: atlas, axis, C3–C7, T1–T12, L1–L5, sacrum. */
const VERTEBRAE = [
  'FMA12519', 'FMA12520', 'FMA12521', 'FMA12522', 'FMA12523', 'FMA12524', 'FMA12525',
  'FMA9165', 'FMA9187', 'FMA9209', 'FMA9248', 'FMA9922', 'FMA9945', 'FMA9968', 'FMA9991', 'FMA10014', 'FMA10037', 'FMA10059', 'FMA10081',
  'FMA13072', 'FMA13073', 'FMA13074', 'FMA13075', 'FMA13076',
  'FMA16202',
];

/** Every skeleton part `skinLandmarks` reads. */
export const SKIN_LANDMARK_PARTS: readonly string[] = [...new Set([...Object.values(BONES), ...SKULL_TOP, ...VERTEBRAE])];

/** How far past the third metacarpal's head the hand reaches (along the forearm), and the toes past the second metatarsal's. */
const FINGER_REACH = 0.08;
const TOE_REACH = 0.04;
/** The slab, from a bone's extreme, whose box centre is that end's centre. */
const END_SLAB = 0.02;

/** The vertex furthest along `dir`. */
function extreme(m: ObjMesh, dir: Vec3): Vec3 {
  let best = -Infinity;
  let at: Vec3 = [0, 0, 0];
  for (let i = 0; i < m.positions.length / 3; i++) {
    const p = vertexAt(m.positions, i);
    const d = dot(p, dir);
    if (d > best) [best, at] = [d, p];
  }
  return at;
}

/** Box centre of the vertices within `slab` of the mesh's extreme along `dir`: the centre of that end of a bone. */
function endCentre(m: ObjMesh, dir: Vec3, slab = END_SLAB): Vec3 {
  const top = dot(extreme(m, dir), dir);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length / 3; i++) {
    const p = vertexAt(m.positions, i);
    if (dot(p, dir) < top - slab) continue;
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, p[a]!);
      max[a] = Math.max(max[a]!, p[a]!);
    }
  }
  return mid(min, max);
}

function box(m: ObjMesh): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length / 3; i++) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, m.positions[i * 3 + a]!);
      max[a] = Math.max(max[a]!, m.positions[i * 3 + a]!);
    }
  }
  return { min, max };
}

/** The plane through three points, its normal turned towards `toward`. */
function planeThrough(p: Vec3, q: Vec3, r: Vec3, toward: Vec3): Plane {
  let n = unit(cross(sub(q, p), sub(r, p)));
  if (dot(n, sub(toward, p)) < 0) n = scale(n, -1);
  return { point: p, normal: n };
}

/** The plane through two points and parallel to the x axis (a cut seen edge-on from the side), normal towards `toward`. */
const sidePlane = (p: Vec3, q: Vec3, toward: Vec3): Plane => planeThrough(p, q, add(p, [1, 0, 0]), toward);

const UP: Vec3 = [0, 1, 0];
const DOWN: Vec3 = [0, -1, 0];
const FORWARD: Vec3 = [0, 0, 1];
const BACKWARD: Vec3 = [0, 0, -1];

/** The femur head's top: the highest vertex of the femur's medial half (the greater trochanter is lateral). */
function femurHeadTop(femur: ObjMesh, side: -1 | 1): Vec3 {
  const { min, max } = box(femur);
  const midX = (min[0] + max[0]) / 2;
  let best: Vec3 | undefined;
  for (let i = 0; i < femur.positions.length / 3; i++) {
    const p = vertexAt(femur.positions, i);
    if (side * (p[0] - midX) > 0) continue; // lateral half
    if (!best || p[1] > best[1]) best = p;
  }
  return best!;
}

/**
 * The most medial, lowest anterior vertex of a hip bone: the pubic symphysis face. Among the anterior vertices (the
 * front quarter of the bone's depth), the one minimising lateral distance plus height.
 */
function symphysisPoint(hip: ObjMesh, side: -1 | 1): Vec3 {
  const { min, max } = box(hip);
  const front = max[2] - (max[2] - min[2]) / 4;
  let best: Vec3 | undefined;
  let score = Infinity;
  for (let i = 0; i < hip.positions.length / 3; i++) {
    const p = vertexAt(hip.positions, i);
    if (p[2] < front) continue;
    const s = side * p[0] + p[1];
    if (s < score) [score, best] = [s, p];
  }
  return best!;
}

/** The fraction of a hip bone's width, from its medial edge, in which its most anterior point is the pubic tubercle. */
const PUBIC_BAND = 0.25;

/**
 * The thigh's root, from the hip bone's anterior superior iliac spine (its most anterior point), its pubic tubercle
 * (the most anterior point near the symphysis) and the ischium (its lowest point):
 * - the groin crease: the plane through the iliac spine and the tubercle, straight back (it holds the z axis);
 * - the gluteal fold: the plane through all three, which tilts down behind the hip.
 */
function hipCuts(ctx: SplitContext, side: 'right' | 'left', knee: Vec3): Plane[] {
  const hip = ctx.skeletonMesh(BONES[`${side}HipBone`]);
  const { min, max } = box(hip);
  const medialEdge = side === 'right' ? max[0] : min[0];
  const band = (max[0] - min[0]) * PUBIC_BAND;
  let tubercle: Vec3 | undefined;
  for (let i = 0; i < hip.positions.length / 3; i++) {
    const p = vertexAt(hip.positions, i);
    if (Math.abs(p[0] - medialEdge) > band) continue;
    if (!tubercle || p[2] > tubercle[2]) tubercle = p;
  }
  const iliacSpine = extreme(hip, FORWARD);
  return [planeThrough(iliacSpine, tubercle!, add(iliacSpine, FORWARD), knee), planeThrough(iliacSpine, tubercle!, extreme(hip, DOWN), knee)];
}

/** A limb's joints, from its bones: segments shoulder–elbow–wrist–hand tip and hip–knee–ankle–toe, and its root cuts. */
function limb(ctx: SplitContext, side: 'right' | 'left') {
  const bone = (k: keyof typeof BONES) => ctx.skeletonMesh(BONES[k]);
  const humerus = bone(`${side}Humerus`);
  const shoulder = extreme(humerus, UP);
  const elbow = endCentre(humerus, DOWN);
  const wrist = endCentre(bone(`${side}Radius`), DOWN);
  const forearm = unit(sub(wrist, elbow));
  const handTip = add(endCentre(bone(`${side}ThirdMetacarpal`), forearm), scale(forearm, FINGER_REACH));
  const femur = bone(`${side}Femur`);
  const hip = femurHeadTop(femur, side === 'right' ? -1 : 1);
  const knee = endCentre(femur, DOWN);
  const ankle = endCentre(bone(`${side}Tibia`), DOWN);
  const toe = add(endCentre(bone(`${side}SecondMetatarsal`), FORWARD), [0, 0, TOE_REACH]);
  const cuts: Record<string, Plane[]> = {
    // The arm's root: the plane at the top of the humerus, across the arm.
    [`${side}Arm`]: [{ point: shoulder, normal: unit(sub(elbow, shoulder)) }],
    [`${side}Thigh`]: hipCuts(ctx, side, knee),
  };
  const segments: Record<string, Segment> = {
    [`${side}Arm`]: { a: shoulder, b: elbow },
    [`${side}Forearm`]: { a: elbow, b: wrist },
    [`${side}Hand`]: { a: wrist, b: handTip },
    [`${side}Thigh`]: { a: hip, b: knee },
    [`${side}Leg`]: { a: knee, b: ankle },
    [`${side}Foot`]: { a: ankle, b: toe },
  };
  return { segments, cuts };
}

/** Piecewise-linear z over the vertebrae's box centres, held flat above the top one and below the bottom one. */
function spineLine(ctx: SplitContext): (y: number) => number {
  const knots = VERTEBRAE.map((id) => mid(box(ctx.skeletonMesh(id)).min, box(ctx.skeletonMesh(id)).max)).sort((p, q) => p[1] - q[1]);
  return (y) => {
    if (y <= knots[0]![1]) return knots[0]![2];
    for (let i = 1; i < knots.length; i++) {
      const [p, q] = [knots[i - 1]!, knots[i]!];
      if (y <= q[1]) return p[2] + ((q[2] - p[2]) * (y - p[1])) / (q[1] - p[1] || 1);
    }
    return knots[knots.length - 1]![2];
  };
}

/**
 * The skin's landmarks, from the skeleton (spec §9.5):
 * - limb segments between joints: shoulder (top of the humerus), elbow and wrist (centres of the humerus's and the
 *   radius's lower ends), hand tip (the third metacarpal's head plus FINGER_REACH along the forearm); hip (top of the
 *   femur head), knee and ankle (centres of the femur's and tibia's lower ends), toe (the second metatarsal's front
 *   end plus TOE_REACH forward);
 * - axial segments: head (jaw to skull top), neck (its centre line, from the base between C7 and the manubrium to the
 *   top between the jaw and the nape), trunk (sacrum to C7);
 * - cuts: the jaw line (the mandible's lowest point to the nape), the neck's base (C7's spine to the manubrium's top),
 *   the arms' roots (across each humerus at its top) and the thighs' roots (`hipCuts`);
 * - levels: chest/abdomen at the xiphoid's bottom, abdomen/pelvis at the iliac crests' top; the spine's z by height
 *   over the vertebrae's box centres; the pubic symphysis.
 * `ctx.skeletonMesh` returns shared, cached meshes: they are only read here, never changed.
 */
export function skinLandmarks(ctx: SplitContext): SkinLandmarks {
  const mandible = ctx.skeletonMesh(BONES.mandible);
  const jaw = box(mandible);
  const chin: Vec3 = [(jaw.min[0] + jaw.max[0]) / 2, jaw.min[1], (jaw.min[2] + jaw.max[2]) / 2];
  const skullTop = SKULL_TOP.map((id) => extreme(ctx.skeletonMesh(id), UP)).reduce((p, q) => (q[1] > p[1] ? q : p));
  const manubriumTop = extreme(ctx.skeletonMesh(BONES.manubrium), UP);
  const sacrumBottom = extreme(ctx.skeletonMesh(BONES.sacrum), DOWN);
  const c7 = endCentre(ctx.skeletonMesh(BONES.seventhCervical), UP);
  const c7Spine = extreme(ctx.skeletonMesh(BONES.seventhCervical), BACKWARD);
  const crest = Math.max(extreme(ctx.skeletonMesh(BONES.rightHipBone), UP)[1], extreme(ctx.skeletonMesh(BONES.leftHipBone), UP)[1]);
  const occipital = ctx.skeletonMesh(BONES.occipital);
  // The nape: level with the occipital bone's base, at its back.
  const nape: Vec3 = [chin[0], extreme(occipital, DOWN)[1], extreme(occipital, BACKWARD)[2]];
  const symphysis = mid(symphysisPoint(ctx.skeletonMesh(BONES.rightHipBone), -1), symphysisPoint(ctx.skeletonMesh(BONES.leftHipBone), 1));
  const right = limb(ctx, 'right');
  const left = limb(ctx, 'left');
  return {
    segments: {
      head: { a: chin, b: skullTop },
      neck: { a: mid(c7, manubriumTop), b: mid(chin, nape) },
      trunk: { a: sacrumBottom, b: c7 },
      ...right.segments,
      ...left.segments,
    },
    cuts: {
      head: [sidePlane(extreme(mandible, DOWN), nape, skullTop)],
      neck: [sidePlane(c7Spine, manubriumTop, skullTop)],
      ...right.cuts,
      ...left.cuts,
    },
    chestAbdomenY: extreme(ctx.skeletonMesh(BONES.xiphoid), DOWN)[1],
    abdomenPelvisY: crest,
    spineZ: spineLine(ctx),
    pubicSymphysis: symphysis,
  };
}

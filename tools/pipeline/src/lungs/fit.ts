// Fitting HuBMAP's lungs into our body (spec §9.4, ruling C14), per side:
//   1. pose: a rigid transform from the segmental bronchus origins, each with a point 50 mm along its tree;
//   2. a scale along each glTF axis about the side's airway hilum, plus a move, by a bounded search on the gates;
//   3. a smooth two-way radial-basis warp (warp.ts).
import type { Vec3 } from '../glb.js';
import type { ObjMesh } from '../obj.js';
import { checkSide, LUNG_GATES, type LungCheck, type LungCheckInput } from './checks.js';
import { LOBE_NODES, lobeSide, type HubmapLung, type LungSide } from './hubmap.js';
import { MAX_WARP_DISPLACEMENT, MIN_WARP_RADIUS, warpLobes, type WarpResult } from './warp.js';

/** p ↦ scale · rotation · p + translation; `rotation` is 3×3, row-major, a proper rotation. */
export interface Similarity {
  scale: number;
  rotation: number[];
  translation: Vec3;
}

/**
 * HuBMAP segmental bronchus node ↔ the BodyParts3D bronchial tree (FMA label) of the same segment and side. Every
 * HuBMAP segmental bronchus has a pair: 10 on the right, 9 on the left. HuBMAP's left upper lobe has one bronchus,
 * `VH_M_left_apical_bronchus`, for its apical and posterior segments; BodyParts3D has separate "Left apical" and
 * "Left posterior" trees, so the apical bronchus pairs with the apical tree and the left posterior tree is unpaired
 * (it still counts in the airway check). Lobar and trunk nodes are unpaired: `VH_M_right_lower_lobar_bronchus`,
 * `VH_M_left_lingular_bronchus` (the lingular trunk), and `VH_M_bronchus`, a short branch off the right lower lobar
 * bronchus with no BodyParts3D tree. The two unsided BodyParts3D trees are the right middle lobe's (Task 3's sides).
 */
export const AIRWAY_PAIRS: readonly { side: LungSide; hubmap: string; bp3d: string }[] = [
  { side: 'right', hubmap: 'VH_M_right_apical_bronchus', bp3d: 'Right apical segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_posterior_bronchus', bp3d: 'Right posterior segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_anterior_bronchus', bp3d: 'Right anterior segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_lateral_bronchus', bp3d: 'Lateral segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_medial_bronchus', bp3d: 'Medial segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_superior_bronchus', bp3d: 'Right superior segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_medial_basal_bronchus', bp3d: 'Right medial basal segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_anterior_basal_bronchus', bp3d: 'Right anterior basal segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_lateral_basal_bronchus', bp3d: 'Right lateral basal segmental bronchial tree' },
  { side: 'right', hubmap: 'VH_M_right_posterior_basal', bp3d: 'Right posterior basal segmental bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_apical_bronchus', bp3d: 'Left apical segmental bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_anterior_bronchus', bp3d: 'Left anterior segmental bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_lingula_superior_bronchus', bp3d: 'Superior lingular bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_lingula_inferior_bronchus', bp3d: 'Inferior lingular bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_superior_bronchus', bp3d: 'Left superior segmental bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_medial_basal_bronchus', bp3d: 'Left medial basal segmental bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_anterior_basal_bronchus', bp3d: 'Left anterior basal segmental bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_lateral_basal_bronchus', bp3d: 'Left lateral basal segmental bronchial tree' },
  { side: 'left', hubmap: 'VH_M_left_posterior_basal_bronchus', bp3d: 'Left posterior basal segmental bronchial tree' },
];

export function transformPoint(s: Similarity, p: Vec3): Vec3 {
  const r = s.rotation;
  return [0, 1, 2].map((i) => s.scale * (r[i * 3]! * p[0] + r[i * 3 + 1]! * p[1] + r[i * 3 + 2]! * p[2]) + s.translation[i]!) as Vec3;
}

/** The rotation's angle, in degrees. */
export function rotationDegrees(s: Similarity): number {
  const r = s.rotation;
  const cos = (r[0]! + r[4]! + r[8]! - 1) / 2;
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

/** Eigen-decomposition of a symmetric matrix by cyclic Jacobi rotations: eigenvalues and eigenvectors (columns of `v`). */
function jacobiEigen(input: number[][]): { values: number[]; vectors: number[][] } {
  const n = input.length;
  const a = input.map((row) => [...row]);
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p]![q]! ** 2;
    if (off < 1e-300) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p]![q]!;
        if (apq === 0) continue;
        const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k]![p]!;
          const akq = a[k]![q]!;
          a[k]![p] = c * akp - s * akq;
          a[k]![q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p]![k]!;
          const aqk = a[q]![k]!;
          a[p]![k] = c * apk - s * aqk;
          a[q]![k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((row, i) => row[i]!), vectors: v };
}

const mean = (ps: Vec3[]): Vec3 => {
  const s: Vec3 = [0, 0, 0];
  for (const p of ps) for (let k = 0; k < 3; k++) s[k as 0 | 1 | 2] += p[k as 0 | 1 | 2];
  return [s[0] / ps.length, s[1] / ps.length, s[2] / ps.length];
};

/** Horn's rotation carrying the centred `from` onto the centred `to`, and Umeyama's scale for it. */
function horn(from: Vec3[], to: Vec3[], who: string): { rotation: number[]; scale: number; fc: Vec3; tc: Vec3 } {
  if (from.length !== to.length) throw new Error(`${who}: from and to need the same number of points (${from.length}, ${to.length})`);
  if (from.length < 3) throw new Error(`${who}: needs at least 3 point pairs, got ${from.length}`);
  const fc = mean(from);
  const tc = mean(to);
  const S = [0, 0, 0, 0, 0, 0, 0, 0, 0]; // S[a*3+b] = Σ from'_a to'_b
  let spread = 0;
  for (let i = 0; i < from.length; i++) {
    const f = [0, 1, 2].map((k) => from[i]![k]! - fc[k]!);
    const t = [0, 1, 2].map((k) => to[i]![k]! - tc[k]!);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) S[a * 3 + b]! += f[a]! * t[b]!;
    spread += f[0]! ** 2 + f[1]! ** 2 + f[2]! ** 2;
  }
  if (spread === 0) throw new Error(`${who}: the from points all coincide`);
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = S as [number, number, number, number, number, number, number, number, number];
  const N = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ];
  const { values, vectors } = jacobiEigen(N);
  const top = values.indexOf(Math.max(...values));
  const [w, x, y, z] = vectors.map((row) => row[top]!) as [number, number, number, number];
  const rotation = [
    w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z,
  ];
  let dot = 0;
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) dot += rotation[b * 3 + a]! * S[a * 3 + b]!; // Σ to'·(R from')
  return { rotation, scale: dot / spread, fc, tc };
}

/** The translation carrying `fc`, rotated and scaled, onto `tc`. */
function translationFor(rotation: number[], scale: number, fc: Vec3, tc: Vec3): Vec3 {
  const rc = transformPoint({ scale, rotation, translation: [0, 0, 0] }, fc);
  return [tc[0] - rc[0], tc[1] - rc[1], tc[2] - rc[2]];
}

/**
 * The least-squares similarity carrying `from[i]` onto `to[i]` (Umeyama's criterion). The rotation is Horn's
 * closed form (the top eigenvector of his 4×4 matrix, a unit quaternion), so it is always proper; the scale is
 * Umeyama's, Σ (to − t̄)·R(from − f̄) / Σ |from − f̄|².
 */
export function fitSimilarity(from: Vec3[], to: Vec3[]): Similarity {
  const { rotation, scale, fc, tc } = horn(from, to, 'fitSimilarity');
  return { scale, rotation, translation: translationFor(rotation, scale, fc, tc) };
}

/** The least-squares rigid transform (scale 1) carrying `from[i]` onto `to[i]`: Horn's rotation, centroids matched. */
export function fitRigid(from: Vec3[], to: Vec3[]): Similarity {
  const { rotation, fc, tc } = horn(from, to, 'fitRigid');
  return { scale: 1, rotation, translation: translationFor(rotation, 1, fc, tc) };
}

/** A copy of `m` with its positions carried by `s` and its normals turned by `s`'s rotation. */
export function applySimilarity(m: ObjMesh, s: Similarity): ObjMesh {
  const positions = new Float32Array(m.positions.length);
  const normals = new Float32Array(m.normals.length);
  const r = s.rotation;
  for (let i = 0; i < m.positions.length; i += 3) {
    const p = transformPoint(s, [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]);
    positions.set(p, i);
  }
  for (let i = 0; i < m.normals.length; i += 3) {
    const [x, y, z] = [m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!];
    for (let k = 0; k < 3; k++) normals[i + k] = r[k * 3]! * x + r[k * 3 + 1]! * y + r[k * 3 + 2]! * z;
  }
  return { ...m, positions, normals, indices: m.indices.slice() };
}

/**
 * The version of the fit method: an explicit extra in the key of the fitted lobes cached in tools/pipeline/.cache
 * (lungs/cache.ts, ruling C19). The key also hashes the text of every src/lungs/*.ts file, the gates and the airway
 * pairs (ruling C36), so a change there refits by itself; bump this for a change the key cannot see (a dependency
 * outside src/lungs/, such as the mesh reader).
 *   1: Task 5 (ruling C14).
 *   2: points in canonical order (C20), fissures up to 6 mm (C22), degenerate triangles skipped by the warp (C23).
 */
export const FIT_METHOD_VERSION = 2;

// ---------------------------------------------------------------- step 1: the pose, from the airway origins

/** Each tree's origin is the mean of this fraction of its vertices nearest the side's airway hilum. */
export const ORIGIN_FRACTION = 0.05;
/** Each origin is paired with the point this far (m) from it toward its tree's centroid: the same lever on both sources. */
export const DIRECTION_LEVER = 0.05;

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * A side's airway hilum: the point whose summed distance to the trees (each tree's nearest vertex) is least. Every
 * segmental tree starts at the hilum and runs outward, so this is where they meet; it is defined the same way on both
 * sources, which do not share a bronchus to anchor on (BodyParts3D has no lobar bronchi, HuBMAP no main bronchi).
 * Found by a pattern search from the mean of the trees' vertices, on at most 400 vertices of each tree.
 */
export function airwayHilum(trees: Vec3[][]): Vec3 {
  const sample = trees.map((t) => t.filter((_, i) => i % Math.max(1, Math.floor(t.length / 400)) === 0));
  const cost = (x: number[]) => sample.reduce((sum, t) => sum + Math.min(...t.map((p) => distance(x as Vec3, p))), 0);
  const all = trees.flat();
  if (all.length === 0) throw new Error('airwayHilum: no vertices');
  const start = mean(all);
  return boundedSearch(cost, start, [0.02, 0.02, 0.02], [-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity], 1 / 256).x as Vec3;
}

/** A tree's origin: the mean of the `ORIGIN_FRACTION` of its vertices nearest `hilum` (at least one). */
export function treeOrigin(tree: Vec3[], hilum: Vec3, fraction = ORIGIN_FRACTION): Vec3 {
  if (tree.length === 0) throw new Error('treeOrigin: no vertices');
  const near = [...tree].sort((a, b) => distance(a, hilum) - distance(b, hilum)).slice(0, Math.max(1, Math.round(tree.length * fraction)));
  return mean(near);
}

/** The point `lever` from `origin` toward the tree's centroid: the tree's direction, whatever its length. */
export function directionPoint(tree: Vec3[], origin: Vec3, lever = DIRECTION_LEVER): Vec3 {
  const c = mean(tree);
  const d = distance(c, origin);
  if (d === 0) throw new Error('directionPoint: the tree\'s centroid is its origin');
  return [0, 1, 2].map((k) => origin[k]! + (lever * (c[k]! - origin[k]!)) / d) as Vec3;
}

// ---------------------------------------------------------------- step 2: per-axis scale and move, by bounded search

/** Ruling C14: each axis factor within these bounds of the pose scale (the pose is rigid: of 1). */
export const AXIS_SCALE_BOUNDS = [0.75, 1.25] as const;
/** The search's bound on the move along each axis (m). */
export const AXIS_SHIFT_BOUND = 0.04;

/**
 * Hooke–Jeeves pattern search for the least `f` in the box [lo, hi]: try ± each step along each coordinate (clamped),
 * keep any improvement, halve the steps when a sweep finds none, and stop when the steps fall below `minStep` of
 * where they began.
 */
export function boundedSearch(
  f: (x: number[]) => number,
  x0: number[],
  step0: number[],
  lo: number[],
  hi: number[],
  minStep: number,
): { x: number[]; value: number; evaluations: number } {
  let x = x0.map((v, i) => Math.min(hi[i]!, Math.max(lo[i]!, v)));
  let value = f(x);
  let evaluations = 1;
  let scale = 1;
  while (scale >= minStep) {
    let improved = false;
    for (let i = 0; i < x.length; i++) {
      for (const sign of [1, -1]) {
        const y = [...x];
        y[i] = Math.min(hi[i]!, Math.max(lo[i]!, y[i]! + sign * step0[i]! * scale));
        if (y[i] === x[i]) continue;
        const v = f(y);
        evaluations++;
        if (v < value) {
          [x, value, improved] = [y, v, true];
          break;
        }
      }
    }
    if (!improved) scale /= 2;
  }
  return { x, value, evaluations };
}

/** p ↦ centre + diag(factors)(p − centre) + shift; normals by the inverse transpose, unit length. */
export function applyAxisScale(m: ObjMesh, centre: Vec3, factors: Vec3, shift: Vec3): ObjMesh {
  const positions = new Float32Array(m.positions.length);
  const normals = new Float32Array(m.normals.length);
  for (let i = 0; i < m.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) positions[i + k] = centre[k]! + factors[k]! * (m.positions[i + k]! - centre[k]!) + shift[k]!;
  }
  for (let i = 0; i < m.normals.length; i += 3) {
    const n = [0, 1, 2].map((k) => m.normals[i + k]! / factors[k]!);
    const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    for (let k = 0; k < 3; k++) normals[i + k] = n[k]! / len;
  }
  return { ...m, positions, normals, indices: m.indices.slice() };
}

/** How far a check falls short of the gates: 1000 × the airway fraction missing, plus each penetration over 5 mm in mm. */
export function gateShortfall(c: LungCheck): number {
  const over = (x: number) => Math.max(0, x - LUNG_GATES.penetration);
  return 1000 * (Math.max(0, LUNG_GATES.airwayInside - c.airwayInside) + over(c.ribs) + over(c.heart) + over(c.diaphragm));
}

// ---------------------------------------------------------------- the fit

export interface SideFit {
  pairs: number;
  /** Each source's airway hilum (`airwayHilum`), glTF space for BodyParts3D. */
  hilum: { hubmap: Vec3; bp3d: Vec3 };
  /** Step 1: the rigid pose, and its root-mean-square residual over the origins and direction points (m). */
  pose: Similarity;
  poseRms: number;
  /**
   * The similarity scale of the origins alone, and the spread (max − min) / scale of its leave-one-out values: why
   * the pose is rigid (ruling C14: rigid if the scale is unstable).
   */
  originScale: number;
  originScaleSpread: number;
  /** Step 2: the factor along glTF x, y, z about the BodyParts3D hilum, the move (m), and the search's evaluations. */
  axisScale: Vec3;
  axisShift: Vec3;
  searchEvaluations: number;
  /** Step 3. */
  warp: Omit<WarpResult, 'meshes'>;
  /** The gates after each step. */
  checks: { pose: LungCheck; axis: LungCheck; warp: LungCheck };
}

const verticesOf = (meshes: ObjMesh[]): Vec3[] =>
  meshes.flatMap((m) => Array.from({ length: m.positions.length / 3 }, (_, i): Vec3 => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!]));
const every = <T>(xs: T[], n: number) => xs.filter((_, i) => i % n === 0);

/**
 * `points` in one canonical order, lexicographic by x, then y, then z (ruling C20): the fit samples points by their
 * place in a list (every 3rd airway point, every 4th obstacle, a tree's points for its hilum) and sums them in list
 * order, so sorting first makes the fit depend on the points alone, not on the order of the parts or meshes they came from.
 */
export function canonicalPoints(points: readonly Vec3[]): Vec3[] {
  return [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

/** `input` with every point list in canonical order (`canonicalPoints`). */
function canonicalInput(input: LungCheckInput): LungCheckInput {
  return {
    airway: { right: canonicalPoints(input.airway.right), left: canonicalPoints(input.airway.left) },
    ribs: canonicalPoints(input.ribs),
    heart: canonicalPoints(input.heart),
    diaphragm: canonicalPoints(input.diaphragm),
  };
}

/** The points of `pts` within `margin` of the box of `meshes`. */
function near(pts: Vec3[], meshes: ObjMesh[], margin: number): Vec3[] {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    for (let i = 0; i < m.positions.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3]!, m.positions[i]!);
      hi[i % 3] = Math.max(hi[i % 3]!, m.positions[i]!);
    }
  }
  return pts.filter((p) => p.every((x, k) => x >= lo[k]! - margin && x <= hi[k]! + margin));
}

/**
 * Fits each side's lobes into our body (ruling C14) and checks them after each step. `trees`: the BodyParts3D
 * segmental trees' meshes by FMA label; `input`: what the gates test (glTF space, before the offset). The lobes come
 * back by FMA lobe id, in `LOBE_NODES` order. Every point set is put in canonical order first (ruling C20), so the
 * result depends only on the content of `trees` and `input`, not on the order of their parts, meshes or points.
 */
export function fitLungs(
  lung: HubmapLung,
  trees: ReadonlyMap<string, ObjMesh[]>,
  given: LungCheckInput,
): { lobes: Map<string, ObjMesh>; fits: Record<LungSide, SideFit> } {
  const input = canonicalInput(given);
  const fits = {} as Record<LungSide, SideFit>;
  const fitted = new Map<string, ObjMesh>();
  for (const side of ['right', 'left'] as const) {
    const pairs = AIRWAY_PAIRS.filter((p) => p.side === side);
    const hubmapTrees = pairs.map((p) => {
      const b = lung.bronchi.get(p.hubmap);
      if (!b) throw new Error(`fitLungs: HuBMAP has no bronchus ${p.hubmap}`);
      return canonicalPoints(verticesOf([b]));
    });
    const bp3dTrees = pairs.map((p) => {
      const t = trees.get(p.bp3d);
      if (!t?.length) throw new Error(`fitLungs: no BodyParts3D meshes for "${p.bp3d}"`);
      return canonicalPoints(verticesOf(t));
    });

    // Step 1: the pose.
    const hilum = { hubmap: airwayHilum(hubmapTrees), bp3d: airwayHilum(bp3dTrees) };
    const from = hubmapTrees.map((t) => treeOrigin(t, hilum.hubmap));
    const to = bp3dTrees.map((t) => treeOrigin(t, hilum.bp3d));
    const fromAll = [...from, ...hubmapTrees.map((t, i) => directionPoint(t, from[i]!))];
    const toAll = [...to, ...bp3dTrees.map((t, i) => directionPoint(t, to[i]!))];
    const pose = fitRigid(fromAll, toAll);
    const poseRms = Math.sqrt(fromAll.reduce((sum, p, i) => sum + distance(transformPoint(pose, p), toAll[i]!) ** 2, 0) / fromAll.length);
    const originScale = fitSimilarity(from, to).scale;
    const loo = from.map((_, i) => fitSimilarity(from.filter((__, j) => j !== i), to.filter((__, j) => j !== i)).scale);
    const originScaleSpread = (Math.max(...loo) - Math.min(...loo)) / originScale;

    const ids = [...lung.lobes.keys()].filter((id) => lobeSide(id) === side);
    const posed = ids.map((id) => applySimilarity(lung.lobes.get(id)!.mesh, pose));
    const checkPose = checkSide(side, posed, input);

    // Step 2: per-axis scale and move, on a sample of the points (every 3rd airway, every 4th obstacle vertex near).
    const sample: LungCheckInput = {
      airway: { right: [], left: [], [side]: every(input.airway[side], 3) } as LungCheckInput['airway'],
      ribs: every(near(input.ribs, posed, 0.1), 4),
      heart: every(near(input.heart, posed, 0.1), 4),
      diaphragm: every(near(input.diaphragm, posed, 0.1), 4),
    };
    const [lo, hi] = AXIS_SCALE_BOUNDS;
    const moved = (x: number[]) => posed.map((m) => applyAxisScale(m, hilum.bp3d, [x[0]!, x[1]!, x[2]!], [x[3]!, x[4]!, x[5]!]));
    const search = boundedSearch(
      (x) => gateShortfall(checkSide(side, moved(x), sample)),
      [1, 1, 1, 0, 0, 0],
      [0.08, 0.08, 0.08, 0.01, 0.01, 0.01],
      [lo, lo, lo, -AXIS_SHIFT_BOUND, -AXIS_SHIFT_BOUND, -AXIS_SHIFT_BOUND],
      [hi, hi, hi, AXIS_SHIFT_BOUND, AXIS_SHIFT_BOUND, AXIS_SHIFT_BOUND],
      1 / 64,
    );
    const axisLobes = moved(search.x);
    const checkAxis = checkSide(side, axisLobes, input);

    // Step 3: the warp, against every obstacle vertex near the lobes and the side's whole airway.
    const obstacles = near([...input.ribs, ...input.heart, ...input.diaphragm], axisLobes, MAX_WARP_DISPLACEMENT + 0.01);
    const { meshes: warped, ...warp } = warpLobes(axisLobes, { obstacles, airway: input.airway[side] }, {
      radius: MIN_WARP_RADIUS,
      maxDisplacement: MAX_WARP_DISPLACEMENT,
      airwayInside: LUNG_GATES.airwayInside,
    });
    const checkWarp = checkSide(side, warped, input);
    ids.forEach((id, i) => fitted.set(id, warped[i]!));

    fits[side] = {
      pairs: pairs.length,
      hilum,
      pose,
      poseRms,
      originScale,
      originScaleSpread,
      axisScale: [search.x[0]!, search.x[1]!, search.x[2]!],
      axisShift: [search.x[3]!, search.x[4]!, search.x[5]!],
      searchEvaluations: search.evaluations,
      warp,
      checks: { pose: checkPose, axis: checkAxis, warp: checkWarp },
    };
  }
  const lobes = new Map(Object.keys(LOBE_NODES).filter((id) => fitted.has(id)).map((id) => [id, fitted.get(id)!]));
  return { lobes, fits };
}

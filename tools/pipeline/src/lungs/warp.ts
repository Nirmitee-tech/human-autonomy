// The smooth two-way warp of the lung fit (ruling C14, step 3): a radial-basis displacement of a side's lobes that
// pushes the lung surface off the obstacles (ribs, heart walls, diaphragm) and pulls it over airway points left
// outside. All the side's lobes move by one field, so the fissures stay together. The largest displacement is capped,
// the support radius has a floor, and no triangle may flip.
import type { Vec3 } from '../glb.js';
import type { ObjMesh } from '../obj.js';
import { insideFraction, SurfaceUnion } from './checks.js';

/** Ruling C14: the warp's support radius is at least this (m)... */
export const MIN_WARP_RADIUS = 0.08;
/** ...and no lung vertex moves further than this (m). */
export const MAX_WARP_DISPLACEMENT = 0.04;
/** Obstacle points are pushed (back to `pushTo`) only once deeper than `pushTo` plus this (m), so the rounds end. */
const PUSH_DEADBAND = 0.001;
/** A round whose step would have to be shorter than this ends the warp. */
const MIN_STEP = 1 / 256;

/** Wendland's C2 function of compact support: 1 at q = 0, 0 for q ≥ 1, positive definite in 3D. */
export function wendland(q: number): number {
  return q >= 1 ? 0 : (1 - q) ** 4 * (4 * q + 1);
}

export interface WarpTargets {
  /** Points the lung must not hold deeper than the gate (ribs, heart walls, diaphragm vertices). */
  obstacles: Vec3[];
  /** Points the lung must hold (the side's segmental airway vertices). */
  airway: Vec3[];
}

export interface WarpOptions {
  /** Support radius (m), at least `MIN_WARP_RADIUS`. */
  radius: number;
  /** Cap on any vertex's total displacement (m), at most `MAX_WARP_DISPLACEMENT`. */
  maxDisplacement: number;
  /** The airway fraction to reach: pulls stop once the lobes hold this much (plus half a percent). */
  airwayInside: number;
  /** The depth an obstacle point is pushed back to (m); default 2.5 mm, half the 5 mm gate. */
  pushTo?: number;
  /** How far past an airway point the surface is pulled (m); default 2 mm. */
  pullBy?: number;
  /** Most rounds of constraints → field → step; default 80. */
  rounds?: number;
  /**
   * Added to the interpolation matrix's diagonal to start each round (default 0.001); a round whose step would flip a
   * triangle tries 10× smoother fields, up to 1, before shorter steps.
   */
  smoothing?: number;
  /** Called with one line per round (diagnostics). */
  trace?: (line: string) => void;
  /** The side of the cells constraints are gathered in (m); default radius / 4. */
  cell?: number;
}

export interface WarpResult {
  meshes: ObjMesh[];
  /** The largest distance any vertex moved (m). */
  maxDisplacement: number;
  radius: number;
  /** Rounds that moved the surface, and the radial-basis centres they used in all. */
  rounds: number;
  centres: number;
  /** Triangles whose normal turned against its original (0 by construction; checked at the end); degenerate ones skipped. */
  flipped: number;
}

interface Constraint {
  at: Vec3;
  move: Vec3;
  kind: 'push' | 'pull';
}

/** Cholesky solve of symmetric positive definite `a` (n×n, row-major) for the 3 right-hand sides `b` (n×3). */
export function solveSpd(a: Float64Array, b: Float64Array, n: number): Float64Array {
  const l = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = a[i * n + j]!;
      for (let k = 0; k < j; k++) s -= l[i * n + k]! * l[j * n + k]!;
      if (i === j) {
        if (s <= 0) throw new Error('warp: the radial-basis system is not positive definite');
        l[i * n + i] = Math.sqrt(s);
      } else l[i * n + j] = s / l[j * n + j]!;
    }
  }
  const x = new Float64Array(n * 3);
  for (let c = 0; c < 3; c++) {
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = b[i * 3 + c]!;
      for (let k = 0; k < i; k++) s -= l[i * n + k]! * y[k]!;
      y[i] = s / l[i * n + i]!;
    }
    for (let i = n - 1; i >= 0; i--) {
      let s = y[i]!;
      for (let k = i + 1; k < n; k++) s -= l[k * n + i]! * x[k * 3 + c]!;
      x[i * 3 + c] = s / l[i * n + i]!;
    }
  }
  return x;
}

/**
 * One constraint per cell (of side `cell`) and kind: the largest move. A pull within one cell of a push (the 27 cells
 * around it) is dropped, so the field never has to swing from in to out over a short distance: obstacles win.
 */
function cluster(constraints: Constraint[], cell: number): Constraint[] {
  const cellOf = (c: Constraint) => c.at.map((x) => Math.floor(x / cell));
  const len = (c: Constraint) => Math.hypot(...c.move);
  const pushed = new Set<string>();
  for (const c of constraints) if (c.kind === 'push') pushed.add(cellOf(c).join(','));
  const nearPush = (c: Constraint) => {
    const [i, j, k] = cellOf(c) as [number, number, number];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) if (pushed.has(`${i + a},${j + b},${k + d}`)) return true;
    return false;
  };
  const best = new Map<string, Constraint>();
  for (const c of constraints) {
    if (c.kind === 'pull' && nearPush(c)) continue;
    const key = `${cellOf(c).join(',')} ${c.kind}`;
    const held = best.get(key);
    if (!held || len(c) > len(held)) best.set(key, c);
  }
  return [...best.values()];
}

/** The face normals (unnormalised) of triangles `indices` over `pos`. */
function faceNormals(pos: Float64Array, indices: Uint32Array): Float64Array {
  const n = new Float64Array(indices.length);
  for (let f = 0; f < indices.length; f += 3) {
    const a = indices[f]! * 3, b = indices[f + 1]! * 3, c = indices[f + 2]! * 3;
    const u = [pos[b]! - pos[a]!, pos[b + 1]! - pos[a + 1]!, pos[b + 2]! - pos[a + 2]!];
    const v = [pos[c]! - pos[a]!, pos[c + 1]! - pos[a + 1]!, pos[c + 2]! - pos[a + 2]!];
    n[f] = u[1]! * v[2]! - u[2]! * v[1]!;
    n[f + 1] = u[2]! * v[0]! - u[0]! * v[2]!;
    n[f + 2] = u[0]! * v[1]! - u[1]! * v[0]!;
  }
  return n;
}

/**
 * How many triangles turned against their original normal (`normals0`): a non-positive dot product. A triangle that
 * was degenerate to begin with (zero normal: no orientation to keep) is skipped, as `outerFaces` skips it (ruling
 * C23). With `first`, stops at the first one.
 */
function flippedFaces(normals: Float64Array, normals0: Float64Array, first = false): number {
  let flipped = 0;
  for (let k = 0; k < normals.length; k += 3) {
    const [x, y, z] = [normals0[k]!, normals0[k + 1]!, normals0[k + 2]!];
    if (x === 0 && y === 0 && z === 0) continue;
    if (normals[k]! * x + normals[k + 1]! * y + normals[k + 2]! * z <= 0) {
      flipped++;
      if (first) break;
    }
  }
  return flipped;
}

/**
 * Warps a side's lobes (`meshes`, all moved by one field) so that obstacle points lie no deeper than `pushTo` and
 * airway points are covered, by rounds: gather the constraints on the current surface (each at the nearest outer
 * surface point of its target), fit a Wendland interpolant of their moves, and step along it as far as the cap and
 * the no-flip rule allow. The rounds stop when nothing is left to do or no step can be taken.
 */
export function warpLobes(meshes: ObjMesh[], targets: WarpTargets, options: WarpOptions): WarpResult {
  const { radius, maxDisplacement, airwayInside } = options;
  if (radius < MIN_WARP_RADIUS) throw new Error(`warp: radius ${radius} is below the ${MIN_WARP_RADIUS} m floor`);
  if (maxDisplacement > MAX_WARP_DISPLACEMENT) throw new Error(`warp: maxDisplacement ${maxDisplacement} is above the ${MAX_WARP_DISPLACEMENT} m cap`);
  const pushTo = options.pushTo ?? 0.0025;
  const pullBy = options.pullBy ?? 0.002;
  const rounds = options.rounds ?? 80;
  const smoothing = options.smoothing ?? 0.001;
  const cell = options.cell ?? radius / 4;

  // All the side's vertices in one array; faces re-indexed into it.
  const total = meshes.reduce((n, m) => n + m.positions.length / 3, 0);
  const orig = new Float64Array(total * 3);
  const offsets: number[] = [];
  let at = 0;
  for (const m of meshes) {
    offsets.push(at);
    orig.set(m.positions, at * 3);
    at += m.positions.length / 3;
  }
  const faces = new Uint32Array(meshes.reduce((n, m) => n + m.indices.length, 0));
  let f = 0;
  meshes.forEach((m, i) => {
    for (const idx of m.indices) faces[f++] = idx + offsets[i]!;
  });
  const pos = Float64Array.from(orig);
  const jac = new Float64Array(total * 9);
  for (let v = 0; v < total; v++) jac.set([1, 0, 0, 0, 1, 0, 0, 0, 1], v * 9);
  const normals0 = faceNormals(orig, faces);

  const current = (): ObjMesh[] =>
    meshes.map((m, i) => ({ ...m, positions: Float32Array.from(pos.subarray(offsets[i]! * 3, offsets[i]! * 3 + m.positions.length)) }));

  let moved = 0;
  let centresUsed = 0;
  for (let round = 0; round < rounds; round++) {
    const union = new SurfaceUnion(current());
    const constraints: Constraint[] = [];
    for (const o of targets.obstacles) {
      if (!union.contains(o)) continue;
      const { point, distance } = union.closestPoint(o);
      if (distance <= pushTo + PUSH_DEADBAND) continue;
      const k = (distance - pushTo) / distance;
      constraints.push({ at: point, move: [(o[0] - point[0]) * k, (o[1] - point[1]) * k, (o[2] - point[2]) * k], kind: 'push' });
    }
    if (targets.airway.length > 0 && insideFraction(targets.airway, union) < airwayInside + 0.005) {
      for (const a of targets.airway) {
        if (union.contains(a)) continue;
        const { point, distance } = union.closestPoint(a);
        if (distance === 0 || distance > maxDisplacement) continue;
        const k = (distance + pullBy) / distance;
        constraints.push({ at: point, move: [(a[0] - point[0]) * k, (a[1] - point[1]) * k, (a[2] - point[2]) * k], kind: 'pull' });
      }
    }
    if (constraints.length === 0) break;
    const centres = cluster(constraints, cell);
    const n = centres.length;

    // The interpolant: (Φ + λI) w = moves, Φ_ij = wendland(|c_i − c_j| / R). Then its move and gradient at every vertex.
    const field = (lambda: number) => {
      const phi = new Float64Array(n * n);
      const rhs = new Float64Array(n * 3);
      for (let i = 0; i < n; i++) {
        rhs.set(centres[i]!.move, i * 3);
        for (let j = 0; j < n; j++) {
          const ci = centres[i]!.at;
          const cj = centres[j]!.at;
          phi[i * n + j] = wendland(Math.hypot(ci[0] - cj[0], ci[1] - cj[1], ci[2] - cj[2]) / radius) + (i === j ? lambda : 0);
        }
      }
      const w = solveSpd(phi, rhs, n);
      const move = new Float64Array(total * 3);
      const grad = new Float64Array(total * 9);
      for (let v = 0; v < total; v++) {
        for (let j = 0; j < n; j++) {
          const c = centres[j]!.at;
          const dx = pos[v * 3]! - c[0], dy = pos[v * 3 + 1]! - c[1], dz = pos[v * 3 + 2]! - c[2];
          const q = Math.hypot(dx, dy, dz) / radius;
          if (q >= 1) continue;
          const val = wendland(q);
          const dphi = (-20 * (1 - q) ** 3) / (radius * radius); // ∇φ = dphi · (x − c)
          for (let a = 0; a < 3; a++) {
            const wa = w[j * 3 + a]!;
            move[v * 3 + a]! += wa * val;
            grad[v * 9 + a * 3]! += wa * dphi * dx;
            grad[v * 9 + a * 3 + 1]! += wa * dphi * dy;
            grad[v * 9 + a * 3 + 2]! += wa * dphi * dz;
          }
        }
      }
      return { move, grad };
    };
    // The longest step (≤ 1) that keeps every vertex within the cap of where it started: |c + α d| ≤ M.
    const capped = (move: Float64Array) => {
      let alpha = 1;
      for (let v = 0; v < total; v++) {
        const c = [0, 1, 2].map((k) => pos[v * 3 + k]! - orig[v * 3 + k]!);
        const d = [0, 1, 2].map((k) => move[v * 3 + k]!);
        const dd = d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2;
        if (dd === 0) continue;
        const cd = c[0]! * d[0]! + c[1]! * d[1]! + c[2]! * d[2]!;
        const cc = c[0]! ** 2 + c[1]! ** 2 + c[2]! ** 2;
        const disc = cd * cd - dd * (cc - maxDisplacement ** 2);
        alpha = Math.min(alpha, Math.max(0, (-cd + Math.sqrt(Math.max(0, disc))) / dd));
      }
      return alpha;
    };
    // Whether stepping α along `move` turns any triangle against its original normal; the stepped positions in `trial`.
    const trial = new Float64Array(pos.length);
    const flips = (alpha: number, move: Float64Array) => {
      for (let i = 0; i < pos.length; i++) trial[i] = pos[i]! + alpha * move[i]!;
      return flippedFaces(faceNormals(trial, faces), normals0, true) > 0;
    };
    // Sharp first; when the step would flip a triangle, a smoother field (λ × 10, up to 1); then shorter steps.
    let lambda = smoothing;
    let step = field(lambda);
    let alpha = capped(step.move);
    while (alpha > 0 && flips(alpha, step.move) && lambda < 1) {
      lambda = Math.min(1, lambda * 10);
      step = field(lambda);
      alpha = capped(step.move);
    }
    while (alpha > MIN_STEP && flips(alpha, step.move)) alpha /= 2;
    options.trace?.(
      `round ${round}: ${constraints.filter((c) => c.kind === 'push').length} pushes, ${constraints.filter((c) => c.kind === 'pull').length} pulls → ` +
        `${n} centres; λ ${lambda}, step ${alpha}`,
    );
    if (alpha <= MIN_STEP) break;
    pos.set(trial);
    const grad = step.grad;
    for (let v = 0; v < total; v++) {
      // jac ← (I + α ∇d) · jac
      const g = grad.subarray(v * 9, v * 9 + 9);
      const j0 = jac.slice(v * 9, v * 9 + 9);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          let sum = j0[r * 3 + c]!;
          for (let k = 0; k < 3; k++) sum += alpha * g[r * 3 + k]! * j0[k * 3 + c]!;
          jac[v * 9 + r * 3 + c] = sum;
        }
      }
    }
    moved++;
    centresUsed += n;
  }

  // Normals carried by the inverse transpose of the accumulated Jacobian (its cofactor matrix, then normalised).
  const out = current().map((m, i) => {
    const normals = new Float32Array(m.normals.length);
    for (let k = 0; k < m.normals.length; k += 3) {
      const v = offsets[i]! + k / 3;
      const a = jac.subarray(v * 9, v * 9 + 9);
      const cof = [
        a[4]! * a[8]! - a[5]! * a[7]!, a[5]! * a[6]! - a[3]! * a[8]!, a[3]! * a[7]! - a[4]! * a[6]!,
        a[2]! * a[7]! - a[1]! * a[8]!, a[0]! * a[8]! - a[2]! * a[6]!, a[1]! * a[6]! - a[0]! * a[7]!,
        a[1]! * a[5]! - a[2]! * a[4]!, a[2]! * a[3]! - a[0]! * a[5]!, a[0]! * a[4]! - a[1]! * a[3]!,
      ];
      const nx = m.normals[k]!, ny = m.normals[k + 1]!, nz = m.normals[k + 2]!;
      const r = [0, 1, 2].map((row) => cof[row * 3]! * nx + cof[row * 3 + 1]! * ny + cof[row * 3 + 2]! * nz);
      const len = Math.hypot(r[0]!, r[1]!, r[2]!) || 1;
      normals.set([r[0]! / len, r[1]! / len, r[2]! / len], k);
    }
    return { ...m, normals, indices: m.indices.slice() };
  });

  let largest = 0;
  for (let v = 0; v < total; v++) largest = Math.max(largest, Math.hypot(pos[v * 3]! - orig[v * 3]!, pos[v * 3 + 1]! - orig[v * 3 + 1]!, pos[v * 3 + 2]! - orig[v * 3 + 2]!));
  const flipped = flippedFaces(faceNormals(pos, faces), normals0);
  return { meshes: out, maxDisplacement: largest, radius, rounds: moved, centres: centresUsed, flipped };
}

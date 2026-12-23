// Filling a hole in a surface with a smooth patch (spec §9.5a): triangulate the rim loop in a plane (earcut), refine
// to an edge length, fair the interior into a thin plate that meets the surrounding skin smoothly, and relax it.
import earcut, { refine } from 'earcut';
import { cross, dist, dot, length, mid, scale, sub, unit, type Vec3 } from './vec.js';

export type Triangle = [number, number, number];

/** Interior edges are split until none is longer than this (metres); the rim keeps the skin's own edges. */
const MAX_EDGE = 0.006;
/**
 * Beside a rim edge longer than MAX_EDGE, edges are split only while longer than this share of it (above the 2/3
 * that repeatedly splitting a sliver along the rim edge settles at, so the splitting stops).
 */
const RIM_SHARE = 0.75;
/** Rounds of edge splitting per refinement: each splits every long edge it can. */
const SPLIT_ROUNDS = 16;
/** Fairing rounds: after each, edges the fairing stretched past MAX_EDGE are split and edges flipped, then it is redone. */
const FAIRING_ROUNDS = 4;
/** Laplacian smoothing passes over the interior, along the surface. */
const SMOOTHING_PASSES = 10;
/** The vector-area normal is tilted by these angles (degrees), in 8 directions each, when the plain planes fold the rim. */
const TILTS = [15, 30, 45];

/**
 * A patch spanning a closed rim loop: vertex i < rim.length is rim[i] (unmoved); the rest are new. Triangles are
 * wound like the rim (the rim runs the same way round the patch as round the hole it fills, seen from the hole's
 * side), so the patch faces the way the zone it replaces did. `outside[i]` are the surrounding skin's other
 * neighbours of rim vertex i (off the rim): the fairing continues that skin smoothly into the patch.
 *
 * 1. The rim's plane: through its centroid, normal to its smallest spread (PCA). A curved rim can fold over itself
 *    there; then the plane of its vector area (the view in which the hole looks largest) is tried, then planes tilted
 *    from that, until earcut's triangulation of the projected rim has exactly the rim as its border.
 * 2. Triangulation: earcut, Delaunay flips (earcut's `refine`).
 * 3. Refinement: interior edges over MAX_EDGE are split at their midpoints, with Delaunay flips after each round.
 * 4. Fairing: the interior solves the bi-Laplacian with the rim and its outside fixed (a thin plate, tangent to the
 *    skin at the rim); edges stretched by it are split and edges flipped towards Delaunay in space, and it is redone.
 * 5. Smoothing: SMOOTHING_PASSES Laplacian passes over the interior, moving each vertex only along the surface (so
 *    the faired shape stays and the triangles even out).
 */
export function fillHole(rim: Vec3[], outside: Vec3[][]): { positions: Vec3[]; triangles: Triangle[] } {
  const n = rim.length;
  const o = scale(rim.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]] as Vec3, [0, 0, 0]), 1 / n);
  const cov = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rim.reduce((s, p) => s + (p[i]! - o[i]!) * (p[j]! - o[j]!), 0)));
  const vectorArea = unit(rim.reduce((s, p, i) => {
    const c = cross(sub(p, o), sub(rim[(i + 1) % n]!, o));
    return [s[0] + c[0], s[1] + c[1], s[2] + c[2]] as Vec3;
  }, [0, 0, 0]));
  const solution = candidateNormals(smallestEigenvector(cov), vectorArea)
    .map((normal) => planeFrame(o, normal))
    .map((frame) => ({ frame, triangles: triangulate(rim.map(frame.toLocal)) }))
    .find((c) => c.triangles !== undefined);
  if (!solution) throw new Error('the hole\'s rim folds over itself in every plane tried');
  const { frame } = solution;
  const triangles = solution.triangles!;

  const isRimEdge = (a: number, b: number) => a < n && b < n && (Math.abs(a - b) === 1 || Math.abs(a - b) === n - 1);
  // Refinement in the plane: positions are the rim's shadows until it is done.
  const positions: Vec3[] = rim.map((p) => frame.toWorld([...frame.toLocal(p).slice(0, 2), 0] as Vec3));
  const flipInPlane = () => {
    const flat = positions.flatMap((p) => frame.toLocal(p).slice(0, 2));
    const cut = triangles.flat();
    refine(cut, flat);
    const sign = Math.sign(signedArea2D(flat, triangles[0]!));
    for (let i = 0; i < triangles.length; i++) {
      const tri: Triangle = [cut[i * 3]!, cut[i * 3 + 1]!, cut[i * 3 + 2]!];
      triangles[i] = Math.sign(signedArea2D(flat, tri)) === sign ? tri : [tri[0], tri[2], tri[1]];
    }
  };
  splitLongEdges(triangles, positions, isRimEdge, flipInPlane);
  positions.splice(0, n, ...rim);

  fair(positions, triangles, n, outside);
  for (let round = 0; round < FAIRING_ROUNDS; round++) {
    const split = splitLongEdges(triangles, positions, isRimEdge);
    const flipped = flipEdges(triangles, positions);
    if (!split && !flipped) break;
    fair(positions, triangles, n, outside);
  }
  smoothAlongSurface(positions, triangles, n);
  return { positions, triangles };
}

/**
 * Smooths a patch in place: its interior (index ≥ `rim`; the rim comes first and stays) becomes the thin plate that
 * meets the surrounding skin smoothly, as `fillHole`'s steps 4 and 5, on the triangles it has. For a hole too curved
 * to be filled from a plane.
 */
export function smoothPatch(positions: Vec3[], triangles: Triangle[], rim: number, outside: Vec3[][]): void {
  fair(positions, triangles, rim, outside);
  smoothAlongSurface(positions, triangles, rim);
}

/** Unit area-weighted vertex normals. */
export function vertexNormals(positions: Vec3[], triangles: Triangle[]): Vec3[] {
  const acc = positions.map((): Vec3 => [0, 0, 0]);
  for (const [a, b, c] of triangles) {
    const nrm = cross(sub(positions[b]!, positions[a]!), sub(positions[c]!, positions[a]!));
    for (const v of [a, b, c]) acc[v] = [acc[v]![0] + nrm[0], acc[v]![1] + nrm[1], acc[v]![2] + nrm[2]];
  }
  return acc.map(unit);
}

/** The unit eigenvector of a symmetric 3×3 matrix with the smallest eigenvalue (Jacobi rotations). */
function smallestEigenvector(m: number[][]): Vec3 {
  const a = m.map((r) => [...r]);
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const rotate = (rows: number[][], p: number, q: number, c: number, s: number, byColumn: boolean) => {
    for (let k = 0; k < 3; k++) {
      const [i1, j1, i2, j2] = byColumn ? [k, p, k, q] : [p, k, q, k];
      const x = rows[i1]![j1]!;
      const y = rows[i2]![j2]!;
      rows[i1]![j1] = c * x - s * y;
      rows[i2]![j2] = s * x + c * y;
    }
  };
  for (let sweep = 0; sweep < 50; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(a[p]![q]!) < 1e-15) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      rotate(a, p, q, c, s, true);
      rotate(a, p, q, c, s, false);
      rotate(v, p, q, c, s, true);
    }
  }
  const i = [0, 1, 2].reduce((best, k) => (a[k]![k]! < a[best]![best]! ? k : best), 0);
  return unit([v[0]![i]!, v[1]![i]!, v[2]![i]!]);
}

/** The PCA normal, the vector-area normal, then the latter tilted by each of TILTS in 8 directions. */
function candidateNormals(pca: Vec3, vectorArea: Vec3): Vec3[] {
  const out = [pca, vectorArea];
  const e1 = unit(cross(Math.abs(vectorArea[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], vectorArea));
  const e2 = cross(vectorArea, e1);
  for (const tilt of TILTS) {
    for (let k = 0; k < 8; k++) {
      const [t, a] = [(tilt * Math.PI) / 180, (k * Math.PI) / 4];
      out.push(unit([0, 1, 2].map((q) => Math.cos(t) * vectorArea[q]! + Math.sin(t) * (Math.cos(a) * e1[q]! + Math.sin(a) * e2[q]!)) as Vec3));
    }
  }
  return out;
}

/** An orthonormal frame on the plane through `o` with unit normal `w`: local (u, v) in the plane, w along the normal. */
function planeFrame(o: Vec3, w: Vec3) {
  const u = unit(cross(Math.abs(w[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], w));
  const v = cross(w, u);
  return {
    toLocal: (p: Vec3): Vec3 => {
      const d = sub(p, o);
      return [dot(d, u), dot(d, v), dot(d, w)];
    },
    toWorld: ([a, b, c]: Vec3): Vec3 => [0, 1, 2].map((k) => o[k]! + a * u[k]! + b * v[k]! + c * w[k]!) as Vec3,
  };
}

/** Twice the signed area of a triangle of 2D points (`flat` holds x, y per point). */
function signedArea2D(flat: number[], [a, b, c]: Triangle): number {
  return (flat[b * 2]! - flat[a * 2]!) * (flat[c * 2 + 1]! - flat[a * 2 + 1]!) - (flat[c * 2]! - flat[a * 2]!) * (flat[b * 2 + 1]! - flat[a * 2 + 1]!);
}

/** Whether a closed polygon (x, y of each point) has no two edges crossing. */
function simple(points: Vec3[]): boolean {
  const n = points.length;
  const orient = (a: Vec3, b: Vec3, c: Vec3) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const [a, b] = [points[i]!, points[(i + 1) % n]!];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [c, d] = [points[j]!, points[(j + 1) % n]!];
      if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return false;
    }
  }
  return true;
}

/**
 * The polygon (x, y of each point) triangulated by earcut and Delaunay flips, each triangle wound like the polygon;
 * undefined unless the polygon is simple and the triangles' border is exactly its edges.
 */
function triangulate(points: Vec3[]): Triangle[] | undefined {
  if (!simple(points)) return undefined;
  const n = points.length;
  const flat = points.flatMap((p) => [p[0], p[1]]);
  const cut = earcut(flat);
  refine(cut, flat);
  let polygonArea = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    polygonArea += flat[i * 2]! * flat[j * 2 + 1]! - flat[j * 2]! * flat[i * 2 + 1]!;
  }
  const triangles: Triangle[] = [];
  const uses = new Map<string, number>();
  for (let i = 0; i < cut.length; i += 3) {
    const raw: Triangle = [cut[i]!, cut[i + 1]!, cut[i + 2]!];
    const tri: Triangle = signedArea2D(flat, raw) * polygonArea >= 0 ? raw : [raw[0], raw[2], raw[1]];
    triangles.push(tri);
    for (let k = 0; k < 3; k++) {
      const [x, y] = [Math.min(tri[k]!, tri[(k + 1) % 3]!), Math.max(tri[k]!, tri[(k + 1) % 3]!)];
      uses.set(`${x},${y}`, (uses.get(`${x},${y}`) ?? 0) + 1);
    }
  }
  for (const [key, count] of uses) {
    const [x, y] = key.split(',').map(Number) as [number, number];
    if (count !== (y - x === 1 || (x === 0 && y === n - 1) ? 1 : 2)) return undefined;
  }
  for (let i = 0; i < n; i++) if (!uses.has(`${Math.min(i, (i + 1) % n)},${Math.max(i, (i + 1) % n)}`)) return undefined;
  return triangles;
}

/**
 * Splits every interior edge longer than MAX_EDGE (longest first) at its midpoint, both triangles beside it in two,
 * for up to SPLIT_ROUNDS rounds; `fixed(a, b)` edges are never split. A triangle on a fixed edge longer than MAX_EDGE
 * cannot get all its edges that short, so its edges count as long only above RIM_SHARE of that edge. Returns whether
 * anything was split.
 */
function splitLongEdges(triangles: Triangle[], positions: Vec3[], fixed: (a: number, b: number) => boolean, afterRound?: () => void): boolean {
  const ekey = (a: number, b: number) => (a < b ? a * 1e7 + b : b * 1e7 + a);
  const len = (a: number, b: number) => dist(positions[a]!, positions[b]!);
  let any = false;
  for (let round = 0; round < SPLIT_ROUNDS; round++) {
    const byEdge = new Map<number, number[]>();
    triangles.forEach((tri, i) => {
      for (let k = 0; k < 3; k++) {
        const e = ekey(tri[k]!, tri[(k + 1) % 3]!);
        byEdge.set(e, [...(byEdge.get(e) ?? []), i]);
      }
    });
    const floor = triangles.map((tri) =>
      Math.max(0, ...[0, 1, 2].map((k) => (fixed(tri[k]!, tri[(k + 1) % 3]!) ? len(tri[k]!, tri[(k + 1) % 3]!) * RIM_SHARE : 0))),
    );
    const long = [...byEdge]
      .map(([e, tris]) => [Math.floor(e / 1e7), e % 1e7, Math.max(MAX_EDGE, ...tris.map((i) => floor[i]!))] as const)
      .filter(([a, b, limit]) => !fixed(a, b) && len(a, b) > limit)
      .sort(([a, b], [c, d]) => len(c, d) - len(a, b));
    if (long.length === 0) return any;
    any = true;
    const split = new Set<number>();
    for (const [a, b] of long) {
      const tris = byEdge.get(ekey(a, b))!;
      if (tris.some((i) => split.has(i))) continue;
      const m = positions.length;
      positions.push(mid(positions[a]!, positions[b]!));
      for (const i of tris) {
        const tri = triangles[i]!;
        const k = [0, 1, 2].find((q) => ekey(tri[q]!, tri[(q + 1) % 3]!) === ekey(a, b))!;
        const [x, y, z] = [tri[k]!, tri[(k + 1) % 3]!, tri[(k + 2) % 3]!];
        triangles[i] = [x, m, z];
        triangles.push([m, y, z]);
        split.add(i).add(triangles.length - 1);
      }
    }
    afterRound?.();
  }
  return any; // slivers along a long rim edge can stay a little over the limit
}

/**
 * Flips interior edges towards a Delaunay triangulation in space: the edge a–b between triangles (a, b, c) and
 * (b, a, d) becomes c–d when the angles at c and d sum to more than π, unless the flip would turn the pair over.
 * Border edges never flip. Returns whether anything flipped.
 */
function flipEdges(triangles: Triangle[], positions: Vec3[]): boolean {
  const angle = (at: number, p: number, q: number) => {
    const u = sub(positions[p]!, positions[at]!);
    const v = sub(positions[q]!, positions[at]!);
    return Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (length(u) * length(v) || 1))));
  };
  const normal = ([a, b, c]: Triangle) => cross(sub(positions[b]!, positions[a]!), sub(positions[c]!, positions[a]!));
  const ekey = (a: number, b: number) => `${a},${b}`;
  let any = false;
  for (let pass = 0; pass < 20; pass++) {
    const byEdge = new Map<string, [number, number][]>(); // directed edge a→b → [triangle, corner of a]
    triangles.forEach((tri, i) => {
      for (let k = 0; k < 3; k++) {
        const key = ekey(tri[k]!, tri[(k + 1) % 3]!);
        byEdge.set(key, [...(byEdge.get(key) ?? []), [i, k]]);
      }
    });
    const edges = new Set([...byEdge.keys()].map((key) => key.split(',').map(Number).sort((x, y) => x - y).join(',')));
    const touched = new Set<number>();
    let flips = 0;
    for (const [key, users] of byEdge) {
      const [a, b] = key.split(',').map(Number) as [number, number];
      const other = byEdge.get(ekey(b, a));
      if (a > b || users.length !== 1 || !other || other.length !== 1) continue; // each edge once; border; non-manifold
      const [[i, k], [j, m]] = [users[0]!, other[0]!];
      if (touched.has(i) || touched.has(j)) continue;
      const c = triangles[i]![(k + 2) % 3]!;
      const d = triangles[j]![(m + 2) % 3]!;
      if (c === d || edges.has(`${Math.min(c, d)},${Math.max(c, d)}`)) continue;
      if (angle(c, a, b) + angle(d, a, b) <= Math.PI + 1e-9) continue;
      const before = normal(triangles[i]!);
      const [t1, t2]: [Triangle, Triangle] = [[c, a, d], [d, b, c]]; // wound like (a, b, c) and (b, a, d)
      if (dot(before, normal(t1)) <= 0 && dot(before, normal(t2)) <= 0) continue;
      triangles[i] = t1;
      triangles[j] = t2;
      edges.add(`${Math.min(c, d)},${Math.max(c, d)}`);
      touched.add(i).add(j);
      flips++;
    }
    if (flips === 0) break;
    any = true;
  }
  return any;
}

/**
 * Moves the interior vertices (index ≥ `fixed`) to where the uniform bi-Laplacian vanishes: a dense solve of L²x = 0
 * over the interior, with the first `fixed` vertices (the rim) held and `outside[i]` the skin's other neighbours of
 * rim vertex i, so the patch is tangent to the skin along the rim.
 */
function fair(positions: Vec3[], triangles: Triangle[], fixed: number, outside: Vec3[][]): void {
  const n = positions.length;
  const unknown = n - fixed;
  if (unknown <= 0) return;
  const nbrs = positions.map(() => new Set<number>());
  for (const [a, b, c] of triangles) {
    nbrs[a]!.add(b).add(c);
    nbrs[b]!.add(a).add(c);
    nbrs[c]!.add(a).add(b);
  }
  const degree = (k: number) => nbrs[k]!.size + (k < fixed ? outside[k]!.length : 0);
  const A = Array.from({ length: unknown }, () => new Float64Array(unknown));
  const B = Array.from({ length: unknown }, () => new Float64Array(3));
  // Adds coef · (Lx)_k to row r, where (Lx)_k is the mean of k's neighbours (outside ones included) minus x_k.
  const addL = (r: number, k: number, coef: number) => {
    const term = (m: number, c: number) => {
      if (m >= fixed) A[r]![m - fixed] = A[r]![m - fixed]! + c;
      else for (let a = 0; a < 3; a++) B[r]![a] = B[r]![a]! - c * positions[m]![a]!;
    };
    const d = degree(k);
    for (const m of nbrs[k]!) term(m, coef / d);
    term(k, -coef);
    if (k < fixed) for (const p of outside[k]!) for (let a = 0; a < 3; a++) B[r]![a] = B[r]![a]! - (coef / d) * p[a]!;
  };
  for (let i = fixed; i < n; i++) {
    const d = degree(i);
    for (const j of nbrs[i]!) addL(i - fixed, j, 1 / d);
    addL(i - fixed, i, -1);
  }
  // Gaussian elimination with partial pivoting, then back substitution.
  for (let c = 0; c < unknown; c++) {
    let piv = c;
    for (let r = c + 1; r < unknown; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    [B[c], B[piv]] = [B[piv]!, B[c]!];
    const top = A[c]!;
    if (Math.abs(top[c]!) < 1e-14) throw new Error('the patch\'s fairing system is singular');
    for (let r = c + 1; r < unknown; r++) {
      const row = A[r]!;
      const f = row[c]! / top[c]!;
      if (f === 0) continue;
      for (let k = c; k < unknown; k++) row[k] = row[k]! - f * top[k]!;
      for (let a = 0; a < 3; a++) B[r]![a] = B[r]![a]! - f * B[c]![a]!;
    }
  }
  for (let c = unknown - 1; c >= 0; c--) {
    const x: Vec3 = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      let v = B[c]![a]!;
      for (let k = c + 1; k < unknown; k++) v -= A[c]![k]! * positions[k + fixed]![a]!;
      x[a] = v / A[c]![c]!;
    }
    positions[c + fixed] = x;
  }
}

/** Laplacian smoothing of the interior (index ≥ `fixed`), each step projected onto the surface's tangent plane. */
function smoothAlongSurface(positions: Vec3[], triangles: Triangle[], fixed: number): void {
  const nbrs = positions.map(() => new Set<number>());
  for (const [a, b, c] of triangles) {
    nbrs[a]!.add(b).add(c);
    nbrs[b]!.add(a).add(c);
    nbrs[c]!.add(a).add(b);
  }
  for (let pass = 0; pass < SMOOTHING_PASSES; pass++) {
    const normals = vertexNormals(positions, triangles);
    const moved = positions.map((p, i) => {
      if (i < fixed || nbrs[i]!.size === 0) return p;
      const mean = scale([...nbrs[i]!].reduce((s, j) => [s[0] + positions[j]![0], s[1] + positions[j]![1], s[2] + positions[j]![2]] as Vec3, [0, 0, 0]), 1 / nbrs[i]!.size);
      const step = sub(mean, p);
      const tangent = sub(step, scale(normals[i]!, dot(step, normals[i]!)));
      return [p[0] + tangent[0], p[1] + tangent[1], p[2] + tangent[2]] as Vec3;
    });
    positions.splice(0, positions.length, ...moved);
  }
}

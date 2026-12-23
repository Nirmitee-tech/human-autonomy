// The lung checks (spec §9.4, build gates): on each side, the fitted lobes must enclose the BodyParts3D segmental
// airways, and no rib, heart wall or diaphragm vertex may lie more than 5 mm inside a lung.
import type { Vec3 } from '../glb.js';
import type { ObjMesh } from '../obj.js';
import { lobeSide, type LungSide } from './hubmap.js';

/** The thresholds of the lung gates: the least airway fraction inside, and the deepest obstacle point allowed (m). */
export interface LungGates {
  airwayInside: number;
  penetration: number;
}

export const LUNG_GATES = { airwayInside: 0.95, penetration: 0.005 } as const satisfies LungGates;

/**
 * How far either side of a face `outerFaces` looks for the union's inside: lobes overlap or nearly touch along
 * fissures, so a gap of up to this much between two lobes is a fissure, not lung surface (ruling C22: 6 mm).
 */
export const FISSURE_OFFSET = 0.006;

/** A uniform 2D grid over the triangles projected along one axis: each cell lists the triangles whose box meets it. */
interface AxisGrid {
  u: number;
  v: number;
  min: [number, number];
  max: [number, number];
  cell: [number, number];
  n: [number, number];
  start: Uint32Array;
  items: Uint32Array;
}

/** The cell index of coordinate x along grid axis k, clamped into the grid. */
const cellOf = (x: number, g: Pick<AxisGrid, 'min' | 'cell' | 'n'>, k: 0 | 1) => Math.max(0, Math.min(g.n[k] - 1, Math.floor((x - g.min[k]) / g.cell[k])));

/**
 * The sign of the edge function of edge a→b at q (left of the edge > 0), with q nudged by (ε, ε²) so that a point
 * on an edge or a vertex still gets a sign, and with the edge evaluated in one canonical direction, so that two
 * triangles sharing the edge always see opposite signs: a ray through a shared edge counts once.
 */
function edgeSign(au: number, av: number, bu: number, bv: number, qu: number, qv: number): number {
  let flip = 1;
  if (au > bu || (au === bu && av > bv)) {
    [au, av, bu, bv] = [bu, bv, au, av];
    flip = -1;
  }
  const e = (bu - au) * (qv - av) - (bv - av) * (qu - au);
  if (e !== 0) return flip * Math.sign(e);
  if (bv !== av) return flip * Math.sign(av - bv);
  if (bu !== au) return flip * Math.sign(bu - au);
  return 0;
}

/**
 * The closest point of triangle `o` (9 coordinates in `t`) to p (Ericson, Real-Time Collision Detection §5.1.5):
 * written to `out`, and its squared distance returned.
 */
export function closestOnTriangle(t: Float64Array, o: number, px: number, py: number, pz: number, out: number[]): number {
  const ax = t[o]!, ay = t[o + 1]!, az = t[o + 2]!;
  const abx = t[o + 3]! - ax, aby = t[o + 4]! - ay, abz = t[o + 5]! - az;
  const acx = t[o + 6]! - ax, acy = t[o + 7]! - ay, acz = t[o + 8]! - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const at = (x: number, y: number, z: number) => {
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;
  };
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return at(ax, ay, az);
  const bpx = px - t[o + 3]!, bpy = py - t[o + 4]!, bpz = pz - t[o + 5]!;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(t[o + 3]!, t[o + 4]!, t[o + 5]!);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const w = d1 / (d1 - d3);
    return at(ax + w * abx, ay + w * aby, az + w * abz);
  }
  const cpx = px - t[o + 6]!, cpy = py - t[o + 7]!, cpz = pz - t[o + 8]!;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(t[o + 6]!, t[o + 7]!, t[o + 8]!);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return at(ax + w * acx, ay + w * acy, az + w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const bx = t[o + 3]!, by = t[o + 4]!, bz = t[o + 5]!;
    return at(bx + w * (t[o + 6]! - bx), by + w * (t[o + 7]! - by), bz + w * (t[o + 8]! - bz));
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return at(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

/**
 * The union of some surfaces, for inside tests and depths. The surfaces need not be closed one by one: open pieces
 * whose union is closed (HuBMAP's segment surfaces) work, as do closed shells that overlap (the nonzero winding
 * rule). A triangle repeated exactly with the same winding counts once (HuBMAP's lung-level hilum repeats its lobes'
 * hilum pieces). A point is inside when at least two of three rays (+x, +y, +z) cross the surfaces with a nonzero
 * winding count, so a ray slipping through a crack between pieces is outvoted.
 */
export class SurfaceUnion {
  /** 9 coordinates per triangle. */
  readonly triangles: Float64Array;
  readonly count: number;
  private readonly min: Vec3;
  private readonly max: Vec3;
  private readonly grids: AxisGrid[];

  constructor(surfaces: ObjMesh[]) {
    const seen = new Set<string>();
    const tris: number[] = [];
    for (const m of surfaces) {
      for (let t = 0; t < m.indices.length; t += 3) {
        const c = [0, 1, 2].map((k) => {
          const i = m.indices[t + k]! * 3;
          return [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!];
        });
        // Rotate the corners so the lexicographically least comes first: same key for the same triangle and winding.
        const keyOf = (p: number[]) => p.join(',');
        const keys = c.map(keyOf);
        let first = 0;
        for (let k = 1; k < 3; k++) if (keys[k]! < keys[first]!) first = k;
        const key = [0, 1, 2].map((k) => keys[(first + k) % 3]).join(';');
        if (seen.has(key)) continue;
        seen.add(key);
        for (const p of c) tris.push(...p);
      }
    }
    this.triangles = Float64Array.from(tris);
    this.count = tris.length / 9;
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < tris.length; i++) {
      const k = (i % 3) as 0 | 1 | 2;
      min[k] = Math.min(min[k], tris[i]!);
      max[k] = Math.max(max[k], tris[i]!);
    }
    this.min = min;
    this.max = max;
    this.grids = [0, 1, 2].map((axis) => this.grid(axis));
  }

  private grid(axis: number): AxisGrid {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const side = Math.max(1, Math.min(512, Math.round(Math.sqrt(this.count) * 1.5)));
    const n: [number, number] = [side, side];
    const min: [number, number] = [this.min[u as 0 | 1 | 2], this.min[v as 0 | 1 | 2]];
    const max: [number, number] = [this.max[u as 0 | 1 | 2], this.max[v as 0 | 1 | 2]];
    const cell: [number, number] = [(max[0] - min[0]) / n[0] || 1, (max[1] - min[1]) / n[1] || 1];
    const g = { u, v, min, max, cell, n };
    const t = this.triangles;
    const range = (tri: number) => {
      const o = tri * 9;
      const us = [t[o + u]!, t[o + 3 + u]!, t[o + 6 + u]!];
      const vs = [t[o + v]!, t[o + 3 + v]!, t[o + 6 + v]!];
      return [cellOf(Math.min(...us), g, 0), cellOf(Math.max(...us), g, 0), cellOf(Math.min(...vs), g, 1), cellOf(Math.max(...vs), g, 1)] as const;
    };
    const counts = new Uint32Array(n[0] * n[1] + 1);
    for (let tri = 0; tri < this.count; tri++) {
      const [u0, u1, v0, v1] = range(tri);
      for (let i = u0; i <= u1; i++) for (let j = v0; j <= v1; j++) counts[i * n[1] + j + 1]!++;
    }
    for (let c = 1; c < counts.length; c++) counts[c]! += counts[c - 1]!;
    const items = new Uint32Array(counts[counts.length - 1]!);
    const fill = counts.slice(0, -1);
    for (let tri = 0; tri < this.count; tri++) {
      const [u0, u1, v0, v1] = range(tri);
      for (let i = u0; i <= u1; i++) for (let j = v0; j <= v1; j++) items[fill[i * n[1] + j]!++] = tri;
    }
    return { ...g, start: counts, items };
  }

  /** The winding count of the surfaces about p, along the ray from p in +axis. */
  private winding(p: Vec3, axis: number): number {
    const g = this.grids[axis]!;
    const qu = p[g.u as 0 | 1 | 2];
    const qv = p[g.v as 0 | 1 | 2];
    if (qu < g.min[0] || qu > g.max[0] || qv < g.min[1] || qv > g.max[1]) return 0;
    // The same clamped cell index the triangles' boxes were filed under, so every triangle whose box holds q is listed.
    const ci = cellOf(qu, g, 0);
    const cj = cellOf(qv, g, 1);
    const t = this.triangles;
    const cellIndex = ci * g.n[1] + cj;
    let w = 0;
    for (let k = g.start[cellIndex]!; k < g.start[cellIndex + 1]!; k++) {
      const o = g.items[k]! * 9;
      const au = t[o + g.u]!, av = t[o + g.v]!;
      const bu = t[o + 3 + g.u]!, bv = t[o + 3 + g.v]!;
      const cu = t[o + 6 + g.u]!, cv = t[o + 6 + g.v]!;
      const s = edgeSign(au, av, bu, bv, qu, qv);
      if (s === 0 || edgeSign(bu, bv, cu, cv, qu, qv) !== s || edgeSign(cu, cv, au, av, qu, qv) !== s) continue;
      // Where the ray meets the triangle's plane, by barycentric weights.
      const wa = (cu - bu) * (qv - bv) - (cv - bv) * (qu - bu);
      const wb = (au - cu) * (qv - cv) - (av - cv) * (qu - cu);
      const wc = (bu - au) * (qv - av) - (bv - av) * (qu - au);
      const sum = wa + wb + wc;
      if (sum === 0) continue;
      const hit = (wa * t[o + axis]! + wb * t[o + 3 + axis]! + wc * t[o + 6 + axis]!) / sum;
      // Leaving through a face whose normal points along +axis counts +1; entering counts −1.
      if (hit > p[axis as 0 | 1 | 2]) w += s;
    }
    return w;
  }

  contains(p: Vec3): boolean {
    for (let k = 0; k < 3; k++) if (p[k as 0 | 1 | 2] < this.min[k as 0 | 1 | 2] || p[k as 0 | 1 | 2] > this.max[k as 0 | 1 | 2]) return false;
    let votes = 0;
    for (let axis = 0; axis < 3; axis++) if (this.winding(p, axis) !== 0) votes++;
    return votes >= 2;
  }

  private cells?: { n: number; size: number; start: Uint32Array; items: Uint32Array; stamp: Uint32Array; query: number };

  /**
   * Which triangles are on the union's outer surface (1) and which are not (0): a triangle is inner when the points
   * `FISSURE_OFFSET` out along its normal on both sides are inside the union, as where two lobes overlap or touch
   * along a fissure (ruling C17). Degenerate triangles are not surface.
   */
  outerFaces(): Uint8Array {
    const t = this.triangles;
    const outer = new Uint8Array(this.count);
    for (let tri = 0; tri < this.count; tri++) {
      const o = tri * 9;
      const e1 = [t[o + 3]! - t[o]!, t[o + 4]! - t[o + 1]!, t[o + 5]! - t[o + 2]!];
      const e2 = [t[o + 6]! - t[o]!, t[o + 7]! - t[o + 1]!, t[o + 8]! - t[o + 2]!];
      const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      const len = Math.hypot(n[0]!, n[1]!, n[2]!);
      if (len === 0) continue;
      const c = [0, 1, 2].map((k) => (t[o + k]! + t[o + 3 + k]! + t[o + 6 + k]!) / 3);
      const side = (sgn: number): Vec3 => [0, 1, 2].map((k) => c[k]! + (sgn * FISSURE_OFFSET * n[k]!) / len) as Vec3;
      if (!(this.contains(side(1)) && this.contains(side(-1)))) outer[tri] = 1;
    }
    return outer;
  }

  /** A uniform 3D grid over the outer triangles' boxes (cubic cells), built on the first distance query. */
  private cellGrid() {
    if (this.cells) return this.cells;
    const outer = this.outerFaces();
    const extent = Math.max(...[0, 1, 2].map((k) => this.max[k as 0 | 1 | 2] - this.min[k as 0 | 1 | 2]));
    const n = Math.max(1, Math.min(128, Math.round(Math.cbrt(this.count) * 2)));
    const size = extent / n || 1;
    const t = this.triangles;
    const at = (x: number, k: number) => Math.max(0, Math.min(n - 1, Math.floor((x - this.min[k as 0 | 1 | 2]) / size)));
    const box = (tri: number) => [0, 1, 2].flatMap((k) => {
      const xs = [t[tri * 9 + k]!, t[tri * 9 + 3 + k]!, t[tri * 9 + 6 + k]!];
      return [at(Math.min(...xs), k), at(Math.max(...xs), k)];
    });
    const visit = (tri: number, f: (cell: number) => void) => {
      const [x0, x1, y0, y1, z0, z1] = box(tri) as [number, number, number, number, number, number];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) f((x * n + y) * n + z);
    };
    const start = new Uint32Array(n * n * n + 1);
    for (let tri = 0; tri < this.count; tri++) if (outer[tri]) visit(tri, (c) => start[c + 1]!++);
    for (let c = 1; c < start.length; c++) start[c]! += start[c - 1]!;
    const items = new Uint32Array(start[start.length - 1]!);
    const fill = start.slice(0, -1);
    for (let tri = 0; tri < this.count; tri++) if (outer[tri]) visit(tri, (c) => (items[fill[c]!++] = tri));
    this.cells = { n, size, start, items, stamp: new Uint32Array(this.count), query: 0 };
    return this.cells;
  }

  /**
   * The distance from p to the nearest point of the union's outer surface (`outerFaces`): the grid's cells in growing
   * shells around p's cell, until every cell not yet searched lies farther than the nearest triangle found.
   */
  distance(p: Vec3): number {
    return this.closestPoint(p).distance;
  }

  /** The nearest point of the union's outer surface to p, and its distance (Infinity and p itself when there is none). */
  closestPoint(p: Vec3): { point: Vec3; distance: number } {
    const nearest: Vec3 = [p[0], p[1], p[2]];
    if (this.count === 0) return { point: nearest, distance: Infinity };
    const g = this.cellGrid();
    const candidate = [0, 0, 0];
    const query = ++g.query;
    const home = [0, 1, 2].map((k) => Math.max(0, Math.min(g.n - 1, Math.floor((p[k as 0 | 1 | 2] - this.min[k as 0 | 1 | 2]) / g.size))));
    let best = Infinity;
    for (let r = 0; r < g.n; r++) {
      const lo = home.map((h) => h - r);
      const hi = home.map((h) => h + r);
      for (let x = Math.max(0, lo[0]!); x <= Math.min(g.n - 1, hi[0]!); x++) {
        for (let y = Math.max(0, lo[1]!); y <= Math.min(g.n - 1, hi[1]!); y++) {
          for (let z = Math.max(0, lo[2]!); z <= Math.min(g.n - 1, hi[2]!); z++) {
            // Only the shell at Chebyshev distance r: the inner cells were searched already.
            if (Math.max(Math.abs(x - home[0]!), Math.abs(y - home[1]!), Math.abs(z - home[2]!)) !== r) continue;
            const c = (x * g.n + y) * g.n + z;
            for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
              const tri = g.items[k]!;
              if (g.stamp[tri] === query) continue;
              g.stamp[tri] = query;
              const d2 = closestOnTriangle(this.triangles, tri * 9, p[0], p[1], p[2], candidate);
              if (d2 < best) {
                best = d2;
                nearest[0] = candidate[0]!;
                nearest[1] = candidate[1]!;
                nearest[2] = candidate[2]!;
              }
            }
          }
        }
      }
      // Every cell outside this shell is at least r cells from p's cell, so at least r · size from p.
      if (best <= (r * g.size) ** 2) break;
    }
    return { point: nearest, distance: Math.sqrt(best) };
  }

  /** How deep p lies: its distance to the nearest outer surface point when inside, else 0. */
  depth(p: Vec3): number {
    return this.contains(p) ? this.distance(p) : 0;
  }
}

/** The fraction of `points` inside the union of `surfaces`. */
export function insideFraction(points: Vec3[], surfaces: ObjMesh[] | SurfaceUnion): number {
  if (points.length === 0) throw new Error('insideFraction: no points');
  const union = surfaces instanceof SurfaceUnion ? surfaces : new SurfaceUnion(surfaces);
  let inside = 0;
  for (const p of points) if (union.contains(p)) inside++;
  return inside / points.length;
}

/** The deepest any of `points` lies inside the union of `surfaces` (metres); 0 when no point is inside. */
export function maxPenetration(points: Vec3[], surfaces: ObjMesh[] | SurfaceUnion): number {
  const union = surfaces instanceof SurfaceUnion ? surfaces : new SurfaceUnion(surfaces);
  let deepest = 0;
  for (const p of points) deepest = Math.max(deepest, union.depth(p));
  return deepest;
}

/** What the checks test the fitted lobes against: vertices in glTF space, before the offset. */
export interface LungCheckInput {
  /** The vertices of each side's BodyParts3D segmental bronchial trees. */
  airway: Record<LungSide, Vec3[]>;
  ribs: Vec3[];
  heart: Vec3[];
  diaphragm: Vec3[];
}

export interface LungCheck {
  side: LungSide;
  /** The fraction of the side's airway vertices inside the side's lobes. */
  airwayInside: number;
  /** The deepest rib, heart-wall and diaphragm vertex inside the side's lobes (metres). */
  ribs: number;
  heart: number;
  diaphragm: number;
  pass: boolean;
}

/** The lung gates for one side, over that side's fitted lobes; `gates` replaces the thresholds (a test hook). */
export function checkSide(side: LungSide, lobes: ObjMesh[], input: LungCheckInput, gates: LungGates = LUNG_GATES): LungCheck {
  if (lobes.length === 0) throw new Error(`checkLungs: no ${side} lobes`);
  const union = new SurfaceUnion(lobes);
  const airwayInside = insideFraction(input.airway[side], union);
  const ribs = maxPenetration(input.ribs, union);
  const heart = maxPenetration(input.heart, union);
  const diaphragm = maxPenetration(input.diaphragm, union);
  const pass = airwayInside >= gates.airwayInside && ribs <= gates.penetration && heart <= gates.penetration && diaphragm <= gates.penetration;
  return { side, airwayInside, ribs, heart, diaphragm, pass };
}

/** The lung gates, per side (right, then left), over the fitted lobes keyed by FMA lobe id. */
export function checkLungs(lobes: ReadonlyMap<string, ObjMesh>, input: LungCheckInput, gates: LungGates = LUNG_GATES): LungCheck[] {
  const bySide: Record<LungSide, ObjMesh[]> = { right: [], left: [] };
  for (const [id, mesh] of lobes) bySide[lobeSide(id)].push(mesh);
  return (['right', 'left'] as const).map((side) => checkSide(side, bySide[side], input, gates));
}

/**
 * Why the checks fail, one clause per number over its gate (`right airway inside 0.9312 < 0.95; left heart 6.1 mm >
 * 5 mm`); empty when every check passes.
 */
export function gateFailures(checks: readonly LungCheck[], gates: LungGates = LUNG_GATES): string {
  const mm = (m: number) => `${(m * 1000).toFixed(1)} mm`;
  return checks
    .flatMap((c) => [
      ...(c.airwayInside < gates.airwayInside ? [`${c.side} airway inside ${c.airwayInside.toFixed(4)} < ${gates.airwayInside}`] : []),
      ...(['ribs', 'heart', 'diaphragm'] as const).filter((k) => c[k] > gates.penetration).map((k) => `${c.side} ${k} ${mm(c[k])} > ${mm(gates.penetration)}`),
    ])
    .join('; ');
}

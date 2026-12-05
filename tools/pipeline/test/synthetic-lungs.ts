// Synthetic lungs for the lung tests: a small HuBMAP-like lung (every AIRWAY_PAIRS bronchus and every lobe) and a
// BodyParts3D-like body around it, with gate points; and ways to give the same content in another order.
import type { Vec3 } from '../src/glb.js';
import type { LungCheckInput } from '../src/lungs/checks.js';
import { AIRWAY_PAIRS, transformPoint, type Similarity } from '../src/lungs/fit.js';
import type { HubmapLung } from '../src/lungs/hubmap.js';
import type { ObjMesh } from '../src/obj.js';

const DEG = Math.PI / 180;
/** Rotation by `deg` about +y, row-major. */
const aboutY = (deg: number): number[] => {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};

/** A deterministic number in [0, 1) from two integers. */
export const hashed = (i: number, k: number) => ((((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1) + 1) % 1);
/** A ribbon of triangles along a branch: `n` points from `gap` to `gap + len` out of `hub` along `dir`, each twinned 2 mm aside. */
export function ribbon(id: string, hub: Vec3, dir: Vec3, gap: number, len: number, n: number, place: (p: Vec3) => Vec3 = (p) => p): ObjMesh {
  const u = dir.map((x) => x / Math.hypot(...dir)) as Vec3;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const at = hub.map((h, k) => h + u[k]! * (gap + (len * i) / (n - 1))) as Vec3;
    positions.push(...place(at), ...place([at[0], at[1] + 0.002, at[2]]));
    if (i > 0) indices.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i);
  }
  return { fileId: id, conceptId: id, name: id, positions: Float32Array.from(positions), normals: new Float32Array(positions.length).map((_, j) => (j % 3 === 2 ? 1 : 0)), indices: Uint32Array.from(indices) };
}
/** The box [lo, hi], each face cut into n×n quads, outward-wound, as one mesh. */
export function box(id: string, lo: Vec3, hi: Vec3, n = 4): ObjMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const side of [0, 1]) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
      const base = positions.length / 3;
      for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n; j++) {
          const p = [0, 0, 0];
          p[axis] = side ? hi[axis]! : lo[axis]!;
          p[u] = lo[u]! + ((hi[u]! - lo[u]!) * i) / n;
          p[v] = lo[v]! + ((hi[v]! - lo[v]!) * j) / n;
          positions.push(...p);
        }
      }
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const a = base + i * (n + 1) + j;
          const [b, c, d] = [a + n + 1, a + n + 2, a + 1];
          // (u, v, axis) is right-handed: counter-clockwise in (u, v) faces +axis.
          if (side) indices.push(a, b, c, a, c, d);
          else indices.push(a, c, b, a, d, c);
        }
      }
    }
  }
  return { fileId: id, conceptId: id, name: id, positions: Float32Array.from(positions), normals: new Float32Array(positions.length), indices: Uint32Array.from(indices) };
}
export const vertsOf = (meshes: ObjMesh[]): Vec3[] => meshes.flatMap((m) => Array.from({ length: m.positions.length / 3 }, (_, i): Vec3 => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!]));
/** A fixed permutation of `xs`. */
export const permuted = <T>(xs: T[]): T[] => xs.map((x, i) => [hashed(i, 7), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
/** `m` with its vertices in another order (the triangles re-indexed to match): the same surface. */
export function reordered(m: ObjMesh): ObjMesh {
  const order = permuted(Array.from({ length: m.positions.length / 3 }, (_, v) => v));
  const at = new Map(order.map((v, i) => [v, i]));
  return {
    ...m,
    positions: Float32Array.from(order.flatMap((v) => [...m.positions.subarray(v * 3, v * 3 + 3)])),
    normals: Float32Array.from(order.flatMap((v) => [...m.normals.subarray(v * 3, v * 3 + 3)])),
    indices: Uint32Array.from(m.indices, (v) => at.get(v)!),
  };
}

/** A small synthetic lung (HuBMAP's space) and BodyParts3D body (moved up 0.75 m, turned 5°), with every pair and lobe. */
export function syntheticLungs() {
  const hubs: Record<'right' | 'left', Vec3> = { right: [-0.05, 0.5, 0], left: [0.05, 0.5, 0] };
  const turn: Similarity = { scale: 1, rotation: aboutY(5), translation: [0.002, 0.75, 0.1] };
  const dirOf = (side: 'right' | 'left', i: number): Vec3 => [(side === 'right' ? -1 : 1) * (0.3 + 0.7 * hashed(i, 1)), 2 * hashed(i, 2) - 1, 2 * hashed(i, 3) - 1];
  const bronchi = new Map<string, ObjMesh>();
  const trees = new Map<string, ObjMesh[]>();
  AIRWAY_PAIRS.forEach((p, i) => {
    bronchi.set(p.hubmap, ribbon(p.hubmap, hubs[p.side], dirOf(p.side, i), 0.01, 0.05, 20));
    // BodyParts3D's trees run further out than HuBMAP's, so some of their points start outside the lobes.
    // Two meshes per tree, as BodyParts3D has several for some.
    const place = (q: Vec3) => transformPoint(turn, q);
    trees.set(p.bp3d, [ribbon(p.bp3d, hubs[p.side], dirOf(p.side, i), 0.012, 0.035, 15, place), ribbon(p.bp3d, hubs[p.side], dirOf(p.side, i), 0.05, 0.037, 16, place)]);
  });
  const slab = (id: string, x: [number, number], y: [number, number]) => box(id, [x[0], y[0], -0.08], [x[1], y[1], 0.08]);
  const right: [number, number] = [-0.14, -0.015];
  const left: [number, number] = [0.015, 0.14];
  const lobes = new Map<string, { mesh: ObjMesh; sourceIds: string[] }>([
    ['FMA7333', slab('ru', right, [0.53, 0.58])],
    ['FMA7383', slab('rm', right, [0.48, 0.53])],
    ['FMA7337', slab('rl', right, [0.42, 0.48])],
    ['FMA7370', slab('lu', left, [0.5, 0.58])],
    ['FMA7371', slab('ll', left, [0.42, 0.5])],
  ].map(([id, mesh]) => [id as string, { mesh: mesh as ObjMesh, sourceIds: [id as string] }]));
  const sideTrees = (side: 'right' | 'left') => AIRWAY_PAIRS.filter((p) => p.side === side).flatMap((p) => trees.get(p.bp3d)!);
  // Obstacles: a wall of "rib" points 1 cm inside each lung's lateral face, a "heart" between the lungs, a floor below.
  const ribs: Vec3[] = [];
  const heart: Vec3[] = [];
  const diaphragm: Vec3[] = [];
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      const [y, z] = [0.43 + (0.14 * i) / 11, -0.07 + (0.14 * j) / 11];
      ribs.push(transformPoint(turn, [-0.13, y, z]), transformPoint(turn, [0.13, y, z]));
      heart.push(transformPoint(turn, [-0.006 + 0.012 * hashed(i, j), y, z * 0.5]));
      diaphragm.push(transformPoint(turn, [-0.12 + (0.24 * i) / 11, 0.425, z]));
    }
  }
  const input: LungCheckInput = { airway: { right: vertsOf(sideTrees('right')), left: vertsOf(sideTrees('left')) }, ribs, heart, diaphragm };
  return { lung: { lobes, bronchi } as HubmapLung, trees, input };
}


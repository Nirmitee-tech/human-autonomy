// Which side of the body a source mesh lies on (spec §9.2: parts carry a side). In BodyParts3D the person's right is
// -x (millimetres). A test helper, shared by the muscle side test and the read-only skeleton check.
import type { ObjMesh } from '../src/obj.js';

/** A sided structure may reach this far across x = 0 (paired muscles and bones meet at the midline). */
export const MIDLINE_TOLERANCE_MM = 2;
/** The largest share of a mesh's surface that may lie beyond the tolerance (BodyParts3D meshes carry sub-mm specks). */
export const MAX_WRONG_SIDE_SHARE = 0.01;

/**
 * The share of `mesh`'s surface area (triangles by centroid, BodyParts3D coordinates) lying more than
 * `toleranceMm` across x = 0 from `side`.
 */
export function wrongSideShare(mesh: ObjMesh, side: 'right' | 'left', toleranceMm = MIDLINE_TOLERANCE_MM): number {
  const p = mesh.positions;
  let total = 0;
  let across = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t]! * 3, mesh.indices[t + 1]! * 3, mesh.indices[t + 2]! * 3];
    const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
    const v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const area = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    const x = (p[a]! + p[b]! + p[c]!) / 3;
    total += area;
    if ((side === 'right' ? x : -x) > toleranceMm) across += area;
  }
  return total > 0 ? across / total : 0;
}

/** x range of a mesh (BodyParts3D millimetres). */
export function xRange(mesh: ObjMesh): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    lo = Math.min(lo, mesh.positions[i]!);
    hi = Math.max(hi, mesh.positions[i]!);
  }
  return [lo, hi];
}

/**
 * Every mesh of a right or left part with more than MAX_WRONG_SIDE_SHARE of its surface across the midline,
 * except the parts in `allowed`; as `<part> <name> (<side>): <mesh> x <lo>…<hi>, <share>% across`.
 */
export function sideViolations(
  parts: { id: string; name: string; side: string; maleMeshIds: string[] }[],
  read: (meshId: string) => ObjMesh,
  allowed: ReadonlySet<string> = new Set(),
): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if ((part.side !== 'right' && part.side !== 'left') || allowed.has(part.id)) continue;
    for (const id of part.maleMeshIds) {
      const mesh = read(id);
      const share = wrongSideShare(mesh, part.side);
      if (share <= MAX_WRONG_SIDE_SHARE) continue;
      const [lo, hi] = xRange(mesh);
      out.push(`${part.id} ${part.name} (${part.side}): ${id} x ${lo.toFixed(1)}…${hi.toFixed(1)}, ${(100 * share).toFixed(1)}% across`);
    }
  }
  return out;
}

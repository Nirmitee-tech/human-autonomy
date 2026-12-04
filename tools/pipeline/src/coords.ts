export type Box3 = { min: [number, number, number]; max: [number, number, number] };

function remap(a: Float32Array, scale: number): Float32Array {
  if (a.length % 3 !== 0) throw new Error(`Array length ${a.length} is not a multiple of 3`);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i += 3) {
    const x = a[i]!;
    const y = a[i + 1]!;
    const z = a[i + 2]!;
    out[i] = x * scale;
    out[i + 1] = z * scale;
    out[i + 2] = -y * scale;
  }
  return out;
}

/** BodyParts3D (mm; +X left, -Y anterior, +Z superior) to Y-up metres: (x, y, z) -> (x, z, -y) / 1000. */
export function toYUpMeters(p: Float32Array): Float32Array {
  return remap(p, 1 / 1000);
}

/** Same axis mapping as toYUpMeters, without scaling. */
export function toYUpNormals(n: Float32Array): Float32Array {
  return remap(n, 1);
}

/** Offset that centres the union box on x = 0 and z = 0 and puts its min y at 0. */
export function placement(boxes: Box3[]): { offset: [number, number, number] } {
  if (boxes.length === 0) throw new Error('placement requires at least one box');
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, b.min[i]!);
      max[i] = Math.max(max[i]!, b.max[i]!);
    }
  }
  return { offset: [-(min[0]! + max[0]!) / 2, -min[1]!, -(min[2]! + max[2]!) / 2] };
}

/** The whole-body skin mesh: its soles set the floor, so it joins the skeleton in the shared placement box. */
export const SKIN_MESH_ID = 'FJ2810';

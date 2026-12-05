// Small 3-vector helpers for the skin geometry.
import type { Vec3 } from '../glb.js';

export type { Vec3 };

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
export const unit = (a: Vec3): Vec3 => scale(a, 1 / (length(a) || 1));

/** Vertex `i` of a flat xyz array. */
export const vertexAt = (positions: ArrayLike<number>, i: number): Vec3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];

/** The centroid of triangle `t`. */
export function centroid(positions: ArrayLike<number>, indices: ArrayLike<number>, t: number): Vec3 {
  const [a, b, c] = [0, 1, 2].map((k) => vertexAt(positions, indices[t * 3 + k]!)) as [Vec3, Vec3, Vec3];
  return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
}

/** Triangle `t`'s normal by its winding, unit length (zero for a degenerate triangle). */
export function faceNormal(positions: ArrayLike<number>, indices: ArrayLike<number>, t: number): Vec3 {
  const [a, b, c] = [0, 1, 2].map((k) => vertexAt(positions, indices[t * 3 + k]!)) as [Vec3, Vec3, Vec3];
  return unit(cross(sub(b, a), sub(c, a)));
}

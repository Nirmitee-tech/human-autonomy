// Taps and hover on a merged layer mesh (spec §9.7): the hit triangle's vertex part index names the part, and
// the tap rule picks among every part along the ray. The layer file already says where each part is (its box, in the
// part table) and keeps each part's triangles together, so a ray tests only the triangles of the parts whose boxes it
// crosses, nearest box first. Nothing is built ahead of the first tap, which on a phone would take seconds.
import {
  MathUtils,
  Matrix3,
  Matrix4,
  Vector3,
  type Box3,
  type BufferAttribute,
  type BufferGeometry,
  type InterleavedBufferAttribute,
  type Intersection,
  type Mesh,
  type Raycaster,
  type TypedArray,
} from 'three';
import { baseIdOf, stateAt } from './layer-state';

/** A layer mesh intersection, naming the part that was hit (for a neutral variant entry, its part). */
export type LayerHit = Intersection & { partId: string };

/** An unbroken run of one part's triangles in a chunk: index positions `start` to `end` (exclusive). */
interface PartRun {
  part: number;
  start: number;
  end: number;
  /** The part's box in the mesh's own space. */
  box: Box3;
}

/** By chunk geometry, which clones of a loaded model share. */
const runsOf = new WeakMap<BufferGeometry, PartRun[]>();

/** An attribute's own array, for loops over every vertex or triangle: `getX` and the like are several times slower. */
function rawOf(attribute: BufferAttribute | InterleavedBufferAttribute): { array: TypedArray; stride: number; offset: number } {
  return 'data' in attribute
    ? { array: attribute.data.array, stride: attribute.data.stride, offset: attribute.offset }
    : { array: attribute.array, stride: attribute.itemSize, offset: 0 };
}

/** Whether `indexParts` has seen this geometry. */
export const hasPartIndex = (geometry: BufferGeometry): boolean => runsOf.has(geometry);

/**
 * Checks a chunk's `_part` values against its part table and notes where each part's triangles are, for
 * `layerRaycast`. `boxes` holds the box of each part in the table, in the mesh's own space. One pass over the chunk.
 */
export function indexParts(geometry: BufferGeometry, boxes: readonly Box3[]): void {
  const attribute = geometry.getAttribute('_part');
  if (!attribute) throw new Error('not a layer model: no _part vertex attribute');
  const { array, stride, offset } = rawOf(attribute);
  for (let i = 0, at = offset; i < attribute.count; i++, at += stride) {
    if (array[at]! >= boxes.length) {
      throw new Error(`not a layer model: a _part value ${array[at]} is outside the part table (${boxes.length} parts)`);
    }
  }
  if (!geometry.index) throw new Error('not a layer model: a mesh without indices');
  const index = geometry.index.array;
  const runs: PartRun[] = [];
  let run: PartRun | undefined;
  for (let i = 0; i < index.length; i += 3) {
    const part = array[offset + index[i]! * stride]!;
    if (run?.part !== part) runs.push((run = { part, start: i, end: i, box: boxes[part]! }));
    run.end = i + 3;
  }
  runsOf.set(geometry, runs);
}

/** The part index (into the layer's part table) of triangle `faceIndex`. */
export function partIndexOfFace(geometry: BufferGeometry, faceIndex: number): number {
  const vertex = geometry.index ? geometry.index.getX(faceIndex * 3) : faceIndex * 3;
  return geometry.getAttribute('_part').getX(vertex);
}

/** Where the ray enters the box, as a multiple of `d` from `o` (0 when it starts inside), or Infinity if it misses. */
function entry({ min, max }: Box3, o: Vector3, d: Vector3): number {
  let enter = 0;
  let leave = Infinity;
  for (const axis of ['x', 'y', 'z'] as const) {
    const a = (min[axis] - o[axis]) / d[axis];
    const b = (max[axis] - o[axis]) / d[axis];
    // Written so that NaN (the ray runs along a face of the box) limits nothing.
    if (a < b) {
      if (a > enter) enter = a;
      if (b < leave) leave = b;
    } else {
      if (b > enter) enter = b;
      if (a < leave) leave = a;
    }
  }
  return enter <= leave ? enter : Infinity;
}

const inverse = new Matrix4();
const linear = new Matrix3();
const origin = new Vector3();
const direction = new Vector3();

type Candidate = { run: PartRun; enter: number };
type Nearest = { part: number; face: number; distance: number };

/**
 * The nearest front face the ray hits among `candidates`, between `near` and `far`, or null. `origin` and `direction`
 * are the ray in the mesh's space; positions are read as stored and scaled by `unit`.
 */
function nearestFace(geometry: BufferGeometry, candidates: Candidate[], near: number, far: number): Nearest | null {
  candidates.sort((a, b) => a.enter - b.enter);
  const position = geometry.getAttribute('position');
  const { array, stride, offset } = rawOf(position);
  const index = geometry.index!.array;
  // The ray in the stored units (int16 for the shipped models), so that no vertex needs converting.
  const unit = position.normalized ? MathUtils.denormalize(1, array as Int16Array) : 1;
  const ox = origin.x / unit;
  const oy = origin.y / unit;
  const oz = origin.z / unit;
  const dx = direction.x / unit;
  const dy = direction.y / unit;
  const dz = direction.z / unit;
  let best: Nearest | null = null;
  let limit = far;
  for (const { run, enter } of candidates) {
    if (enter > limit) break; // every box from here on starts behind the nearest hit
    for (let i = run.start; i < run.end; i += 3) {
      // Möller–Trumbore. `det` > 0 for a triangle facing the ray's origin; u, v and t are scaled by it.
      const a = offset + index[i]! * stride;
      const b = offset + index[i + 1]! * stride;
      const c = offset + index[i + 2]! * stride;
      const ax = array[a]!;
      const ay = array[a + 1]!;
      const az = array[a + 2]!;
      const ex = array[b]! - ax;
      const ey = array[b + 1]! - ay;
      const ez = array[b + 2]! - az;
      const fx = array[c]! - ax;
      const fy = array[c + 1]! - ay;
      const fz = array[c + 2]! - az;
      const px = dy * fz - dz * fy;
      const py = dz * fx - dx * fz;
      const pz = dx * fy - dy * fx;
      const det = ex * px + ey * py + ez * pz;
      if (det <= 0) continue;
      const tx = ox - ax;
      const ty = oy - ay;
      const tz = oz - az;
      const u = tx * px + ty * py + tz * pz;
      if (u < 0 || u > det) continue;
      const qx = ty * ez - tz * ey;
      const qy = tz * ex - tx * ez;
      const qz = tx * ey - ty * ex;
      const v = dx * qx + dy * qy + dz * qz;
      if (v < 0 || u + v > det) continue;
      const t = (fx * qx + fy * qy + fz * qz) / det;
      if (t < near || t > limit) continue;
      limit = t;
      best = { part: run.part, face: i / 3, distance: t };
    }
  }
  return best;
}

/**
 * The raycast of one of a layer's opaque chunk meshes. Among all its hits along the ray, hidden parts are skipped
 * and the nearest solid part wins, else the nearest see-through part (`state` is the layer's state texture data).
 * Pushes at most one intersection, carrying `partId`: R3F keeps only one intersection per object. The scene picks
 * among the chunks' hits by the same rule. A hit on a neutral variant entry (`X~neutral`) reports its part, `X`.
 */
export function layerRaycast(
  mesh: Mesh,
  raycaster: Raycaster,
  intersects: Intersection[],
  state: Uint8Array,
  partIds: readonly string[],
): void {
  const runs = runsOf.get(mesh.geometry);
  if (!runs) throw new Error('layerRaycast: the geometry has not been through readLayer');
  const { ray, near, far } = raycaster;
  inverse.copy(mesh.matrixWorld).invert();
  origin.copy(ray.origin).applyMatrix4(inverse);
  // Not normalised: a multiple of `direction` here is then the distance in the world.
  direction.copy(ray.direction).applyMatrix3(linear.setFromMatrix4(inverse));

  const solid: Candidate[] = [];
  const seeThrough: Candidate[] = [];
  for (const run of runs) {
    const enter = entry(run.box, origin, direction);
    if (enter > far) continue;
    const look = stateAt(state, run.part);
    if (!look.hidden) (look.seeThrough ? seeThrough : solid).push({ run, enter });
  }
  const hit = nearestFace(mesh.geometry, solid, near, far) ?? nearestFace(mesh.geometry, seeThrough, near, far);
  if (!hit) return;
  const found: LayerHit = {
    distance: hit.distance,
    point: ray.at(hit.distance, new Vector3()),
    object: mesh,
    faceIndex: hit.face,
    partId: baseIdOf(partIds[hit.part]!),
  };
  intersects.push(found);
}

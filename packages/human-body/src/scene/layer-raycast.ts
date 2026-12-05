// Taps and hover on a merged layer mesh (spec §9.7): the hit triangle's vertex part index names the part, and
// the tap rule picks among every part along the ray. A bounding-volume tree (three-mesh-bvh) keeps this fast.
import type { BufferGeometry, Intersection, Mesh, Raycaster } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { baseIdOf, stateAt } from './layer-state';

/** A layer mesh intersection, naming the part that was hit (for a neutral variant entry, its part). */
export type LayerHit = Intersection & { partId: string };

/**
 * The picking tree of a chunk's geometry, built on first use and cached on the geometry, which clones of a loaded
 * model share. Building it reorders the geometry's triangles in place (the same triangles, so the drawing is
 * unchanged).
 */
function pickingTree(geometry: BufferGeometry) {
  return (geometry.boundsTree ??= new MeshBVH(geometry));
}

type IdleGlobals = {
  requestIdleCallback?: (callback: () => void) => unknown;
  cancelIdleCallback?: (handle: unknown) => void;
};

/** Without `requestIdleCallback`, steps are this far apart (ms): about a frame, leaving the thread time to draw. */
const STEP_SPACING_MS = 16;

/**
 * `requestIdleCallback` where the runtime has it; else (Safari, React Native runtimes) `setTimeout(…, 16)`. With
 * `setTimeout(…, 0)` the steps would run back to back, keeping the thread busy until the last.
 */
function idleScheduler(): { request: (callback: () => void) => unknown; cancel: (handle: unknown) => void } {
  const g = globalThis as IdleGlobals;
  const { requestIdleCallback: request, cancelIdleCallback: cancel } = g;
  if (typeof request === 'function' && typeof cancel === 'function') {
    return { request: (callback) => request.call(g, callback), cancel: (handle) => cancel.call(g, handle) };
  }
  return {
    request: (callback) => setTimeout(callback, STEP_SPACING_MS),
    cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

/**
 * Builds the picking trees of a loaded layer's chunks ahead of the first tap: one chunk per idle callback, so no
 * frame waits long. Chunks whose tree exists already (another viewer, or a tap that came first and built it on the
 * spot) are skipped. Returns a function that cancels what is left.
 */
export function prebuildPicking(meshes: Mesh[]): () => void {
  const queue = [...new Set(meshes.map((m) => m.geometry))].filter((g) => !g.boundsTree);
  const { request, cancel } = idleScheduler();
  let handle: unknown = null;
  const step = () => {
    handle = null;
    while (queue[0]?.boundsTree) queue.shift();
    const geometry = queue.shift();
    if (geometry) pickingTree(geometry);
    if (queue.length > 0) handle = request(step);
  };
  if (queue.length > 0) handle = request(step);
  return () => {
    queue.length = 0; // a cancelled callback that runs anyway finds nothing to do
    if (handle !== null) cancel(handle);
    handle = null;
  };
}

/** The part index (into the layer's part table) of triangle `faceIndex`. */
export function partIndexOfFace(geometry: BufferGeometry, faceIndex: number): number {
  const vertex = geometry.index ? geometry.index.getX(faceIndex * 3) : faceIndex * 3;
  return geometry.getAttribute('_part').getX(vertex);
}

/**
 * The raycast of one of a layer's opaque chunk meshes. Among all its hits along the ray, hidden parts are skipped
 * and the nearest solid part wins, else the nearest see-through part (`state` is the layer's state texture data).
 * Pushes at most one intersection, carrying `partId`: R3F keeps only one intersection per object. The scene picks
 * among the chunks' hits by the same rule. A hit on a neutral variant entry (`X~neutral`) reports its part, `X`.
 *
 * The chunk's picking tree is built here if `prebuildPicking` has not reached it yet.
 */
export function layerRaycast(
  mesh: Mesh,
  raycaster: Raycaster,
  intersects: Intersection[],
  state: Uint8Array,
  partIds: readonly string[],
): void {
  const geometry = mesh.geometry;
  const tree = pickingTree(geometry);
  const hits: Intersection[] = [];
  tree.raycastObject3D(mesh, raycaster, hits);
  let solid: { hit: Intersection; part: number } | null = null;
  let seeThrough: { hit: Intersection; part: number } | null = null;
  for (const hit of hits) {
    if (hit.faceIndex == null) continue;
    const part = partIndexOfFace(geometry, hit.faceIndex);
    if (part >= partIds.length) continue; // not in the table: a malformed file
    const { hidden, seeThrough: clear } = stateAt(state, part);
    if (hidden) continue;
    if (clear) {
      if (!seeThrough || hit.distance < seeThrough.hit.distance) seeThrough = { hit, part };
    } else if (!solid || hit.distance < solid.hit.distance) solid = { hit, part };
  }
  const best = solid ?? seeThrough;
  if (best) intersects.push(Object.assign(best.hit, { partId: baseIdOf(partIds[best.part]!) }) satisfies LayerHit);
}

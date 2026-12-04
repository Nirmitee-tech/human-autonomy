// Taps and hover on a merged layer mesh (spec §9.7): the hit triangle's vertex part index names the part, and
// the tap rule picks among every part along the ray. A bounding-volume tree (three-mesh-bvh) keeps this fast.
import type { BufferGeometry, Intersection, Mesh, Raycaster } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { stateAt } from './layer-state';

/** A layer mesh intersection, naming the part that was hit. */
export type LayerHit = Intersection & { partId: string };

/** The part index (into the layer's part table) of triangle `faceIndex`. */
export function partIndexOfFace(geometry: BufferGeometry, faceIndex: number): number {
  const vertex = geometry.index ? geometry.index.getX(faceIndex * 3) : faceIndex * 3;
  return geometry.getAttribute('_part').getX(vertex);
}

/**
 * The raycast of one of a layer's opaque chunk meshes. Among all its hits along the ray, hidden parts are skipped
 * and the nearest solid part wins, else the nearest see-through part (`state` is the layer's state texture data).
 * Pushes at most one intersection, carrying `partId`: R3F keeps only one intersection per object. The scene picks
 * among the chunks' hits by the same rule.
 *
 * The tree is built on first use and cached on the geometry, which clones of a loaded model share. Building
 * it reorders the geometry's triangles in place (the same triangles, so the drawing is unchanged).
 */
export function layerRaycast(
  mesh: Mesh,
  raycaster: Raycaster,
  intersects: Intersection[],
  state: Uint8Array,
  partIds: readonly string[],
): void {
  const geometry = mesh.geometry;
  const tree = (geometry.boundsTree ??= new MeshBVH(geometry));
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
  if (best) intersects.push(Object.assign(best.hit, { partId: partIds[best.part]! }) satisfies LayerHit);
}

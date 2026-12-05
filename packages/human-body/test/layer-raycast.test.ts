import { Raycaster, Vector3, type Intersection, type Mesh } from 'three';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { PartVisual } from '../src/core/visuals';
import { layerRaycast, partIndexOfFace, prebuildPicking, type LayerHit } from '../src/scene/layer-raycast';
import { stateTextureSize, writeLayerState } from '../src/scene/layer-state';
import { readLayer } from '../src/scene/LayerModel';
import { fakeLayerSource } from './layer-fixture';

const none: PartVisual = { visible: true, emphasis: 'none', color: null, opacity: 1 };
const HIDDEN: Partial<PartVisual> = { visible: false };
const SEE_THROUGH: Partial<PartVisual> = { opacity: 0.3 };

// Three cubes on the z axis, nearest the camera first: A (z = 0.5), B (z = 0), C (z = -0.5).
function scene() {
  const source = fakeLayerSource([
    { id: 'A', at: [0, 1, 0.5] },
    { id: 'B', at: [0, 1, 0] },
    { id: 'C', at: [0, 1, -0.5] },
  ]);
  const { meshes, partIds } = readLayer(source);
  return { mesh: meshes[0]!, partIds };
}

function cast(mesh: Mesh, partIds: string[], visuals: Record<string, Partial<PartVisual>> = {}, showGenitals = false) {
  const { width, height } = stateTextureSize(partIds.length);
  const state = new Uint8Array(width * height * 4);
  const resolved = new Map(partIds.map((id) => [id, { ...none, ...visuals[id] }]));
  writeLayerState(state, partIds, partIds.map(() => 'bone'), resolved, { showGenitals });
  // Off the cube centres, so the ray never runs along the diagonal shared by two triangles.
  const raycaster = new Raycaster(new Vector3(0.013, 1.021, 5), new Vector3(0, 0, -1));
  const intersects: Intersection[] = [];
  layerRaycast(mesh, raycaster, intersects, state, partIds);
  return intersects as LayerHit[];
}

describe('layer raycast', () => {
  const { mesh, partIds } = scene();

  test('all solid: one hit, the nearest part, with its world point and distance', () => {
    const hits = cast(mesh, partIds);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.partId).toBe('A');
    expect(hits[0]!.object).toBe(mesh);
    expect(hits[0]!.distance).toBeCloseTo(4.45, 3); // the front face of A is at z = 0.55
    expect(hits[0]!.point.z).toBeCloseTo(0.55, 3);
  });
  test('A hidden → B', () => expect(cast(mesh, partIds, { A: HIDDEN }).map((h) => h.partId)).toEqual(['B']));
  test('A see-through → B (the nearest solid part wins)', () =>
    expect(cast(mesh, partIds, { A: SEE_THROUGH }).map((h) => h.partId)).toEqual(['B']));
  test('A and B see-through, C hidden → A (the nearest see-through part)', () =>
    expect(cast(mesh, partIds, { A: SEE_THROUGH, B: SEE_THROUGH, C: HIDDEN }).map((h) => h.partId)).toEqual(['A']));
  test('opacity 0.5 counts as solid', () =>
    expect(cast(mesh, partIds, { A: SEE_THROUGH, B: { opacity: 0.5 } }).map((h) => h.partId)).toEqual(['B']));
  test('all hidden → no hit', () => expect(cast(mesh, partIds, { A: HIDDEN, B: HIDDEN, C: HIDDEN })).toEqual([]));
  test('a ray that misses everything → no hit', () => {
    const intersects: Intersection[] = [];
    const raycaster = new Raycaster(new Vector3(3, 1, 5), new Vector3(0, 0, -1));
    layerRaycast(mesh, raycaster, intersects, new Uint8Array(256 * 4).fill(255), partIds);
    expect(intersects).toEqual([]);
  });

  test('partIndexOfFace returns the part of a face of C', () => {
    const fresh = scene().mesh.geometry; // index order as loaded: 12 triangles per cube, in table order
    expect(partIndexOfFace(fresh, 0)).toBe(0);
    expect(partIndexOfFace(fresh, 24)).toBe(2);
    expect(partIndexOfFace(fresh, 35)).toBe(2);
    // After the BVH has reordered the triangles, a hit's face still maps to its part.
    const [hit] = cast(mesh, partIds, { A: HIDDEN, B: HIDDEN });
    expect(hit!.partId).toBe('C');
    expect(partIndexOfFace(mesh.geometry, hit!.faceIndex!)).toBe(2);
  });

  test('the BVH is built once and shared by clones of the source', () => {
    const { mesh: m, partIds: ids } = scene();
    expect(m.geometry.boundsTree).toBeUndefined();
    cast(m, ids);
    const tree = m.geometry.boundsTree;
    expect(tree).toBeDefined();
    const clone = m.clone();
    expect(cast(clone, ids).map((h) => h.partId)).toEqual(['A']);
    expect(clone.geometry.boundsTree).toBe(tree);
  });

  test('a ray through a neutral variant entry reports its part (the base id); with showGenitals the variant is never hit', () => {
    // B's neutral variant (last in the table, as the pipeline writes it) in front of A, B and C.
    const { meshes, partIds: ids } = readLayer(
      fakeLayerSource([
        { id: 'A', at: [0, 1, 0.5] },
        { id: 'B', at: [0, 1, 0] },
        { id: 'C', at: [0, 1, -0.5] },
        { id: 'B~neutral', at: [0, 1, 1] },
      ]),
    );
    expect(ids).toEqual(['A', 'B', 'C', 'B~neutral']);
    const [hit] = cast(meshes[0]!, ids);
    expect(hit!.partId).toBe('B');
    expect(hit!.point.z).toBeCloseTo(1.05, 3); // on the variant's cube
    expect(cast(meshes[0]!, ids, {}, true).map((h) => [h.partId, Math.round(h.point.z * 100)])).toEqual([['A', 55]]);
    // The variant follows its part: hidden with it.
    expect(cast(meshes[0]!, ids, { B: HIDDEN }).map((h) => h.partId)).toEqual(['A']);
  });
});

describe('prebuildPicking', () => {
  // Without requestIdleCallback (React Native, Safari), each step is a setTimeout(…, 16): about one chunk a frame.
  const withoutIdleCallback = () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  /** The three chunk meshes of a fresh layer (one part each), with no picking tree yet. */
  const chunks = () =>
    readLayer(
      fakeLayerSource(
        [
          { id: 'A', at: [0, 1, 0.5] },
          { id: 'B', at: [0, 1, 0] },
          { id: 'C', at: [0, 1, -0.5] },
        ],
        'skeleton',
        1,
      ),
    );
  const built = (meshes: Mesh[]) => meshes.map((m) => m.geometry.boundsTree !== undefined);

  test('builds one chunk tree per callback, falling back to setTimeout(…, 16), so steps run 16 ms apart; cancelling stops the rest', () => {
    withoutIdleCallback();
    const { meshes } = chunks();
    const cancel = prebuildPicking(meshes);
    expect(built(meshes)).toEqual([false, false, false]);
    vi.advanceTimersByTime(15);
    expect(built(meshes)).toEqual([false, false, false]);
    vi.advanceTimersByTime(1);
    expect(built(meshes)).toEqual([true, false, false]);
    vi.advanceTimersByTime(15); // not back to back: the next step waits its own 16 ms
    expect(built(meshes)).toEqual([true, false, false]);
    vi.advanceTimersByTime(1);
    expect(built(meshes)).toEqual([true, true, false]);
    cancel();
    vi.runAllTimers();
    expect(built(meshes)).toEqual([true, true, false]);
  });

  test('runs out when every chunk has its tree, and schedules nothing for trees already built', () => {
    withoutIdleCallback();
    const { meshes } = chunks();
    prebuildPicking(meshes);
    vi.runAllTimers();
    expect(built(meshes)).toEqual([true, true, true]);
    expect(vi.getTimerCount()).toBe(0);
    prebuildPicking(meshes); // e.g. a second viewer of the same cached model
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a tap before the prebuild reaches a chunk builds its tree at once; the prebuild keeps that tree', () => {
    withoutIdleCallback();
    const { meshes, partIds } = chunks();
    prebuildPicking(meshes);
    expect(cast(meshes[2]!, partIds).map((h) => h.partId)).toEqual(['C']);
    const tree = meshes[2]!.geometry.boundsTree;
    expect(built(meshes)).toEqual([false, false, true]);
    vi.runAllTimers();
    expect(built(meshes)).toEqual([true, true, true]);
    expect(meshes[2]!.geometry.boundsTree).toBe(tree);
  });
});

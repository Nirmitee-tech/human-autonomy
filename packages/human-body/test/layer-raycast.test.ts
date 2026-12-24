import { Mesh, Raycaster, Vector3, type Intersection } from 'three';
import { describe, expect, test } from 'vitest';
import type { PartVisual } from '../src/core/visuals';
import { layerRaycast, partIndexOfFace, type LayerHit } from '../src/scene/layer-raycast';
import { baseIdOf, stateTextureSize, writeLayerState } from '../src/scene/layer-state';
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
    const [hit] = cast(mesh, partIds, { A: HIDDEN, B: HIDDEN });
    expect(hit!.partId).toBe('C');
    expect(partIndexOfFace(mesh.geometry, hit!.faceIndex!)).toBe(2);
  });

  test('a geometry that never went through readLayer is refused, not silently missed', () => {
    const { mesh: m, partIds: ids } = scene();
    expect(() => cast(new Mesh(m.geometry.clone()), ids)).toThrow(/readLayer/);
  });

  test('picking leaves the geometry as loaded: no tree on it, its triangles in file order', () => {
    const { mesh: m, partIds: ids } = scene();
    const before = [...m.geometry.index!.array];
    expect(cast(m, ids).map((h) => h.partId)).toEqual(['A']);
    expect([...m.geometry.index!.array]).toEqual(before);
    expect(Object.keys(m.geometry)).not.toContain('boundsTree');
  });

  test('only hits between the raycaster\'s near and far count', () => {
    const { mesh: m, partIds: ids } = scene();
    const state = new Uint8Array(256 * 4).fill(255);
    const within = (near: number, far: number) => {
      const intersects: Intersection[] = [];
      layerRaycast(m, new Raycaster(new Vector3(0.013, 1.021, 5), new Vector3(0, 0, -1), near, far), intersects, state, ids);
      return (intersects as LayerHit[]).map((h) => h.partId);
    };
    expect(within(0, 4.4)).toEqual([]); // A's front face is 4.45 away
    expect(within(0, 4.5)).toEqual(['A']);
    expect(within(4.6, 10)).toEqual(['B']);
  });

  test('agrees with three\'s own raycast, triangle by triangle, over a crowd of overlapping parts in every state', () => {
    let seed = 5;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const crowd = Array.from({ length: 60 }, (_, i) => ({
      id: `P${i}`,
      at: [rnd() - 0.5, 1 + rnd() - 0.5, rnd() - 0.5] as [number, number, number],
      size: 0.05 + rnd() * 0.3,
    }));
    const source = fakeLayerSource(crowd, 'skeleton', 25); // three chunks
    source.position.set(0.3, -0.2, 0.1); // a body moved and turned in its scene
    source.rotation.set(0.2, 0.7, -0.1);
    source.scale.setScalar(1.4);
    // Read first, moved after: the part boxes must follow the mesh, not the world.
    const placed = source.clone(true);
    source.position.set(0, 0, 0);
    source.rotation.set(0, 0, 0);
    source.scale.setScalar(1);
    readLayer(source);
    placed.updateMatrixWorld(true);
    const { meshes, partIds: ids } = readLayer(placed);
    const { width, height } = stateTextureSize(ids.length);
    const state = new Uint8Array(width * height * 4);
    const look = new Map(ids.map((id, i) => [id, { ...none, ...(i % 3 === 0 ? HIDDEN : i % 3 === 1 ? SEE_THROUGH : {}) }]));
    writeLayerState(state, ids, ids.map(() => 'bone'), look, { showGenitals: false });

    let hits = 0;
    for (let k = 0; k < 400; k++) {
      const from = new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize().multiplyScalar(4).add(new Vector3(0.3, 1.2, 0.1));
      const to = new Vector3(0.3 + (rnd() - 0.5) * 1.4, 1.2 + (rnd() - 0.5) * 1.4, 0.1 + (rnd() - 0.5) * 1.4);
      const raycaster = new Raycaster(from, to.sub(from).normalize());
      for (const m of meshes) {
        const every: Intersection[] = [];
        Mesh.prototype.raycast.call(m, raycaster, every);
        const seen = every
          .map((h) => ({ distance: h.distance, id: baseIdOf(ids[partIndexOfFace(m.geometry, h.faceIndex!)]!) }))
          .sort((a, b) => a.distance - b.distance)
          .filter((h) => look.get(h.id)!.visible);
        const expected = seen.find((h) => look.get(h.id)!.opacity === 1) ?? seen[0];
        const got: Intersection[] = [];
        layerRaycast(m, raycaster, got, state, ids);
        expect(got.map((h) => (h as LayerHit).partId)).toEqual(expected ? [expected.id] : []);
        if (!expected) continue;
        hits++;
        expect(got[0]!.distance).toBeCloseTo(expected.distance, 6);
        expect(got[0]!.point.distanceTo(raycaster.ray.at(expected.distance, new Vector3()))).toBeLessThan(1e-6);
      }
    }
    expect(hits).toBeGreaterThan(200);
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

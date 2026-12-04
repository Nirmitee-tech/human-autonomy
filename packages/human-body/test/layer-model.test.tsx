import { act } from '@react-three/test-renderer';
import { Box3, Group, Mesh, Raycaster, Vector3, type DataTexture, type Material, type Object3D } from 'three';
import { describe, expect, test, vi } from 'vitest';
import data from '../src/data/skeleton';
import { createCatalog } from '../src/core/catalog';
import type { ModelInfo } from '../src/core/types';
import type { PartVisual } from '../src/core/visuals';
import type { LayerHit } from '../src/scene/layer-raycast';
import { LayerModel, readLayer, type LoadedLayer } from '../src/scene/LayerModel';
import { fakeLayerSource, stateOf } from './layer-fixture';
import { meshes, mount } from './r3f';

// Loads come from this table instead of the network.
const sources = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../src/scene/useModelScene', () => ({
  useModelScene: (url: string) => sources.get(url),
  releaseModel: () => {},
}));

const catalog = createCatalog(data);
const INFO: ModelInfo = { sex: 'male', system: 'skeleton', file: 'male/skeleton.glb', ages: [1, 100], representsAge: 30 };
const URL_A = 'https://example.test/a/male/skeleton.glb';
const URL_B = 'https://example.test/b/male/skeleton.glb';
const PARTS = [
  { id: 'FMA24474', at: [-0.09, 0.45, 0] as [number, number, number], size: 0.1 },
  { id: 'FMA24475', at: [0.09, 0.45, 0] as [number, number, number], size: 0.1 },
  { id: 'FMA7486', at: [0, 1.3, 0.08] as [number, number, number], size: 0.05 },
];
const none: PartVisual = { visible: true, emphasis: 'none', color: null, opacity: 1 };
const visualsOf = (m: Record<string, Partial<PartVisual>> = {}) =>
  new Map<string, PartVisual>(PARTS.map(({ id }) => [id, { ...none, ...m[id] }]));

const SPLIT = [
  { id: 'FMA24474', at: [-0.09, 0.45, 0] as [number, number, number] },
  { id: 'FMA24474', at: [-0.09, 0.15, 0] as [number, number, number] },
  { id: 'FMA24475', at: [0.09, 0.45, 0] as [number, number, number] },
];
const alpha = (t: DataTexture, index: number) => (t.image.data as Uint8Array)[index * 4 + 3];
const partOf = (o: Object3D) => (o as Mesh).geometry.getAttribute('_part');
/** What three's raycaster (as R3F runs it) finds on a ray down -z through the right femur's cube. */
const throughFemur = (r: Awaited<ReturnType<typeof mount>>) =>
  new Raycaster(new Vector3(-0.08, 0.46, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true) as LayerHit[];

function setup(partsPerChunk?: number) {
  const source = fakeLayerSource(PARTS, 'skeleton', partsPerChunk);
  sources.set(URL_A, source);
  sources.set(URL_B, source);
  const loaded: LoadedLayer[] = [];
  const onLoaded = (layer: LoadedLayer) => {
    loaded.push(layer);
    return () => {};
  };
  const el = (visuals: Map<string, PartVisual>, url = URL_A) => (
    <LayerModel url={url} info={INFO} catalog={catalog} visuals={visuals} onLoaded={onLoaded} />
  );
  return { source, loaded, el };
}

describe('LayerModel', () => {
  test('a mount draws two meshes on one shared geometry: the opaque one picks, the see-through one draws after', async () => {
    const { source, el } = setup();
    const r = await mount(el(visualsOf()));
    const [opaque, seeThrough] = meshes(r);
    expect(meshes(r)).toHaveLength(2);
    expect(seeThrough!.geometry).toBe(opaque!.geometry);
    expect(opaque!.geometry).toBe(readLayer(source).meshes[0]!.geometry); // shared with the loader's cache
    expect(opaque!.userData).toEqual({ sex: 'male', system: 'skeleton' });
    expect(seeThrough!.renderOrder).toBe(1);
    expect(opaque!.material).not.toBe(seeThrough!.material);
    expect(stateOf(opaque!)).toBe(stateOf(seeThrough!));
    // Only the opaque mesh picks, and it reports one hit, carrying the part.
    expect(throughFemur(r).map((h) => [h.object, h.partId])).toEqual([[opaque, 'FMA24474']]);
    await r.unmount();
  });

  test('the texture alpha for a hidden part is 0', async () => {
    const { el } = setup();
    const r = await mount(el(visualsOf({ FMA24475: { visible: false } })));
    const state = stateOf(meshes(r)[0]!);
    expect([alpha(state, 0), alpha(state, 1), alpha(state, 2)]).toEqual([255, 0, 255]);
    expect(throughFemur(r)).toHaveLength(1);
    await r.update(el(visualsOf({ FMA24474: { visible: false } })));
    expect(throughFemur(r)).toEqual([]); // a hidden part is never hit
    await r.unmount();
  });

  test('changing visuals uploads the texture again; a content-equal change does not', async () => {
    const { el } = setup();
    const r = await mount(el(visualsOf()));
    const state = stateOf(meshes(r)[0]!);
    const version = state.version;
    await r.update(el(visualsOf({ FMA7486: { opacity: 0.3 } })));
    expect(state.version).toBe(version + 1);
    expect(alpha(state, 2)).toBe(77);
    await r.update(el(visualsOf({ FMA7486: { opacity: 0.3 } })));
    expect(state.version).toBe(version + 1);
    await r.unmount();
  });

  test('two mounts of the same source keep separate textures', async () => {
    const { el } = setup();
    // One element around both, so updates reconcile in place (mount adds a sibling).
    const both = (a: Map<string, PartVisual>, b: Map<string, PartVisual>) => (
      <group>
        {el(a, URL_A)}
        {el(b, URL_B)}
      </group>
    );
    const r = await mount(both(visualsOf(), visualsOf()));
    const [a, , b] = meshes(r);
    expect(a!.geometry).toBe(b!.geometry);
    const [stateA, stateB] = [stateOf(a!), stateOf(b!)];
    expect(stateA).not.toBe(stateB);
    const before = (stateB.image.data as Uint8Array).slice();
    await r.update(both(visualsOf({ FMA24474: { emphasis: 'selected' } }), visualsOf()));
    expect(meshes(r)[0]).toBe(a); // the same mounts
    expect(stateA.image.data).not.toEqual(before);
    expect(stateB.image.data).toEqual(before);
    await r.unmount();
  });

  test('onLoaded gets the world-space box of every part from the table, and the layer box', async () => {
    const { loaded, el } = setup();
    const r = await mount(el(visualsOf()));
    expect(loaded).toHaveLength(1);
    const layer = loaded[0]!;
    expect(layer.url).toBe(URL_A);
    expect(layer.info).toBe(INFO);
    expect(layer.partIds).toEqual(PARTS.map((p) => p.id));
    expect([...layer.partBoxes.keys()]).toEqual(PARTS.map((p) => p.id));
    expect(layer.partBoxes.get('FMA7486')).toEqual(new Box3(new Vector3(-0.025, 1.275, 0.055), new Vector3(0.025, 1.325, 0.105)));
    expect(layer.box.min.toArray()).toEqual([-0.14, 0.4, -0.05]);
    expect(layer.box.max.toArray()).toEqual([0.14, 1.325, 0.105]);
    // The table agrees with the geometry as placed.
    const placed = new Box3().setFromObject(layer.root);
    expect(placed.min.distanceTo(layer.box.min)).toBeLessThan(1e-4);
    expect(placed.max.distanceTo(layer.box.max)).toBeLessThan(1e-4);
    await r.unmount();
  });

  test('unmounting disposes the texture and both materials', async () => {
    const { el } = setup();
    const r = await mount(el(visualsOf()));
    const [opaque, seeThrough] = meshes(r);
    const disposed: string[] = [];
    stateOf(opaque!).addEventListener('dispose', () => void disposed.push('texture'));
    (opaque!.material as Material).addEventListener('dispose', () => void disposed.push('opaque'));
    (seeThrough!.material as Material).addEventListener('dispose', () => void disposed.push('see-through'));
    await act(async () => r.unmount());
    expect(disposed.sort()).toEqual(['opaque', 'see-through', 'texture']);
  });

  test('a layer of several chunks: an opaque and a see-through mesh per chunk, one texture and one pair of materials', async () => {
    const { el } = setup(1); // three chunks, one part each
    const r = await mount(el(visualsOf({ FMA7486: { opacity: 0.3 } })));
    expect(meshes(r)).toHaveLength(6);
    const opaque = meshes(r).filter((m) => m.userData.system === 'skeleton');
    expect(opaque.map((m) => m.name)).toEqual(['skeleton_1', 'skeleton_2', 'skeleton_3']);
    for (const m of opaque) {
      const seeThrough = m.children[0] as Mesh;
      expect(seeThrough.name).toBe(`${m.name}:see-through`);
      expect(seeThrough.geometry).toBe(m.geometry);
      expect(seeThrough.renderOrder).toBe(1);
      expect(m.material).toBe(opaque[0]!.material);
      expect(seeThrough.material).toBe((opaque[0]!.children[0] as Mesh).material);
      expect(stateOf(m)).toBe(stateOf(opaque[0]!));
    }
    expect(alpha(stateOf(opaque[0]!), 2)).toBe(77); // one texture: the chunk-3 part's texel
    // Each opaque chunk picks for its own parts.
    expect(throughFemur(r).map((h) => [h.object, h.partId])).toEqual([[opaque[0], 'FMA24474']]);
    const throughSternum = new Raycaster(new Vector3(0, 1.3, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true) as LayerHit[];
    expect(throughSternum.map((h) => [h.object, h.partId])).toEqual([[opaque[2], 'FMA7486']]);
    await r.unmount();
  });

  test('readLayer returns every chunk mesh of a layer, and the one part table', () => {
    const one = readLayer(fakeLayerSource(PARTS));
    expect(one.meshes).toHaveLength(1);
    const three = readLayer(fakeLayerSource(PARTS, 'skeleton', 1));
    expect(three.meshes.map((m) => m.name)).toEqual(['skeleton_1', 'skeleton_2', 'skeleton_3']);
    expect(three.partIds).toEqual(PARTS.map((p) => p.id));
    expect(three.boxes).toHaveLength(3);
  });

  test('readLayer rejects a model without a part table', () => {
    expect(() => readLayer(new Group())).toThrow(/no humanBody part table/);
  });

  test('readLayer rejects a file holding another layer than the one expected', () => {
    expect(() => readLayer(fakeLayerSource(PARTS, 'skin'), 'skeleton')).toThrow('wrong layer: expected the "skeleton" layer, the file holds "skin"');
    expect(readLayer(fakeLayerSource(PARTS, 'skin'), 'skin').partIds).toEqual(PARTS.map((p) => p.id));
  });

  test('readLayer rejects a _part value outside the part table', () => {
    const source = fakeLayerSource(PARTS, 'skeleton', 1);
    partOf(source.getObjectByName('skeleton_3')!).setX(0, 3);
    expect(() => readLayer(source)).toThrow(/_part value 3 is outside the part table \(3 parts\)/);
  });

  test('readLayer scans the _part values of each geometry once; a geometry not scanned yet always is', () => {
    const source = fakeLayerSource(PARTS, 'skeleton', 1);
    readLayer(source);
    // Once scanned, a geometry is trusted: a second viewer's copy shares it and is not scanned again (so a value
    // changed behind the loader's back goes unseen). The part table itself is still checked on every read.
    partOf(source.getObjectByName('skeleton_3')!).setX(0, 3);
    expect(readLayer(source.clone(true)).partIds).toEqual(PARTS.map((p) => p.id));
    expect(() => readLayer(source, 'skin')).toThrow(/wrong layer/);
    // A chunk new to a node whose other chunks were scanned is scanned...
    const added = new Mesh((source.getObjectByName('skeleton_1') as Mesh).geometry.clone());
    partOf(added).setX(0, 5);
    source.getObjectByName('skeleton')!.add(added);
    expect(() => readLayer(source)).toThrow(/_part value 5 is outside the part table \(3 parts\)/);
    // ...and so is another file's geometry, however alike.
    const other = fakeLayerSource(PARTS, 'skeleton', 1);
    partOf(other.getObjectByName('skeleton_3')!).setX(0, 3);
    expect(() => readLayer(other)).toThrow(/_part value 3 is outside the part table \(3 parts\)/);
  });

  test('a part split across two chunks: either piece picks it, its one texel draws both, and its box holds both', async () => {
    // The right femur in two pieces (upper, lower), each in its own chunk; the left femur in a third.
    sources.set(URL_A, fakeLayerSource(SPLIT, 'skeleton', 1));
    const loaded: LoadedLayer[] = [];
    const el = (m: Record<string, Partial<PartVisual>> = {}) => (
      <LayerModel
        url={URL_A}
        info={INFO}
        catalog={catalog}
        visuals={new Map(['FMA24474', 'FMA24475'].map((id) => [id, { ...none, ...m[id] }]))}
        onLoaded={(layer) => {
          loaded.push(layer);
          return () => {};
        }}
      />
    );
    const r = await mount(el());
    const opaque = meshes(r).filter((m) => m.userData.system === 'skeleton');
    expect(opaque.map((m) => m.name)).toEqual(['skeleton_1', 'skeleton_2', 'skeleton_3']);
    expect(loaded[0]!.partIds).toEqual(['FMA24474', 'FMA24475']);
    expect(loaded[0]!.partBoxes.get('FMA24474')).toEqual(new Box3(new Vector3(-0.14, 0.1, -0.05), new Vector3(-0.04, 0.5, 0.05)));
    /** What three's raycaster finds on a ray down -z through the right femur at height `y`. */
    const at = (y: number) =>
      new Raycaster(new Vector3(-0.08, y, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true) as LayerHit[];
    expect(at(0.46).map((h) => [h.object, h.partId])).toEqual([[opaque[0], 'FMA24474']]);
    expect(at(0.16).map((h) => [h.object, h.partId])).toEqual([[opaque[1], 'FMA24474']]);

    const state = stateOf(opaque[0]!);
    expect(stateOf(opaque[1]!)).toBe(state);
    await r.update(el({ FMA24474: { opacity: 0.3 } }));
    expect([alpha(state, 0), alpha(state, 1)]).toEqual([77, 255]);
    await r.update(el({ FMA24474: { visible: false } }));
    expect(alpha(state, 0)).toBe(0);
    expect([...at(0.46), ...at(0.16)]).toEqual([]); // hidden: neither piece is hit
    await r.unmount();
  });

  test('picking trees are built after mount, one chunk per idle callback; unmounting cancels the rest', async () => {
    const queued: (() => void)[] = [];
    const requestIdleCallback = vi.fn((callback: () => void) => queued.push(callback)); // handles 1, 2, …
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal('requestIdleCallback', requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', cancelIdleCallback);
    try {
      const { source, el } = setup(1); // three chunks
      const geometries = readLayer(source).meshes.map((m) => m.geometry); // shared with the mount's copy
      const built = () => geometries.map((g) => g.boundsTree !== undefined);
      const r = await mount(el(visualsOf()));
      expect(built()).toEqual([false, false, false]); // none while mounting
      expect(requestIdleCallback).toHaveBeenCalledTimes(1);
      queued[0]!();
      expect(built()).toEqual([true, false, false]); // one chunk per callback
      expect(requestIdleCallback).toHaveBeenCalledTimes(2);
      await r.unmount();
      expect(cancelIdleCallback).toHaveBeenCalledWith(2);
      queued[1]!(); // a cancelled callback that runs anyway does nothing
      expect(built()).toEqual([true, false, false]);
      expect(requestIdleCallback).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

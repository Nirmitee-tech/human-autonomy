import { act } from '@react-three/test-renderer';
import { Box3, Group, Mesh, Raycaster, SRGBColorSpace, Vector3, type DataTexture, type Intersection, type Material, type Object3D } from 'three';
import { describe, expect, test, vi } from 'vitest';
import data from '../src/data/skeleton';
import { createCatalog } from '../src/core/catalog';
import type { BodyPart, ModelInfo } from '../src/core/types';
import { resolveVisuals, type PartVisual } from '../src/core/visuals';
import type { LayerHit } from '../src/scene/layer-raycast';
import { BASE_COLORS } from '../src/scene/layer-state';
import { LayerModel, readLayer, type LoadedLayer } from '../src/scene/LayerModel';
import { fakeLayerSource, stateOf } from './layer-fixture';
import { meshes, mount, recordingGl, three, threeStore, type CompileCall } from './r3f';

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
/**
 * The draw calls three's renderer would make for the scene, by its own rules (WebGLRenderer.projectObject, r187): an
 * object whose `visible` is false is skipped with all its children, and a mesh is drawn only if its material's
 * `visible` is true. (Every mesh here is in view, so frustum culling plays no part.)
 */
const drawCalls = (r: Awaited<ReturnType<typeof mount>>): number => {
  const count = (o: Object3D): number =>
    o.visible ? ((o as Mesh).isMesh && ((o as Mesh).material as Material).visible ? 1 : 0) + o.children.reduce((n, c) => n + count(c), 0) : 0;
  return count(r.scene.instance);
};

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
  test('a mount draws three meshes on one geometry: the opaque one picks; the see-through pre-pass and colour pass follow', async () => {
    const { source, el } = setup();
    const r = await mount(el(visualsOf()));
    const [opaque, depth, seeThrough] = meshes(r);
    expect(meshes(r)).toHaveLength(3);
    expect(meshes(r).map((m) => m.name)).toEqual(['skeleton', 'skeleton:see-through-depth', 'skeleton:see-through']);
    for (const m of [depth, seeThrough]) expect(m!.geometry).toBe(opaque!.geometry);
    expect(opaque!.geometry).toBe(readLayer(source).meshes[0]!.geometry); // shared with the loader's cache
    expect(opaque!.userData).toEqual({ sex: 'male', system: 'skeleton' });
    // The skeleton is innermost: its pre-pass and colour pass draw first among the see-through passes.
    expect([opaque!.renderOrder, depth!.renderOrder, seeThrough!.renderOrder]).toEqual([0, 1, 2]);
    expect((depth!.material as Material).colorWrite).toBe(false);
    expect(new Set([opaque!.material, depth!.material, seeThrough!.material]).size).toBe(3);
    expect(stateOf(depth!)).toBe(stateOf(opaque!));
    expect(stateOf(seeThrough!)).toBe(stateOf(opaque!));
    // Only the opaque mesh picks, and it reports one hit, carrying the part.
    expect(throughFemur(r).map((h) => [h.object, h.partId])).toEqual([[opaque, 'FMA24474']]);
    await r.unmount();
  });

  test('a skin layer draws its see-through passes at render orders 15 and 16 (last: after every layer inside it)', async () => {
    sources.set(URL_A, fakeLayerSource(PARTS, 'skin'));
    const skin: ModelInfo = { ...INFO, system: 'skin', file: 'male/skin.glb' };
    const r = await mount(<LayerModel url={URL_A} info={skin} catalog={catalog} visuals={visualsOf()} onLoaded={() => () => {}} />);
    expect(meshes(r).map((m) => [m.name, m.renderOrder])).toEqual([
      ['skin', 0],
      ['skin:see-through-depth', 15],
      ['skin:see-through', 16],
    ]);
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

  test('the state texture is sRGB: colour bytes sRGB-encoded (#b5473a is 181, 71, 58), alpha linear', async () => {
    const { el } = setup();
    const r = await mount(el(visualsOf({ FMA24474: { color: '#b5473a' }, FMA7486: { color: '#b5473a', opacity: 0.3 } })));
    const state = stateOf(meshes(r)[0]!);
    expect(state.colorSpace).toBe(SRGBColorSpace); // three uploads it as SRGB8_ALPHA8; the GPU decodes RGB to linear
    const texel = (i: number) => Array.from((state.image.data as Uint8Array).subarray(i * 4, i * 4 + 4));
    expect(texel(0)).toEqual([181, 71, 58, 255]);
    expect(texel(2)).toEqual([181, 71, 58, 77]);
    await r.unmount();
  });

  test('after it mounts, a layer compiles its see-through programs once: every see-through mesh, drawn for the call', async () => {
    const calls: CompileCall[] = [];
    const { el } = setup(1); // three chunks
    const layers = (second: boolean, visuals = visualsOf()) => (
      <group>
        {el(visuals, URL_A)}
        {second && el(visuals, URL_B)}
      </group>
    );
    const r = await mount(layers(false), recordingGl(calls));
    const seeThrough = () => meshes(r).filter((m) => m.name.includes(':see-through'));
    const first = seeThrough();
    expect(first.map((m) => m.name)).toEqual([1, 2, 3].flatMap((i) => [`skeleton_${i}:see-through-depth`, `skeleton_${i}:see-through`]));
    expect(calls.map((c) => c.object)).toEqual(first);
    // With the scene as the target (its lights decide the program), and the pass drawn during the call although
    // every part is opaque; afterwards the pass is off again.
    for (const c of calls) expect([c.target, c.visible]).toEqual([three().scene, true]);
    for (const m of first) expect((m.material as Material).visible).toBe(false);
    expect(drawCalls(r)).toBe(3);

    // A visual change rewrites texels and compiles nothing.
    const clear = { opacity: 0.3 };
    await r.update(layers(false, visualsOf({ FMA24474: clear, FMA24475: clear, FMA7486: clear })));
    expect(calls).toHaveLength(6);
    // Another mount compiles its own materials, once; the first mount stays as it is.
    await r.update(layers(true));
    expect(seeThrough().slice(0, 6)).toEqual(first);
    expect(calls.slice(6).map((c) => c.object)).toEqual(seeThrough().slice(6));
    expect(calls).toHaveLength(12);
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
    const [a, , , b] = meshes(r);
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

  test('unmounting disposes the texture and all three materials', async () => {
    const { el } = setup();
    const r = await mount(el(visualsOf()));
    const [opaque, depth, seeThrough] = meshes(r);
    const disposed: string[] = [];
    stateOf(opaque!).addEventListener('dispose', () => void disposed.push('texture'));
    (opaque!.material as Material).addEventListener('dispose', () => void disposed.push('opaque'));
    (depth!.material as Material).addEventListener('dispose', () => void disposed.push('see-through-depth'));
    (seeThrough!.material as Material).addEventListener('dispose', () => void disposed.push('see-through'));
    await act(async () => r.unmount());
    expect(disposed.sort()).toEqual(['opaque', 'see-through', 'see-through-depth', 'texture']);
  });

  test('a layer of several chunks: three meshes per chunk, one of them raycastable; one texture and one set of materials', async () => {
    const { el } = setup(1); // three chunks, one part each
    const r = await mount(el(visualsOf({ FMA7486: { opacity: 0.3 } })));
    expect(meshes(r)).toHaveLength(9);
    const opaque = meshes(r).filter((m) => m.userData.system === 'skeleton');
    expect(opaque.map((m) => m.name)).toEqual(['skeleton_1', 'skeleton_2', 'skeleton_3']);
    for (const m of opaque) {
      const [depth, seeThrough] = m.children as Mesh[];
      expect(m.children).toHaveLength(2);
      expect(depth!.name).toBe(`${m.name}:see-through-depth`);
      expect(seeThrough!.name).toBe(`${m.name}:see-through`);
      expect([m.renderOrder, depth!.renderOrder, seeThrough!.renderOrder]).toEqual([0, 1, 2]);
      for (const pass of [depth!, seeThrough!]) {
        expect(pass.geometry).toBe(m.geometry);
        expect(stateOf(pass)).toBe(stateOf(opaque[0]!));
      }
      expect(m.material).toBe(opaque[0]!.material);
      expect(depth!.material).toBe((opaque[0]!.children[0] as Mesh).material);
      expect(seeThrough!.material).toBe((opaque[0]!.children[1] as Mesh).material);
      expect(stateOf(m)).toBe(stateOf(opaque[0]!));
    }
    // Every mesh's own raycast, straight through each cube: only the opaque chunk meshes report anything.
    const reporting = meshes(r).filter((m) => {
      const out: Intersection[] = [];
      for (const { at } of PARTS) m.raycast(new Raycaster(new Vector3(at[0] + 0.013, at[1] + 0.007, 5), new Vector3(0, 0, -1)), out);
      return out.length > 0;
    });
    expect(reporting).toEqual(opaque);
    expect(alpha(stateOf(opaque[0]!), 2)).toBe(77); // one texture: the chunk-3 part's texel
    // Each opaque chunk picks for its own parts.
    expect(throughFemur(r).map((h) => [h.object, h.partId])).toEqual([[opaque[0], 'FMA24474']]);
    const throughSternum = new Raycaster(new Vector3(0, 1.3, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true) as LayerHit[];
    expect(throughSternum.map((h) => [h.object, h.partId])).toEqual([[opaque[2], 'FMA7486']]);
    await r.unmount();
  });

  test('a layer draws only the passes that have parts: opaque 1 per chunk, see-through 2, mixed 3; taps are unchanged', async () => {
    const { el } = setup(1); // three chunks, one part each
    const r = await mount(el(visualsOf()));
    const opaque = meshes(r).filter((m) => m.userData.system === 'skeleton');
    const at = (o: number) => ({ FMA24474: { opacity: o }, FMA24475: { opacity: o }, FMA7486: { opacity: o } });
    const invalidate = vi.fn();
    threeStore().setState({ invalidate }); // effects read invalidate at call time: installing the spy re-runs none

    expect(drawCalls(r)).toBe(3); // all opaque: the opaque pass of each chunk
    expect(throughFemur(r).map((h) => [h.object, h.partId])).toEqual([[opaque[0], 'FMA24474']]);

    await r.update(el(visualsOf(at(0.3))));
    expect(drawCalls(r)).toBe(6); // all see-through: the pre-pass and colour pass of each chunk
    expect(invalidate).toHaveBeenCalledTimes(1);
    // The opaque mesh still picks for the layer while its own pass draws nothing.
    expect(throughFemur(r).map((h) => [h.object, h.partId])).toEqual([[opaque[0], 'FMA24474']]);

    await r.update(el(visualsOf({ FMA7486: { opacity: 0.3 } })));
    expect(drawCalls(r)).toBe(9); // mixed: every pass of each chunk (the layer's materials are shared)

    await r.update(el(visualsOf({ FMA24474: { visible: false }, FMA24475: { visible: false }, FMA7486: { visible: false } })));
    expect(drawCalls(r)).toBe(0); // all hidden
    expect(throughFemur(r)).toEqual([]);

    await r.update(el(visualsOf()));
    expect(drawCalls(r)).toBe(3);
    expect(invalidate).toHaveBeenCalledTimes(4);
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

  test('readLayer accepts a neutral variant entry of a part in the table, and rejects one of a part not in it', () => {
    const at: [number, number, number] = [0, 1, 0];
    expect(readLayer(fakeLayerSource([{ id: 'A', at }, { id: 'A~neutral', at }])).partIds).toEqual(['A', 'A~neutral']);
    expect(() => readLayer(fakeLayerSource([{ id: 'A', at }, { id: 'B~neutral', at }]))).toThrow(
      'not a layer model: B~neutral is a variant of B, which is not a part in the table',
    );
    expect(() => readLayer(fakeLayerSource([{ id: 'A', at }, { id: 'A~neutral', at }, { id: 'A~neutral~neutral', at }]))).toThrow(
      'not a layer model: A~neutral~neutral is a variant of A~neutral, which is not a part in the table',
    );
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

  describe('neutral variant entries', () => {
    // Skin of pelvis (P) with its genital skin (S, sensitive) cut out, and the neutral patch over the hole (P~neutral).
    const P = 'FMA22984';
    const S = 'FMA322817';
    const V = `${P}~neutral`;
    const part = (id: string, more: Partial<BodyPart> = {}): BodyPart => ({
      id,
      name: id,
      system: 'skin',
      kind: 'skin',
      side: 'midline',
      region: 'Pelvis',
      path: [],
      models: {},
      ...more,
    });
    const skinCatalog = createCatalog({ ...data, parts: [...data.parts, part(P), part(S, { sensitive: true })] });
    const SKIN: ModelInfo = { ...INFO, system: 'skin', file: 'male/skin.glb' };
    const visualsFor = (showGenitals: boolean, more: { partColors?: Record<string, string> } = {}) =>
      resolveVisuals(skinCatalog, [P, S], { showGenitals, ...more }).visuals;
    const texel = (t: DataTexture, index: number) => Array.from((t.image.data as Uint8Array).subarray(index * 4, index * 4 + 4));
    /** What three's raycaster finds on a ray down -z at (x, 1). */
    const along = (r: Awaited<ReturnType<typeof mount>>, x: number) =>
      new Raycaster(new Vector3(x, 1.007, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true) as LayerHit[];

    // P at the left, S at the right, the patch in front of S (as it covers where S was cut out).
    const skinSource = () =>
      fakeLayerSource(
        [
          { id: P, at: [-0.2, 1, 0] },
          { id: S, at: [0.2, 1, 0] },
          { id: V, at: [0.2, 1, 0.1], size: 0.12 },
        ],
        'skin',
      );

    function setupSkin() {
      sources.set(URL_A, skinSource());
      const loaded: LoadedLayer[] = [];
      // One callback for every render, as the scene's: a call after the first means the layer was rebuilt.
      const onLoaded = (layer: LoadedLayer) => {
        loaded.push(layer);
        return () => {};
      };
      const el = (showGenitals: boolean, visuals = visualsFor(showGenitals)) => (
        <LayerModel url={URL_A} info={SKIN} catalog={skinCatalog} visuals={visuals} showGenitals={showGenitals} onLoaded={onLoaded} />
      );
      return { loaded, el };
    }

    test('showGenitals false: the patch draws as its part (skin colour); the sensitive part is hidden; a tap reports the part', async () => {
      const { el } = setupSkin();
      const r = await mount(el(false));
      const state = stateOf(meshes(r)[0]!);
      const skin = [1, 3, 5].map((i) => parseInt(BASE_COLORS.skin.slice(i, i + 2), 16)); // sRGB bytes: the hex colour
      expect(texel(state, 2)).toEqual([...skin, 255]); // the catalog does not know the entry: skin colour
      expect(texel(state, 2)).toEqual(texel(state, 0));
      expect(texel(state, 1)[3]).toBe(0);
      expect(along(r, 0.213).map((h) => [h.partId, Math.round(h.point.z * 100)])).toEqual([[P, 16]]); // on the patch
      // A colour given to the part reaches the patch too.
      await r.update(el(false, visualsFor(false, { partColors: { [P]: '#00ff00' } })));
      expect(texel(state, 2)).toEqual([0, 255, 0, 255]);
      await r.unmount();
    });

    test('toggling showGenitals rewrites the texels without rebuilding the layer (onLoaded once), and swaps patch for part', async () => {
      const { loaded, el } = setupSkin();
      const r = await mount(el(false));
      const [opaque] = meshes(r);
      const state = stateOf(opaque!);
      const version = state.version;
      await r.update(el(true));
      expect(loaded).toHaveLength(1);
      expect(meshes(r)[0]).toBe(opaque);
      expect(stateOf(meshes(r)[0]!)).toBe(state);
      expect(state.version).toBe(version + 1);
      expect(texel(state, 2)[3]).toBe(0); // the patch is hidden...
      expect(texel(state, 1)[3]).toBe(255); // ...and the genital skin drawn
      expect(along(r, 0.213).map((h) => [h.partId, Math.round(h.point.z * 100)])).toEqual([[S, 5]]);
      // Only showGenitals changes (the same visuals): the texels still follow it.
      const same = visualsFor(false);
      await r.update(el(false, same));
      await r.update(el(true, same));
      expect(texel(state, 2)[3]).toBe(0);
      await r.update(el(false, same));
      expect(texel(state, 2)[3]).toBe(255);
      expect(loaded).toHaveLength(1);
      await r.unmount();
    });

    test('the part box in onLoaded holds its patch too, so focusing the part frames both', async () => {
      const { loaded, el } = setupSkin();
      const r = await mount(el(false));
      const layer = loaded[0]!;
      expect(layer.partIds).toEqual([P, S, V]);
      expect([...layer.partBoxes.keys()]).toEqual([P, S]);
      expect(layer.partBoxes.get(P)).toEqual(new Box3(new Vector3(-0.25, 0.94, -0.05), new Vector3(0.26, 1.06, 0.16)));
      // Ruling R10: the part's box contains its variant's, the same with showGenitals on (the box does not change).
      const patch = readLayer(skinSource()).boxes[2]!;
      expect(layer.partBoxes.get(P)!.containsBox(patch)).toBe(true);
      await r.update(el(true));
      expect(loaded.at(-1)!.partBoxes.get(P)!.containsBox(patch)).toBe(true);
      await r.unmount();
    });
  });
});

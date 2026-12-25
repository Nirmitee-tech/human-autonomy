import { act, type ReactThreeTest } from '@react-three/test-renderer';
import { createRef, StrictMode, Suspense, use } from 'react';
import { Box3, Group, Raycaster, type Intersection, type Object3D, Vector2, Vector3, type PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import data from '../src/data/skeleton';
import { createCatalog, getPart } from '../src/core/catalog';
import type { BodyPart, SystemId, View } from '../src/core/types';
import { HumanBodyError } from '../src/core/validate';
import type { HumanBodyHandle } from '../src/props';
import { DEFAULT_ASSET_BASE } from '../src/scene/assets';
import { cameraPoseFor, fitDistance } from '../src/scene/camera-math';
import { readLayer } from '../src/scene/LayerModel';
import { Scene } from '../src/scene/Scene';
import { fakeLayerSource, stateOf } from './layer-fixture';
import { eventTarget, mesh, meshes, mount, onScreen, recordCompiles, three, threeStore } from './r3f';

// A deferred loader: each distinct url is one load request; the test resolves or rejects it.
const loader = vi.hoisted(() => ({
  pending: new Map<string, { promise: Promise<unknown>; resolve(v: unknown): void; reject(e: unknown): void }>(),
  requests: [] as string[],
  released: [] as string[],
}));
vi.mock('../src/scene/useModelScene', async () => {
  const { use } = await import('react');
  return {
    useModelScene(url: string) {
      let entry = loader.pending.get(url);
      if (!entry) {
        let resolve!: (v: unknown) => void;
        let reject!: (e: unknown) => void;
        const promise = new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        });
        entry = { promise, resolve, reject };
        loader.pending.set(url, entry);
        loader.requests.push(url);
      }
      return use(entry.promise);
    },
    releaseModel(url: string) {
      loader.released.push(url);
      loader.pending.delete(url);
    },
  };
});

// Platform control tweaks are a seam for React Native; spy on them here.
const platform = vi.hoisted(() => ({ adapted: 0, released: 0 }));
vi.mock('../src/scene/controls-platform', () => ({
  adaptControls: () => {
    platform.adapted++;
    return () => void platform.released++;
  },
  controlSpeedScale: () => 2,
}));

// Spies on the camera maths: every framing, setView, resetCamera and focus computes a pose with
// cameraPoseFor; the orbit limits are recomputed with fitDistance whenever the body bounds change.
vi.mock('../src/scene/camera-math', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/scene/camera-math')>();
  return { ...actual, cameraPoseFor: vi.fn(actual.cameraPoseFor), fitDistance: vi.fn(actual.fitDistance) };
});

const MALE = `${DEFAULT_ASSET_BASE}/male/young/skeleton.glb`;
const MUSCLES = `${DEFAULT_ASSET_BASE}/male/young/muscles.glb`;
const PLACES: Record<string, [number, number, number]> = {
  FMA24474: [-0.09, 0.45, 0], // right femur
  FMA24475: [0.09, 0.45, 0], // left femur
  FMA7486: [0, 1.3, 0.08], // sternum parts
  FMA7487: [0, 1.2, 0.09],
  FMA7488: [0, 1.1, 0.08],
};

/** A loaded layer file (GLTFLoader's output) with one cube per part at PLACES. */
const layerOf = (ids = Object.keys(PLACES), layer = 'skeleton') => fakeLayerSource(ids.map((id) => ({ id, at: PLACES[id]! })), layer);
const TABLE = readLayer(layerOf());
/** The parts' world box as the skeleton layer's part table gives it: what the scene frames and focuses. */
const boxOf = (...ids: string[]) => ids.reduce((box, id) => box.union(TABLE.boxes[TABLE.partIds.indexOf(id)]!), new Box3());
const centreOf = (...ids: string[]) => boxOf(...ids).getCenter(new Vector3());

const settle = (url: string, model: unknown = layerOf()) => act(async () => loader.pending.get(url)!.resolve(model));
/** A mounted layer's opaque mesh: the one that picks for the layer (its see-through pass meshes never do). */
const layerMesh = (r: ReactThreeTest.Renderer, layer = 'skeleton') => mesh(r, layer);
/** A layer intersection as the layer raycast reports it: on the opaque mesh, naming the part. */
const hit = (r: ReactThreeTest.Renderer, id: string, distance = 2, layer = 'skeleton') => ({
  object: layerMesh(r, layer),
  distance,
  point: new Vector3(0.1, 0.2, 0.3),
  partId: id,
});
const tap = (r: ReactThreeTest.Renderer, hits: ReturnType<typeof hit>[], extra: Record<string, unknown> = {}) =>
  r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer: new Vector2(0.5, -0.5), intersections: hits, ...extra });
/** Part `id`'s RGBA bytes in the skeleton layer's state texture (alpha: 0 hidden, else opacity × 255). */
const texel = (r: ReactThreeTest.Renderer, id: string) => {
  const i = TABLE.partIds.indexOf(id);
  return Array.from((stateOf(layerMesh(r)).image.data as Uint8Array).subarray(i * 4, i * 4 + 4));
};

/** False when the object or an ancestor is hidden (Suspense hides by clearing `visible` on the top objects it holds). */
const drawn = (object: Object3D) => {
  for (let o: Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
};
/** The bundled data plus a male muscles model. */
const withMuscles = () =>
  createCatalog({
    ...data,
    models: [...data.models, { sex: 'male', ageGroup: 'young', system: 'muscles', file: 'male/young/muscles.glb', representsAge: 30 }],
  });

beforeEach(() => {
  loader.pending.clear();
  loader.requests.length = 0;
  loader.released.length = 0;
  platform.adapted = 0;
  platform.released = 0;
});
afterEach(() => vi.restoreAllMocks());

describe('Scene render on demand', () => {
  test('selection change requests a frame; a content-equal re-render does not', async () => {
    const r = await mount(<Scene sex="male" selectedIds={[]} />);
    await settle(MALE);
    const before = texel(r, 'FMA24474');
    const invalidate = vi.fn();
    threeStore().setState({ invalidate }); // effects read invalidate at call time: installing the spy re-runs none
    await r.update(<Scene sex="male" selectedIds={['FMA24474']} />);
    expect(texel(r, 'FMA24474')).not.toEqual(before);
    expect(invalidate).toHaveBeenCalledTimes(1);
    invalidate.mockClear();
    await r.update(<Scene sex="male" selectedIds={['FMA24474']} />);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe('Scene picking', () => {
  test('Scene: tap fires onPartPress with part data', async () => {
    const onPartPress = vi.fn();
    const r = await mount(<Scene sex="male" onPartPress={(...a) => onPartPress(...a)} />);
    await settle(MALE);
    const stopPropagation = vi.fn();
    await tap(r, [hit(r, 'FMA24474')], { stopPropagation });
    expect(onPartPress).toHaveBeenCalledTimes(1);
    const [part, info] = onPartPress.mock.calls[0]!;
    expect(part).toEqual(getPart('FMA24474'));
    expect(info).toEqual({ point: [0.1, 0.2, 0.3], screen: { x: 960, y: 600 }, sex: 'male', system: 'skeleton' });
    expect(stopPropagation).toHaveBeenCalled();
  });

  test('Scene: drag does not fire onPartPress', async () => {
    const onPartPress = vi.fn();
    const r = await mount(<Scene sex="male" onPartPress={onPartPress} />);
    await settle(MALE);
    await tap(r, [hit(r, 'FMA24474')], { delta: 20 });
    expect(onPartPress).not.toHaveBeenCalled();
    await tap(r, [hit(r, 'FMA24474')], { delta: 6 });
    expect(onPartPress).toHaveBeenCalledTimes(1);
  });

  test('Scene: a miss or a hidden part fires nothing; opaque beats nearer x-ray part', async () => {
    const onPartPress = vi.fn();
    const r = await mount(<Scene sex="male" hiddenIds={['FMA24474']} onPartPress={onPartPress} />);
    await settle(MALE);
    await tap(r, []);
    await tap(r, [hit(r, 'FMA24474', 1)]);
    expect(onPartPress).not.toHaveBeenCalled();
    await r.update(<Scene sex="male" xray selectedIds={['FMA24475']} onPartPress={onPartPress} />);
    await tap(r, [hit(r, 'FMA24474', 1), hit(r, 'FMA24475', 2)]);
    expect(onPartPress.mock.calls[0]![0].id).toBe('FMA24475');
  });

  test('Scene: a model hidden by Suspense (an enclosing boundary waiting on something else) is neither tapped nor hovered', async () => {
    const onPartPress = vi.fn();
    const onPartHover = vi.fn();
    const never = new Promise<never>(() => {});
    function Waiting() {
      use(never);
      return null;
    }
    const el = (waiting: boolean) => (
      <Suspense fallback={null}>
        <Scene sex="male" onPartPress={onPartPress} onPartHover={onPartHover} />
        {waiting && <Waiting />}
      </Suspense>
    );
    const r = await mount(el(false));
    await settle(MALE);
    const skeleton = layerMesh(r);
    await r.update(el(true)); // suspends: the scene stays mounted but hidden
    expect(layerMesh(r)).toBe(skeleton);
    expect(skeleton.visible).toBe(true); // the mesh itself; an ancestor is hidden
    expect(drawn(skeleton)).toBe(false);
    await tap(r, [hit(r, 'FMA24474')]);
    await r.fireEvent(eventTarget(r), 'pointerMove', { pointerType: 'mouse', intersections: [hit(r, 'FMA24474')] });
    expect(onPartPress).not.toHaveBeenCalled();
    expect(onPartHover).not.toHaveBeenCalled();

    await r.update(el(false)); // shown again: the same tap reports the femur
    await tap(r, [hit(r, 'FMA24474')]);
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual(['FMA24474']);
  });

  test('Scene: switching to a layer that is still loading takes the previous one out of the scene at once', async () => {
    const catalog = withMuscles();
    const onPartPress = vi.fn();
    const el = (systems: SystemId[]) => <Scene catalog={catalog} sex="male" systems={systems} onPartPress={onPartPress} />;
    const r = await mount(el(['skeleton']));
    await settle(MALE);
    await r.update(el(['muscles']));
    expect(meshes(r)).toEqual([]);
    await settle(MUSCLES, layerOf(['FMA24475'], 'muscles'));
    expect(meshes(r).map((m) => m.name)).toEqual(['muscles', 'muscles:see-through-depth', 'muscles:see-through']);
  });

  test('Scene: a hidden part in one chunk in front of a solid part in another chunk: the solid part is reported', async () => {
    const onPartPress = vi.fn();
    const el = (more: { hiddenIds?: string[]; xray?: boolean; selectedIds?: string[] }) => (
      <Scene sex="male" onPartPress={onPartPress} {...more} />
    );
    const r = await mount(el({ hiddenIds: ['FMA7486'] }));
    // Two chunks, one part each: FMA7486 in front (chunk 1), FMA7487 right behind it (chunk 2).
    await settle(MALE, fakeLayerSource([{ id: 'FMA7486', at: [0, 1.3, 0.3] }, { id: 'FMA7487', at: [0, 1.3, 0] }], 'skeleton', 1));
    // What R3F hands the click: three's raycast over the scene, which runs each opaque chunk's layer raycast.
    const tapAlongZ = () => {
      const intersections = new Raycaster(new Vector3(0.013, 1.307, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true);
      return r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer: new Vector2(0, 0), intersections });
    };
    await tapAlongZ();
    // A see-through part in front, in its own chunk, loses to a solid part in another chunk too.
    await r.update(el({ xray: true, selectedIds: ['FMA7487'] }));
    await tapAlongZ();
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual(['FMA7487', 'FMA7487']);
  });

  test('Scene: hover reports parts for mouse pointers only, and null on leaving', async () => {
    const onPartHover = vi.fn();
    const r = await mount(<Scene sex="male" onPartHover={onPartHover} />);
    await settle(MALE);
    const target = eventTarget(r);
    await r.fireEvent(target, 'pointerMove', { pointerType: 'touch', intersections: [hit(r, 'FMA24474')] });
    expect(onPartHover).not.toHaveBeenCalled();
    await r.fireEvent(target, 'pointerMove', { pointerType: 'mouse', intersections: [hit(r, 'FMA24474')] });
    await r.fireEvent(target, 'pointerMove', { pointerType: 'mouse', intersections: [hit(r, 'FMA24474')] });
    expect(onPartHover.mock.calls.map(([p]) => p?.id ?? null)).toEqual(['FMA24474']);
    await r.fireEvent(target, 'pointerOut', { pointerType: 'mouse', intersections: [hit(r, 'FMA24474')] }); // moved to another face
    await r.fireEvent(target, 'pointerOut', { pointerType: 'mouse', intersections: [] });
    expect(onPartHover.mock.calls.map(([p]) => p?.id ?? null)).toEqual(['FMA24474', null]);
  });
});

describe('Scene state', () => {
  test('Scene: stable when props are recreated with equal contents', async () => {
    const onError = vi.fn();
    const onReady = vi.fn();
    const el = () => (
      <Scene
        sex="male"
        systems={['skeleton']}
        selectedIds={['FMA24474', 'x']}
        partColors={{ FMA24475: '#ff0000' }}
        hiddenIds={[]}
        modelUrls={{}}
        onError={(e) => onError(e)}
        onReady={() => onReady()}
      />
    );
    const r = await mount(el());
    await settle(MALE);
    const roots = meshes(r).map((m) => m.parent);
    const materials = meshes(r).map((m) => m.material);
    expect(onError).toHaveBeenCalledTimes(1);
    await r.update(el());
    await r.update(el());
    await r.update(<Scene sex="male" ageGroup="young" systems={['skeleton']} selectedIds={['FMA24474', 'x']} partColors={{ FMA24475: '#ff0000' }} />);
    expect(loader.requests).toEqual([MALE]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledTimes(1);
    meshes(r).forEach((m, i) => {
      expect(m.parent).toBe(roots[i]);
      expect(m.material).toBe(materials[i]);
    });
  });

  test('Scene: unknown ids reported once', async () => {
    const onError = vi.fn();
    const r = await mount(<Scene sex="male" selectedIds={['x']} onError={onError} />);
    await r.update(<Scene sex="male" selectedIds={['x']} onError={onError} />);
    await settle(MALE);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toBeInstanceOf(HumanBodyError);
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'unknown-id', details: { id: 'x' } });
    await r.update(<Scene sex="male" selectedIds={['x']} hiddenIds={['x', 'y']} onError={onError} />);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls[1]![0]).toMatchObject({ code: 'unknown-id', details: { id: 'y' } });
  });

  test('Scene: a stale isolate id is reported and skipped; every part stays visible and tappable', async () => {
    const onError = vi.fn();
    const onPartPress = vi.fn();
    const r = await mount(<Scene sex="male" isolateIds={['FMA_stale']} onError={onError} onPartPress={onPartPress} />);
    await settle(MALE);
    expect(meshes(r)).toHaveLength(3);
    expect(meshes(r).filter((m) => !m.visible).map((m) => m.name)).toEqual([]);
    expect(Object.keys(PLACES).map((id) => texel(r, id)[3])).toEqual([255, 255, 255, 255, 255]); // every part drawn, opaque
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'unknown-id', details: { id: 'FMA_stale' } });
    await tap(r, [hit(r, 'FMA24474')]);
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual(['FMA24474']);
  });

  test('Scene: a layer the catalog has no model of reports model-unavailable and renders nothing', async () => {
    const onError = vi.fn();
    const onReady = vi.fn();
    const r = await mount(<Scene catalog={createCatalog(data)} sex="female" systems={['nervous']} onError={onError} onReady={onReady} />);
    expect(meshes(r)).toHaveLength(0);
    expect(onReady).toHaveBeenCalledTimes(1); // nothing to load: loading is over
    expect(loader.requests).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'model-unavailable', details: { sex: 'female', ageGroup: 'young', system: 'nervous' } });
  });

  test('Scene: an age group without a model takes the body off the screen, and each missing one is reported', async () => {
    const onError = vi.fn();
    const onReady = vi.fn();
    const catalog = createCatalog({ ...data, models: data.models.filter((m) => m.ageGroup === 'young') });
    const r = await mount(<Scene catalog={catalog} sex="male" onError={onError} onReady={onReady} />);
    await settle(MALE);
    expect(meshes(r)).toHaveLength(3);
    expect(onReady).toHaveBeenCalledTimes(1);
    await r.update(<Scene catalog={catalog} sex="male" ageGroup="old" onError={onError} onReady={onReady} />);
    expect(meshes(r)).toHaveLength(0); // never the adult in the old body's place
    expect(loader.requests).toEqual([MALE]);
    expect(onReady).toHaveBeenCalledTimes(2);
    await r.update(<Scene catalog={catalog} sex="male" ageGroup="baby" onError={onError} onReady={onReady} />);
    expect(onError.mock.calls.map(([e]) => [e.code, e.details])).toEqual([
      ['model-unavailable', { sex: 'male', ageGroup: 'old', system: 'skeleton' }],
      ['model-unavailable', { sex: 'male', ageGroup: 'baby', system: 'skeleton' }],
    ]);
    await r.update(<Scene catalog={catalog} sex="male" onError={onError} onReady={onReady} />);
    expect(meshes(r)).toHaveLength(3);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  test('Scene: discards stale model loads', async () => {
    const base = data;
    const catalog = createCatalog({
      ...base,
      models: [...base.models, { sex: 'male', ageGroup: 'young', system: 'muscles', file: 'male/young/muscles.glb', representsAge: 30 }],
    });
    const onReady = vi.fn();
    const r = await mount(<Scene catalog={catalog} sex="male" systems={['skeleton']} onReady={onReady} />);
    await r.update(<Scene catalog={catalog} sex="male" systems={['muscles']} onReady={onReady} />);
    expect(loader.requests).toEqual([MALE, MUSCLES]);
    await settle(MALE, layerOf(['FMA24474']));
    expect(onReady).not.toHaveBeenCalled();
    expect(meshes(r)).toHaveLength(0);
    await settle(MUSCLES, layerOf(['FMA24475'], 'muscles'));
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(meshes(r).map((m) => m.name)).toEqual(['muscles', 'muscles:see-through-depth', 'muscles:see-through']);
    await tap(r, [hit(r, 'FMA24475', 2, 'muscles')]);
  });

  test('Scene: toggling away and back mid-load does not repeat onReady for the same models', async () => {
    const base = data;
    const catalog = createCatalog({
      ...base,
      models: [...base.models, { sex: 'male', ageGroup: 'young', system: 'muscles', file: 'male/young/muscles.glb', representsAge: 30 }],
    });
    const onReady = vi.fn();
    const r = await mount(<Scene catalog={catalog} sex="male" onReady={onReady} />);
    await settle(MALE);
    expect(onReady).toHaveBeenCalledTimes(1);
    await r.update(<Scene catalog={catalog} sex="male" systems={['muscles']} onReady={onReady} />); // the skeleton leaves while muscles load
    await r.update(<Scene catalog={catalog} sex="male" systems={['skeleton']} onReady={onReady} />); // shown again, unchanged
    expect(meshes(r)).toHaveLength(3);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  test('Scene: two viewers of one cached model each get their own copy', async () => {
    const a = await mount(<Scene sex="male" selectedIds={['FMA24474']} />);
    await settle(MALE);
    const b = await mount(<Scene sex="male" />);
    expect(meshes(a)).toHaveLength(3);
    expect(meshes(b)).toHaveLength(3);
    expect(layerMesh(a)).not.toBe(layerMesh(b));
    expect(layerMesh(a).material).not.toBe(layerMesh(b).material);
    expect(stateOf(layerMesh(a))).not.toBe(stateOf(layerMesh(b)));
    expect(texel(a, 'FMA24474')).not.toEqual(texel(b, 'FMA24474')); // a's selection does not tint b
    expect(loader.requests).toEqual([MALE]);
  });

  test('Scene: a failed load reports model-load-failed once and frees the loader cache', async () => {
    const onError = vi.fn();
    const onReady = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs caught errors
    const r = await mount(<Scene sex="male" onError={onError} onReady={onReady} />);
    await act(async () => loader.pending.get(MALE)!.reject(new Error('404')));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'model-load-failed', details: { sex: 'male', ageGroup: 'young', system: 'skeleton', url: MALE } });
    expect(onError.mock.calls[0]![0].message).toContain('404');
    expect(loader.released).toEqual([MALE]);
    expect(meshes(r)).toHaveLength(0);
    expect(onReady).toHaveBeenCalledTimes(1); // loading is over, so spinners can stop (README: onReady)
    await r.update(<Scene sex="male" selectedIds={['FMA24474']} onError={onError} onReady={onReady} />);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  test('Scene: a source without a layer table reports model-load-failed and the rest still renders', async () => {
    const catalog = createCatalog({
      ...data,
      models: [...data.models, { sex: 'male', ageGroup: 'young', system: 'muscles', file: 'male/young/muscles.glb', representsAge: 30 }],
    });
    const onError = vi.fn();
    const onReady = vi.fn();
    const onPartPress = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs caught errors
    const r = await mount(
      <Scene catalog={catalog} sex="male" systems={['skeleton', 'muscles']} onError={onError} onReady={onReady} onPartPress={onPartPress} />,
    );
    await settle(MALE);
    await settle(MUSCLES, new Group()); // e.g. a stale per-part file from 0.1.0
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'model-load-failed', details: { sex: 'male', ageGroup: 'young', system: 'muscles', url: MUSCLES } });
    expect(onError.mock.calls[0]![0].message).toMatch(/no humanBody part table/);
    expect(loader.released).toEqual([MUSCLES]);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(meshes(r).map((m) => m.name)).toEqual(['skeleton', 'skeleton:see-through-depth', 'skeleton:see-through']);
    await tap(r, [hit(r, 'FMA24474')]);
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual(['FMA24474']);
  });

  test('Scene: a model URL that holds another layer (mis-keyed modelUrls) reports model-load-failed', async () => {
    const onError = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs caught errors
    const r = await mount(<Scene sex="male" onError={onError} />);
    await settle(MALE, layerOf(['FMA24474'], 'skin')); // e.g. modelUrls { 'male/young/skeleton': <the skin GLB> }
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'model-load-failed', details: { sex: 'male', ageGroup: 'young', system: 'skeleton', url: MALE } });
    expect(onError.mock.calls[0]![0].message).toContain('expected the "skeleton" layer, the file holds "skin"');
    expect(meshes(r)).toEqual([]);
  });

  test('Scene: selection, colour, x-ray and hiding reach the materials', async () => {
    const r = await mount(<Scene sex="male" />);
    await settle(MALE);
    const plain = texel(r, 'FMA24474');
    expect(plain[3]).toBe(255);
    await r.update(<Scene sex="male" selectedIds={['FMA24474']} partColors={{ FMA7486: '#00ff00' }} xray hiddenIds={['FMA7488']} />);
    expect(texel(r, 'FMA24474').slice(0, 3)).not.toEqual(plain.slice(0, 3)); // tinted
    expect(texel(r, 'FMA24474')[3]).toBe(255); // selected: drawn opaque despite x-ray
    expect(texel(r, 'FMA7486')).toEqual([0, 255, 0, 38]); // its own colour, at the x-ray opacity
    expect(texel(r, 'FMA24475')[3]).toBe(38); // x-ray: 0.15 × 255, drawn by the see-through pass
    expect(texel(r, 'FMA7488')[3]).toBe(0); // hidden
  });

  test('Scene: StrictMode mount/unmount is clean', async () => {
    const connect = vi.spyOn(OrbitControls.prototype, 'connect');
    const dispose = vi.spyOn(OrbitControls.prototype, 'dispose');
    const onReady = vi.fn();
    const onError = vi.fn();
    const r = await mount(
      <StrictMode>
        <Scene sex="male" selectedIds={['FMA24474']} onReady={onReady} onError={onError} />
      </StrictMode>,
    );
    await settle(MALE);
    expect(meshes(r)).toHaveLength(3);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    await r.unmount();
    expect(connect.mock.calls.length).toBeGreaterThan(0);
    expect(dispose).toHaveBeenCalledTimes(connect.mock.calls.length);
    expect(platform.adapted).toBeGreaterThan(0);
    expect(platform.released).toBe(platform.adapted);
  });
});

describe('Scene several layers', () => {
  /** A muscles layer away from the skeleton, so the body's box grows when it joins. */
  const musclesLayer = () => fakeLayerSource([{ id: 'FMA24475', at: [0.6, 1.6, 0] }], 'muscles');

  test('a second layer loading does not hide the first', async () => {
    const catalog = withMuscles();
    const onPartPress = vi.fn();
    const el = (systems: SystemId[]) => <Scene catalog={catalog} sex="male" systems={systems} onPartPress={onPartPress} />;
    const r = await mount(el(['skeleton']));
    await settle(MALE);
    const skeleton = meshes(r);
    await r.update(el(['skeleton', 'muscles']));
    expect(loader.requests).toEqual([MALE, MUSCLES]); // muscles still downloading
    expect(meshes(r)).toHaveLength(3);
    meshes(r).forEach((m, i) => expect(m).toBe(skeleton[i]));
    expect(skeleton.every(drawn)).toBe(true);
    await tap(r, [hit(r, 'FMA24474')]);
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual(['FMA24474']);

    await settle(MUSCLES, musclesLayer());
    expect(meshes(r).map((m) => m.name)).toEqual([
      'skeleton',
      'skeleton:see-through-depth',
      'skeleton:see-through',
      'muscles',
      'muscles:see-through-depth',
      'muscles:see-through',
    ]);
    expect(meshes(r).every(drawn)).toBe(true);
  });

  test('each layer compiles its see-through programs once, at load, with the scene lights; x-ray and opacity compile nothing', async () => {
    const catalog = withMuscles();
    const el = (more: { xray?: boolean; systemOpacity?: Partial<Record<SystemId, number>> } = {}) => (
      <Scene catalog={catalog} sex="male" systems={['skeleton', 'muscles']} {...more} />
    );
    const r = await mount(el());
    const calls = recordCompiles(three().gl);
    await settle(MALE);
    await settle(MUSCLES, musclesLayer());
    const seeThrough = meshes(r).filter((m) => m.name.includes(':see-through'));
    expect(seeThrough.map((m) => m.name)).toEqual([
      'skeleton:see-through-depth',
      'skeleton:see-through',
      'muscles:see-through-depth',
      'muscles:see-through',
    ]);
    expect(calls.map((c) => c.object)).toEqual(seeThrough);
    // The scene is the target: its lights are part of the program, so the first see-through frame finds it built.
    for (const c of calls) expect([c.target, c.visible]).toEqual([three().scene, true]);
    await r.update(el({ xray: true }));
    await r.update(el({ systemOpacity: { muscles: 0.3 } }));
    await r.update(el());
    expect(calls).toHaveLength(4);
  });

  test('onReady fires once, after both; nothing is drawn until the body is framed, and the framing takes in both', async () => {
    const onReady = vi.fn();
    const poses = vi.mocked(cameraPoseFor).mock.calls.length;
    const catalog = withMuscles();
    const el = () => <Scene catalog={catalog} sex="male" systems={['skeleton', 'muscles']} onReady={onReady} />;
    const r = await mount(el());
    await settle(MALE);
    expect(meshes(r).map((m) => m.name)).toEqual(['skeleton', 'skeleton:see-through-depth', 'skeleton:see-through']); // in the scene...
    expect(meshes(r).some(drawn)).toBe(false); // ...but not drawn until the body is framed
    await r.advanceFrames(1, 0.02);
    expect(onReady).not.toHaveBeenCalled();
    expect(vi.mocked(cameraPoseFor).mock.calls.length).toBe(poses); // not framed yet

    await settle(MUSCLES, musclesLayer());
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(meshes(r)).toHaveLength(6);
    expect(meshes(r).every(drawn)).toBe(true);
    await r.advanceFrames(1, 0.02);
    const muscles = readLayer(musclesLayer());
    const both = boxOf(...Object.keys(PLACES)).union(muscles.boxes[0]!);
    expect(vi.mocked(cameraPoseFor).mock.calls.slice(poses).map(([box]) => box)).toEqual([both]);
    await r.update(el());
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  test('a tap or hover before the first ready is ignored', async () => {
    const onPartPress = vi.fn();
    const onPartHover = vi.fn();
    const r = await mount(
      <Scene catalog={withMuscles()} sex="male" systems={['skeleton', 'muscles']} onPartPress={onPartPress} onPartHover={onPartHover} />,
    );
    await settle(MALE);
    await tap(r, [hit(r, 'FMA24474')]);
    await r.fireEvent(eventTarget(r), 'pointerMove', { pointerType: 'mouse', intersections: [hit(r, 'FMA24474')] });
    expect(onPartPress).not.toHaveBeenCalled();
    expect(onPartHover).not.toHaveBeenCalled();

    await settle(MUSCLES, musclesLayer());
    await tap(r, [hit(r, 'FMA24474')]);
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual(['FMA24474']);
  });

  test('one layer: drawn in the same commit chain that gives the camera its bounds, with a frame requested', async () => {
    const onReady = vi.fn();
    const r = await mount(<Scene sex="male" onReady={onReady} />);
    const invalidate = vi.fn();
    threeStore().setState({ invalidate });
    await settle(MALE);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(meshes(r).every(drawn)).toBe(true);
    expect(invalidate).toHaveBeenCalled();
    await r.advanceFrames(1, 0.02); // the first frame frames the body before drawing it
    expect(three().camera.position.z).toBeGreaterThan(0.5);
  });

  test('every layer of the set failed: nothing drawn, onReady fires', async () => {
    const onReady = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs caught errors
    const r = await mount(<Scene catalog={withMuscles()} sex="male" systems={['skeleton', 'muscles']} onReady={onReady} />);
    await act(async () => loader.pending.get(MALE)!.reject(new Error('404')));
    await act(async () => loader.pending.get(MUSCLES)!.reject(new Error('404')));
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(meshes(r)).toEqual([]);
  });

  test('onReady waits for a layer still loading after another has failed', async () => {
    const onReady = vi.fn();
    const onError = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs caught errors
    const catalog = withMuscles();
    const r = await mount(<Scene catalog={catalog} sex="male" systems={['skeleton', 'muscles']} onReady={onReady} onError={onError} />);
    await act(async () => loader.pending.get(MUSCLES)!.reject(new Error('404')));
    expect(onError.mock.calls.map(([e]) => e.code)).toEqual(['model-load-failed']);
    expect(onReady).not.toHaveBeenCalled(); // the skeleton is still loading
    await settle(MALE);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(meshes(r).map((m) => m.name)).toEqual(['skeleton', 'skeleton:see-through-depth', 'skeleton:see-through']);
  });

  test('the camera is not re-framed when muscles resolves', async () => {
    const connect = vi.spyOn(OrbitControls.prototype, 'connect');
    const catalog = withMuscles();
    const el = (systems: SystemId[]) => <Scene catalog={catalog} sex="male" systems={systems} />;
    const r = await mount(el(['skeleton']));
    await settle(MALE);
    await r.advanceFrames(1, 0.02); // frames the skeleton
    const controls = connect.mock.contexts.at(-1) as OrbitControls;
    const position = three().camera.position.clone();
    const target = controls.target.clone();
    const poses = vi.mocked(cameraPoseFor).mock.calls.length;
    const fits = vi.mocked(fitDistance).mock.calls.length;

    await r.update(el(['skeleton', 'muscles']));
    await settle(MUSCLES, musclesLayer());
    await r.advanceFrames(40, 0.02);
    expect(three().camera.position.distanceTo(position)).toBeLessThan(1e-9);
    expect(controls.target.distanceTo(target)).toBeLessThan(1e-9);
    expect(vi.mocked(cameraPoseFor).mock.calls.length).toBe(poses); // no framing ran
    expect(vi.mocked(fitDistance).mock.calls.length).toBeGreaterThan(fits); // the orbit limits took in the new layer
  });
});

describe('Scene camera', () => {
  test('Scene: frames the body from initialView; setView and resetCamera', async () => {
    const ref = createRef<HumanBodyHandle>();
    const r = await mount(<Scene ref={ref} sex="male" initialView="back" />);
    await settle(MALE);
    const body = new Box3().setFromObject(r.scene.instance);
    const centre = body.getCenter(new Vector3());
    const corners = () => [body.min, body.max].map(onScreen);
    await r.advanceFrames(1, 0.02); // framing happens on the first frame with the body
    expect(three().camera.position.z).toBeLessThan(-0.5);
    for (const c of corners()) expect(Math.max(Math.abs(c.x), Math.abs(c.y))).toBeLessThanOrEqual(1);

    await act(async () => ref.current!.setView('left'));
    await r.advanceFrames(40, 0.02);
    expect(three().camera.position.x).toBeGreaterThan(0.5);
    expect(Math.abs(three().camera.position.z - centre.z)).toBeLessThan(1e-3);

    await act(async () => ref.current!.setView('top'));
    await r.advanceFrames(40, 0.02);
    expect(three().camera.position.y).toBeGreaterThan(body.max.y);
    const screenUp = new Vector3(0, 1, 0).applyQuaternion(three().camera.quaternion);
    expect(screenUp.z).toBeCloseTo(-1, 3);

    await act(async () => ref.current!.resetCamera());
    await r.advanceFrames(40, 0.02);
    expect(three().camera.position.z).toBeLessThan(-0.5);
    expect(Math.abs(three().camera.position.x - centre.x)).toBeLessThan(1e-3);
    for (const c of corners()) expect(Math.max(Math.abs(c.x), Math.abs(c.y))).toBeLessThanOrEqual(1);
  });

  test('Scene: unknown views (setView from untyped code, initialView) are ignored with a dev warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ours = () => warn.mock.calls.map(([m]) => String(m)).filter((m) => m.startsWith('[@nirmitee/human-body]')); // three warns too
    const ref = createRef<HumanBodyHandle>();
    const r = await mount(<Scene ref={ref} sex="male" initialView={'side' as View} />);
    await settle(MALE);
    await r.advanceFrames(1, 0.02);
    expect(three().camera.position.z).toBeGreaterThan(0.5); // framed from the front instead
    expect(ours()).toHaveLength(1);
    expect(ours()[0]).toContain('initialView "side"');

    const before = three().camera.position.clone();
    for (const bad of ['toString', 'constructor', 'LEFT', undefined, 7]) await act(async () => ref.current!.setView(bad as View));
    await r.advanceFrames(40, 0.02);
    expect(three().camera.position.distanceTo(before)).toBeLessThan(1e-9);
    expect(ours()).toHaveLength(6);
    expect(ours()[1]).toContain('setView "toString"');

    await act(async () => ref.current!.setView('left')); // a known view still works afterwards
    await r.advanceFrames(40, 0.02);
    expect(three().camera.position.x).toBeGreaterThan(0.5);
  });

  test('Scene: focus frames a part or group; unknown id reports; id without a mesh does nothing', async () => {
    const ref = createRef<HumanBodyHandle>();
    const onError = vi.fn();
    const r = await mount(<Scene ref={ref} sex="male" onError={onError} />);
    await settle(MALE);

    await act(async () => ref.current!.focus('FMA24474'));
    await r.advanceFrames(20, 0.02); // mid-animation
    expect(Math.abs(onScreen(centreOf('FMA24474')).x)).toBeGreaterThan(1e-3);
    await r.advanceFrames(20, 0.02);
    const femur = onScreen(centreOf('FMA24474'));
    expect(Math.abs(femur.x)).toBeLessThan(1e-3);
    expect(Math.abs(femur.y)).toBeLessThan(1e-3);

    await act(async () => ref.current!.focus('FMA7485')); // sternum group
    await r.advanceFrames(40, 0.02);
    const sternum = onScreen(centreOf('FMA7486', 'FMA7487', 'FMA7488'));
    expect(Math.abs(sternum.x)).toBeLessThan(1e-3);
    expect(Math.abs(sternum.y)).toBeLessThan(1e-3);

    const before = three().camera.position.clone();
    await act(async () => ref.current!.focus('FMA20229')); // coccyx: known, no mesh in the male model
    await r.advanceFrames(40, 0.02);
    expect(three().camera.position.distanceTo(before)).toBeLessThan(1e-9);
    expect(onError).not.toHaveBeenCalled();

    await act(async () => ref.current!.focus('nope'));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'unknown-id', details: { id: 'nope' } });
  });

  test('Scene: a part split across two chunks: a tap on either piece reports it, and focus frames both pieces', async () => {
    const ref = createRef<HumanBodyHandle>();
    const onPartPress = vi.fn();
    const r = await mount(<Scene ref={ref} sex="male" onPartPress={onPartPress} />);
    // The right femur in two pieces far apart, each in its own chunk; the left femur in a third.
    const split = fakeLayerSource(
      [
        { id: 'FMA24474', at: [-0.09, 0.75, 0] },
        { id: 'FMA24474', at: [-0.09, 0.15, 0] },
        { id: 'FMA24475', at: [0.09, 0.45, 0] },
      ],
      'skeleton',
      1,
    );
    await settle(MALE, split);
    const tapAt = (y: number) => {
      const intersections = new Raycaster(new Vector3(-0.08, y, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true);
      return r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer: new Vector2(0, 0), intersections });
    };
    await tapAt(0.76);
    await tapAt(0.16);
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual(['FMA24474', 'FMA24474']);

    await act(async () => ref.current!.focus('FMA24474'));
    await r.advanceFrames(40, 0.02);
    const table = readLayer(split);
    const femur = table.boxes[table.partIds.indexOf('FMA24474')]!; // both pieces: y 0.1 to 0.8
    const centre = onScreen(femur.getCenter(new Vector3()));
    expect(Math.abs(centre.x)).toBeLessThan(1e-3);
    expect(Math.abs(centre.y)).toBeLessThan(1e-3);
    for (const c of [femur.min, femur.max].map(onScreen)) expect(Math.max(Math.abs(c.x), Math.abs(c.y))).toBeLessThanOrEqual(1);
  });

  test('Scene: a move started on an idle canvas animates (the first delta is the idle gap)', async () => {
    // Under frameloop="demand", the first frame after an idle spell gets the whole gap as its delta.
    const connect = vi.spyOn(OrbitControls.prototype, 'connect');
    const ref = createRef<HumanBodyHandle>();
    const r = await mount(<Scene ref={ref} sex="male" />);
    await settle(MALE);
    await r.advanceFrames(1, 0.02); // frames the body
    const controls = connect.mock.contexts.at(-1) as OrbitControls;
    const start = controls.target.clone();

    await act(async () => ref.current!.focus('FMA24474'));
    await r.advanceFrames(1, 3); // the first frame after 3 s idle
    const afterGap = controls.target.clone();
    await r.advanceFrames(1, 3); // a long frame mid-move (tab in the background) counts as at most 0.1 s
    const afterLongFrame = controls.target.clone();
    await r.advanceFrames(40, 0.02);
    const end = controls.target.clone();
    expect(end.distanceTo(start)).toBeGreaterThan(0.1);
    /** How far the orbit target had come, 0 to 1, from `start` to `end`. */
    const progress = (p: Vector3) => p.distanceTo(start) / end.distanceTo(start);
    expect(progress(afterGap)).toBeLessThan(0.5);
    expect(progress(afterLongFrame)).toBeLessThan(0.5);
  });

  test('Scene: focus or setView called from onReady animates from the framed view', async () => {
    const ref = createRef<HumanBodyHandle>();
    const r = await mount(<Scene ref={ref} sex="male" initialView="back" onReady={() => ref.current!.focus('FMA24474')} />);
    await settle(MALE);
    await r.advanceFrames(1, 0.001);
    expect(three().camera.position.z).toBeLessThan(-0.5); // framed from the back first, before any animation
    await r.advanceFrames(40, 0.02);
    const femur = onScreen(centreOf('FMA24474'));
    expect(Math.abs(femur.x)).toBeLessThan(1e-3);
    expect(Math.abs(femur.y)).toBeLessThan(1e-3);
    expect(three().camera.position.z).toBeLessThan(0); // still looking from the back

    await r.unmount();

    // The model is cached now, so it is ready in the very commit that mounts the scene.
    const ref2 = createRef<HumanBodyHandle>();
    const r2 = await mount(<Scene ref={ref2} sex="male" onReady={() => ref2.current!.setView('left')} />);
    await r2.advanceFrames(40, 0.02);
    expect(three().camera.position.x).toBeGreaterThan(0.5);
  });

  test('Scene: props recreated with equal contents do not reset the camera', async () => {
    const connect = vi.spyOn(OrbitControls.prototype, 'connect');
    const ref = createRef<HumanBodyHandle>();
    const el = () => (
      <Scene
        ref={ref}
        sex="male"
        ageGroup="young"
        systems={['skeleton']}
        selectedIds={['FMA24474']}
        highlightedIds={['FMA24475']}
        hiddenIds={[]}
        isolateIds={[]}
        partColors={{ FMA7486: '#00ff00' }}
        modelUrls={{}}
        initialView="front"
        onReady={() => {}}
        onError={() => {}}
        onPartPress={() => {}}
      />
    );
    const r = await mount(el());
    await settle(MALE);
    await r.advanceFrames(1, 0.02); // frames the body from the front
    expect(three().camera.position.z).toBeGreaterThan(0.5);
    await act(async () => ref.current!.setView('left')); // move away from the initial framing
    await r.advanceFrames(40, 0.02);
    const controls = connect.mock.contexts.at(-1) as OrbitControls;
    const position = three().camera.position.clone();
    const target = controls.target.clone();
    expect(position.x).toBeGreaterThan(0.5);
    const poses = vi.mocked(cameraPoseFor).mock.calls.length;
    const fits = vi.mocked(fitDistance).mock.calls.length;

    await r.update(el()); // fresh arrays, objects and callbacks; same values
    await r.update(el());
    await r.advanceFrames(40, 0.02);

    expect(three().camera.position.distanceTo(position)).toBeLessThan(1e-9);
    expect(controls.target.distanceTo(target)).toBeLessThan(1e-9);
    expect(vi.mocked(cameraPoseFor).mock.calls.length).toBe(poses); // no framing, setView or reset ran
    expect(vi.mocked(fitDistance).mock.calls.length).toBe(fits); // same bounds object: limits not recomputed
    expect(connect).toHaveBeenCalledTimes(1); // controls not recreated
  });

  test('Scene: orbit limits and platform speed scale', async () => {
    const connect = vi.spyOn(OrbitControls.prototype, 'connect');
    const r = await mount(<Scene sex="male" />);
    await settle(MALE);
    const controls = connect.mock.contexts.at(-1) as OrbitControls;
    const body = boxOf(...Object.keys(PLACES));
    const camera = three().camera as PerspectiveCamera;
    const radius = body.getSize(new Vector3()).length() / 2;
    expect(controls.minDistance).toBe(0.1);
    expect(controls.maxDistance).toBeCloseTo(3 * fitDistance(radius, camera.fov, 1280 / 800), 9);
    expect(controls.rotateSpeed).toBe(2);
    expect(controls.panSpeed).toBe(2);
    await r.advanceFrames(1, 0.02); // first frame frames the body
    controls.target.set(5, -5, 0);
    await r.advanceFrames(1, 0.02);
    expect(controls.target.x).toBeCloseTo(body.max.x + 0.25, 9);
    expect(controls.target.y).toBeCloseTo(body.min.y - 0.25, 9);
  });
});

describe('Scene systemOpacity', () => {
  const SKIN = `${DEFAULT_ASSET_BASE}/male/young/skin.glb`;
  const skinCatalog = createCatalog({
    ...data,
    parts: [
      ...data.parts,
      { id: 'SKIN1', name: 'Skin', system: 'skin', kind: 'skin', side: 'midline', region: 'Whole body', path: [], models: {} },
    ],
    models: [...data.models, { sex: 'male', ageGroup: 'young', system: 'skin', file: 'male/young/skin.glb', representsAge: 30 }],
  });
  const skinLayer = () => fakeLayerSource([{ id: 'SKIN1', at: [0, 0.45, 0.3] }], 'skin');
  const boneLayer = () => fakeLayerSource([{ id: 'FMA24474', at: [0, 0.45, 0] }], 'skeleton');

  /**
   * Mounts skin + skeleton, and taps along -Z with the intersections the layers' raycasts produce. Returns the parts
   * pressed and the skin part's state texel.
   */
  async function skinOverBone(systemOpacity?: Partial<Record<SystemId, number>>, selectedIds?: string[]) {
    const onPartPress = vi.fn();
    const r = await mount(
      <Scene
        catalog={skinCatalog}
        sex="male"
        systems={['skin', 'skeleton']}
        systemOpacity={systemOpacity}
        selectedIds={selectedIds}
        onPartPress={onPartPress}
      />,
    );
    await settle(SKIN, skinLayer());
    await settle(MALE, boneLayer());
    const raycaster = new Raycaster(new Vector3(0, 0.45, 5), new Vector3(0, 0, -1));
    const intersections: Intersection[] = [];
    for (const layer of ['skin', 'skeleton']) {
      const m = layerMesh(r, layer);
      m.raycast(raycaster, intersections);
    }
    intersections.sort((a, b) => a.distance - b.distance);
    await r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer: new Vector2(0, 0), intersections });
    const skinTexel = Array.from((stateOf(layerMesh(r, 'skin')).image.data as Uint8Array).subarray(0, 4));
    return { pressed: onPartPress.mock.calls.map(([p]) => p.id), skinTexel };
  }
  const tapThroughSkin = async (systemOpacity?: Partial<Record<SystemId, number>>) => (await skinOverBone(systemOpacity)).pressed;

  test('a tap through default-see-through skin reports the bone behind it', async () => {
    expect(await tapThroughSkin()).toEqual(['FMA24474']);
  });
  test('skin at systemOpacity 0.6 is solid: it is reported instead', async () => {
    expect(await tapThroughSkin({ skin: 0.6 })).toEqual(['SKIN1']);
  });

  // Ruling R24. The bone at 0.3 is see-through too, so before the ruling the skin (alpha 1, nearer) won this tap.
  test('a layer at systemOpacity 0 is neither drawn nor tapped: the tap reaches the see-through bone behind it', async () => {
    const { pressed, skinTexel } = await skinOverBone({ skin: 0, skeleton: 0.3 });
    expect(skinTexel[3]).toBe(0);
    expect(pressed).toEqual(['FMA24474']);
  });
  test('a selected part of a layer at systemOpacity 0 is still drawn at opacity 1, and tapped', async () => {
    const { pressed, skinTexel } = await skinOverBone({ skin: 0, skeleton: 0.3 }, ['SKIN1']);
    expect(skinTexel[3]).toBe(255);
    expect(pressed).toEqual(['SKIN1']);
  });

  test('skin asked for with a system that has no model (muscles) stays opaque: nothing else is drawn', async () => {
    const r = await mount(<Scene catalog={skinCatalog} sex="male" systems={['skin', 'muscles']} />);
    await settle(SKIN, skinLayer());
    expect((stateOf(layerMesh(r, 'skin')).image.data as Uint8Array)[3]).toBe(255); // opacity 1, not 0.3
  });

  test('systemOpacity problems warn once per distinct content', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const el = (o: Record<string, unknown>) => <Scene sex="male" systemOpacity={o as Partial<Record<SystemId, number>>} />;
    const r = await mount(el({ skin: 1.4, vascular: 1 }));
    await r.update(el({ vascular: 1, skin: 1.4 }));
    const ours = () => warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('systemOpacity'));
    expect(ours()).toEqual([
      expect.stringContaining('systemOpacity.skin 1.4 is outside 0–1; clamped to 1.'),
      expect.stringContaining('systemOpacity.vascular is not a system; ignored.'),
    ]);
    await r.update(el({ skin: 2 }));
    expect(ours()).toHaveLength(3);
  });
});

describe('Scene showGenitals and the neutral patch', () => {
  const SKIN = `${DEFAULT_ASSET_BASE}/male/young/skin.glb`;
  // Skin of pelvis (P) with the genital skin (S, sensitive) cut out of it, and the neutral patch over the hole (V).
  const P = 'FMA22984';
  const S = 'FMA322817';
  const V = `${P}~neutral`;
  const skinPart = (id: string, more: Partial<BodyPart> = {}): BodyPart => ({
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
  const catalog = createCatalog({
    ...data,
    parts: [...data.parts, skinPart(P), skinPart(S, { sensitive: true })],
    models: [...data.models, { sex: 'male', ageGroup: 'young', system: 'skin', file: 'male/young/skin.glb', representsAge: 30 }],
  });
  const skinLayer = () =>
    fakeLayerSource(
      [
        { id: P, at: [-0.2, 1, 0] },
        { id: S, at: [0.2, 1, 0] },
        { id: V, at: [0.2, 1, 0.1], size: 0.12 },
      ],
      'skin',
    );
  /** Table entry `index`'s RGBA bytes in the skin layer's state texture. */
  const skinTexel = (r: ReactThreeTest.Renderer, index: number) =>
    Array.from((stateOf(layerMesh(r, 'skin')).image.data as Uint8Array).subarray(index * 4, index * 4 + 4));

  test('off: the patch draws as skin of pelvis, the genital skin is hidden; on: the reverse, in one frame, without a rebuild', async () => {
    const el = (showGenitals?: boolean) => <Scene catalog={catalog} sex="male" systems={['skin']} showGenitals={showGenitals} />;
    const r = await mount(el());
    await settle(SKIN, skinLayer());
    expect(skinTexel(r, 2)).toEqual(skinTexel(r, 0));
    expect(skinTexel(r, 0)[3]).toBe(255);
    expect(skinTexel(r, 1)[3]).toBe(0);
    const before = meshes(r);
    expect(before).toHaveLength(3);
    const invalidate = vi.fn();
    threeStore().setState({ invalidate });
    await r.update(el(true));
    expect(skinTexel(r, 2)[3]).toBe(0);
    expect(skinTexel(r, 1)[3]).toBe(255);
    expect(skinTexel(r, 0)[3]).toBe(255);
    expect(invalidate).toHaveBeenCalledTimes(1);
    meshes(r).forEach((m, i) => expect(m).toBe(before[i])); // the same layer: only its texels changed
    await r.update(el(false));
    expect(skinTexel(r, 2)).toEqual(skinTexel(r, 0));
    expect(skinTexel(r, 1)[3]).toBe(0);
  });

  test('a tap on the patch reports skin of pelvis; with showGenitals the same tap reports the genital skin', async () => {
    const onPartPress = vi.fn();
    const el = (showGenitals: boolean) => (
      <Scene catalog={catalog} sex="male" systems={['skin']} showGenitals={showGenitals} onPartPress={onPartPress} />
    );
    const r = await mount(el(false));
    await settle(SKIN, skinLayer());
    const tapThroughPatch = () => {
      const intersections = new Raycaster(new Vector3(0.213, 1.007, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true);
      return r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer: new Vector2(0, 0), intersections });
    };
    await tapThroughPatch();
    await r.update(el(true));
    await tapThroughPatch();
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual([P, S]);
  });

  test('showGenitals not exactly true (e.g. "false" from an untyped host) is off: the patch is drawn and tapped', async () => {
    const onPartPress = vi.fn();
    const untyped = 'false' as never;
    const r = await mount(<Scene catalog={catalog} sex="male" systems={['skin']} showGenitals={untyped} onPartPress={onPartPress} />);
    await settle(SKIN, skinLayer());
    expect(skinTexel(r, 2)).toEqual(skinTexel(r, 0));
    expect(skinTexel(r, 2)[3]).toBe(255);
    expect(skinTexel(r, 1)[3]).toBe(0);
    const intersections = new Raycaster(new Vector3(0.213, 1.007, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true);
    await r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer: new Vector2(0, 0), intersections });
    expect(onPartPress.mock.calls.map(([p]) => p.id)).toEqual([P]);
  });

  // Ruling R10: a tap on the patch reports skin of pelvis, so focusing that part frames the patch too, whether or
  // not the patch is drawn.
  test.each([false, true])('focus on skin of pelvis frames its patch too (showGenitals %s)', async (showGenitals) => {
    const ref = createRef<HumanBodyHandle>();
    const r = await mount(<Scene ref={ref} catalog={catalog} sex="male" systems={['skin']} showGenitals={showGenitals} />);
    await settle(SKIN, skinLayer());
    await act(async () => ref.current!.focus(P));
    await r.advanceFrames(40, 0.02);
    const table = readLayer(skinLayer());
    const both = table.boxes[0]!.clone().union(table.boxes[2]!);
    expect(both.containsBox(table.boxes[2]!)).toBe(true);
    expect(both.equals(table.boxes[0]!)).toBe(false); // the patch lies outside the part's own box
    const centre = onScreen(both.getCenter(new Vector3()));
    expect(Math.abs(centre.x)).toBeLessThan(1e-3);
    expect(Math.abs(centre.y)).toBeLessThan(1e-3);
  });
});

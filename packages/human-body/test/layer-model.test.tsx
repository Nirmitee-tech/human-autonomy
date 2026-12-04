import { act } from '@react-three/test-renderer';
import {
  Box3,
  Group,
  Raycaster,
  ShaderLib,
  Vector3,
  type DataTexture,
  type Material,
  type Mesh,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import { describe, expect, test, vi } from 'vitest';
import data from '../src/data/skeleton';
import { createCatalog } from '../src/core/catalog';
import type { ModelInfo } from '../src/core/types';
import type { PartVisual } from '../src/core/visuals';
import type { LayerHit } from '../src/scene/layer-raycast';
import { LayerModel, readLayer, type LoadedLayer } from '../src/scene/LayerModel';
import { fakeLayerSource } from './layer-fixture';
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

/** The texture a mesh's material samples, found the way three finds it: through the shader hook. */
function stateOf(mesh: Mesh): DataTexture {
  const shader = {
    vertexShader: ShaderLib.standard.vertexShader,
    fragmentShader: ShaderLib.standard.fragmentShader,
    uniforms: {} as Record<string, { value: unknown }>,
  };
  (mesh.material as Material).onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, null as unknown as WebGLRenderer);
  return shader.uniforms.partState!.value as DataTexture;
}
const alpha = (t: DataTexture, index: number) => (t.image.data as Uint8Array)[index * 4 + 3];
/** What three's raycaster (as R3F runs it) finds on a ray down -z through the right femur's cube. */
const throughFemur = (r: Awaited<ReturnType<typeof mount>>) =>
  new Raycaster(new Vector3(-0.08, 0.46, 5), new Vector3(0, 0, -1)).intersectObject(r.scene.instance, true) as LayerHit[];

function setup() {
  const source = fakeLayerSource(PARTS);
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
    expect(opaque!.geometry).toBe(readLayer(source).mesh.geometry); // shared with the loader's cache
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

  test('readLayer rejects a model without a part table', () => {
    expect(() => readLayer(new Group())).toThrow(/no humanBody part table/);
  });
});

// The real loader (R3F useLoader + GLTFLoader) on the real GLB, served over local HTTP. No mocks.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Box3, Raycaster, Vector2, Vector3, type Group, type Intersection, type Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { listParts } from '../src/core/catalog';
import { layerRaycast, type LayerHit } from '../src/scene/layer-raycast';
import { readLayer } from '../src/scene/LayerModel';
import { Scene } from '../src/scene/Scene';
import { stateOf } from './layer-fixture';
import { eventTarget, meshes, mount, onScreen, three, until } from './r3f';

// three's FileLoader reports progress with the browser's ProgressEvent, which Node lacks.
globalThis.ProgressEvent ??= class extends Event {
  constructor(type: string, init: ProgressEventInit = {}) {
    super(type);
    Object.assign(this, { lengthComputable: false, loaded: 0, total: 0, ...init });
  }
} as unknown as typeof ProgressEvent;

const glb = readFileSync(new URL('../assets/male/skeleton.glb', import.meta.url));
let server: Server;
let base: string;
let served = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/assets/male/skeleton.glb') {
      served++;
      res.writeHead(200, { 'content-type': 'model/gltf-binary' }).end(glb);
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

test('real model: all 268 parts load and frame; a tap through the right femur reports it', async () => {
  const onReady = vi.fn();
  const onError = vi.fn();
  const onPartPress = vi.fn();
  const r = await mount(<Scene sex="male" assetBaseUrl={`${base}/assets/`} onReady={onReady} onError={onError} onPartPress={onPartPress} />);
  await until(() => onReady.mock.calls.length > 0);
  expect(onError).not.toHaveBeenCalled();
  expect(served).toBe(1);

  // The part table, read from the same file by three's loader: the 268 modelled parts, in catalogue order. The layer
  // is in chunks: GLTFLoader gives a Group named after the layer, holding the table, with one Mesh per chunk, each
  // with its own `_part` attribute and uint16 indices.
  const loaded = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '');
  const node = loaded.scene.getObjectByName('skeleton') as Group;
  expect(node.isGroup).toBe(true);
  expect(node.userData.humanBody).toBeDefined();
  expect(node.children.length).toBeGreaterThan(1);
  for (const chunk of node.children as Mesh[]) {
    expect(chunk.isMesh).toBe(true);
    expect(chunk.geometry.getAttribute('_part')).toBeDefined();
    expect(chunk.geometry.index!.array).toBeInstanceOf(Uint16Array);
  }
  const { partIds, boxes } = readLayer(loaded.scene);
  const modelled = listParts({ system: 'skeleton' }).filter((p) => p.models.male).map((p) => p.id);
  expect(modelled).toHaveLength(268);
  expect(partIds).toEqual(modelled);

  // In the scene, each chunk is drawn by its opaque mesh (which picks) and two see-through passes on the same
  // geometry: the depth pre-pass and the colour pass.
  const chunks = r.scene.instance.getObjectByName('skeleton')!.children as Mesh[];
  expect(chunks.map((c) => c.name)).toEqual(node.children.map((c) => c.name));
  expect(meshes(r)).toHaveLength(3 * chunks.length);
  for (const c of chunks) expect(c.children.map((x) => x.name)).toEqual([`${c.name}:see-through-depth`, `${c.name}:see-through`]);

  // Every part's vertices, found by their `_part` index in whichever chunk holds them and placed by the node's
  // dequantisation, fill its table box (so `_part`, POSITION and the table line up as three reads them).
  const found = partIds.map(() => new Box3());
  const v = new Vector3();
  for (const chunk of chunks) {
    const part = chunk.geometry.getAttribute('_part');
    const position = chunk.geometry.getAttribute('position');
    chunk.updateWorldMatrix(true, false);
    for (let i = 0; i < part.count; i++) found[part.getX(i)]!.expandByPoint(v.fromBufferAttribute(position, i).applyMatrix4(chunk.matrixWorld));
  }
  const worst = Math.max(...found.map((b, i) => Math.max(b.min.distanceTo(boxes[i]!.min), b.max.distanceTo(boxes[i]!.max))));
  expect(worst).toBeLessThan(1e-3);

  // World-space bounds include the node's dequantisation transform: a 1.7067 m adult, standing on the skin's floor
  // (the soles are a little below the bones).
  const body = new Box3().setFromObject(r.scene.instance);
  expect(body.max.y - body.min.y).toBeCloseTo(1.7067, 3);
  expect(body.min.y).toBeGreaterThan(0);
  expect(body.min.y).toBeLessThan(0.05);
  for (const corner of [body.min, body.max].map(onScreen)) expect(Math.max(Math.abs(corner.x), Math.abs(corner.y))).toBeLessThanOrEqual(1);

  // A ray through the screen point over the right femur's box centre, as R3F would cast it for a tap.
  const femur = boxes[partIds.indexOf('FMA24474')]!.getCenter(new Vector3());
  expect(femur.x).toBeLessThan(0); // the body's right side is at -X
  const ndc = onScreen(femur);
  const pointer = new Vector2(ndc.x, ndc.y);
  const raycaster = new Raycaster();
  raycaster.setFromCamera(pointer, three().camera);
  // The chunk holding the femur. Read `_part` with getX: the file interleaves the vertex attributes, so `.array` is
  // the whole interleaved buffer.
  const femurIndex = partIds.indexOf('FMA24474');
  const holdsFemur = (c: Mesh) => {
    const part = c.geometry.getAttribute('_part');
    for (let i = 0; i < part.count; i++) if (part.getX(i) === femurIndex) return true;
    return false;
  };
  const femurChunk = chunks.find(holdsFemur)!;
  const intersections: Intersection[] = [];
  layerRaycast(femurChunk, raycaster, intersections, stateOf(femurChunk).image.data as Uint8Array, partIds);
  expect(intersections.map((h) => [h.object, (h as LayerHit).partId])).toEqual([[femurChunk, 'FMA24474']]);
  // R3F's own raycast over the scene runs the same layer raycast on every opaque chunk (at most one hit each); fired as
  // a click, the tap rule across them reports the femur.
  const viaScene = raycaster.intersectObject(r.scene.instance, true) as LayerHit[];
  expect(viaScene.every((h) => chunks.includes(h.object as Mesh))).toBe(true);
  expect(viaScene.find((h) => h.object === femurChunk)?.partId).toBe('FMA24474');
  await r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer, intersections: viaScene });
  expect(onPartPress).toHaveBeenCalledTimes(1);
  expect(onPartPress.mock.calls[0]![0].id).toBe('FMA24474');
  expect(onPartPress.mock.calls[0]![1]).toMatchObject({ sex: 'male', system: 'skeleton' });
  await r.unmount();
});

test('real model: a missing file reports model-load-failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs errors caught by the boundary
  const onError = vi.fn();
  const r = await mount(<Scene sex="male" assetBaseUrl={`${base}/nowhere`} onError={onError} />);
  await until(() => onError.mock.calls.length > 0);
  expect(onError.mock.calls[0]![0]).toMatchObject({
    code: 'model-load-failed',
    details: { sex: 'male', system: 'skeleton', url: `${base}/nowhere/male/skeleton.glb` },
  });
  expect(meshes(r)).toHaveLength(0);
  await r.unmount();
  vi.restoreAllMocks();
});

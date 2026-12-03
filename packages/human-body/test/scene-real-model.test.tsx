// The real loader (R3F useLoader + GLTFLoader) on the real GLB, served over local HTTP. No mocks.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Box3, Raycaster, Vector2, Vector3 } from 'three';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { getPart } from '../src/core/catalog';
import { Scene } from '../src/scene/Scene';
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

  const parts = meshes(r);
  expect(parts).toHaveLength(268);
  expect(parts.every((m) => getPart(m.name) !== undefined)).toBe(true);
  // World-space bounds include each node's dequantisation transform: a 1.7067 m adult, feet on the floor.
  const body = new Box3().setFromObject(r.scene.instance);
  expect(body.max.y - body.min.y).toBeCloseTo(1.7067, 3);
  expect(body.min.y).toBeCloseTo(0, 3);
  for (const corner of [body.min, body.max].map(onScreen)) expect(Math.max(Math.abs(corner.x), Math.abs(corner.y))).toBeLessThanOrEqual(1);

  // What R3F would raycast for a tap on the screen point over the right femur's centre.
  const femur = new Box3().setFromObject(r.scene.instance.getObjectByName('FMA24474')!).getCenter(new Vector3());
  expect(femur.x).toBeLessThan(0); // the body's right side is at -X
  const ndc = onScreen(femur);
  const pointer = new Vector2(ndc.x, ndc.y);
  const raycaster = new Raycaster();
  raycaster.setFromCamera(pointer, three().camera);
  const intersections = raycaster.intersectObject(r.scene.instance, true);
  await r.fireEvent(eventTarget(r), 'click', { delta: 0, pointer, intersections });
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

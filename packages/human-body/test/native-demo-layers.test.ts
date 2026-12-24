// The native demo mounts each layer when its own file is ready: one failed download blocks only its own layer.
// The demo's loader is a pure module (no React Native imports), loaded by a computed path because the demo is
// outside this package's TypeScript root.
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

interface LayerModels {
  urls: Record<string, string>;
  errors: Record<string, string>;
}
type Loader = (keys: string[], load: (key: string) => Promise<string>, onChange: (m: LayerModels) => void) => Promise<LayerModels>;
const modulePath = fileURLToPath(new URL('../../../apps/native-demo/layer-models.ts', import.meta.url));
const loadLayerModels = async (): Promise<Loader> => ((await import(/* @vite-ignore */ modulePath)) as { loadLayerModels: Loader }).loadLayerModels;

test('a layer whose download fails leaves the others mounted, and reports its own error', async () => {
  const load = loadLayerModels();
  const seen: LayerModels[] = [];
  const result = await (await load)(
    ['male/young/skeleton', 'male/young/veins', 'male/young/skin'],
    async (key) => {
      if (key === 'male/young/veins') throw new Error('404');
      return `file:///${key}.glb`;
    },
    (m) => seen.push(m),
  );
  expect(result.urls).toEqual({ 'male/young/skeleton': 'file:///male/young/skeleton.glb', 'male/young/skin': 'file:///male/young/skin.glb' });
  expect(Object.keys(result.errors)).toEqual(['male/young/veins']);
  expect(result.errors['male/young/veins']).toContain('404');
  expect(seen).toHaveLength(3); // a change per layer settled
});

test('each layer is reported as soon as its own file is ready, not when all are', async () => {
  const load = await loadLayerModels();
  let release!: (uri: string) => void;
  const slow = new Promise<string>((resolve) => (release = resolve));
  const seen: LayerModels[] = [];
  const done = load(['male/young/skeleton', 'male/young/muscles'], (key) => (key === 'male/young/muscles' ? slow : Promise.resolve('file:///s.glb')), (m) => seen.push(m));
  await new Promise((r) => setTimeout(r, 0));
  expect(seen.at(-1)?.urls).toEqual({ 'male/young/skeleton': 'file:///s.glb' }); // muscles still downloading
  release('file:///m.glb');
  expect((await done).urls).toEqual({ 'male/young/skeleton': 'file:///s.glb', 'male/young/muscles': 'file:///m.glb' });
});

type ReadySystems = (systems: string[], sex: string, ageGroup: string, urls: Record<string, string>, bundled: string[]) => string[];
const readySystemsFn = async () => ((await import(/* @vite-ignore */ modulePath)) as { readySystems: ReadySystems }).readySystems;
const BUNDLED = ['male/young/skeleton', 'male/young/skin', 'male/young/muscles', 'male/young/veins', 'female/young/skeleton', 'female/young/muscles', 'female/young/skin', 'female/young/organs'];

test('a bundled layer that is still downloading or has failed is not passed to the viewer', async () => {
  const readySystems = await readySystemsFn();
  const urls = { 'male/young/skeleton': 'file:///s.glb', 'male/young/skin': 'file:///k.glb' };
  // muscles is still downloading, veins failed (neither is in urls)
  expect(readySystems(['skeleton', 'muscles', 'veins', 'skin'], 'male', 'young', urls, BUNDLED)).toEqual(['skeleton', 'skin']);
});

test('a layer the demo does not bundle goes to the viewer, which loads it or reports it (ruling C32)', async () => {
  const readySystems = await readySystemsFn();
  const urls = { 'male/young/skeleton': 'file:///s.glb' };
  // the female skeleton is bundled: held back until its file is ready, passed once it is
  expect(readySystems(['skeleton'], 'female', 'young', urls, BUNDLED)).toEqual([]);
  expect(readySystems(['skeleton'], 'female', 'young', { 'female/young/skeleton': 'file:///f.glb' }, BUNDLED)).toEqual(['skeleton']);
  expect(readySystems(['muscles'], 'female', 'young', urls, BUNDLED)).toEqual([]);
  expect(readySystems(['muscles'], 'female', 'young', { 'female/young/muscles': 'file:///fm.glb' }, BUNDLED)).toEqual(['muscles']);
  expect(readySystems(['skeleton', 'organs'], 'female', 'young', { 'female/young/skeleton': 'file:///f.glb' }, BUNDLED)).toEqual(['skeleton']); // organs held back
  // a layer left out of the bundle (here nervous and lymphatic) goes to the viewer, which loads or reports it
  expect(readySystems(['skeleton', 'nervous'], 'female', 'young', { 'female/young/skeleton': 'file:///f.glb' }, BUNDLED)).toEqual(['skeleton', 'nervous']);
  expect(readySystems(['skeleton', 'skin'], 'female', 'young', { 'female/young/skeleton': 'file:///f.glb' }, BUNDLED)).toEqual(['skeleton']); // skin held back
  expect(readySystems(['skeleton', 'nervous', 'lymphatic'], 'male', 'young', urls, BUNDLED)).toEqual(['skeleton', 'nervous', 'lymphatic']);
  expect(readySystems(['skeleton', 'muscles', 'nervous'], 'male', 'young', urls, BUNDLED)).toEqual(['skeleton', 'nervous']); // muscles held back
});

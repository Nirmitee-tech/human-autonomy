import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import { buildFmaIndex, loadFmaIndex } from '../src/fma.js';

const fixture = (n: string) => new URL(`./fixtures/${n}`, import.meta.url).pathname;
const hasCache = existsSync(new URL('../.cache/fma-owl', import.meta.url).pathname);

test('indexes label and direct is_a parents only', async () => {
  const idx = await buildFmaIndex(fixture('mini-fma.owl'));
  expect(idx.FMA24474).toEqual({ label: 'Right femur', isA: ['FMA9611'] });
  // subClassOf inside owl:Restriction (e.g. constitutional_part_of) is NOT an is_a parent
});

test('falls back to preferred_name and omits classes with no label', async () => {
  const idx = await buildFmaIndex(fixture('mini-fma.owl'));
  expect(idx.FMA9611).toEqual({ label: 'Femur', isA: ['FMA30325'] });
  expect(idx.FMA99999).toBeUndefined();
});

test.skipIf(!hasCache)('real FMA file', async () => {
  const idx = await loadFmaIndex();
  expect(Object.keys(idx).length).toBeGreaterThanOrEqual(104000);
  expect(idx.FMA24474).toEqual({ label: 'Right femur', isA: ['FMA9611'] });
  expect(idx.FMA23881?.label).toBe('Skeletal system');
}, 300_000);

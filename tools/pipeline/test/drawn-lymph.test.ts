import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { LYMPH } from '../src/drawn/lymph.js';
import { DRAWN_MODEL, drawnLayers } from '../src/drawn/prepare.js';
import { checkDrawn, drawnInputs, hasHers, hasHis, realBody } from './drawn-bodies.js';

afterEach(() => vi.restoreAllMocks());

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
test.skipIf(!hasHis)('his lymph vessels and nodes run out of bone and under his skin', async () => checkDrawn(LYMPH, await realBody('male')), 120_000);
test.skipIf(!hasHers)('her lymph vessels and nodes run out of her bones and under her skin', async () => checkDrawn(LYMPH, await realBody('female')), 120_000);

test.skipIf(!hasHis)('drawnLayers: draws once, then reads what it kept; a cut-short file is drawn again, the same', async () => {
  const said = vi.spyOn(console, 'log').mockImplementation(() => {});
  const cacheDir = mkdtempSync(join(tmpdir(), 'drawn-'));
  const file = join(cacheDir, 'lymphatic-male.bin');
  const from = await drawnInputs();
  const made = await drawnLayers({ ...from, cacheDir })('lymphatic', 'male');
  expect(said).toHaveBeenCalledTimes(1);
  expect(made.meshes.size).toBe(124);
  expect(made.models.get('drawn:thoracic-duct')).toEqual({ ...DRAWN_MODEL, sourceIds: ['drawn:thoracic-duct'] });
  expect(made.models.get('hubmap:VH_M_palatine_tonsil_R')).toEqual({
    dataset: 'HuBMAP VH_M Palatine Tonsil v1.2', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_M_palatine_tonsil_R'],
  });
  expect([...made.simplify!]).toEqual(['hubmap:VH_M_palatine_tonsil_R', 'hubmap:VH_M_palatine_tonsil_L']);

  const kept = readFileSync(file);
  const again = await drawnLayers({ ...from, cacheDir })('lymphatic', 'male');
  expect(said).toHaveBeenCalledTimes(1); // nothing drawn
  expect(again.meshes.get('drawn:thoracic-duct')).toEqual(made.meshes.get('drawn:thoracic-duct'));
  expect([...again.meshes.keys()]).toEqual([...made.meshes.keys()]);

  writeFileSync(file, kept.subarray(0, kept.length - 4));
  await drawnLayers({ ...from, cacheDir })('lymphatic', 'male');
  expect(said).toHaveBeenCalledTimes(2);
  expect(readFileSync(file).equals(kept)).toBe(true);
}, 120_000);

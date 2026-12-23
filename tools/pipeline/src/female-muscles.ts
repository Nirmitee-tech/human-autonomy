import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PartModel } from '../../../packages/human-body/src/core/types.js';
import { fetchSource, pinnedSha256 } from './fetch.js';
import type { Vec3 } from './glb.js';
import { buildLayerGlb, inspectLayerGlb, type LayerPart } from './layer-glb.js';
import { readPartMeshes } from './layer-input.js';
import { readMeshHeaders } from './obj.js';

/** The OBJ coordinates already carry the bone poses from the pinned skeleton export. */
export async function buildFemaleMuscles(
  rows: readonly { id: string; name: string }[],
  offset: Vec3,
  skeletonSha: string,
  settings: { ratio: number; error: number; lockBorder: boolean },
  budget: number,
) {
  const source = 'vhf-gluteals';
  const dir = await fetchSource(source);
  if ((await readFile(join(dir, 'skeleton.sha256'), 'utf8')).trim() !== skeletonSha) {
    throw new Error('female muscles were posed against a different skeleton export');
  }
  const headers = [...(await readMeshHeaders(dir)).values()];
  const byId = new Map(headers.map(h => [h.conceptId, h]));
  const models = new Map<string, PartModel>();
  const parts: LayerPart[] = [];
  for (const row of rows) {
    const h = byId.get(row.id);
    if (!h) continue;
    if (row.name !== h.name) throw new Error(`female muscle ${row.id}: expected ${row.name}, found ${h.name}`);
    parts.push({ id: row.id, meshes: await readPartMeshes(dir, [h.fileId]) });
    models.set(row.id, {
      dataset: 'VHF CT', method: 'ct-segmentation', licence: 'NLM Terms and Conditions',
      sourceIds: [`TotalSegmentator:${h.fileId}`],
    });
  }
  if (!parts.length || parts.length !== headers.length) throw new Error('female muscle source does not match the catalog');
  const glb = await buildLayerGlb(parts, { ...settings, layer: 'muscles', offset });
  if (glb.byteLength > budget) throw new Error(`female muscles GLB exceeds the ${budget}-byte budget`);
  const info = await inspectLayerGlb(glb);
  const report = {
    file: 'female/muscles.glb', source: { id: source, sha256: await pinnedSha256(source) },
    parts: info.parts.length, triangles: info.triangles, bytes: glb.byteLength,
  };
  return { models, glb, report };
}

// The two bodies the nerves and lymph vessels are drawn in, read from the downloaded sources, and the checks both layers'
// tests make in them.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { CURATION_DIR, loadCuration, readTable } from '../src/curation.js';
import { drawBody, herBody, hisBody, type DrawnBody } from '../src/drawn/bodies.js';
import type { DrawnSpec } from '../src/drawn/draw.js';
import type { DrawnInputs } from '../src/drawn/prepare.js';
import { readBodyMap } from '../src/female-map.js';
import { loadFemaleSkeleton } from '../src/female-source.js';
import { bp3dObjDir, fetchSource, sourceAvailable, type Source } from '../src/fetch.js';
import { LAYER_PART_COLUMNS } from '../src/layer-curation.js';
import { readPartMeshes } from '../src/layer-input.js';

const pinned = JSON.parse(readFileSync(new URL('../sources.json', import.meta.url), 'utf8')) as Record<string, Source>;
const cached = (id: string) => existsSync(new URL(`../.cache/${id}`, import.meta.url));
/** Whether the sources are there: BodyParts3D and HuBMAP's downloads for his body, and tools/female's skeleton for hers. */
export const hasHis = ['bp3d-isa-obj', 'hubmap-cord-male', 'hubmap-tonsil-male-right', 'hubmap-tonsil-male-left'].every(cached);
export const hasHers = hasHis && sourceAvailable('vhf-skeleton', pinned['vhf-skeleton']!);

const rows = (layer: string) =>
  readTable(readFileSync(join(CURATION_DIR, `${layer}-parts.csv`), 'utf8'), LAYER_PART_COLUMNS, `${layer}-parts.csv`).map((r) => ({ name: r.name, maleMeshIds: r.male_mesh_ids.split(' ').filter(Boolean) }));

/** What the build gives `drawnLayers`. */
export async function drawnInputs(): Promise<DrawnInputs> {
  const curation = loadCuration(CURATION_DIR);
  const objDir = await bp3dObjDir();
  const skeleton = await Promise.all(curation.parts.filter((p) => p.maleMeshIds.length > 0).map(async (p) => ({ id: p.id, meshes: await readPartMeshes(objDir, p.maleMeshIds) })));
  const [skin] = await readPartMeshes(objDir, ['FJ2810']);
  return { curation, objDir, skeleton, skin: skin!, organs: rows('organs'), vessels: [...rows('arteries'), ...rows('veins')], herSkeleton: () => loadFemaleSkeleton(curation, 0.0096) };
}

export async function realBody(sex: 'male' | 'female'): Promise<DrawnBody> {
  const from = await drawnInputs();
  const [medulla] = await readPartMeshes(from.objDir, [...from.organs.find((o) => o.name === 'Medulla oblongata')!.maleMeshIds]);
  const his = { ...from, medulla: medulla! };
  if (sex === 'male') return hisBody(his);
  const [skin] = await readPartMeshes(await fetchSource('vhf-skin'), ['skin']);
  return herBody(his, { skeleton: (await from.herSkeleton()).parts, skin: skin!, map: await readBodyMap(await fetchSource('vhf-body-map')) });
}

/**
 * Draws a layer in a body and checks it there: every line keeps out of the bones it is not written to run through, and
 * under the skin; so does every node; and a line that branches from another part starts on it.
 */
export function checkDrawn(specs: readonly DrawnSpec[], body: DrawnBody): void {
  const drawn = drawBody(specs, body);
  const wrong: string[] = [];
  for (const [name, { lines, beads }] of drawn) {
    for (const [i, l] of lines.entries()) {
      const radius = Math.max(...l.mm) / 1000;
      // The first and last few millimetres are inside the part a line joins.
      const free = l.points.slice(l.start ? 3 : 0, l.end ? -3 : undefined);
      const inBone = free.filter((p) => body.space.boneAt(p, l.inside) !== undefined).length;
      const outside = free.filter((p) => body.space.depth(p) < radius).length;
      if (inBone > 1) wrong.push(`${name}, line ${i}: ${inBone} of ${free.length} points in bone`);
      if (outside > 1) wrong.push(`${name}, line ${i}: ${outside} of ${free.length} points not under the skin`);
      if (l.points.some((p) => !p.every(Number.isFinite))) wrong.push(`${name}, line ${i}: not a number`);
    }
    for (const b of beads) if (body.space.depth(b.at) < b.mm / 1000) wrong.push(`${name}: a node not under the skin`);
    if (lines.length + beads.length === 0) wrong.push(`${name}: nothing drawn`);
  }
  expect(wrong).toEqual([]);
}

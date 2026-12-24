// Her muscles, organs, arteries, veins, nerves and lymph vessels (tools/female). Where her own data has a part, that is hers: the gluteal
// muscles from her CT, and from HuBMAP's female reference organs the lobes of her lungs, her reproductive organs,
// mammary glands and uterine vessels. The rest is his, simplified as in his own layer and carried onto her body by the
// map fitted to her bones, skin, muscle wall and CT organs (female-map.ts): the catalog calls those `template-fit`. Her
// nerves and lymph vessels are drawn along her own bones, and her spinal cord and tonsils are HuBMAP's (drawn/prepare.ts).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PartModel } from '../../../packages/human-body/src/core/types.js';
import { carryAll, readBodyMap, SkinBand, tuck, type BodyMap } from './female-map.js';
import { fetchSource, pinnedSha256, type SourceId } from './fetch.js';
import { isDrawnLayer, realSources } from './drawn/prepare.js';
import type { Vec3 } from './glb.js';
import { inspectLayerGlb, packLayerGlb, simplifyLayerParts, type LayerPart, type SimplifiedPart } from './layer-glb.js';
import { readPartMeshes, type RegisteredMeshes } from './layer-input.js';
import { isRegisteredMesh, type GeneratedLayerId, type LayerPartRow, type LayerRules } from './layer-rules.js';
import { readMeshHeaders } from './obj.js';

/** The layers built here; her skeleton and skin have modules of their own. */
export type FemaleLayerId = Exclude<GeneratedLayerId, 'skin'>;
export const isFemaleLayer = (layer: string): layer is FemaleLayerId => ['muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'].includes(layer);

const MAP: SourceId = 'vhf-body-map';
const PARTS: SourceId = 'vhf-parts';
const GLUTEALS: SourceId = 'vhf-gluteals';

/** How far outside her skin a carried part may start before it is tucked in: further, and the map is wrong (m). */
export const MAX_OUTSIDE_M = 0.02;

/** One of her own parts: its mesh (glTF space, before the offset) and model. */
interface OwnPart {
  name: string;
  part: LayerPart;
  model: PartModel;
}

export interface FemaleSources {
  map: BodyMap;
  skin: SkinBand;
  own: Record<FemaleLayerId, Map<string, OwnPart>>;
  /** Source id → pinned sha256, for the report. */
  pinned: Partial<Record<SourceId, string>>;
}

/** Her sources, each posed against the skeleton export `skeletonSha`. */
export async function readFemaleSources(skeletonSha: string): Promise<FemaleSources> {
  const ids = [MAP, PARTS, GLUTEALS, 'vhf-skin'] as const;
  const dirs = await Promise.all(ids.map((id) => fetchSource(id)));
  for (const [i, dir] of dirs.entries()) {
    if ((await readFile(join(dir, 'skeleton.sha256'), 'utf8')).trim() !== skeletonSha) {
      throw new Error(`${ids[i]} was posed against a different skeleton export: run tools/female again`);
    }
  }
  const [mapDir, partsDir, glutealsDir, skinDir] = dirs as [string, string, string, string];
  const own: FemaleSources['own'] = { muscles: new Map(), organs: new Map(), arteries: new Map(), veins: new Map(), nervous: new Map(), lymphatic: new Map() };
  for (const h of (await readMeshHeaders(glutealsDir)).values()) {
    own.muscles.set(h.conceptId, {
      name: h.name,
      part: { id: h.conceptId, meshes: await readPartMeshes(glutealsDir, [h.fileId]) },
      model: { dataset: 'VHF CT', method: 'ct-segmentation', licence: 'NLM Terms and Conditions', sourceIds: [`TotalSegmentator:${h.fileId}`] },
    });
  }
  for (const h of (await readMeshHeaders(partsDir)).values()) {
    const head = (await readFile(join(partsDir, `${h.fileId}.obj`), 'utf8')).slice(0, 2000);
    const layer = /^# Layer : (\w+)$/m.exec(head)?.[1] ?? '';
    const nodes = /^# Nodes : (.+)$/m.exec(head)?.[1]?.split(' ') ?? [];
    if (!isFemaleLayer(layer) || nodes.length === 0) throw new Error(`${PARTS}: ${h.fileId}.obj does not name its layer and HuBMAP nodes`);
    own[layer].set(h.conceptId, {
      name: h.name,
      // Already as small as it should be (tools/female's own.py).
      part: { id: h.conceptId, meshes: await readPartMeshes(partsDir, [h.fileId]), simplify: false },
      model: { dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: nodes },
    });
  }
  const real = (['nervous', 'lymphatic'] as const).flatMap((l) => realSources(l, 'female'));
  const pinned = Object.fromEntries(await Promise.all([...ids, ...real].map(async (id) => [id, await pinnedSha256(id)] as const)));
  return { map: await readBodyMap(mapDir), skin: new SkinBand(await readPartMeshes(skinDir, ['skin'])), own, pinned };
}

/** Her own parts of a drawn layer, from its meshes made in her body (drawn/prepare.ts). */
export function drawnParts(rows: readonly LayerPartRow[], hers: RegisteredMeshes): Map<string, OwnPart> {
  const own = new Map<string, OwnPart>();
  for (const row of rows) {
    const id = row.maleMeshIds.find(isRegisteredMesh);
    const mesh = id && hers.meshes.get(id);
    if (!id || !mesh) continue;
    own.set(row.id, { name: row.name, part: { id: row.id, meshes: [mesh], ...(hers.simplify?.has(id) ? {} : { simplify: false }) }, model: hers.models.get(id)! });
  }
  return own;
}

/** Her model of every part of a layer she has: her own, else his carried onto her; none for what only he has. */
export function femaleModels(layer: FemaleLayerId, rows: readonly LayerPartRow[], rules: Pick<LayerRules, 'notHers'>, sources: Pick<FemaleSources, 'own'>): Map<string, PartModel> {
  const own = sources.own[layer];
  const models = new Map<string, PartModel>();
  for (const row of rows) {
    const mine = own.get(row.id);
    if (mine) {
      if (mine.name !== row.name) throw new Error(`female ${layer} ${row.id}: expected ${row.name}, found ${mine.name}`);
      models.set(row.id, mine.model);
    } else if (row.maleMeshIds.length > 0 && !rules.notHers?.(row)) {
      if (!row.maleMeshIds.every((id) => id.startsWith('FJ'))) throw new Error(`female ${layer} ${row.id} (${row.name}): his is not a BodyParts3D part, and she has none`);
      models.set(row.id, { dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0', sourceIds: [...row.maleMeshIds] });
    }
  }
  const lost = [...own.keys()].filter((id) => !models.has(id));
  if (lost.length > 0) throw new Error(`female ${layer}: ${lost.join(', ')} not in the catalog`);
  return models;
}

export interface FemaleLayerReport {
  file: string;
  sources: Partial<Record<SourceId, string>>;
  parts: number;
  /** Parts from her own data, those drawn in her body (the nervous and lymphatic layers only), and his carried onto her. */
  own: number;
  drawn?: number;
  fitted: number;
  /** Parts of his she has no like for. */
  notHers: string[];
  triangles: number;
  bytes: number;
  /** The furthest any part lay outside her skin before it was tucked in (mm), and the part. */
  outsideSkin: { mm: number; part: string };
}

/**
 * One of her layers: `his` is his layer's simplified geometry (placed at `hisOffset`), `models` from `femaleModels`.
 * Throws over `budget`, and when a part lies further than MAX_OUTSIDE_M outside her skin.
 */
export async function buildFemaleLayer(
  layer: FemaleLayerId,
  rows: readonly LayerPartRow[],
  models: ReadonlyMap<string, PartModel>,
  his: readonly SimplifiedPart[],
  sources: FemaleSources,
  hisOffset: Vec3,
  offset: Vec3,
  settings: { ratio: number; error: number; lockBorder: boolean },
  budget: number,
): Promise<{ glb: Uint8Array; report: FemaleLayerReport }> {
  const own = sources.own[layer];
  const mine = new Map((await simplifyLayerParts([...own.values()].map((o) => o.part), { ...settings, layer, offset })).map((p) => [p.id, p]));
  const templates = his.filter((p) => models.has(p.id) && !own.has(p.id));
  const carried = await carryAll(layer, sources.map, sources.pinned[MAP]!, templates, hisOffset, offset);
  const given = new Map(templates.map((p, i) => [p.id, { id: p.id, indices: p.indices, ...carried[i]! }]));
  let worst = { mm: 0, part: '' };
  const parts = rows.filter((r) => models.has(r.id)).map((row): SimplifiedPart => {
    const part = mine.get(row.id) ?? given.get(row.id);
    if (!part) throw new Error(`female ${layer} ${row.id} (${row.name}) has no mesh`);
    const outside = tuck(part.positions, sources.skin, offset);
    if (outside > MAX_OUTSIDE_M) throw new Error(`female ${layer}: ${row.name} (${row.id}) lies ${(outside * 1000).toFixed(1)} mm outside her skin`);
    if (outside * 1000 > worst.mm) worst = { mm: Math.round(outside * 1e4) / 10, part: row.name };
    return part;
  });
  const glb = await packLayerGlb(parts, layer);
  if (glb.byteLength > budget) throw new Error(`female ${layer} GLB is ${glb.byteLength} bytes, over the ${budget}-byte budget`);
  const info = await inspectLayerGlb(glb);
  const used: SourceId[] = [MAP, 'vhf-skin', ...(layer === 'muscles' ? [GLUTEALS] : isDrawnLayer(layer) ? realSources(layer, 'female') : [PARTS])];
  const drawn = [...own.values()].filter((o) => o.model.method === 'drawn').length;
  const report: FemaleLayerReport = {
    file: `female/young/${layer}.glb`,
    sources: Object.fromEntries(used.map((id) => [id, sources.pinned[id]])),
    parts: parts.length,
    own: own.size - drawn,
    ...(drawn > 0 ? { drawn } : {}),
    fitted: parts.length - own.size,
    notHers: rows.filter((r) => !models.has(r.id)).map((r) => r.id),
    triangles: info.triangles,
    bytes: glb.byteLength,
    outsideSkin: worst,
  };
  return { glb, report };
}

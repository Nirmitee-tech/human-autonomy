import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PartModel } from '../../../packages/human-body/src/core/types.js';
import type { Curation } from './curation.js';
import type { FemaleSkeleton } from './female-source.js';
import { fetchSource, pinnedSha256 } from './fetch.js';
import { buildLayerGlb, inspectLayerGlb, type LayerPart } from './layer-glb.js';
import { readPartMeshes, splitContext } from './layer-input.js';
import { NEUTRAL_SUFFIX, type SplitContext } from './layer-rules.js';
import { splitSkin } from './skin/neutral-patch.js';
import { NEUTRAL_REGION_ID } from './skin/regions.js';

const SOURCE = 'vhf-skin';
/** Skin of the right and left foot: below her ankles the skin is his, scaled with her foot bones (tools/female). */
const HIS_FEET: ReadonlySet<string> = new Set(['FMA37835', 'FMA37836']);
/** How far her soles may lie from the floor her skeleton stands on (metres). */
const FLOOR_TOLERANCE_M = 0.006;

/** Her breastbone is one mesh to its tip: its bottom, not a xiphoid's, parts the chest from the abdomen. */
const XIPHOID = 'FMA7488';
const STERNUM_BODY = 'FMA7487';

const HERS: PartModel = { dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_F_skin'] };
const FITTED: PartModel = { dataset: 'BodyParts3D 4.0', method: 'template-fit', licence: 'CC BY 4.0', sourceIds: ['FJ2810'] };

/** Her skeleton as the skin's landmarks need it. */
export function femaleSkinContext(curation: Curation, skeleton: FemaleSkeleton): SplitContext {
  const bones = splitContext(curation, skeleton.parts);
  return { skeletonMesh: (id) => bones.skeletonMesh(id === XIPHOID ? STERNUM_BODY : id) };
}

/**
 * Her skin (tools/female's `skin` step, already in her skeleton's pose), cut into the same regions as his by her own
 * bones, with the neutral patch over the genital skin (spec §9.5a). She has no hair.
 */
export async function buildFemaleSkin(
  rows: readonly { id: string; name: string }[],
  curation: Curation,
  skeleton: FemaleSkeleton,
  skeletonSha: string,
  settings: { ratio: number; error: number; lockBorder: boolean },
  budget: number,
) {
  const dir = await fetchSource(SOURCE);
  if ((await readFile(join(dir, 'skeleton.sha256'), 'utf8')).trim() !== skeletonSha) {
    throw new Error('the female skin was posed against a different skeleton export');
  }
  const [mesh] = await readPartMeshes(dir, ['skin']);
  const pieces = splitSkin(mesh!, femaleSkinContext(curation, skeleton), 'female');
  const parts: LayerPart[] = [];
  const models = new Map<string, PartModel>();
  for (const { id, name } of rows) {
    const piece = pieces.get(id);
    if (!piece) continue;
    if (piece.name !== name) throw new Error(`female skin ${id}: expected ${name}, found ${piece.name}`);
    if (!piece.indices.length) throw new Error(`female skin: the split left ${name} (${id}) empty`);
    parts.push({ id, meshes: [piece] });
    models.set(id, HIS_FEET.has(id) ? FITTED : HERS);
  }
  const neutral = `${NEUTRAL_REGION_ID}${NEUTRAL_SUFFIX}`;
  parts.push({ id: neutral, meshes: [pieces.get(neutral)!] });
  if (parts.length !== pieces.size) throw new Error('the female skin\'s pieces do not match the catalog');

  const glb = await buildLayerGlb(parts, { ...settings, layer: 'skin', offset: skeleton.offset });
  if (glb.byteLength > budget) throw new Error(`female skin GLB is ${glb.byteLength} bytes, over the ${budget}-byte budget`);
  const info = await inspectLayerGlb(glb);
  const sole = info.bounds.min[1];
  if (Math.abs(sole) > FLOOR_TOLERANCE_M) throw new Error(`her soles are ${(sole * 1000).toFixed(1)} mm from the floor`);
  const report = {
    file: 'female/young/skin.glb', source: { id: SOURCE, sha256: await pinnedSha256(SOURCE) },
    parts: models.size, triangles: info.triangles, bytes: glb.byteLength,
    heightM: Math.round((info.bounds.max[1] - sole) * 1e4) / 1e4, bounds: info.bounds,
  };
  return { models, glb, report };
}

// What the build needs of one layer (spec §9.3, §9.6): its rows, its GLB parts and its catalog. A generated layer's
// meshes are read here, and a mesh several of its parts share is cut by the rules' split.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CatalogData, PartModel } from '../../../packages/human-body/src/core/types.js';
import { toYUpMeters, toYUpNormals } from './coords.js';
import type { Curation } from './curation.js';
import type { GeneratedLayer } from './generate.js';
import { mergeMeshes } from './glb.js';
import { assembleLayerCatalog, type PartText, type RegisteredModels } from './layer-catalog.js';
import type { Override } from './layer-curation.js';
import type { LayerPart } from './layer-glb.js';
import type { LungsReport } from './lungs/prepare.js';
import {
  isRegisteredMesh,
  NEUTRAL_SUFFIX,
  type Exclusion,
  type GeneratedLayerId,
  type LayerPartRow,
  type LayerRules,
  type MissingPart,
  type SplitContext,
  repeatedMesh,
} from './layer-rules.js';
import { parseObj, type ObjMesh } from './obj.js';

/** The source meshes, in glTF space (metres, Y-up), before the placement offset. */
export async function readPartMeshes(objDir: string, meshIds: string[]): Promise<ObjMesh[]> {
  return Promise.all(
    meshIds.map(async (id) => {
      const m = parseObj(await readFile(join(objDir, `${id}.obj`), 'utf8'));
      if (m.fileId !== id) throw new Error(`${id}.obj: header says File ID ${m.fileId}`);
      return { ...m, positions: toYUpMeters(m.positions), normals: toYUpNormals(m.normals) };
    }),
  );
}

/** The part a `<partId>~neutral` table entry stands in for; undefined for any other id. */
export const variantBase = (id: string): string | undefined => (id.endsWith(NEUTRAL_SUFFIX) ? id.slice(0, -NEUTRAL_SUFFIX.length) : undefined);

/**
 * The GLB parts of a generated layer: its parts with meshes, in `rows` order, then the variant entries
 * (`<partId>~neutral`). A mesh several parts share is cut once by the rules' `split`: each sharing part gets its
 * non-empty piece, and a `~neutral` piece becomes its own entry. `meshes` holds every mesh the rows list, in glTF
 * space before the offset.
 */
export function splitLayerParts(
  rows: LayerPartRow[],
  meshes: Map<string, ObjMesh>,
  split: LayerRules['split'],
  ctx: SplitContext,
): LayerPart[] {
  const meshOf = (id: string): ObjMesh => {
    const mesh = meshes.get(id);
    if (!mesh) throw new Error(`mesh ${id} was not read`);
    return mesh;
  };
  const repeated = repeatedMesh(rows);
  if (repeated) throw new Error(repeated);
  const holders = new Map<string, string[]>();
  for (const r of rows) for (const id of r.maleMeshIds) holders.set(id, [...(holders.get(id) ?? []), r.id]);

  /** Shared mesh id → its pieces by key. */
  const pieces = new Map<string, Map<string, ObjMesh>>();
  for (const [meshId, ids] of holders) {
    if (ids.length < 2) continue;
    if (!split) throw new Error(`mesh ${meshId} is in parts ${ids.join(', ')}, but the rules define no split`);
    const cut = split(meshId, meshOf(meshId), ctx);
    for (const key of cut.keys()) {
      if (!ids.includes(variantBase(key) ?? key)) {
        throw new Error(
          `${meshId}: split returned "${key}", which is neither a part sharing the mesh (${ids.join(', ')}) nor the ${NEUTRAL_SUFFIX} variant of one`,
        );
      }
    }
    for (const key of [...ids, ...[...cut.keys()].filter((k) => variantBase(k) !== undefined)]) {
      if (!cut.get(key)?.indices.length) throw new Error(`${meshId}: split left ${key} empty`);
    }
    pieces.set(meshId, cut);
  }

  const parts: LayerPart[] = rows
    .filter((r) => r.maleMeshIds.length > 0)
    .map((r) => ({ id: r.id, meshes: r.maleMeshIds.map((m) => pieces.get(m)?.get(r.id) ?? meshOf(m)) }));
  const variants = new Map<string, ObjMesh[]>();
  for (const r of rows) {
    const id = `${r.id}${NEUTRAL_SUFFIX}`;
    for (const m of r.maleMeshIds) {
      const piece = pieces.get(m)?.get(id);
      if (piece) variants.set(id, [...(variants.get(id) ?? []), piece]);
    }
  }
  return [...parts, ...[...variants].map(([id, ms]) => ({ id, meshes: ms }))];
}

/** `SplitContext` over the skeleton meshes the build has read (glTF space, before the offset); merged once per part. */
export function splitContext(curation: Curation, skeletonParts: LayerPart[]): SplitContext {
  const parts = new Map(skeletonParts.map((p) => [p.id, p]));
  const names = new Map(curation.parts.map((p) => [p.id, p.name]));
  const merged = new Map<string, ObjMesh>();
  return {
    skeletonMesh(partId) {
      const part = parts.get(partId);
      if (!part) throw new Error(`skeletonMesh: ${partId} is not a modelled skeleton part`);
      let mesh = merged.get(partId);
      if (!mesh) {
        const fileId = part.meshes.map((m) => m.fileId).join('+');
        mesh = { fileId, conceptId: partId, name: names.get(partId)!, ...mergeMeshes(part.meshes, [0, 0, 0]) };
        merged.set(partId, mesh);
      }
      return mesh;
    },
  };
}

/** A generated layer's report section: what its rules excluded and the overrides applied. */
export interface GenerationRecord {
  excluded: Exclusion[];
  overrides: Override[];
}

/** What the build needs of one layer, whether hand-curated (the skeleton) or generated from rules. */
export interface LayerInput {
  /** Every part of the layer, in catalog order; `dropDescription` and `dropSynonyms` from a generated layer's overrides. */
  rows: { id: string; name: string; maleMeshIds: string[]; dropDescription?: true; dropSynonyms?: true }[];
  /** The GLB part table: the parts with meshes, in `rows` order, then any variant entries. */
  glbParts: LayerPart[];
  catalog(textOf: (id: string) => PartText): CatalogData;
  curationWarnings: number;
  /** Generated layers only: what the rules excluded and the overrides applied. */
  generation?: GenerationRecord;
  /** The organs only: the lungs' gates and fit (spec §9.4), for the report. */
  lungs?: LungsReport;
  /** Generated layers only: parts the source has no mesh for (LayerRules.missing). */
  missing?: readonly MissingPart[];
}

/** A layer's registered meshes (`isRegisteredMesh`), in the body (glTF space, before the offset), and their models. */
export interface RegisteredMeshes {
  meshes: ReadonlyMap<string, ObjMesh>;
  models: RegisteredModels;
  /** Those to simplify with the layer's settings; the others are written as given. */
  simplify?: ReadonlySet<string>;
}

/**
 * A generated layer from its proposal (already regenerated and checked fresh): its meshes read and split. Registered
 * meshes come from `registered`, not the OBJ files; a part made of one is written as given (not simplified, spec §9.4)
 * unless `registered.simplify` names it.
 */
export async function generatedInput(
  layer: GeneratedLayerId,
  generated: GeneratedLayer | undefined,
  rules: LayerRules | undefined,
  objDir: string,
  ctx: SplitContext,
  registered?: RegisteredMeshes,
  female?: ReadonlyMap<string, PartModel>,
): Promise<LayerInput> {
  if (!generated || !rules) throw new Error(`${layer} has no rules (LAYER_RULES): nothing to build`);
  const { proposal } = generated;
  const all = [...new Set(proposal.parts.flatMap((p) => p.maleMeshIds))];
  const ids = all.filter((id) => !isRegisteredMesh(id));
  const read = await readPartMeshes(objDir, ids);
  const meshes = new Map(ids.map((id, i) => [id, read[i]!]));
  for (const id of all.filter(isRegisteredMesh)) {
    const mesh = registered?.meshes.get(id);
    if (!mesh) throw new Error(`${layer}: no fitted mesh for the registered mesh ${id}`);
    meshes.set(id, mesh);
  }
  const unsimplified = new Set(proposal.parts.filter((p) => p.maleMeshIds.length > 0 && p.maleMeshIds.every((id) => isRegisteredMesh(id) && !registered?.simplify?.has(id))).map((p) => p.id));
  const glbParts = splitLayerParts(proposal.parts, meshes, rules.split?.bind(rules), ctx).map((p) =>
    unsimplified.has(p.id) ? { ...p, simplify: false as const } : p,
  );
  return {
    rows: proposal.parts,
    glbParts,
    catalog: (textOf) => assembleLayerCatalog(layer, proposal, textOf, rules.palette, registered?.models, female),
    curationWarnings: 0,
    generation: { excluded: proposal.excluded, overrides: generated.overrides },
    ...(rules.missing?.length ? { missing: rules.missing } : {}),
  };
}

// The catalog data of a layer (spec §9.2, §9.3): parts and groups with their FMA lineage, text, and the layer's
// model entries for both sexes. The skeleton's comes from its
// hand-curated CSVs (build.ts assembleCatalog), a generated layer's from its proposal; both go through
// assembleSystemCatalog.
import type { BodyGroup, BodyPart, CatalogData, ModelInfo, PartModel } from '../../../packages/human-body/src/core/types.js';
import { AGED } from './ages/build.js';
import { isAdultOnly } from './ages/parts.js';
import type { GroupRow } from './curation.js';
import type { LayerId } from './layer-glb.js';
import { isRegisteredMesh, NEUTRAL_SUFFIX, type GeneratedLayerId, type Proposal } from './layer-rules.js';

export interface PartText {
  description?: string;
  synonyms: string[];
}

/** What a catalog part needs from a curation or proposal row. */
export interface CatalogPartRow {
  id: string;
  name: string;
  kind: BodyPart['kind'];
  side: BodyPart['side'];
  region: string;
  groupId: string;
  maleMeshIds: string[];
  sensitive?: boolean;
  /** Present in a body but not in the standard 206 (the female's sixth lumbar vertebra and its disc). */
  variant?: boolean;
}

const MALE_MODEL = { dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0' } as const;

/** The female model's age (spec §9.8): the Visible Human Female donor was 59. The male's, BodyParts3D's, is 30. */
const FEMALE_REPRESENTS_AGE = 59;
const MALE_REPRESENTS_AGE = 30;

/** Registered mesh id (`isRegisteredMesh`) → the model of the part made of it. */
export type RegisteredModels = ReadonlyMap<string, PartModel>;

/** A modelled part's male model: BodyParts3D's, its sources the part's meshes; or, for a part on a registered mesh, that mesh's (`registered`). */
function maleModel(p: CatalogPartRow, registered: RegisteredModels): PartModel {
  const own = p.maleMeshIds.filter(isRegisteredMesh);
  if (own.length === 0) return { ...MALE_MODEL, sourceIds: [...p.maleMeshIds] };
  if (p.maleMeshIds.length > 1) throw new Error(`${p.id}: a part on a registered mesh has that mesh alone, not ${p.maleMeshIds.join(', ')}`);
  const model = registered.get(own[0]!);
  if (!model?.sourceIds.length) throw new Error(`${p.id}: no source for ${own[0]}`);
  return { ...model, sourceIds: [...model.sourceIds] };
}

/**
 * Builds a layer's catalog: each part's path is its group lineage, each group lists its child groups then its
 * parts, and parts with meshes get a male model (BodyParts3D's, or for a part on a registered mesh the one
 * `registered` gives). `textOf` supplies descriptions and synonyms per part. With `female` (her
 * model per part), the parts she has get a female model and the catalog lists her model file.
 */
export function assembleSystemCatalog(
  system: LayerId,
  rows: CatalogPartRow[],
  groupRows: GroupRow[],
  textOf: (id: string) => PartText,
  palette: Readonly<Record<string, string>> = {},
  registered: RegisteredModels = new Map(),
  female?: ReadonlyMap<string, PartModel>,
): CatalogData {
  const rowIds = new Set(rows.map((p) => p.id));
  for (const id of female?.keys() ?? []) if (!rowIds.has(id)) throw new Error(`female model for ${id}, which is not a part of the ${system}`);
  const parentOf = new Map(groupRows.map((g) => [g.id, g.parentId]));
  /** Group IDs from the root down to `id`, inclusive. */
  const lineage = (id: string): string[] => {
    const chain: string[] = [];
    for (let cur: string | null = id; cur !== null; cur = parentOf.get(cur) ?? null) {
      if (!parentOf.has(cur)) throw new Error(`unknown group ${cur}`);
      if (chain.includes(cur)) throw new Error(`group cycle at ${cur}`);
      chain.push(cur);
    }
    return chain.reverse();
  };

  const parts = rows.map((p): BodyPart => {
    const { description, synonyms } = textOf(p.id);
    const path = lineage(p.groupId);
    // The part's own id first (a part directly under the root, such as the Spleen, is a palette key), then the nearest
    // group (deepest on the path) with a palette entry (ruling C7).
    let defaultColor: string | undefined = palette[p.id];
    for (let i = path.length - 1; i >= 0 && defaultColor === undefined; i--) defaultColor = palette[path[i]!];
    return {
      id: p.id,
      name: p.name,
      system,
      kind: p.kind,
      side: p.side,
      region: p.region,
      path,
      ...(defaultColor !== undefined ? { defaultColor } : {}),
      ...(p.sensitive ? { sensitive: true as const } : {}),
      ...(isAdultOnly(p.id) ? { adultOnly: true as const } : {}),
      models: {
        ...(p.maleMeshIds.length > 0 ? { male: maleModel(p, registered) } : {}),
        ...(female?.has(p.id) ? { female: female.get(p.id)! } : {}),
      },
      ...(p.variant ? { variant: true } : {}),
      ...(description ? { description } : {}),
      ...(synonyms.length > 0 ? { synonyms: [...synonyms] } : {}),
    };
  });

  const groups = groupRows.map(
    (g): BodyGroup => ({
      id: g.id,
      name: g.name,
      system,
      path: g.parentId === null ? [] : lineage(g.parentId),
      childIds: [...groupRows.filter((x) => x.parentId === g.id).map((x) => x.id), ...rows.filter((p) => p.groupId === g.id).map((p) => p.id)],
    }),
  );

  const models: ModelInfo[] = [{ sex: 'male', ageGroup: 'young', system, file: `male/young/${system}.glb`, representsAge: MALE_REPRESENTS_AGE }];
  if (female) models.push({ sex: 'female', ageGroup: 'young', system, file: `female/young/${system}.glb`, representsAge: FEMALE_REPRESENTS_AGE });
  for (const { group, age } of AGED) {
    for (const { sex } of [...models].filter((m) => m.ageGroup === 'young')) {
      models.push({ sex, ageGroup: group, system, file: `${sex}/${group}/${system}.glb`, representsAge: age, reshapedFrom: 'young' });
    }
  }
  return { version: 1, parts, groups, models };
}

/**
 * The catalog of a generated layer, from its proposal (after overrides). Variant pieces (`<partId>~neutral`) are
 * GLB table entries only: the catalog lists the part they stand in for. `registered` gives the models of the
 * registered meshes the proposal lists.
 */
export function assembleLayerCatalog(
  layer: GeneratedLayerId,
  p: Proposal,
  textOf: (id: string) => PartText,
  palette?: Readonly<Record<string, string>>,
  registered?: RegisteredModels,
  female?: ReadonlyMap<string, PartModel>,
): CatalogData {
  for (const part of p.parts) {
    if (part.id.endsWith(NEUTRAL_SUFFIX)) throw new Error(`${part.id}: a ${NEUTRAL_SUFFIX} variant is a piece of a split mesh, not a part`);
  }
  return assembleSystemCatalog(layer, p.parts, p.groups, textOf, palette, registered, female);
}

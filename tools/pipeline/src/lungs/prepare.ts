// The lungs for the build (spec §9.4, Task 6): the fitted HuBMAP lobes, from the cache when their inputs are unchanged
// (ruling C19) or fitted afresh, and the lung gates run on them every time. A failing gate throws, so the build
// writes nothing.
import type { PartModel } from '../../../../packages/human-body/src/core/types.js';
import type { Vec3 } from '../glb.js';
import { fetchSource, pinnedSha256 } from '../fetch.js';
import { HUBMAP_MESH_PREFIX, isRegisteredMesh } from '../layer-rules.js';
import { scanMeshes } from '../mesh-hash.js';
import type { ObjMesh } from '../obj.js';
import { LUNG_FIT_CACHE, lungFitKey, readLungFitCache, writeLungFitCache, type FittedLungs } from './cache.js';
import { checkLungs, gateFailures, LUNG_GATES, type LungCheck, type LungCheckInput, type LungGates } from './checks.js';
import { fitLungs, rotationDegrees } from './fit.js';
import { LOBE_NODES, readHubmapLung, type LungSide } from './hubmap.js';
import { lungInputMeshIds, lungInputParts, readLungInputs, type LungSourceRows } from './inputs.js';

export interface PrepareLungsOptions {
  /** The BodyParts3D OBJ directory. */
  objDir: string;
  /** The layers' rows the inputs are picked from (`lungInputParts`). */
  rows: LungSourceRows;
  /** Where the fitted lobes are cached (default LUNG_FIT_CACHE). */
  cachePath?: string;
  /** Where the input meshes' content hashes are cached (default: mesh-hash.ts's cache). */
  meshHashCachePath?: string;
  /** Test hook: replaces the gates' thresholds (LUNG_GATES). */
  gates?: LungGates;
  /** Test hook: the fit on a cache miss (default: HuBMAP's lung, read and fitted by `fitLungs`). */
  fit?: (trees: ReadonlyMap<string, ObjMesh[]>, input: LungCheckInput) => Promise<FittedLungs>;
}

export interface PreparedLungs extends FittedLungs {
  /** The gates on the lobes, per side (right, then left); all pass, or `prepareLungs` throws. */
  checks: LungCheck[];
  /** The thresholds the checks were held to. */
  gates: LungGates;
  /** The HuBMAP lung's pinned sha256 (part of the key). */
  hubmapSha256: string;
  key: string;
  /** Whether the lobes came from the cache. */
  cached: boolean;
}

/** The default fit: HuBMAP's male lung, its lobes fitted into the body by `fitLungs`. */
async function fitHubmap(trees: ReadonlyMap<string, ObjMesh[]>, input: LungCheckInput): Promise<FittedLungs> {
  const lung = await readHubmapLung(await fetchSource('hubmap-lung-male'));
  const { lobes, fits } = fitLungs(lung, trees, input);
  return { lobes, fits, sourceIds: new Map([...lung.lobes].map(([id, l]) => [id, l.sourceIds])) };
}

/**
 * The fitted lobes and their gates. Reads the inputs, keys them, and takes the lobes from the cache on a hit, or fits
 * them and caches them on a miss; then runs the gates, and throws (`lung gates fail …`) if any fails.
 */
export async function prepareLungs(o: PrepareLungsOptions): Promise<PreparedLungs> {
  const parts = lungInputParts(o.rows);
  const { hashes } = await scanMeshes(o.objDir, lungInputMeshIds(parts), o.meshHashCachePath ? { cachePath: o.meshHashCachePath } : {});
  const hubmapSha256 = await pinnedSha256('hubmap-lung-male');
  const key = lungFitKey({ hubmapSha256, parts, hashes });
  const { trees, input } = await readLungInputs(o.objDir, parts);
  const cachePath = o.cachePath ?? LUNG_FIT_CACHE;

  let fitted = await readLungFitCache(cachePath, key);
  const cached = fitted !== undefined;
  if (!fitted) {
    console.log('lungs: fitting the HuBMAP lobes (no cached fit for these inputs)');
    fitted = await (o.fit ?? fitHubmap)(trees, input);
    await writeLungFitCache(cachePath, key, fitted);
  }

  const gates = o.gates ?? LUNG_GATES;
  const checks = checkLungs(fitted.lobes, input, gates);
  const failures = gateFailures(checks, gates);
  if (failures) throw new Error(`lung gates fail (spec §9.4): ${failures}`);
  return { ...fitted, checks, gates, hubmapSha256, key, cached };
}

// ---------------------------------------------------------------- what the build takes from the lungs

/** A lobe's model (spec §9.4): HuBMAP's male lung, moved, rotated and scaled into our body. */
export const HUBMAP_LUNG_MODEL = { dataset: 'HuBMAP VH_M Lung v1.4', method: 'registered-mesh', licence: 'CC BY 4.0' } as const;

/**
 * The meshes of the organs' registered ids: `hubmap:<lobe node>` is that lobe, fitted (glTF space, before the offset),
 * its model's sources the HuBMAP nodes merged into it. Each id must be on its own lobe's part (`LOBE_NODES`).
 */
export function lobeMeshes(
  rows: readonly { id: string; maleMeshIds: readonly string[] }[],
  lungs: Pick<FittedLungs, 'lobes' | 'sourceIds'>,
): { meshes: Map<string, ObjMesh>; models: Map<string, PartModel> } {
  const meshes = new Map<string, ObjMesh>();
  const models = new Map<string, PartModel>();
  for (const r of rows) {
    for (const id of r.maleMeshIds.filter(isRegisteredMesh)) {
      const node = (LOBE_NODES as Record<string, string>)[r.id];
      if (id !== `${HUBMAP_MESH_PREFIX}${node}`) throw new Error(`part ${r.id} lists ${id}, which is not its lobe's HuBMAP node (LOBE_NODES)`);
      const mesh = lungs.lobes.get(r.id);
      const sourceIds = lungs.sourceIds.get(r.id);
      if (!mesh || !sourceIds) throw new Error(`no fitted lobe ${r.id} for ${id}`);
      meshes.set(id, mesh);
      models.set(id, { ...HUBMAP_LUNG_MODEL, sourceIds });
    }
  }
  return { meshes, models };
}

/** The report's `lungs` section (spec §9.4): the source, the gates and their numbers, the fit per side, the lobes. */
export interface LungsReport {
  source: { id: 'hubmap-lung-male'; dataset: 'HuBMAP VH_M Lung v1.4'; sha256: string };
  gates: LungGates;
  /** Right, then left: the airway fraction inside the side's lobes; the deepest rib, heart-wall and diaphragm point (m). */
  checks: LungCheck[];
  /**
   * Ruling C14, per side: the rigid pose from the airways (its angle, move and residual); the factor along glTF x, y,
   * z and the move (m) about the side's airway hilum; the warp (largest displacement and support radius, m).
   */
  fit: Record<
    LungSide,
    {
      pairs: number;
      poseRotationDeg: number;
      poseTranslationM: Vec3;
      poseRmsM: number;
      axisScale: Vec3;
      axisShiftM: Vec3;
      warp: { maxDisplacementM: number; radiusM: number; rounds: number; centres: number; flipped: number };
    }
  >;
  /** Each lobe: the HuBMAP nodes merged into it, and its triangles and vertices as shipped (not simplified). */
  lobes: { id: string; sourceIds: string[]; triangles: number; vertices: number }[];
}

const round = (v: number, digits: number) => Number(v.toFixed(digits));
const roundVec = (v: readonly number[], digits: number) => v.map((x) => round(x, digits)) as Vec3;

export function lungsReport(lungs: PreparedLungs): LungsReport {
  const side = (s: LungSide): LungsReport['fit'][LungSide] => {
    const f = lungs.fits[s];
    return {
      pairs: f.pairs,
      poseRotationDeg: round(rotationDegrees(f.pose), 2),
      poseTranslationM: roundVec(f.pose.translation, 4),
      poseRmsM: round(f.poseRms, 4),
      axisScale: roundVec(f.axisScale, 4),
      axisShiftM: roundVec(f.axisShift, 4),
      warp: { maxDisplacementM: round(f.warp.maxDisplacement, 4), radiusM: f.warp.radius, rounds: f.warp.rounds, centres: f.warp.centres, flipped: f.warp.flipped },
    };
  };
  return {
    source: { id: 'hubmap-lung-male', dataset: 'HuBMAP VH_M Lung v1.4', sha256: lungs.hubmapSha256 },
    gates: { airwayInside: lungs.gates.airwayInside, penetration: lungs.gates.penetration },
    checks: lungs.checks.map((c) => ({
      side: c.side, airwayInside: round(c.airwayInside, 4), ribs: round(c.ribs, 5), heart: round(c.heart, 5), diaphragm: round(c.diaphragm, 5), pass: c.pass,
    })),
    fit: { right: side('right'), left: side('left') },
    lobes: [...lungs.lobes].map(([id, m]) => ({ id, sourceIds: lungs.sourceIds.get(id)!, triangles: m.indices.length / 3, vertices: m.positions.length / 3 })),
  };
}

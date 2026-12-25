import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { AgeGroup, CatalogData, PartModel, Sex } from '../../../packages/human-body/src/core/types.js';
import { AGED, buildAgedLayer, type AgedLayerReport } from './ages/build.js';
import { markGrowing, modelsWithPieces, pieceText, withPieces } from './ages/growing-catalog.js';
import { placement, SKIN_MESH_ID, type Box3 } from './coords.js';
import { CURATION_DIR, loadCuration, validateCuration, type Curation } from './curation.js';
import { drawnLayers, isDrawnLayer } from './drawn/prepare.js';
import { bp3dObjDir, pinnedSha256 } from './fetch.js';
import { buildFemaleLayer, drawnParts, femaleModels, isFemaleLayer, readFemaleSources, type FemaleLayerId, type FemaleLayerReport, type FemaleSources } from './female-layers.js';
import { buildFemaleSkin } from './female-skin.js';
import { FEMALE_SOURCE_ID, loadFemaleSkeleton, MALE_HEEL_IDS, soleThickness, type FemaleSkeleton } from './female-source.js';
import { loadFmaIndex } from './fma.js';
import { assembleSystemCatalog, type PartText } from './layer-catalog.js';
import { generatedInput, readPartMeshes, splitContext, variantBase, type GenerationRecord, type LayerInput, type RegisteredMeshes } from './layer-input.js';
import { ALL_LAYERS, GENERATED_LAYERS, isRegisteredMesh, NEUTRAL_SUFFIX, type GeneratedLayerId, type LayerRules } from './layer-rules.js';
import { LUNG_GATES, type LungGates } from './lungs/checks.js';
import { lobeMeshes, lungsReport, prepareLungs, type LungsReport } from './lungs/prepare.js';
import { assignmentSummary, generateFromSources, generationErrors, type AssignmentSummary } from './generate.js';
import type { GlbBounds, Vec3 } from './glb.js';
import { buildLayerGlb, inspectLayerGlb, packLayerGlb, simplifyLayerParts, type LayerGlbInfo, type LayerId, type LayerPart, type SimplifiedPart } from './layer-glb.js';
import { removeSpecks, weldByPosition, type SpeckSettings } from './mesh-cleanup.js';
import { readMeshHeaders } from './obj.js';
import { LAYER_RULES } from './rules/index.js';
import { loadTextSources, partText } from './text.js';

export type { PartText } from './layer-catalog.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_DIR = resolve(ROOT, '..', '..', 'packages', 'human-body');

/** A typed TypeScript module, not JSON: the built package then loads in plain Node (no JSON import attributes). */
const DATA_DIR = join(PACKAGE_DIR, 'src', 'data');
export const catalogPath = (layer: LayerId) => join(DATA_DIR, `${layer}.ts`);
export const REPORT_PATH = join(ROOT, 'out', 'report.json');
/** The bodies built here from their sources are the adults, `young`; the other age groups' are reshaped from them (ages/). */
export const glbPath = (suffix: string, layer: LayerId = 'skeleton', sex: Sex = 'male', group: AgeGroup = 'young') => join(PACKAGE_DIR, 'assets', sex, group, `${layer}${suffix}.glb`);

/** The layers the pipeline builds; later plans append to it. */
export const BUILT_LAYERS: LayerId[] = ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'];
/** Every built layer's box lies within the skin's box grown by this much (metres) on each side (spec §9.4). */
export const BOUNDS_MARGIN_M = 0.01;
/**
 * The build fails when a layer's GLB is larger. Compressed sizes, each a little above what its two bodies need (a third
 * of the uncompressed sizes that LAYER_BUILD_SETTINGS was tuned to).
 */
export const GLB_BUDGET_BYTES: Record<LayerId, number> = {
  skeleton: 1_900_000,
  skin: 600_000,
  muscles: 3_100_000,
  organs: 3_000_000,
  arteries: 1_800_000,
  veins: 1_300_000,
  nervous: 1_100_000,
  lymphatic: 500_000,
};
/** All `src/data/*.ts` together, gzipped. The build fails above it: lazy descriptions would change the API. */
export const CATALOG_GZIP_BUDGET_BYTES = 350_000;

export interface LayerBuildSettings {
  /** Target fraction of triangles to keep per part; most parts stop earlier, at the error bound. */
  ratio: number;
  /** Maximum simplification error, relative to each part's size. */
  error: number;
  /** Keep parts' open borders through simplification, so parts cut from one surface meet without cracks. */
  lockBorder: boolean;
  /**
   * Weld each source mesh by position before simplifying (mesh-cleanup.ts): the copies of a vertex that BodyParts3D
   * makes along creases otherwise stop the simplifier. Creases within WELD_CREASE_ANGLE_DEG are then shaded smooth;
   * sharper folds, such as a thin muscle's knife-edge rim, stay split.
   */
  weld?: true;
  /** Remove specks from each part before simplifying (mesh-cleanup.ts), so that none stretches the part's box. */
  specks?: SpeckSettings;
}

/**
 * Muscle specks. Some muscle meshes carry pieces of 2 to 34 triangles and under 1.3 mm across, 9 mm to 11 cm from the
 * rest of their part (the right sternocleidomastoid has one across the midline, 11 cm away); focus would frame them
 * with the muscle. Real small pieces of a muscle lie within 7.5 mm of its larger pieces (the flexor digitorum
 * profundus has two), so 8 mm separates the two.
 */
export const MUSCLE_SPECKS: SpeckSettings = { maxTriangles: 50, minGapM: 0.008 };

/**
 * Simplification per layer (spec §9.6), tuned to the layers' budgets before the models were
 * compressed (5 MB for the skeleton, arteries and veins, 2 MB for the skin, 8 MB for the muscles and organs); every size
 * below is an uncompressed one, about three times the file's. `--layer <id> --ratio … --error …` overrides
 * one layer's ratio and error for a run.
 */
export const LAYER_BUILD_SETTINGS: Record<LayerId, LayerBuildSettings> = {
  // 0.15 (Phase 1: 0.22) keeps the chunked skeleton layer, with its per-vertex part index, inside the 5 MB budget;
  // the 0.2% error bound is Phase 1's.
  skeleton: { ratio: 0.15, error: 0.002, lockBorder: false },
  // The skin's regions are cut from one surface, so they lock their borders to stay crack-free. At 0.2% error the
  // face and palms show faceted shading; at 0.1% they are smooth and the layer is 1.4 MB (budget 2 MB) in one chunk.
  // Every skin part stops at the error bound, so the ratio never binds.
  skin: { ratio: 0.15, error: 0.001, lockBorder: true },
  // The muscle meshes hold a copy of a vertex per normal along every crease, which stops the simplifier: unwelded,
  // even 0.02 / 0.2 leaves 10.4 MB (budget 8 MB). Welded within the 60° crease angle, 0.15 / 0.003 gives 7.6 MB in
  // 5 chunks (0.0025 is 8.07 MB). Specks go first, so the boxes focus frames hold only the muscles.
  muscles: { ratio: 0.15, error: 0.003, lockBorder: false, weld: true, specks: MUSCLE_SPECKS },
  // The defaults (0.15 / 0.002) already fit the budgets, so the next three are not tuned. Organs: 7.31 MB of 8 MB, in 5
  // chunks; the five HuBMAP lung lobes are written as given (spec §9.4), so only BodyParts3D's organs are simplified.
  organs: { ratio: 0.15, error: 0.002, lockBorder: false },
  // Arteries: 4.36 MB of 5 MB in 3 chunks. Vessels are separate tubes (not cut from one surface), so borders stay unlocked.
  arteries: { ratio: 0.15, error: 0.002, lockBorder: false },
  // Veins: 3.17 MB of 5 MB in 2 chunks, for the same reason.
  veins: { ratio: 0.15, error: 0.002, lockBorder: false },
  // The drawn nerves and lymph vessels are written as made (drawn/shapes.ts), as is his spinal cord: these settings are for
  // BodyParts3D's nerves of the orbit, her spinal cord and the tonsils.
  nervous: { ratio: 0.15, error: 0.002, lockBorder: false },
  lymphatic: { ratio: 0.15, error: 0.002, lockBorder: false },
};

// ---------------------------------------------------------------- arguments

export interface BuildArgs {
  /** Only with `layer`: replaces that layer's ratio (LAYER_BUILD_SETTINGS) for this run. */
  ratio?: number;
  /** Only with `layer`: replaces that layer's error bound (LAYER_BUILD_SETTINGS) for this run. */
  error?: number;
  /** Non-empty: write only `assets/male/young/<layer><suffix>.glb` and a report section per layer; leave the catalog alone. */
  outSuffix: string;
  /** Build only this layer (default: every layer in BUILT_LAYERS). */
  layer?: LayerId;
  /** Test hook: replaces BUILT_LAYERS. */
  layersOverride?: LayerId[];
  /** Test hook: replaces ASSIGNMENT_GATE (toy builds over a few layers leave most real meshes unassigned). */
  assignmentGateOverride?: 'report' | 'fail';
  /** Test hook: replaces the GLB budget of the layers named. */
  budgetOverride?: Partial<Record<LayerId, number>>;
  /** Test hook: replaces CATALOG_GZIP_BUDGET_BYTES. */
  catalogBudgetOverride?: number;
  /** Test hook: replaces LAYER_RULES. */
  rulesOverride?: Partial<Record<GeneratedLayerId, LayerRules>>;
  /** Test hook: where the generated layers' curation lists and overrides are read from (default: CURATION_DIR). */
  curationDirOverride?: string;
  /** Test hook: replaces thresholds of the lung gates (LUNG_GATES); the fit and its cache are unchanged. */
  lungGatesOverride?: Partial<LungGates>;
}

/**
 * `--name value` or `--name=value`. Hand-rolled because node's parseArgs refuses a value that starts
 * with "-" (as in `--out-suffix -mobile`). A leading `--` (from `pnpm run … -- …`) is ignored.
 */
export function parseBuildArgs(argv: string[]): BuildArgs {
  const values: Record<'ratio' | 'error' | 'out-suffix' | 'layer', string> = { ratio: '', error: '', 'out-suffix': '', layer: '' };
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const given = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(args[i]!);
    const name = m?.[1];
    if (!m || !name || !Object.hasOwn(values, name)) throw new Error(`unknown argument "${args[i]}"`);
    const value = m[2] ?? args[++i];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    values[name as keyof typeof values] = value;
    given.add(name);
  }
  const fraction = (name: string, raw: string): number => {
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v) || v <= 0 || v > 1) {
      throw new Error(`--${name} must be a number in (0, 1], got "${raw}"`);
    }
    return v;
  };
  const outSuffix = values['out-suffix'];
  if (!/^[A-Za-z0-9._-]*$/.test(outSuffix)) {
    throw new Error(`--out-suffix may only contain letters, digits, ".", "_" and "-", got "${outSuffix}"`);
  }
  const layer = values.layer;
  if (given.has('layer')) checkBuiltLayer(layer, BUILT_LAYERS);
  for (const name of ['ratio', 'error'] as const) if (given.has(name) && !given.has('layer')) throw new Error(needsLayer(name));
  return {
    outSuffix,
    ...(layer !== '' ? { layer: layer as LayerId } : {}),
    ...(given.has('ratio') ? { ratio: fraction('ratio', values.ratio) } : {}),
    ...(given.has('error') ? { error: fraction('error', values.error) } : {}),
  };
}

const needsLayer = (flag: 'ratio' | 'error') => `--${flag} needs --layer: it overrides that layer's LAYER_BUILD_SETTINGS for the run`;
function checkBuiltLayer(layer: string, built: LayerId[]): void {
  if (!(built as string[]).includes(layer)) throw new Error(`--layer must be one of ${built.join(', ')}, got "${layer}"`);
}

// ---------------------------------------------------------------- catalog

/**
 * Builds the skeleton's catalog from its curation; `textOf` supplies descriptions and synonyms per part. `female`, her
 * model per part (plan Task 7), adds those and her model file. The pieces a child's bones are still in are parts too.
 */
export function assembleCatalog(c: Curation, textOf: (id: string) => PartText, female?: ReadonlyMap<string, PartModel>): CatalogData {
  const text = (id: string) => pieceText(id) ?? textOf(id);
  const data = assembleSystemCatalog('skeleton', withPieces(c.parts), c.groups, text, undefined, undefined, female && modelsWithPieces(female));
  return { ...data, parts: data.parts.map(markGrowing) };
}

const CATALOG_HEADER = [
  '// Generated by tools/pipeline (`pnpm pipeline:build`) from the curation CSVs and the sources in',
  '// tools/pipeline/sources.json. Do not edit by hand: change the curation and rebuild.',
  "import type { CatalogData } from '../core/types';",
  '',
  'const data: CatalogData = ',
].join('\n');
const CATALOG_FOOTER = ';\n\nexport default data;\n';

/**
 * The catalog as a typed TypeScript module whose body is JSON with one part/group per line: small to ship,
 * readable in diffs, and the same text for the same data (keys keep the order assembleCatalog gives them).
 */
export function formatCatalog(d: CatalogData): string {
  const list = (xs: unknown[]) => `[\n${xs.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]`;
  const body = `{\n  "version": ${d.version},\n  "parts": ${list(d.parts)},\n  "groups": ${list(d.groups)},\n  "models": ${list(d.models)}\n}`;
  return CATALOG_HEADER + body + CATALOG_FOOTER;
}

/** The generated `src/data/index.ts`: a typed module (bundlers and plain Node both import it) listing every layer. */
export function formatDataIndex(layers: LayerId[]): string {
  return [
    '// Generated by tools/pipeline (`pnpm pipeline:build`). Do not edit by hand.',
    "import type { CatalogData } from '../core/types';",
    ...layers.map((l) => `import ${l} from './${l}';`),
    '',
    `export const layers: CatalogData[] = [${layers.join(', ')}];`,
    '',
  ].join('\n');
}

/** The data in a module written by formatCatalog. */
export function parseCatalogModule(source: string): CatalogData {
  if (!source.startsWith(CATALOG_HEADER) || !source.endsWith(CATALOG_FOOTER)) throw new Error('not a catalog module written by formatCatalog');
  return JSON.parse(source.slice(CATALOG_HEADER.length, source.length - CATALOG_FOOTER.length)) as CatalogData;
}

// ---------------------------------------------------------------- report

export interface SimplificationReport {
  ratio: number;
  error: number;
  /** Whether parts kept their open borders (LAYER_BUILD_SETTINGS). */
  lockBorder: boolean;
  sourceTriangles: number;
  triangles: number;
  /** Output triangles / source triangles. */
  kept: number;
  /** Parts that kept more than `ratio` of their triangles: the error bound (or mesh topology) stopped the simplifier first. */
  partsAboveRatio: number;
  largestParts: { id: string; name: string; sourceTriangles: number; triangles: number }[];
  /** Whether each source mesh was welded by position first (LAYER_BUILD_SETTINGS). */
  weld?: true;
  /** The speck settings, when specks were removed first (LAYER_BUILD_SETTINGS). */
  specks?: SpeckSettings;
}

export interface VariantReport {
  file: string;
  /**
   * Primitives of at most 65,535 vertices: each is drawn once per pass that has parts, so up to three times (opaque,
   * see-through pre-pass and see-through colour).
   */
  chunks: number;
  triangles: number;
  vertices: number;
  glbBytes: number;
  heightM: number;
  simplification: SimplificationReport;
}

/** The one offset every layer gets: from the skeleton meshes plus the skin mesh, whose soles set the floor. */
export interface PlacementReport {
  /** Added to every position (metres, Y-up), before quantisation. */
  offset: Vec3;
  floorMeshId: typeof SKIN_MESH_ID;
}

/**
 * Her placement (plan Task 7), from her own bones: her box centred in x and z, and her lowest bone the male's sole
 * thickness above y = 0, so she stands on the floor his skin's soles (`floorMeshId`) set.
 */
export interface FemalePlacementReport extends PlacementReport {
  /** Her lowest bone (a foot bone). */
  lowestPartId: string;
  /** The male's sole thickness (metres): his skin's soles up to his calcanei. Her lowest bone stands this far above y = 0. */
  soleM: number;
}

/** The female skeleton (plan Task 7): her GLB, built from tools/female's source with the male skeleton's settings (LAYER_BUILD_SETTINGS.skeleton). */
export interface FemaleSkeletonReport {
  file: string;
  source: { id: typeof FEMALE_SOURCE_ID; sha256: string };
  /** Parts she has a model for: the GLB's table. */
  parts: number;
  /** Her source meshes (OBJ files). */
  meshes: number;
  /** Skeleton parts she has no mesh for, in curation order. */
  missing: string[];
  placement: FemalePlacementReport;
  /** The GLB's size. */
  bytes: number;
  glbBudgetBytes: number;
  chunks: number;
  triangles: number;
  vertices: number;
  heightM: number;
  bounds: GlbBounds;
  /** Her parts per dataset, method and licence (the catalog's `models.female`). */
  models: Record<string, number>;
  simplification: SimplificationReport;
}

export interface LayerReport {
  parts: number;
  groups: number;
  partsWithMaleModel: number;
  /** Distinct BodyParts3D meshes (registered meshes, such as the HuBMAP lobes, are not counted). */
  maleMeshes: number;
  /** Parts drawn for this package (the nervous and lymphatic layers). */
  drawn?: number;
  /**
   * Primitives of at most 65,535 vertices: each is drawn once per pass that has parts, so up to three times (opaque,
   * see-through pre-pass and see-through colour).
   */
  chunks: number;
  triangles: number;
  vertices: number;
  glbBytes: number;
  glbBudgetBytes: number;
  heightM: number;
  bounds: GlbBounds;
  missingMale: string[];
  withoutDescription: { id: string; name: string }[];
  /** Where part descriptions came from: NCIt (preferred), Uberon's own definition (fallback), or none. */
  descriptionSources: { ncit: number; uberon: number; none: number };
  curationWarnings: number;
  simplification: SimplificationReport;
  /** Extra models written with `--out-suffix`, keyed by suffix. */
  variants: Record<string, VariantReport>;
  /** Only for generated layers (those with rules): what the rules excluded and the overrides applied. */
  generation?: GenerationRecord;
  /** Only for layers whose settings remove specks: the parts that lost some, in table order. */
  removedSpecks?: RemovedSpecks[];
  /** Only for the organs: HuBMAP's lobes, their fit and the lung gates (spec §9.4). */
  lungs?: LungsReport;
  /** The organs: well-known parts BodyParts3D has no mesh for (spec §4). Absent on the other layers. */
  missing?: { id: string; name: string; reason: string }[];
}

/** One part's specks, removed before simplification. */
export interface RemovedSpecks {
  id: string;
  name: string;
  pieces: number;
  triangles: number;
  /** The nearest any of them lay to the part's larger pieces. */
  minGapMm: number;
}

export interface CatalogReport {
  /** Keyed by file name in src/data (the generated index included). */
  modules: Record<string, { bytes: number; gzipBytes: number }>;
  totalGzipBytes: number;
  budgetGzipBytes: number;
}

export interface BuildReport {
  reportVersion: 2;
  placement: PlacementReport;
  layers: Partial<Record<LayerId, LayerReport>>;
  catalog: CatalogReport;
  /** Every BodyParts3D mesh: assigned to a layer, excluded with a reason, or unassigned (spec §9.1). */
  assignment: AssignmentSummary;
  /** Female assets have their own donor, placement and provenance. */
  female?: {
    skeleton: FemaleSkeletonReport;
    skin?: Awaited<ReturnType<typeof buildFemaleSkin>>['report'];
  } & Partial<Record<FemaleLayerId, FemaleLayerReport>>;
  /** The other age groups' bodies, reshaped from the adults: by group, sex and layer. */
  aged?: Partial<Record<AgeGroup, Partial<Record<Sex, Partial<Record<LayerId, AgedLayerReport>>>>>>;
}

const round = (v: number, digits = 4) => Number(v.toFixed(digits));

// ---------------------------------------------------------------- build

function boundsOf(positions: Float32Array): Box3 {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = positions[i + a]!;
      if (v < min[a]!) min[a] = v;
      if (v > max[a]!) max[a] = v;
    }
  }
  return { min, max };
}

async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, data);
  await rename(`${path}.tmp`, path);
}

async function readExistingReport(): Promise<BuildReport | undefined> {
  try {
    const r = JSON.parse(await readFile(REPORT_PATH, 'utf8')) as Partial<BuildReport>;
    return r.reportVersion === 2 ? (r as BuildReport) : undefined; // an older report layout is rebuilt, not merged
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/**
 * Sizes of the modules in src/data as they will be once `pending` (file name to new text) is written: measured
 * in memory, so the budget can be checked before anything is written. Modules not in `pending` are read from disk.
 */
async function measureCatalog(pending: Map<string, string>, budget: number): Promise<CatalogReport> {
  const names = new Set([...pending.keys()]);
  try {
    for (const f of await readdir(DATA_DIR)) if (f.endsWith('.ts')) names.add(f);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const modules: CatalogReport['modules'] = {};
  for (const name of [...names].sort()) {
    const bytes = Buffer.from(pending.get(name) ?? (await readFile(join(DATA_DIR, name))));
    modules[name] = { bytes: bytes.byteLength, gzipBytes: gzipSync(bytes, { level: 9 }).byteLength };
  }
  const totalGzipBytes = Object.values(modules).reduce((n, m) => n + m.gzipBytes, 0);
  return { modules, totalGzipBytes, budgetGzipBytes: budget };
}

/** The parts as LAYER_BUILD_SETTINGS has them simplified: specks removed, then each mesh welded, where the settings say. */
function cleanParts(parts: LayerPart[], settings: LayerBuildSettings, name: (id: string) => string): { parts: LayerPart[]; removedSpecks: RemovedSpecks[] } {
  const removedSpecks: RemovedSpecks[] = [];
  const cleaned = parts.map((part) => {
    if (part.simplify === false) return part; // written as given (the HuBMAP lobes)
    let meshes = part.meshes;
    if (settings.specks) {
      const r = removeSpecks(meshes, settings.specks);
      meshes = r.meshes;
      if (r.removed.length > 0) {
        removedSpecks.push({
          id: part.id,
          name: name(part.id),
          pieces: r.removed.length,
          triangles: r.removed.reduce((n, x) => n + x.triangles, 0),
          minGapMm: round(Math.min(...r.removed.map((x) => x.gapM)) * 1000, 1),
        });
      }
    }
    if (settings.weld) meshes = meshes.map((m) => weldByPosition(m));
    return meshes === part.meshes ? part : { ...part, meshes };
  });
  return { parts: cleaned, removedSpecks };
}

function skeletonInput(curation: Curation, skeletonParts: LayerPart[], warnings: number, female?: ReadonlyMap<string, PartModel>): LayerInput {
  return { rows: curation.parts, glbParts: skeletonParts, catalog: (textOf) => assembleCatalog(curation, textOf, female), curationWarnings: warnings };
}

/** A layer's settings (`base`, default LAYER_BUILD_SETTINGS), with this run's --ratio and --error when they name the layer. */
function layerSettings(layer: LayerId, args: BuildArgs, base: LayerBuildSettings = LAYER_BUILD_SETTINGS[layer]): LayerBuildSettings {
  const run: Pick<BuildArgs, 'ratio' | 'error'> = args.layer === layer ? args : {};
  return {
    ...base,
    ...(run.ratio !== undefined ? { ratio: run.ratio } : {}),
    ...(run.error !== undefined ? { error: run.error } : {}),
  };
}

/** What simplification kept of each part of a built GLB (`sourceTriangles` per part id) and overall. */
function simplificationReport(
  info: LayerGlbInfo,
  settings: LayerBuildSettings,
  sourceTriangles: ReadonlyMap<string, number>,
  name: (id: string) => string,
): SimplificationReport {
  const perPart = info.parts.map((p) => ({
    id: p.id,
    name: name(p.id),
    sourceTriangles: sourceTriangles.get(p.id)!,
    triangles: p.triangles,
  }));
  const totalSource = perPart.reduce((n, p) => n + p.sourceTriangles, 0);
  return {
    ratio: settings.ratio,
    error: settings.error,
    lockBorder: settings.lockBorder,
    sourceTriangles: totalSource,
    triangles: info.triangles,
    kept: round(info.triangles / totalSource),
    partsAboveRatio: perPart.filter((p) => p.triangles > Math.floor(settings.ratio * p.sourceTriangles)).length,
    largestParts: [...perPart].sort((a, b) => b.triangles - a.triangles || a.id.localeCompare(b.id)).slice(0, 10),
    ...(settings.weld ? { weld: settings.weld } : {}),
    ...(settings.specks ? { specks: settings.specks } : {}),
  };
}

const trianglesOf = (parts: LayerPart[]) => new Map(parts.map((p) => [p.id, p.meshes.reduce((n, m) => n + m.indices.length / 3, 0)]));
const boundsReport = (b: GlbBounds): GlbBounds => ({ min: b.min.map((v) => round(v)) as GlbBounds['min'], max: b.max.map((v) => round(v)) as GlbBounds['max'] });

/** One layer: its GLB and report, and (for a full build) its catalog. Throws over the layer's budget, before anything is written. */
async function buildLayer(
  layer: LayerId,
  input: LayerInput,
  args: BuildArgs,
  offset: Vec3,
  previous: LayerReport | undefined,
): Promise<{ report: LayerReport; glb: Uint8Array; simplified: SimplifiedPart[]; catalog?: CatalogData }> {
  // --ratio and --error come with --layer, and override only that layer's settings.
  const settings = layerSettings(layer, args);
  const modelled = input.rows.filter((p) => p.maleMeshIds.length > 0);
  const variants = input.glbParts.map((p) => p.id).filter((id) => variantBase(id) !== undefined);
  const sourceTriangles = trianglesOf(input.glbParts);

  const nameOf = new Map(input.rows.map((p) => [p.id, p.name]));
  const name = (id: string) => {
    const base = variantBase(id);
    return base === undefined ? nameOf.get(id)! : `${nameOf.get(base)!} (${NEUTRAL_SUFFIX.slice(1)})`;
  };
  const cleaned = cleanParts(input.glbParts, settings, name);
  const simplified = await simplifyLayerParts(cleaned.parts, { layer, ratio: settings.ratio, error: settings.error, lockBorder: settings.lockBorder, offset });
  const glb = await packLayerGlb(simplified, layer);
  const budget = args.budgetOverride?.[layer] ?? GLB_BUDGET_BYTES[layer];
  if (glb.byteLength > budget) throw new Error(`${layer} GLB is ${glb.byteLength} bytes, over the ${budget}-byte budget`);
  const info = await inspectLayerGlb(glb);
  if (info.parts.map((p) => p.id).join() !== [...modelled.map((p) => p.id), ...variants].join()) {
    throw new Error('GLB part table does not match the modelled parts');
  }

  const simplification = simplificationReport(info, settings, sourceTriangles, name);
  const heightM = round(info.bounds.max[1] - info.bounds.min[1]);
  const bounds = boundsReport(info.bounds);

  console.log(
    `${layer}: ${info.triangles} triangles (${(simplification.kept * 100).toFixed(1)}% of ${simplification.sourceTriangles}) in ${info.chunks.length} chunks, ` +
      `${glb.byteLength} bytes (budget ${budget}), height ${heightM} m`,
  );

  if (args.outSuffix !== '') {
    if (!previous) throw new Error(`${REPORT_PATH} has no ${layer} report: run the default build before writing a variant`);
    const variant: VariantReport = {
      file: `male/${layer}${args.outSuffix}.glb`,
      chunks: info.chunks.length,
      triangles: info.triangles,
      vertices: info.vertices,
      glbBytes: glb.byteLength,
      heightM,
      simplification,
    };
    return { report: { ...previous, variants: { ...previous.variants, [args.outSuffix]: variant } }, glb, simplified };
  }

  const sources = await loadTextSources();
  const text = new Map(input.rows.map((p) => [p.id, partText(p, sources)]));
  const catalog = input.catalog((id) => text.get(id)!);
  const described = [...text.values()].filter((t) => t.description);
  const fromNcit = described.filter((t) => t.sources.includes('ncit')).length;
  const report: LayerReport = {
    parts: catalog.parts.length,
    groups: catalog.groups.length,
    partsWithMaleModel: modelled.length,
    // Distinct BodyParts3D meshes: a mesh several parts share (cut by split) counts once; registered meshes not at all.
    maleMeshes: new Set(modelled.flatMap((p) => p.maleMeshIds).filter((id) => !isRegisteredMesh(id))).size,
    ...(isDrawnLayer(layer) ? { drawn: catalog.parts.filter((p) => p.models.male?.method === 'drawn').length } : {}),
    chunks: info.chunks.length,
    triangles: info.triangles,
    vertices: info.vertices,
    glbBytes: glb.byteLength,
    glbBudgetBytes: GLB_BUDGET_BYTES[layer],
    heightM,
    bounds,
    missingMale: input.rows.filter((p) => p.maleMeshIds.length === 0).map((p) => p.id),
    withoutDescription: catalog.parts.filter((p) => !p.description).map((p) => ({ id: p.id, name: p.name })),
    descriptionSources: { ncit: fromNcit, uberon: described.length - fromNcit, none: text.size - described.length },
    curationWarnings: input.curationWarnings,
    simplification,
    variants: previous?.variants ?? {},
    ...(input.generation ? { generation: input.generation } : {}),
    ...(settings.specks ? { removedSpecks: cleaned.removedSpecks } : {}),
    ...(input.lungs ? { lungs: input.lungs } : {}),
    ...(input.missing ? { missing: input.missing.map((m) => ({ ...m })) } : {}),
  };
  return { report, glb, simplified, catalog };
}

/**
 * The female skeleton's GLB and report (plan Task 7): her parts, in curation order, cleaned and simplified with
 * `settings` (the male skeleton's) and placed at her own offset. Throws over `budget`, before anything is written.
 */
async function buildFemaleSkeleton(
  female: FemaleSkeleton,
  settings: LayerBuildSettings,
  budget: number,
  name: (id: string) => string,
): Promise<{ report: FemaleSkeletonReport; glb: Uint8Array }> {
  const cleaned = cleanParts(female.parts, settings, name);
  const glb = await buildLayerGlb(cleaned.parts, { layer: 'skeleton', ratio: settings.ratio, error: settings.error, lockBorder: settings.lockBorder, offset: female.offset });
  if (glb.byteLength > budget) throw new Error(`female skeleton GLB is ${glb.byteLength} bytes, over the ${budget}-byte budget`);
  const info = await inspectLayerGlb(glb);
  if (info.parts.map((p) => p.id).join() !== female.parts.map((p) => p.id).join()) {
    throw new Error('female GLB part table does not match the female modelled parts');
  }
  const simplification = simplificationReport(info, settings, trianglesOf(female.parts), name);
  const heightM = round(info.bounds.max[1] - info.bounds.min[1]);
  const models: Record<string, number> = {};
  for (const m of female.models.values()) {
    const key = `${m.dataset} / ${m.method} / ${m.licence}`;
    models[key] = (models[key] ?? 0) + 1;
  }
  console.log(
    `female skeleton: ${info.triangles} triangles (${(simplification.kept * 100).toFixed(1)}% of ${simplification.sourceTriangles}) in ` +
      `${info.chunks.length} chunks, ${glb.byteLength} bytes (budget ${budget}), height ${heightM} m`,
  );
  const report: FemaleSkeletonReport = {
    file: 'female/young/skeleton.glb',
    source: { id: FEMALE_SOURCE_ID, sha256: await pinnedSha256(FEMALE_SOURCE_ID) },
    parts: info.parts.length,
    meshes: female.meshes,
    missing: [...female.missing],
    placement: {
      offset: female.offset.map((v) => round(v, 6)) as Vec3,
      floorMeshId: SKIN_MESH_ID,
      lowestPartId: female.lowestPartId,
      soleM: round(female.soleM, 6),
    },
    bytes: glb.byteLength,
    glbBudgetBytes: GLB_BUDGET_BYTES.skeleton,
    chunks: info.chunks.length,
    triangles: info.triangles,
    vertices: info.vertices,
    heightM,
    bounds: boundsReport(info.bounds),
    models,
    simplification,
  };
  return { report, glb };
}

/**
 * `duplicate id <id> in layers <a> and <b>` for the first part or group id (in layer order, then id order) that two
 * built layers both use, else undefined. The catalog needs each id once across the layers.
 */
export function duplicateIdError(idsByLayer: Partial<Record<LayerId, string[]>>): string | undefined {
  const seen = new Map<string, LayerId>();
  for (const layer of ALL_LAYERS) {
    for (const id of new Set(idsByLayer[layer] ?? [])) {
      const other = seen.get(id);
      if (other !== undefined) return `duplicate id ${id} in layers ${other} and ${layer}`;
      seen.set(id, layer);
    }
  }
  return undefined;
}

/** A message naming the layer and the first axis on which its box leaves the skin layer's box grown by BOUNDS_MARGIN_M, else undefined. */
export function boundsGateError(layer: LayerId, box: GlbBounds, skin: GlbBounds, margin = BOUNDS_MARGIN_M): string | undefined {
  const AXES = ['x', 'y', 'z'];
  // The GLBs quantise positions to 16 bits: a box is exact to a few tenths of a millimetre.
  const slack = 5e-4;
  for (let a = 0; a < 3; a++) {
    const lo = skin.min[a]! - margin;
    const hi = skin.max[a]! + margin;
    if (box.min[a]! < lo - slack) return `${layer} lies outside the skin's box on ${AXES[a]}: min ${box.min[a]!.toFixed(4)} m, below the skin's ${skin.min[a]!.toFixed(4)} m less ${margin} m`;
    if (box.max[a]! > hi + slack) return `${layer} lies outside the skin's box on ${AXES[a]}: max ${box.max[a]!.toFixed(4)} m, above the skin's ${skin.max[a]!.toFixed(4)} m plus ${margin} m`;
  }
  return undefined;
}

/**
 * The bounds gate over the built layers: each lies within the skin layer's box (from this build, else from the last
 * report) grown by BOUNDS_MARGIN_M. Throws on the first layer outside it, and when there is no skin box to check
 * against (unless the skin is not a built layer at all): the gate is never skipped silently.
 */
export async function boundsGate(
  built: Map<LayerId, { glb: Uint8Array }>,
  previousSkinBounds: GlbBounds | undefined,
  skinIsBuilt: boolean,
): Promise<void> {
  const skin = built.get('skin');
  const skinBox = skin ? (await inspectLayerGlb(skin.glb)).bounds : previousSkinBounds;
  if (!skinBox) {
    if (!skinIsBuilt) return;
    throw new Error('bounds gate: no skin box (build skin first: run the default build, or one with --layer skin)');
  }
  for (const [layer, b] of built) {
    if (layer === 'skin') continue;
    const outside = boundsGateError(layer, (await inspectLayerGlb(b.glb)).bounds, skinBox);
    if (outside) throw new Error(`bounds gate: ${outside}`);
  }
}

/**
 * The lungs of a layer that lists registered meshes (the organs: HuBMAP's lobes, spec §9.4): fitted or taken from the
 * cache, and gated; a failing gate throws here, before anything is written. The inputs are this build's own lists:
 * the organs' trees and heart walls, the muscles' diaphragm and the skeleton's ribs.
 */
async function registeredLungs(
  layer: GeneratedLayerId,
  generation: Awaited<ReturnType<typeof generateFromSources>>,
  curation: Curation,
  objDir: string,
  args: BuildArgs,
): Promise<{ registered: RegisteredMeshes; report: LungsReport }> {
  const organs = generation.layers.organs?.proposal;
  const muscles = generation.layers.muscles?.proposal;
  if (layer !== 'organs' || !organs) throw new Error(`${layer}: registered meshes are the organs layer's lobes only`);
  if (!muscles) throw new Error('the lung gates need the muscles layer\'s diaphragm: the muscles have no rules');
  const lungs = await prepareLungs({
    objDir,
    rows: { organs: organs.parts, muscles: muscles.parts, skeleton: curation.parts },
    gates: { ...LUNG_GATES, ...args.lungGatesOverride },
  });
  const report = lungsReport(lungs);
  const line = (c: LungsReport['checks'][number]) =>
    `${c.side} airway ${c.airwayInside}, ribs ${(c.ribs * 1000).toFixed(1)} mm, heart ${(c.heart * 1000).toFixed(1)} mm, diaphragm ${(c.diaphragm * 1000).toFixed(1)} mm`;
  console.log(`lungs: ${lungs.cached ? 'cached fit' : 'fitted'}; gates pass: ${report.checks.map(line).join('; ')}`);
  return { registered: lobeMeshes(organs.parts, lungs), report };
}

export interface PreparedBuild {
  report: BuildReport;
  /** Everything `build` writes, in order: the GLBs, the catalog modules, then the report. */
  files: { path: string; data: string | Uint8Array }[];
}

/**
 * Builds every layer and runs every gate in memory, writing nothing; `build` then writes the files. A generated
 * layer is regenerated and checked fresh, its meshes read and split, its GLB built with its settings and its
 * catalog assembled, before any budget is applied.
 */
export async function prepareBuild(args: BuildArgs): Promise<PreparedBuild> {
  for (const flag of ['ratio', 'error'] as const) if (args[flag] !== undefined && !args.layer) throw new Error(needsLayer(flag));
  const builtLayers = args.layersOverride ?? BUILT_LAYERS;
  if (args.layer) checkBuiltLayer(args.layer, builtLayers);
  const layers = args.layer ? [args.layer] : builtLayers;
  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const curation = loadCuration(CURATION_DIR);
  const check = validateCuration(curation, { meshHeaders, fma });
  if (check.errors.length > 0) {
    throw new Error(`curation has ${check.errors.length} error(s):\n  ${check.errors.join('\n  ')}`);
  }
  console.log(`curation: ${curation.parts.length} parts, ${curation.groups.length} groups, ${check.warnings.length} warnings`);

  const modelled = curation.parts.filter((p) => p.maleMeshIds.length > 0);
  const skeletonParts: LayerPart[] = [];
  for (const p of modelled) skeletonParts.push({ id: p.id, meshes: await readPartMeshes(objDir, p.maleMeshIds) });
  const ctx = splitContext(curation, skeletonParts);

  // The generated layers are regenerated in memory first: stale lists or overrides, and double assignments, fail here.
  const rules = args.rulesOverride ?? LAYER_RULES;
  const generationDir = args.curationDirOverride ?? CURATION_DIR;
  const generation = await generateFromSources({ objDir, meshHeaders, fma, skeleton: curation, curationDir: generationDir, rulesOverride: rules, splitContext: ctx });
  const generationProblems = generationErrors(generation, generationDir, args.assignmentGateOverride);
  if (generationProblems.length > 0) {
    throw new Error(`layer generation has ${generationProblems.length} error(s):\n  ${generationProblems.join('\n  ')}`);
  }
  const clash = duplicateIdError(
    Object.fromEntries([
      ['skeleton', [...curation.parts.map((p) => p.id), ...curation.groups.map((g) => g.id)]],
      ...GENERATED_LAYERS.flatMap((l) => {
        const proposal = generation.layers[l]?.proposal;
        return proposal && builtLayers.includes(l) ? [[l, [...proposal.parts.map((p) => p.id), ...proposal.groups.map((g) => g.id)]]] : [];
      }),
    ]) as Partial<Record<LayerId, string[]>>,
  );
  if (clash) throw new Error(clash);
  const assignment = assignmentSummary(generation, args.assignmentGateOverride);
  console.log(
    `assignment: ${assignment.assigned} assigned, ${assignment.excluded} excluded (${assignment.duplicates.length} duplicates), ` +
      `${assignment.unassigned} unassigned of ${assignment.meshes} meshes (gate: ${assignment.gate})`,
  );

  // The skin's soles are the lowest point of the body: with the skeleton, it sets the floor for every layer.
  const [skin] = await readPartMeshes(objDir, [SKIN_MESH_ID]);
  const { offset } = placement([...skeletonParts.flatMap((p) => p.meshes.map((m) => boundsOf(m.positions))), boundsOf(skin!.positions)]);
  const placed: PlacementReport = { offset: offset.map((v) => round(v, 6)) as Vec3, floorMeshId: SKIN_MESH_ID };
  console.log(`meshes: ${skeletonParts.length} parts read; offset ${offset.map((v) => v.toFixed(4)).join(', ')} m (floor: ${SKIN_MESH_ID})`);

  const previous = await readExistingReport();
  const variant = args.outSuffix !== '';
  if (variant && !previous) throw new Error(`${REPORT_PATH} not found: run the default build before writing a variant`);
  if (previous && (variant || args.layer) && previous.placement.offset.join() !== placed.offset.join()) {
    throw new Error(`the placement differs from the one in ${REPORT_PATH}: run the default build (all layers) again first`);
  }

  // The female skeleton (plan Task 7) is built with the male's, whose catalog lists her models: never skipped. A
  // missing source fails here, before the layers are built, naming tools/female. Variants (--out-suffix) are male only.
  let female: FemaleSkeleton | undefined;
  const heels = skeletonParts.filter((p) => MALE_HEEL_IDS.includes(p.id)).flatMap((p) => p.meshes);
  const herSkeleton = async (): Promise<FemaleSkeleton> => {
    if (heels.length === 0) throw new Error(`the male calcanei (${MALE_HEEL_IDS.join(', ')}) have no meshes: the female floor needs them`);
    return (female ??= await loadFemaleSkeleton(curation, soleThickness(skin!, heels)));
  };
  // Her skin is cut by the skin rules' own regions, so a test's stand-in rules build his alone.
  const herSkin = layers.includes('skin') && !variant && rules.skin === LAYER_RULES.skin;
  if ((layers.includes('skeleton') && !variant) || herSkin) {
    female = await herSkeleton();
    console.log(
      `female skeleton: ${female.parts.length} parts on ${female.meshes} meshes, ${female.missing.length} without; offset ` +
        `${female.offset.map((v) => v.toFixed(4)).join(', ')} m (her lowest bone ${female.lowestPartId}, ${(female.soleM * 1000).toFixed(2)} mm above the floor)`,
    );
  }

  const rowsOf = (layer: GeneratedLayerId) => generation.layers[layer]?.proposal.parts ?? [];
  const drawn = drawnLayers({
    curation, skeleton: skeletonParts, skin: skin!, objDir, organs: rowsOf('organs'), vessels: [...rowsOf('arteries'), ...rowsOf('veins')], herSkeleton,
  });

  const names = new Map(curation.parts.map((p) => [p.id, p.name]));
  const femaleBuilt = female && layers.includes('skeleton')
    ? await buildFemaleSkeleton(
        female,
        layerSettings('skeleton', args),
        args.budgetOverride?.skeleton ?? GLB_BUDGET_BYTES.skeleton,
        (id) => names.get(id)!,
      )
    : undefined;

  if (args.layer === 'skeleton' && femaleBuilt && previous?.female && Object.keys(previous.female).length > 1 &&
      previous.female.skeleton.source.sha256 !== femaleBuilt.report.source.sha256) {
    throw new Error('the skeleton pose changed: rebuild all layers together to update her other layers');
  }
  const skeleton = femaleBuilt?.report ?? previous?.female?.skeleton;

  // Build every layer and run every budget gate first: a failed gate writes nothing.
  const built = new Map<LayerId, Awaited<ReturnType<typeof buildLayer>>>();
  const hers = new Map<FemaleLayerId, Awaited<ReturnType<typeof buildFemaleLayer>>>();
  let femaleSources: FemaleSources | undefined;
  let femaleSkin: Awaited<ReturnType<typeof buildFemaleSkin>> | undefined;
  for (const layer of layers) {
    let input: LayerInput;
    let herModels: Map<string, PartModel> | undefined;
    if (layer === 'skeleton') {
      input = skeletonInput(curation, skeletonParts, check.warnings.length, female?.models);
    } else {
      const generated = generation.layers[layer];
      const onRegistered = generated?.proposal.parts.some((p) => p.maleMeshIds.some(isRegisteredMesh));
      const lungs = onRegistered && !isDrawnLayer(layer)
        ? await registeredLungs(layer, generation, curation, objDir, args)
        : undefined;
      // A test's stand-in rules build his layer alone, as for the skin.
      const own = rules[layer];
      if (isFemaleLayer(layer) && !variant && generated && own && own === LAYER_RULES[layer]) {
        if (!skeleton) throw new Error(`build the female skeleton first to place her ${layer}`);
        femaleSources ??= await readFemaleSources(skeleton.source.sha256);
        if (isDrawnLayer(layer)) femaleSources.own[layer] = drawnParts(generated.proposal.parts, await drawn(layer, 'female'));
        herModels = femaleModels(layer, generated.proposal.parts, own, femaleSources);
      }
      if (layer === 'skin' && herSkin && female && generated) {
        if (!skeleton) throw new Error('build the female skeleton first to place her skin');
        femaleSkin = await buildFemaleSkin(
          generated.proposal.parts, curation, female, skeleton.source.sha256,
          layerSettings(layer, args), args.budgetOverride?.skin ?? GLB_BUDGET_BYTES.skin,
        );
        console.log(`female skin: ${femaleSkin.report.parts} parts, ${femaleSkin.report.triangles} triangles, ${femaleSkin.report.bytes} bytes, height ${femaleSkin.report.heightM} m`);
      }
      input = await generatedInput(layer, generated, rules[layer], objDir, ctx, onRegistered && isDrawnLayer(layer) ? await drawn(layer, 'male') : lungs?.registered, layer === 'skin' ? femaleSkin?.models : herModels);
      if (lungs) input.lungs = lungs.report;
    }
    const his = await buildLayer(layer, input, args, offset, previous?.layers[layer]);
    built.set(layer, his);
    if (herModels && isFemaleLayer(layer)) {
      const mine = await buildFemaleLayer(
        layer, generation.layers[layer]!.proposal.parts, herModels, his.simplified, femaleSources!, offset, skeleton!.placement.offset,
        layerSettings(layer, args), args.budgetOverride?.[layer] ?? GLB_BUDGET_BYTES[layer],
      );
      hers.set(layer, mine);
      const r = mine.report;
      console.log(`female ${layer}: ${r.parts} parts (${r.own} her own, ${r.drawn ? `${r.drawn} drawn, ` : ''}${r.fitted} fitted), ${r.triangles} triangles, ${r.bytes} bytes; at most ${r.outsideSkin.mm} mm outside her skin (${r.outsideSkin.part})`);
    }
  }
  await boundsGate(built, previous?.layers.skin?.bounds, builtLayers.includes('skin'));

  const catalogBudget = args.catalogBudgetOverride ?? CATALOG_GZIP_BUDGET_BYTES;
  const pending = new Map<string, string>();
  let catalogReport: CatalogReport;
  if (variant) {
    catalogReport = previous!.catalog;
  } else {
    for (const [layer, b] of built) pending.set(`${layer}.ts`, formatCatalog(b.catalog!));
    pending.set('index.ts', formatDataIndex(builtLayers));
    catalogReport = await measureCatalog(pending, catalogBudget);
    console.log(`catalog: ${catalogReport.totalGzipBytes} bytes gzipped (budget ${catalogBudget})`);
    if (catalogReport.totalGzipBytes > catalogBudget) {
      throw new Error(
        `the catalog modules are ${catalogReport.totalGzipBytes} bytes gzipped, over the ${catalogBudget}-byte budget: ` +
          'the user must decide what to cut (lazy descriptions would change the API)',
      );
    }
  }

  const files: PreparedBuild['files'] = [];
  const reportLayers: BuildReport['layers'] = { ...(variant || args.layer ? previous?.layers : {}) };
  for (const [layer, b] of built) {
    files.push({ path: glbPath(args.outSuffix, layer), data: b.glb });
    reportLayers[layer] = b.report;
  }
  if (femaleBuilt) files.push({ path: glbPath('', 'skeleton', 'female'), data: femaleBuilt.glb });
  for (const [layer, b] of hers) files.push({ path: glbPath('', layer, 'female'), data: b.glb });
  if (femaleSkin) files.push({ path: glbPath('', 'skin', 'female'), data: femaleSkin.glb });
  const aged = variant ? previous?.aged : await agedFiles(files, layers, args, rules, previous?.aged);
  for (const [name, text] of pending) files.push({ path: join(DATA_DIR, name), data: text });
  // Her section is this build's when it built her, else (a variant, or another single layer) the last report's.
  const previousFemale = variant || args.layer ? previous?.female : undefined;
  const skeletonReport = femaleBuilt?.report ?? previousFemale?.skeleton;
  const skinReport = femaleSkin?.report ?? previousFemale?.skin;
  const femaleReport = skeletonReport
    ? {
        skeleton: skeletonReport,
        ...(skinReport && { skin: skinReport }),
        ...Object.fromEntries(ALL_LAYERS.filter(isFemaleLayer).flatMap((l) => {
          const r = hers.get(l)?.report ?? previousFemale?.[l];
          return r ? [[l, r]] : [];
        })),
      }
    : undefined;
  const report: BuildReport = {
    reportVersion: 2,
    placement: placed,
    layers: reportLayers,
    catalog: catalogReport,
    assignment,
    ...(femaleReport ? { female: femaleReport } : {}),
    ...(aged ? { aged } : {}),
  };
  files.push({ path: REPORT_PATH, data: `${JSON.stringify(report, null, 2)}\n` });
  return { report, files };
}

/**
 * Adds to `files` the other age groups' models of the layers built, reshaped from the adults' models there (or, for a body
 * whose skin alone was rebuilt, from the ones on disk: what lies under the skin follows it). Returns their reports, on top
 * of `previous`'s. A test's stand-in rules build the adults alone.
 */
async function agedFiles(files: PreparedBuild['files'], layers: readonly LayerId[], args: BuildArgs, rules: typeof LAYER_RULES, previous: BuildReport['aged']): Promise<BuildReport['aged']> {
  const real = (l: LayerId) => l === 'skeleton' || rules[l] === LAYER_RULES[l];
  const reports: NonNullable<BuildReport['aged']> = args.layer ? structuredClone(previous ?? {}) : {};
  const made = new Map(files.map((f) => [f.path, f.data]));
  const adult = async (sex: Sex, layer: LayerId) => (made.get(glbPath('', layer, sex)) as Uint8Array | undefined) ?? readFile(glbPath('', layer, sex));
  for (const aged of AGED) {
    for (const sex of ['male', 'female'] as const) {
      const from = layers.filter((l) => real(l) && made.has(glbPath('', l, sex)));
      for (const layer of args.layer === 'skin' && from.length > 0 ? BUILT_LAYERS : from) {
        const { glb, report } = await buildAgedLayer(aged, sex, layer, await adult(sex, layer), await adult(sex, 'skin'), GLB_BUDGET_BYTES[layer]);
        files.push({ path: glbPath('', layer, sex, aged.group), data: glb });
        ((reports[aged.group] ??= {})[sex] ??= {})[layer] = report;
        console.log(`${sex} ${aged.group} ${layer}: ${report.parts} parts (${report.leftOut.length} left out), ${report.triangles} triangles, ${report.bytes} bytes`);
      }
    }
  }
  return Object.keys(reports).length > 0 ? reports : undefined;
}

export async function build(args: BuildArgs): Promise<BuildReport> {
  const { report, files } = await prepareBuild(args);
  for (const f of files) {
    await writeAtomic(f.path, f.data);
    if (f.path.endsWith('.glb')) console.log(`wrote ${f.path}`);
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await build(parseBuildArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}

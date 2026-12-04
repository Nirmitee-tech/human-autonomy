import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { CatalogData } from '../../../packages/human-body/src/core/types.js';
import { placement, SKIN_MESH_ID, toYUpMeters, toYUpNormals, type Box3 } from './coords.js';
import { CURATION_DIR, loadCuration, validateCuration, type Curation } from './curation.js';
import { bp3dObjDir } from './fetch.js';
import { loadFmaIndex } from './fma.js';
import { assembleLayerCatalog, assembleSystemCatalog, type PartText } from './layer-catalog.js';
import type { Override } from './layer-curation.js';
import {
  LAYER_RULES,
  NEUTRAL_SUFFIX,
  type Exclusion,
  type GeneratedLayerId,
  type LayerPartRow,
  type LayerRules,
  type SplitContext,
} from './layer-rules.js';
import { assignmentSummary, generateFromSources, generationErrors, type AssignmentSummary, type GeneratedLayer } from './generate.js';
import { mergeMeshes, type GlbBounds, type Vec3 } from './glb.js';
import { buildLayerGlb, inspectLayerGlb, type LayerId, type LayerPart } from './layer-glb.js';
import { parseObj, readMeshHeaders, type ObjMesh } from './obj.js';
import { loadTextSources, resolveText } from './text.js';

export type { PartText } from './layer-catalog.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_DIR = resolve(ROOT, '..', '..', 'packages', 'human-body');

/** A typed TypeScript module, not JSON: the built package then loads in plain Node (no JSON import attributes). */
const DATA_DIR = join(PACKAGE_DIR, 'src', 'data');
export const catalogPath = (layer: LayerId) => join(DATA_DIR, `${layer}.ts`);
export const REPORT_PATH = join(ROOT, 'out', 'report.json');
export const glbPath = (suffix: string, layer: LayerId = 'skeleton') => join(PACKAGE_DIR, 'assets', 'male', `${layer}${suffix}.glb`);

/** The layers the pipeline builds; later plans append to it. */
export const BUILT_LAYERS: LayerId[] = ['skeleton'];
/** The build fails when a layer's GLB is larger. */
export const GLB_BUDGET_BYTES: Record<LayerId, number> = {
  skeleton: 5_000_000,
  skin: 2_000_000,
  muscles: 8_000_000,
  organs: 8_000_000,
  arteries: 5_000_000,
  veins: 5_000_000,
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
}

/**
 * Simplification per layer (spec §9.6), tuned to the layer budgets. `--layer <id> --ratio … --error …` overrides
 * one layer's ratio and error for a run.
 */
export const LAYER_BUILD_SETTINGS: Record<LayerId, LayerBuildSettings> = {
  // 0.15 (Phase 1: 0.22) keeps the chunked skeleton layer, with its per-vertex part index, inside the 5 MB budget;
  // the 0.2% error bound is Phase 1's.
  skeleton: { ratio: 0.15, error: 0.002, lockBorder: false },
  // Not built yet: each layer's own task tunes its ratio and error to its budget. The skin's regions are cut from
  // one surface, so they lock their borders to stay crack-free.
  skin: { ratio: 0.15, error: 0.002, lockBorder: true },
  muscles: { ratio: 0.15, error: 0.002, lockBorder: false },
  organs: { ratio: 0.15, error: 0.002, lockBorder: false },
  arteries: { ratio: 0.15, error: 0.002, lockBorder: false },
  veins: { ratio: 0.15, error: 0.002, lockBorder: false },
};

// ---------------------------------------------------------------- arguments

export interface BuildArgs {
  /** Only with `layer`: replaces that layer's ratio (LAYER_BUILD_SETTINGS) for this run. */
  ratio?: number;
  /** Only with `layer`: replaces that layer's error bound (LAYER_BUILD_SETTINGS) for this run. */
  error?: number;
  /** Non-empty: write only `assets/male/<layer><suffix>.glb` and a report section per layer; leave the catalog alone. */
  outSuffix: string;
  /** Build only this layer (default: every layer in BUILT_LAYERS). */
  layer?: LayerId;
  /** Test hook: replaces BUILT_LAYERS. */
  layersOverride?: LayerId[];
  /** Test hook: replaces the GLB budget of the layers named. */
  budgetOverride?: Partial<Record<LayerId, number>>;
  /** Test hook: replaces CATALOG_GZIP_BUDGET_BYTES. */
  catalogBudgetOverride?: number;
  /** Test hook: replaces LAYER_RULES. */
  rulesOverride?: Partial<Record<GeneratedLayerId, LayerRules>>;
  /** Test hook: where the generated layers' curation lists and overrides are read from (default: CURATION_DIR). */
  curationDirOverride?: string;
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

/** Builds the skeleton's catalog from its curation; `textOf` supplies descriptions and synonyms per part. */
export function assembleCatalog(c: Curation, textOf: (id: string) => PartText): CatalogData {
  return assembleSystemCatalog('skeleton', c.parts, c.groups, textOf);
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
  sourceTriangles: number;
  triangles: number;
  /** Output triangles / source triangles. */
  kept: number;
  /** Parts that kept more than `ratio` of their triangles: the error bound (or mesh topology) stopped the simplifier first. */
  partsAboveRatio: number;
  largestParts: { id: string; name: string; sourceTriangles: number; triangles: number }[];
}

export interface VariantReport {
  file: string;
  /** Primitives of at most 65,535 vertices: each is drawn twice (opaque and see-through passes). */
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

export interface LayerReport {
  parts: number;
  groups: number;
  partsWithMaleModel: number;
  maleMeshes: number;
  /** Primitives of at most 65,535 vertices: each is drawn twice (opaque and see-through passes). */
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
  generation?: { excluded: Exclusion[]; overrides: Override[] };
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

async function readPartMeshes(objDir: string, meshIds: string[]): Promise<ObjMesh[]> {
  return Promise.all(
    meshIds.map(async (id) => {
      const m = parseObj(await readFile(join(objDir, `${id}.obj`), 'utf8'));
      if (m.fileId !== id) throw new Error(`${id}.obj: header says File ID ${m.fileId}`);
      return { ...m, positions: toYUpMeters(m.positions), normals: toYUpNormals(m.normals) };
    }),
  );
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

// ---------------------------------------------------------------- generated layers

/** The part a `<partId>~neutral` table entry stands in for; undefined for any other id. */
const variantBase = (id: string): string | undefined => (id.endsWith(NEUTRAL_SUFFIX) ? id.slice(0, -NEUTRAL_SUFFIX.length) : undefined);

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
  const holders = new Map<string, string[]>();
  for (const r of rows) for (const id of new Set(r.maleMeshIds)) holders.set(id, [...(holders.get(id) ?? []), r.id]);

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
    .map((r) => ({ id: r.id, meshes: [...new Set(r.maleMeshIds)].map((m) => pieces.get(m)?.get(r.id) ?? meshOf(m)) }));
  const variants = new Map<string, ObjMesh[]>();
  for (const r of rows) {
    const id = `${r.id}${NEUTRAL_SUFFIX}`;
    for (const m of new Set(r.maleMeshIds)) {
      const piece = pieces.get(m)?.get(id);
      if (piece) variants.set(id, [...(variants.get(id) ?? []), piece]);
    }
  }
  return [...parts, ...[...variants].map(([id, ms]) => ({ id, meshes: ms }))];
}

/** `SplitContext` over the skeleton meshes the build has read (glTF space, before the offset); merged once per part. */
function splitContext(curation: Curation, skeletonParts: LayerPart[]): SplitContext {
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

// ---------------------------------------------------------------- build

/** What the build needs of one layer, whether hand-curated (the skeleton) or generated from rules. */
interface LayerInput {
  /** Every part of the layer, in catalog order. */
  rows: { id: string; name: string; maleMeshIds: string[] }[];
  /** The GLB part table: the parts with meshes, in `rows` order, then any variant entries. */
  glbParts: LayerPart[];
  catalog(textOf: (id: string) => PartText): CatalogData;
  curationWarnings: number;
  /** Generated layers only: what the rules excluded and the overrides applied. */
  generation?: LayerReport['generation'];
}

function skeletonInput(curation: Curation, skeletonParts: LayerPart[], warnings: number): LayerInput {
  return { rows: curation.parts, glbParts: skeletonParts, catalog: (textOf) => assembleCatalog(curation, textOf), curationWarnings: warnings };
}

/** A generated layer from its proposal (already regenerated and checked fresh): its meshes read and split. */
async function generatedInput(
  layer: GeneratedLayerId,
  generated: GeneratedLayer | undefined,
  rules: LayerRules | undefined,
  objDir: string,
  ctx: SplitContext,
): Promise<LayerInput> {
  if (!generated || !rules) throw new Error(`${layer} has no rules (LAYER_RULES): nothing to build`);
  const { proposal } = generated;
  const ids = [...new Set(proposal.parts.flatMap((p) => p.maleMeshIds))];
  const read = await readPartMeshes(objDir, ids);
  const meshes = new Map(ids.map((id, i) => [id, read[i]!]));
  return {
    rows: proposal.parts,
    glbParts: splitLayerParts(proposal.parts, meshes, rules.split?.bind(rules), ctx),
    catalog: (textOf) => assembleLayerCatalog(layer, proposal, textOf),
    curationWarnings: 0,
    generation: { excluded: proposal.excluded, overrides: generated.overrides },
  };
}

/** One layer: its GLB and report, and (for a full build) its catalog. Throws over the layer's budget, before anything is written. */
async function buildLayer(
  layer: LayerId,
  input: LayerInput,
  args: BuildArgs,
  offset: Vec3,
  previous: LayerReport | undefined,
): Promise<{ report: LayerReport; glb: Uint8Array; catalog?: CatalogData }> {
  // --ratio and --error come with --layer, and override only that layer's settings.
  const run: Pick<BuildArgs, 'ratio' | 'error'> = args.layer === layer ? args : {};
  const settings: LayerBuildSettings = {
    ...LAYER_BUILD_SETTINGS[layer],
    ...(run.ratio !== undefined ? { ratio: run.ratio } : {}),
    ...(run.error !== undefined ? { error: run.error } : {}),
  };
  const modelled = input.rows.filter((p) => p.maleMeshIds.length > 0);
  const variants = input.glbParts.map((p) => p.id).filter((id) => variantBase(id) !== undefined);
  const sourceTriangles = new Map(input.glbParts.map((p) => [p.id, p.meshes.reduce((n, m) => n + m.indices.length / 3, 0)]));

  const glb = await buildLayerGlb(input.glbParts, { layer, ...settings, offset });
  const budget = args.budgetOverride?.[layer] ?? GLB_BUDGET_BYTES[layer];
  if (glb.byteLength > budget) throw new Error(`${layer} GLB is ${glb.byteLength} bytes, over the ${budget}-byte budget`);
  const info = await inspectLayerGlb(glb);
  if (info.parts.map((p) => p.id).join() !== [...modelled.map((p) => p.id), ...variants].join()) {
    throw new Error('GLB part table does not match the modelled parts');
  }

  const nameOf = new Map(input.rows.map((p) => [p.id, p.name]));
  const name = (id: string) => {
    const base = variantBase(id);
    return base === undefined ? nameOf.get(id)! : `${nameOf.get(base)!} (${NEUTRAL_SUFFIX.slice(1)})`;
  };
  const perPart = info.parts.map((p) => ({
    id: p.id,
    name: name(p.id),
    sourceTriangles: sourceTriangles.get(p.id)!,
    triangles: p.triangles,
  }));
  const totalSource = perPart.reduce((n, p) => n + p.sourceTriangles, 0);
  const simplification: SimplificationReport = {
    ratio: settings.ratio,
    error: settings.error,
    sourceTriangles: totalSource,
    triangles: info.triangles,
    kept: round(info.triangles / totalSource),
    partsAboveRatio: perPart.filter((p) => p.triangles > Math.floor(settings.ratio * p.sourceTriangles)).length,
    largestParts: [...perPart].sort((a, b) => b.triangles - a.triangles || a.id.localeCompare(b.id)).slice(0, 10),
  };
  const heightM = round(info.bounds.max[1] - info.bounds.min[1]);
  const bounds = {
    min: info.bounds.min.map((v) => round(v)) as GlbBounds['min'],
    max: info.bounds.max.map((v) => round(v)) as GlbBounds['max'],
  };

  console.log(
    `${layer}: ${info.triangles} triangles (${(simplification.kept * 100).toFixed(1)}% of ${totalSource}) in ${info.chunks.length} chunks, ` +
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
    return { report: { ...previous, variants: { ...previous.variants, [args.outSuffix]: variant } }, glb };
  }

  const sources = await loadTextSources();
  const text = new Map(input.rows.map((p) => [p.id, resolveText(p.id, sources)]));
  const catalog = input.catalog((id) => text.get(id)!);
  const described = [...text.values()].filter((t) => t.description);
  const fromNcit = described.filter((t) => t.sources.includes('ncit')).length;
  const report: LayerReport = {
    parts: catalog.parts.length,
    groups: catalog.groups.length,
    partsWithMaleModel: modelled.length,
    // Distinct meshes: a mesh several parts share (cut by split) counts once.
    maleMeshes: new Set(modelled.flatMap((p) => p.maleMeshIds)).size,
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
  };
  return { report, glb, catalog };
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

  // The generated layers are regenerated in memory first: stale lists or overrides, and double assignments, fail here.
  const rules = args.rulesOverride ?? LAYER_RULES;
  const generationDir = args.curationDirOverride ?? CURATION_DIR;
  const generation = await generateFromSources({ objDir, meshHeaders, fma, skeleton: curation, curationDir: generationDir, rulesOverride: rules });
  const generationProblems = generationErrors(generation, generationDir);
  if (generationProblems.length > 0) {
    throw new Error(`layer generation has ${generationProblems.length} error(s):\n  ${generationProblems.join('\n  ')}`);
  }
  const assignment = assignmentSummary(generation);
  console.log(
    `assignment: ${assignment.assigned} assigned, ${assignment.excluded} excluded (${assignment.duplicates.length} duplicates), ` +
      `${assignment.unassigned} unassigned of ${assignment.meshes} meshes (gate: ${assignment.gate})`,
  );

  const modelled = curation.parts.filter((p) => p.maleMeshIds.length > 0);
  const skeletonParts: LayerPart[] = [];
  for (const p of modelled) skeletonParts.push({ id: p.id, meshes: await readPartMeshes(objDir, p.maleMeshIds) });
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

  // Build every layer and run every budget gate first: a failed gate writes nothing.
  const ctx = splitContext(curation, skeletonParts);
  const built = new Map<LayerId, Awaited<ReturnType<typeof buildLayer>>>();
  for (const layer of layers) {
    const input =
      layer === 'skeleton'
        ? skeletonInput(curation, skeletonParts, check.warnings.length)
        : await generatedInput(layer, generation.layers[layer], rules[layer], objDir, ctx);
    built.set(layer, await buildLayer(layer, input, args, offset, previous?.layers[layer]));
  }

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
  for (const [name, text] of pending) files.push({ path: join(DATA_DIR, name), data: text });
  const report: BuildReport = { reportVersion: 2, placement: placed, layers: reportLayers, catalog: catalogReport, assignment };
  files.push({ path: REPORT_PATH, data: `${JSON.stringify(report, null, 2)}\n` });
  return { report, files };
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

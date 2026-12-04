import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BodyGroup, BodyPart, CatalogData } from '../../../packages/human-body/src/core/types.js';
import { placement, SKIN_MESH_ID, toYUpMeters, toYUpNormals, type Box3 } from './coords.js';
import { CURATION_DIR, loadCuration, validateCuration, type Curation } from './curation.js';
import { bp3dObjDir } from './fetch.js';
import { loadFmaIndex } from './fma.js';
import type { GlbBounds, Vec3 } from './glb.js';
import { buildLayerGlb, inspectLayerGlb, type LayerPart } from './layer-glb.js';
import { parseObj, readMeshHeaders, type ObjMesh } from './obj.js';
import { loadTextSources, resolveText } from './text.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_DIR = resolve(ROOT, '..', '..', 'packages', 'human-body');

/** A typed TypeScript module, not JSON: the built package then loads in plain Node (no JSON import attributes). */
export const CATALOG_PATH = join(PACKAGE_DIR, 'src', 'data', 'skeleton.ts');
export const REPORT_PATH = join(ROOT, 'out', 'report.json');
export const glbPath = (suffix: string) => join(PACKAGE_DIR, 'assets', 'male', `skeleton${suffix}.glb`);

export const GLB_BUDGET_BYTES = 5_000_000;
const MALE_MODEL = { dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0' } as const;

// ---------------------------------------------------------------- arguments

export interface BuildArgs {
  /**
   * Target fraction of triangles to keep per part; most parts stop earlier, at the error bound. 0.15 (Phase 1:
   * 0.22) keeps the chunked skeleton layer, with its per-vertex part index, inside the 5 MB budget.
   */
  ratio: number;
  /** Maximum simplification error, relative to each part's size. */
  error: number;
  /** Non-empty: write only `assets/male/skeleton<suffix>.glb` and a report section; leave the catalog alone. */
  outSuffix: string;
}

/**
 * `--name value` or `--name=value`. Hand-rolled because node's parseArgs refuses a value that starts
 * with "-" (as in `--out-suffix -mobile`). A leading `--` (from `pnpm run … -- …`) is ignored.
 */
export function parseBuildArgs(argv: string[]): BuildArgs {
  const values: Record<'ratio' | 'error' | 'out-suffix', string> = { ratio: '0.15', error: '0.002', 'out-suffix': '' };
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(args[i]!);
    const name = m?.[1];
    if (!m || !name || !Object.hasOwn(values, name)) throw new Error(`unknown argument "${args[i]}"`);
    const value = m[2] ?? args[++i];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    values[name as keyof typeof values] = value;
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
  return { ratio: fraction('ratio', values.ratio), error: fraction('error', values.error), outSuffix };
}

// ---------------------------------------------------------------- catalog

export interface PartText {
  description?: string;
  synonyms: string[];
}

/** Builds the package catalog from the curation; `textOf` supplies descriptions and synonyms per part. */
export function assembleCatalog(c: Curation, textOf: (id: string) => PartText): CatalogData {
  const parentOf = new Map(c.groups.map((g) => [g.id, g.parentId]));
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

  const parts = c.parts.map((p): BodyPart => {
    const { description, synonyms } = textOf(p.id);
    return {
      id: p.id,
      name: p.name,
      system: 'skeleton',
      kind: p.kind,
      side: p.side,
      region: p.region,
      path: lineage(p.groupId),
      models: p.maleMeshIds.length > 0 ? { male: { ...MALE_MODEL, sourceIds: [...p.maleMeshIds] } } : {},
      ...(description ? { description } : {}),
      ...(synonyms.length > 0 ? { synonyms: [...synonyms] } : {}),
    };
  });

  const groups = c.groups.map(
    (g): BodyGroup => ({
      id: g.id,
      name: g.name,
      system: 'skeleton',
      path: g.parentId === null ? [] : lineage(g.parentId),
      childIds: [
        ...c.groups.filter((x) => x.parentId === g.id).map((x) => x.id),
        ...c.parts.filter((p) => p.groupId === g.id).map((p) => p.id),
      ],
    }),
  );

  return {
    version: 1,
    parts,
    groups,
    models: [{ sex: 'male', system: 'skeleton', file: 'male/skeleton.glb', ages: [1, 100], representsAge: 30 }],
  };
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

export interface BuildReport {
  placement: PlacementReport;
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
    return JSON.parse(await readFile(REPORT_PATH, 'utf8')) as BuildReport;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export async function build(args: BuildArgs): Promise<BuildReport> {
  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const curation = loadCuration(CURATION_DIR);
  const check = validateCuration(curation, { meshHeaders, fma });
  if (check.errors.length > 0) {
    throw new Error(`curation has ${check.errors.length} error(s):\n  ${check.errors.join('\n  ')}`);
  }
  console.log(`curation: ${curation.parts.length} parts, ${curation.groups.length} groups, ${check.warnings.length} warnings`);

  const modelled = curation.parts.filter((p) => p.maleMeshIds.length > 0);
  const layerParts: LayerPart[] = [];
  for (const p of modelled) layerParts.push({ id: p.id, meshes: await readPartMeshes(objDir, p.maleMeshIds) });
  const sourceTriangles = new Map(layerParts.map((p) => [p.id, p.meshes.reduce((n, m) => n + m.indices.length / 3, 0)]));
  // The skin is not drawn yet, but its soles are the lowest point of the body: it sets the floor for every layer.
  const [skin] = await readPartMeshes(objDir, [SKIN_MESH_ID]);
  const { offset } = placement([...layerParts.flatMap((p) => p.meshes.map((m) => boundsOf(m.positions))), boundsOf(skin!.positions)]);
  const placed: PlacementReport = { offset: offset.map((v) => round(v, 6)) as Vec3, floorMeshId: SKIN_MESH_ID };
  console.log(`meshes: ${layerParts.length} parts read; offset ${offset.map((v) => v.toFixed(4)).join(', ')} m (floor: ${SKIN_MESH_ID})`);

  const glb = await buildLayerGlb(layerParts, { layer: 'skeleton', ratio: args.ratio, error: args.error, offset });
  const info = await inspectLayerGlb(glb);
  if (info.parts.map((p) => p.id).join() !== modelled.map((p) => p.id).join()) throw new Error('GLB part table does not match the modelled parts');

  const nameOf = new Map(curation.parts.map((p) => [p.id, p.name]));
  const perPart = info.parts.map((p) => ({
    id: p.id,
    name: nameOf.get(p.id)!,
    sourceTriangles: sourceTriangles.get(p.id)!,
    triangles: p.triangles,
  }));
  const totalSource = perPart.reduce((n, p) => n + p.sourceTriangles, 0);
  const simplification: SimplificationReport = {
    ratio: args.ratio,
    error: args.error,
    sourceTriangles: totalSource,
    triangles: info.triangles,
    kept: round(info.triangles / totalSource),
    partsAboveRatio: perPart.filter((p) => p.triangles > Math.floor(args.ratio * p.sourceTriangles)).length,
    largestParts: [...perPart].sort((a, b) => b.triangles - a.triangles || a.id.localeCompare(b.id)).slice(0, 10),
  };
  const heightM = round(info.bounds.max[1] - info.bounds.min[1]);
  const bounds = {
    min: info.bounds.min.map((v) => round(v)) as GlbBounds['min'],
    max: info.bounds.max.map((v) => round(v)) as GlbBounds['max'],
  };

  const file = glbPath(args.outSuffix);
  const previous = await readExistingReport();
  let report: BuildReport;
  if (args.outSuffix !== '') {
    if (!previous) throw new Error(`${REPORT_PATH} not found: run the default build before writing a variant`);
    if (previous.placement?.offset.join() !== placed.offset.join()) {
      throw new Error(`the placement differs from the default build's in ${REPORT_PATH}: run the default build again first`);
    }
    await writeAtomic(file, glb);
    const variant: VariantReport = {
      file: `male/skeleton${args.outSuffix}.glb`,
      chunks: info.chunks.length,
      triangles: info.triangles,
      vertices: info.vertices,
      glbBytes: glb.byteLength,
      heightM,
      simplification,
    };
    report = { ...previous, variants: { ...previous.variants, [args.outSuffix]: variant } };
  } else {
    const sources = await loadTextSources();
    const text = new Map(curation.parts.map((p) => [p.id, resolveText(p.id, sources)]));
    const catalog = assembleCatalog(curation, (id) => text.get(id)!);
    const described = [...text.values()].filter((t) => t.description);
    const fromNcit = described.filter((t) => t.sources.includes('ncit')).length;
    await writeAtomic(file, glb);
    await writeAtomic(CATALOG_PATH, formatCatalog(catalog));
    report = {
      placement: placed,
      parts: catalog.parts.length,
      groups: catalog.groups.length,
      partsWithMaleModel: modelled.length,
      maleMeshes: modelled.reduce((n, p) => n + p.maleMeshIds.length, 0),
      chunks: info.chunks.length,
      triangles: info.triangles,
      vertices: info.vertices,
      glbBytes: glb.byteLength,
      glbBudgetBytes: GLB_BUDGET_BYTES,
      heightM,
      bounds,
      missingMale: curation.parts.filter((p) => p.maleMeshIds.length === 0).map((p) => p.id),
      withoutDescription: catalog.parts.filter((p) => !p.description).map((p) => ({ id: p.id, name: p.name })),
      descriptionSources: { ncit: fromNcit, uberon: described.length - fromNcit, none: text.size - described.length },
      curationWarnings: check.warnings.length,
      simplification,
      variants: previous?.variants ?? {},
    };
  }
  await writeAtomic(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);

  console.log(
    `wrote ${file}: ${info.triangles} triangles (${(simplification.kept * 100).toFixed(1)}% of ${totalSource}) in ${info.chunks.length} chunks, ` +
      `${glb.byteLength} bytes, height ${heightM} m`,
  );
  if (glb.byteLength > GLB_BUDGET_BYTES) console.warn(`WARNING: GLB exceeds the ${GLB_BUDGET_BYTES}-byte budget`);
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

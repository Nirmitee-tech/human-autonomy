// The female skeleton's source (spec §9.8, plan Task 7). tools/female exports one OBJ file per part in BodyParts3D's
// own layout: mm with +X patient left, -Y anterior and +Z superior (so `toYUpMeters` applies unchanged), and the
// `# File ID`, `# Concept ID` and `# English name` header lines. Its manifest.json gives each mesh's dataset, method and
// licence, and the IDs of the source data its geometry comes from (ruling R43). curation/female-skeleton-meshes.csv maps
// each part she has to its meshes, as skeleton-parts.csv's male_mesh_ids do for him. Her placement is her own, on the
// male's floor.
import { readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PartModel } from '../../../packages/human-body/src/core/types.js';
import { placement, toYUpMeters, toYUpNormals, type Box3 } from './coords.js';
import { CURATION_DIR, readTable, type Curation } from './curation.js';
import { fetchSource } from './fetch.js';
import type { Vec3 } from './glb.js';
import type { LayerPart } from './layer-glb.js';
import { parseObj, type ObjMesh } from './obj.js';

export const FEMALE_SOURCE_ID = 'vhf-skeleton';
export const FEMALE_MESHES_FILE = 'female-skeleton-meshes.csv';
const MESH_COLUMNS = ['part_id', 'mesh_ids'] as const;
const MANIFEST_FILE = 'manifest.json';

/** How a female bone may be made. */
const METHODS: readonly PartModel['method'][] = ['ct-segmentation', 'template-fit', 'registered-mesh'];

/**
 * The datasets a female mesh's geometry may come from (ruling R43), each with its licence (these are the only
 * dataset-licence pairs), the methods its meshes may be made by, and the form of its source IDs:
 * - `VHF CT`: bones segmented from the Visible Human Female CT by TotalSegmentator's `total` task, named
 *   `TotalSegmentator:<class>`. No part has this dataset since 2026-12-06 (every bone traced from the CT became a
 *   BodyParts3D template warped onto it); it stays valid for a future CT-traced bone. The NLM credit does not depend on
 *   it: the CT is the target every template was fitted to, so the `attribution` string and ATTRIBUTION.md credit it
 *   whatever the parts name.
 * - `HuBMAP VH_F v1.10`: the united female GLB's node names (`VH_F_...`).
 * - `BodyParts3D 4.0`: the male template bones fitted to her CT, by their BodyParts3D file IDs (`FJ...`).
 * The Denver VHF meshes (CC BY 4.0), a follow-up, would join here.
 */
export const FEMALE_PROVENANCE: Readonly<Record<string, { licence: string; methods: readonly PartModel['method'][]; ids: RegExp }>> = {
  'VHF CT': { licence: 'NLM Terms and Conditions', methods: ['ct-segmentation', 'template-fit'], ids: /^TotalSegmentator:\w+(#(left|right)_\d+)?$/ },
  'HuBMAP VH_F v1.10': { licence: 'CC BY 4.0', methods: ['registered-mesh'], ids: /^VH_F_\w+$/ },
  'BodyParts3D 4.0': { licence: 'CC BY 4.0', methods: ['template-fit'], ids: /^FJ\d+$/ },
};

/**
 * The male's calcanei (right, left). His skin's soles lie below them by the sole thickness, and her lowest bone stands
 * that far above the floor, so both bodies stand on the same floor.
 */
export const MALE_HEEL_IDS: readonly string[] = ['FMA24497', 'FMA24498'];

/** The directory of the female skeleton's OBJ files and manifest: sources.json's `vhf-skeleton`, checked and unzipped. */
export const femaleSkeletonDir = (): Promise<string> => fetchSource(FEMALE_SOURCE_ID);

// ---------------------------------------------------------------- the mapping CSV

/** One part she has, and the File IDs of its meshes. */
export interface FemaleMeshRow {
  partId: string;
  meshIds: string[];
}

/** Parses curation/female-skeleton-meshes.csv (`part_id,mesh_ids`): each part once, each with meshes, no mesh twice. */
export function parseFemaleMeshRows(csv: string): FemaleMeshRow[] {
  const rows = readTable(csv, MESH_COLUMNS, FEMALE_MESHES_FILE).map((r, i): FemaleMeshRow => {
    const meshIds = r.mesh_ids.split(/\s+/).filter(Boolean);
    if (meshIds.length === 0) throw new Error(`${FEMALE_MESHES_FILE} row ${i + 1}: ${r.part_id} lists no meshes`);
    return { partId: r.part_id, meshIds };
  });
  const owner = new Map<string, string>();
  const parts = new Set<string>();
  for (const r of rows) {
    if (parts.has(r.partId)) throw new Error(`${FEMALE_MESHES_FILE}: ${r.partId} is listed twice`);
    parts.add(r.partId);
    for (const m of r.meshIds) {
      const other = owner.get(m);
      if (other !== undefined) throw new Error(`${FEMALE_MESHES_FILE}: mesh ${m} is listed by ${other} and ${r.partId}`);
      owner.set(m, r.partId);
    }
  }
  return rows;
}

export function loadFemaleMeshRows(dir = CURATION_DIR): FemaleMeshRow[] {
  return parseFemaleMeshRows(readFileSync(join(dir, FEMALE_MESHES_FILE), 'utf8'));
}

// ---------------------------------------------------------------- the source

/** One mesh of the export's manifest.json, keyed there by File ID. */
export interface FemaleManifestEntry {
  part_id: string;
  source: string;
  /** The IDs of the source data its geometry comes from, in that dataset's own terms (FEMALE_PROVENANCE). */
  source_ids: string[];
  method: string;
  dataset: string;
  licence: string;
  triangles: number;
  sha256: string;
}
export type FemaleManifest = Record<string, FemaleManifestEntry>;

export async function readFemaleManifest(dir: string): Promise<FemaleManifest> {
  return JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8')) as FemaleManifest;
}

/**
 * Every OBJ file in `dir`, keyed by its Concept ID: the part it models. The map holds `partIds` in their order, each
 * with its meshes in File ID order, in glTF space (metres, Y-up) before any offset. Throws on a file whose File ID is
 * not its name, on a mesh whose Concept ID is not in `partIds` (the mapping CSV's parts), and on a part with no mesh.
 */
export async function readFemaleMeshes(dir: string, partIds: string[]): Promise<Map<string, ObjMesh[]>> {
  const byPart = new Map<string, ObjMesh[]>(partIds.map((id) => [id, []]));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.obj')).sort();
  for (const f of files) {
    const m = parseObj(await readFile(join(dir, f), 'utf8'));
    if (`${m.fileId}.obj` !== f) throw new Error(`${f}: header says File ID ${m.fileId || '(none)'}`);
    const meshes = byPart.get(m.conceptId);
    if (!meshes) throw new Error(`${f}: Concept ID ${m.conceptId || '(none)'} is not a part in ${FEMALE_MESHES_FILE}`);
    meshes.push({ ...m, positions: toYUpMeters(m.positions), normals: toYUpNormals(m.normals) });
  }
  const empty = [...byPart].filter(([, ms]) => ms.length === 0).map(([id]) => id);
  if (empty.length > 0) throw new Error(`no female mesh for ${empty.join(', ')} (listed in ${FEMALE_MESHES_FILE})`);
  return byPart;
}

/**
 * A part's female model from the manifest: the dataset, method and licence its meshes share, each pair as
 * FEMALE_PROVENANCE allows it, and as `sourceIds` their source IDs (in File ID order), in the dataset's own terms.
 */
export function femaleModel(partId: string, manifest: FemaleManifest): PartModel {
  const ids = Object.keys(manifest).filter((f) => manifest[f]!.part_id === partId).sort();
  if (ids.length === 0) throw new Error(`${partId}: no female mesh in the manifest`);
  for (const f of ids) {
    const e = manifest[f]!;
    const allowed = Object.hasOwn(FEMALE_PROVENANCE, e.dataset) ? FEMALE_PROVENANCE[e.dataset] : undefined;
    if (!allowed) throw new Error(`${f}: unknown dataset "${e.dataset}"`);
    if (!(METHODS as readonly string[]).includes(e.method)) throw new Error(`${f}: unknown method "${e.method}"`);
    if (!(allowed.methods as readonly string[]).includes(e.method)) {
      throw new Error(`${f}: method "${e.method}" is not one of ${e.dataset}'s (${allowed.methods.join(', ')})`);
    }
    if (e.licence !== allowed.licence) throw new Error(`${f}: licence "${e.licence}" is not ${e.dataset}'s (${allowed.licence})`);
    if (!Array.isArray(e.source_ids) || e.source_ids.length === 0) throw new Error(`${f}: no source_ids`);
    const bad = e.source_ids.find((id) => typeof id !== 'string' || !allowed.ids.test(id));
    if (bad !== undefined) throw new Error(`${f}: source id "${bad}" is not a ${e.dataset} id`);
  }
  const [first, ...rest] = ids.map((f) => manifest[f]!);
  if (rest.some((e) => e.dataset !== first!.dataset || e.method !== first!.method || e.licence !== first!.licence)) {
    throw new Error(`${partId}: its female meshes differ in dataset, method or licence`);
  }
  return {
    dataset: first!.dataset,
    method: first!.method as PartModel['method'],
    licence: first!.licence,
    sourceIds: ids.flatMap((f) => manifest[f]!.source_ids),
  };
}

// ---------------------------------------------------------------- placement

export function boxOf(meshes: readonly ObjMesh[]): Box3 {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    for (let i = 0; i < m.positions.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        const v = m.positions[i + a]!;
        if (v < min[a]!) min[a] = v;
        if (v > max[a]!) max[a] = v;
      }
    }
  }
  return { min, max };
}

/**
 * The male's sole thickness (metres): from his skin's soles (FJ2810) up to the lowest point of his calcanei. Both in
 * glTF space before the offset.
 */
export function soleThickness(skin: ObjMesh, heels: readonly ObjMesh[]): number {
  if (heels.length === 0) throw new Error('soleThickness: no calcaneus mesh');
  const sole = boxOf([skin]).min[1];
  const heel = boxOf(heels).min[1];
  if (heel < sole) throw new Error(`soleThickness: the calcaneus reaches below the skin's soles (${heel} < ${sole} m)`);
  return heel - sole;
}

/**
 * Her offset, from her own bones (`boxes`, glTF space before the offset): her box centred on x = 0 and z = 0, and in y
 * her lowest bone `soleM` above y = 0 (the male's sole thickness: the floor is her lowest bone less his sole), so her
 * box grown down by the sole has its min y at 0, as his skeleton and skin do.
 */
export function femalePlacement(boxes: Box3[], soleM: number): { offset: Vec3 } {
  if (!(soleM >= 0)) throw new Error(`the sole thickness must be a number >= 0, got ${soleM}`);
  const { offset } = placement(boxes);
  return { offset: [offset[0], offset[1] + soleM, offset[2]] };
}

// ---------------------------------------------------------------- the whole source

/** The female skeleton as the build needs it. */
export interface FemaleSkeleton {
  /** Her parts, in curation order: the female GLB's table. Meshes in glTF space, before the offset. */
  parts: LayerPart[];
  /** Her model per part (the catalog's `models.female`), in curation order. */
  models: Map<string, PartModel>;
  /** OBJ files read. */
  meshes: number;
  /** Curation parts she has no mesh for, in curation order. */
  missing: string[];
  /** Her offset (femalePlacement). */
  offset: Vec3;
  /** Her lowest bone: the first in curation order whose lowest point is her lowest. */
  lowestPartId: string;
  /** The male's sole thickness she stands on (metres). */
  soleM: number;
}

/**
 * Reads and checks the female source against the curation: the mapping names curation parts and, for each, exactly
 * the meshes the source has for it; the manifest lists exactly the OBJ files, each with the part its header names.
 * `dir` and `rows` default to the real source and curation/female-skeleton-meshes.csv.
 */
export async function loadFemaleSkeleton(
  curation: Curation,
  soleM: number,
  opts: { dir?: string; rows?: FemaleMeshRow[] } = {},
): Promise<FemaleSkeleton> {
  const rows = opts.rows ?? loadFemaleMeshRows();
  const known = new Set(curation.parts.map((p) => p.id));
  for (const r of rows) if (!known.has(r.partId)) throw new Error(`${FEMALE_MESHES_FILE}: ${r.partId} is not a skeleton part`);
  const dir = opts.dir ?? (await femaleSkeletonDir());

  const meshes = await readFemaleMeshes(dir, rows.map((r) => r.partId));
  for (const r of rows) {
    const listed = [...r.meshIds].sort().join(' ');
    const found = meshes.get(r.partId)!.map((m) => m.fileId).join(' ');
    if (listed !== found) throw new Error(`${r.partId}: ${FEMALE_MESHES_FILE} lists ${listed}, the source has ${found}`);
  }
  const all = [...meshes.values()].flat();
  const manifest = await readFemaleManifest(dir);
  const fileIds = all.map((m) => m.fileId).sort();
  const listed = Object.keys(manifest).sort();
  if (listed.join() !== fileIds.join()) throw new Error(`${MANIFEST_FILE} lists ${listed.join(' ')}, the OBJ files are ${fileIds.join(' ')}`);
  for (const m of all) {
    const part = manifest[m.fileId]!.part_id;
    if (part !== m.conceptId) throw new Error(`${MANIFEST_FILE}: ${m.fileId} is ${part}, its OBJ file says ${m.conceptId}`);
  }

  const parts = curation.parts.filter((p) => meshes.has(p.id)).map((p): LayerPart => ({ id: p.id, meshes: meshes.get(p.id)! }));
  const boxes = parts.map((p) => boxOf(p.meshes));
  const lowest = boxes.reduce((best, b, i) => (b.min[1] < boxes[best]!.min[1] ? i : best), 0);
  return {
    parts,
    models: new Map(parts.map((p) => [p.id, femaleModel(p.id, manifest)])),
    meshes: all.length,
    missing: curation.parts.filter((p) => !meshes.has(p.id)).map((p) => p.id),
    offset: femalePlacement(boxes, soleM).offset,
    lowestPartId: parts[lowest]!.id,
    soleM,
  };
}

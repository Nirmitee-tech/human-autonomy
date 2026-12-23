// The nervous and lymphatic layers' own meshes for one body: the drawn nerves and lymph vessels, and HuBMAP's spinal cord
// or tonsils laid in it. Drawing a layer takes about fifteen seconds, so the meshes are kept in tools/pipeline/.cache under
// a hash of all they depend on: the pinned sources, the rows they are read by, and the text of the code that makes them.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PartModel, Sex } from '../../../../packages/human-body/src/core/types.js';
import type { Curation } from '../curation.js';
import { readBodyMap } from '../female-map.js';
import type { FemaleSkeleton } from '../female-source.js';
import { fetchSource, pinnedSha256, type SourceId } from '../fetch.js';
import type { LayerPart } from '../layer-glb.js';
import { readPartMeshes, type RegisteredMeshes } from '../layer-input.js';
import { HUBMAP_MESH_PREFIX, type GeneratedLayerId } from '../layer-rules.js';
import { weldByPosition } from '../mesh-cleanup.js';
import type { ObjMesh } from '../obj.js';
import { drawBody, herBody, hisBody, type DrawnBody, type HisSources } from './bodies.js';
import { layCord } from './cord.js';
import { meshOf } from './draw.js';
import { CORD_DATASET, CORD_SOURCE, cordNode, layTonsil, readCord, readTonsil, segmentsOf, TONSIL_AT, TONSIL_DATASET, TONSIL_SOURCE, tonsilNode } from './hubmap.js';
import { drawnMeshId } from './ids.js';
import { Side } from './kit.js';
import { LYMPH } from './lymph.js';
import { NERVES } from './nerves.js';

export type DrawnLayerId = Extract<GeneratedLayerId, 'nervous' | 'lymphatic'>;
export const isDrawnLayer = (layer: string): layer is DrawnLayerId => layer === 'nervous' || layer === 'lymphatic';

/** A drawn part's model: no scan of it, so the catalog says so. */
export const DRAWN_MODEL = { dataset: 'Drawn for this package', method: 'drawn', licence: 'CC BY 4.0' } as const;

/** HuBMAP's sources of a layer's parts in one body. */
export const realSources = (layer: DrawnLayerId, sex: Sex): SourceId[] => (layer === 'nervous' ? [CORD_SOURCE[sex]] : [TONSIL_SOURCE[sex].right, TONSIL_SOURCE[sex].left]);

export interface DrawnInputs {
  curation: Curation;
  /** His skeleton's parts, read (glTF space, before the offset). */
  skeleton: readonly LayerPart[];
  /** His skin mesh. */
  skin: ObjMesh;
  objDir: string;
  organs: readonly { name: string; maleMeshIds: readonly string[] }[];
  /** His arteries and veins. */
  vessels: HisSources['vessels'];
  herSkeleton(): Promise<FemaleSkeleton>;
  cacheDir?: string;
}

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = join(SRC, '..', '.cache', 'drawn');
/** Code outside src/drawn that the meshes depend on. */
const ALSO = ['coords.ts', 'female-map.ts', 'female-source.ts', 'lungs/hubmap.ts', 'mesh-cleanup.ts', 'obj.ts', 'skin/vec.ts'];
const sourceText = (): string =>
  [...readdirSync(join(SRC, 'drawn')).filter((f) => f.endsWith('.ts')).sort().map((f) => `drawn/${f}`), ...ALSO].map((f) => `${f}\n${readFileSync(join(SRC, f), 'utf8')}`).join('\n');

/** What a mesh of these layers comes from. */
function modelsOf(layer: DrawnLayerId, sex: Sex, meshIds: Iterable<string>): Map<string, PartModel> {
  const real = new Map<string, PartModel>();
  const add = (his: string, dataset: string, node: string) => real.set(`${HUBMAP_MESH_PREFIX}${his}`, { dataset, method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: [node] });
  if (layer === 'nervous') for (const s of segmentsOf(sex)) add(cordNode('male', s), CORD_DATASET[sex], cordNode(sex, s));
  else for (const side of ['right', 'left'] as const) add(tonsilNode('male', side), TONSIL_DATASET[sex], tonsilNode(sex, side));
  return new Map([...meshIds].map((id) => [id, real.get(id) ?? { ...DRAWN_MODEL, sourceIds: [id] }]));
}

/**
 * Makes a layer's meshes in a body, by mesh id: HuBMAP's go by his node's name in both bodies, as the part lists have them.
 * The ones that will be simplified are welded: copies of a vertex stop the simplifier.
 */
async function make(layer: DrawnLayerId, sex: Sex, body: DrawnBody): Promise<Map<string, ObjMesh>> {
  const out = new Map<string, ObjMesh>();
  if (layer === 'nervous') {
    const cord = layCord(await readCord(await fetchSource(CORD_SOURCE[sex]), sex), body.cord);
    for (const [segment, mesh] of cord) out.set(`${HUBMAP_MESH_PREFIX}${cordNode('male', segment)}`, sex === 'female' ? weldByPosition(mesh) : mesh);
  } else {
    for (const side of ['right', 'left'] as const) {
      const tonsil = await readTonsil(await fetchSource(TONSIL_SOURCE[sex][side]), sex, side);
      out.set(`${HUBMAP_MESH_PREFIX}${tonsilNode('male', side)}`, weldByPosition(layTonsil(tonsil, new Side(body.guides, side).at(...TONSIL_AT))));
    }
  }
  for (const [label, drawn] of drawBody(layer === 'nervous' ? NERVES : LYMPH, body)) {
    const id = drawnMeshId(label);
    if (out.has(id)) throw new Error(`${layer}: two parts have the mesh id ${id}`);
    out.set(id, meshOf(drawn, id, label));
  }
  return out;
}

// ---------------------------------------------------------------- the cache

const ARRAYS = ['positions', 'normals', 'indices'] as const;
interface Entry {
  key: string;
  /** Each mesh's id, name, and how many numbers each of ARRAYS holds; they follow one another after this line. */
  meshes: { id: string; name: string; sizes: number[] }[];
}

async function readCache(file: string, key: string): Promise<Map<string, ObjMesh> | undefined> {
  const bytes = await readFile(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  });
  const end = bytes?.indexOf(10) ?? -1;
  if (!bytes || end < 0) return undefined;
  let entry: Entry;
  try {
    entry = JSON.parse(bytes.toString('utf8', 0, end)) as Entry;
  } catch {
    return undefined;
  }
  if (entry.key !== key || bytes.length !== end + 1 + 4 * entry.meshes.flatMap((m) => m.sizes).reduce((a, b) => a + b, 0)) return undefined;
  let at = end + 1;
  const next = (n: number): ArrayBuffer => {
    const part = Uint8Array.from(bytes.subarray(at, at + n * 4)).buffer;
    at += n * 4;
    return part;
  };
  return new Map(entry.meshes.map(({ id, name, sizes }) => [
    id,
    { fileId: id, conceptId: '', name, positions: new Float32Array(next(sizes[0]!)), normals: new Float32Array(next(sizes[1]!)), indices: new Uint32Array(next(sizes[2]!)) },
  ]));
}

async function writeCache(file: string, key: string, meshes: ReadonlyMap<string, ObjMesh>): Promise<void> {
  const entry: Entry = { key, meshes: [...meshes].map(([id, m]) => ({ id, name: m.name, sizes: ARRAYS.map((a) => m[a].length) })) };
  const arrays = [...meshes.values()].flatMap((m) => ARRAYS.map((a) => new Uint8Array(m[a].buffer, m[a].byteOffset, m[a].byteLength)));
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, Buffer.concat([Buffer.from(`${JSON.stringify(entry)}\n`), ...arrays]));
  await rename(tmp, file);
}

// ---------------------------------------------------------------- for the build

/** Gives a layer's meshes in a body, with their models: from the cache, or made afresh. Each body is read once, when it is needed. */
export function drawnLayers(from: DrawnInputs): (layer: DrawnLayerId, sex: Sex) => Promise<RegisteredMeshes> {
  const once = <T>(f: () => Promise<T>) => {
    let made: Promise<T> | undefined;
    return () => (made ??= f());
  };
  const medulla = from.organs.find((r) => r.name === 'Medulla oblongata')?.maleMeshIds ?? [];
  const his = once(async (): Promise<HisSources> => {
    const [mesh] = await readPartMeshes(from.objDir, [...medulla]);
    if (!mesh) throw new Error('the spinal cord starts at the medulla oblongata, which the organs layer does not have');
    return { curation: from.curation, skeleton: from.skeleton, skin: from.skin, medulla: mesh, vessels: from.vessels, objDir: from.objDir };
  });
  const bodies: Record<Sex, () => Promise<DrawnBody>> = {
    male: once(async () => hisBody(await his())),
    female: once(async () => {
      const [skin] = await readPartMeshes(await fetchSource('vhf-skin'), ['skin']);
      return herBody(await his(), { skeleton: (await from.herSkeleton()).parts, skin: skin!, map: await readBodyMap(await fetchSource('vhf-body-map')) });
    }),
  };
  const rows = JSON.stringify([from.curation.parts.map((p) => [p.id, p.name, p.maleMeshIds]), from.vessels.map((v) => [v.name, v.maleMeshIds]), medulla]);
  return async (layer, sex) => {
    const sources: SourceId[] = ['bp3d-isa-obj', ...realSources(layer, sex), ...(sex === 'female' ? (['vhf-skeleton', 'vhf-skin', 'vhf-body-map'] as const) : [])];
    const pins = await Promise.all(sources.map(pinnedSha256));
    const key = createHash('sha256').update(JSON.stringify([layer, sex, pins])).update(rows).update(sourceText()).digest('hex');
    const file = join(from.cacheDir ?? CACHE_DIR, `${layer}-${sex}.bin`);
    let meshes = await readCache(file, key);
    if (!meshes) {
      console.log(`${layer}: drawing in ${sex === 'male' ? 'his' : 'her'} body (nothing kept for these inputs)`);
      meshes = await make(layer, sex, await bodies[sex]());
      await writeCache(file, key, meshes);
    }
    // Her cord and both bodies' tonsils are far finer than they need to be; his cord and all that is drawn are not.
    const fine = [...meshes.keys()].filter((id) => id.startsWith(HUBMAP_MESH_PREFIX) && (layer === 'lymphatic' || sex === 'female'));
    return { meshes, models: modelsOf(layer, sex, meshes.keys()), simplify: new Set(fine) };
  };
}

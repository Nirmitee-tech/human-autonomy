// The fitted lobes, cached in tools/pipeline/.cache (ruling C19): `fitLungs` takes about a minute, so the build fits
// only when its inputs change. The key is a hash of everything the fit reads: the HuBMAP file (its pinned sha256), the
// content of each BodyParts3D input mesh by the role it plays (mesh-hash.ts's hashes), the gates, the airway pairs, the
// text of every src/lungs/*.ts file (ruling C36: a change to the fit's code refits without a manual bump) and
// FIT_METHOD_VERSION, kept as an explicit extra for changes outside those files. The fit
// does not depend on the order of its inputs (ruling C20), so neither does the key. A missing, corrupt or other-key
// entry is a miss. The gates are not cached: the build runs them on the lobes, cached or fresh.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ObjMesh } from '../obj.js';
import { LUNG_GATES } from './checks.js';
import { AIRWAY_PAIRS, FIT_METHOD_VERSION, type SideFit } from './fit.js';
import { LOBE_NODES, type LungSide } from './hubmap.js';
import type { LungInputParts } from './inputs.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** One entry: the last fit. A different key replaces it. */
export const LUNG_FIT_CACHE = join(ROOT, '.cache', 'lung-fit.json');
/** The entry format. */
const ENTRY_VERSION = 1;

/** What `fitLungs` gives the build: the lobes by FMA lobe id (`LOBE_NODES` order), each lobe's HuBMAP nodes, the fit's record. */
export interface FittedLungs {
  lobes: Map<string, ObjMesh>;
  sourceIds: Map<string, string[]>;
  fits: Record<LungSide, SideFit>;
}

export interface LungFitKeyInput {
  /** The HuBMAP lung's pinned sha256 (sources.json). */
  hubmapSha256: string;
  parts: LungInputParts;
  /** Each input mesh's content hash (mesh-hash.ts: the sha256 of its geometry lines). */
  hashes: ReadonlyMap<string, string>;
  /** Default FIT_METHOD_VERSION. */
  version?: number;
  /** Default LUNG_GATES (a test replaces it to see the key follow the gate values). */
  gates?: unknown;
  /** Default AIRWAY_PAIRS. */
  airwayPairs?: unknown;
  /** Default: the text of every src/lungs/*.ts, in file-name order. */
  sources?: string;
}

const LUNGS_DIR = dirname(fileURLToPath(import.meta.url));
/** The text of every `src/lungs/*.ts`, each under its file name, in name order. */
export function lungSourceText(dir = LUNGS_DIR): string {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => `${f}\n${readFileSync(join(dir, f), 'utf8')}`)
    .join('\n');
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * The cache key: the sha256 of the fit's inputs in canonical form. Trees are keyed by FMA label and side (the fit
 * pairs them by label, the gates read them by side); ribs, heart walls and the diaphragm each count as one set of
 * meshes. Every list is sorted, so the order of the rows and their meshes does not count.
 */
export function lungFitKey(k: LungFitKeyInput): string {
  const hashOf = (id: string) => {
    const h = k.hashes.get(id);
    if (!h) throw new Error(`lung fit key: no hash for ${id}`);
    return h;
  };
  const set = (parts: { meshIds: string[] }[]) => parts.flatMap((p) => p.meshIds.map(hashOf)).sort();
  const canonical = {
    version: k.version ?? FIT_METHOD_VERSION,
    gates: k.gates ?? LUNG_GATES,
    airwayPairs: k.airwayPairs ?? AIRWAY_PAIRS,
    sources: sha256(k.sources ?? lungSourceText()),
    hubmap: k.hubmapSha256.toLowerCase(),
    trees: k.parts.trees
      .map((t) => ({ name: t.name, side: t.side, meshes: set([t]) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    ribs: set(k.parts.ribs),
    heart: set(k.parts.heart),
    diaphragm: set([k.parts.diaphragm]),
  };
  return sha256(JSON.stringify(canonical));
}

// ---------------------------------------------------------------- the entry

interface LobeEntry {
  id: string;
  fileId: string;
  conceptId: string;
  name: string;
  sourceIds: string[];
  /** Base64 of the arrays' bytes (little-endian float32 / uint32): exact. */
  positions: string;
  normals: string;
  indices: string;
}

interface Entry {
  version: number;
  key: string;
  lobes: LobeEntry[];
  fits: Record<LungSide, SideFit>;
  /** sha256 of `JSON.stringify([key, lobes, fits])`: a damaged entry is a miss. */
  checksum: string;
}

const checksumOf = (e: Pick<Entry, 'key' | 'lobes' | 'fits'>) => sha256(JSON.stringify([e.key, e.lobes, e.fits]));
const base64 = (a: Float32Array | Uint32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
function decode<T extends Float32Array | Uint32Array>(text: unknown, make: (buffer: ArrayBuffer) => T): T | undefined {
  if (typeof text !== 'string') return undefined;
  const bytes = Buffer.from(text, 'base64');
  if (bytes.byteLength % 4 !== 0) return undefined;
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return make(copy);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';

/** One lobe back from its entry, or undefined when it is not a well-formed mesh. */
function lobeOf(e: unknown): { id: string; mesh: ObjMesh; sourceIds: string[] } | undefined {
  if (!isObject(e) || ![e.id, e.fileId, e.conceptId, e.name].every(isString)) return undefined;
  if (!Array.isArray(e.sourceIds) || !e.sourceIds.every(isString) || e.sourceIds.length === 0) return undefined;
  const positions = decode(e.positions, (b) => new Float32Array(b));
  const normals = decode(e.normals, (b) => new Float32Array(b));
  const indices = decode(e.indices, (b) => new Uint32Array(b));
  if (!positions || !normals || !indices) return undefined;
  const vertices = positions.length / 3;
  if (positions.length % 3 !== 0 || normals.length !== positions.length || indices.length % 3 !== 0 || indices.length === 0) return undefined;
  if (!positions.every(Number.isFinite) || !normals.every(Number.isFinite) || !indices.every((i) => i < vertices)) return undefined;
  const mesh: ObjMesh = { fileId: e.fileId as string, conceptId: e.conceptId as string, name: e.name as string, positions, normals, indices };
  return { id: e.id as string, mesh, sourceIds: e.sourceIds as string[] };
}

/** The cached fit for `key`; undefined on a miss (no file, another key, another format, or a damaged entry). */
export async function readLungFitCache(path: string, key: string): Promise<FittedLungs | undefined> {
  let entry: unknown;
  try {
    entry = JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || e instanceof SyntaxError) return undefined;
    throw e;
  }
  if (!isObject(entry) || entry.version !== ENTRY_VERSION || entry.key !== key || !Array.isArray(entry.lobes) || !isObject(entry.fits)) return undefined;
  if (entry.checksum !== checksumOf(entry as unknown as Entry)) return undefined;
  const lobes = entry.lobes.map(lobeOf);
  if (lobes.some((l) => l === undefined)) return undefined;
  // Exactly the five lobes, in LOBE_NODES order.
  if (lobes.map((l) => l!.id).join() !== Object.keys(LOBE_NODES).join()) return undefined;
  const fits = entry.fits as Record<string, unknown>;
  if (!isObject(fits.right) || !isObject(fits.left)) return undefined;
  return {
    lobes: new Map(lobes.map((l) => [l!.id, l!.mesh])),
    sourceIds: new Map(lobes.map((l) => [l!.id, l!.sourceIds])),
    fits: entry.fits as unknown as Record<LungSide, SideFit>,
  };
}

/** Writes the fit as the one entry, under `key` (atomically: a unique temporary file, then a rename). */
export async function writeLungFitCache(path: string, key: string, fit: FittedLungs): Promise<void> {
  const lobes: LobeEntry[] = [...fit.lobes].map(([id, m]) => {
    const sourceIds = fit.sourceIds.get(id);
    if (!sourceIds) throw new Error(`lung fit cache: no source ids for ${id}`);
    return {
      id, fileId: m.fileId, conceptId: m.conceptId, name: m.name, sourceIds,
      positions: base64(m.positions), normals: base64(m.normals), indices: base64(m.indices),
    };
  });
  const entry: Entry = { version: ENTRY_VERSION, key, lobes, fits: fit.fits, checksum: checksumOf({ key, lobes, fits: fit.fits }) };
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, JSON.stringify(entry));
  await rename(tmp, path);
}

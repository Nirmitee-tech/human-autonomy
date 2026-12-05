// Finds byte-identical BodyParts3D meshes (spec §9.1: "found automatically, dropped, and listed in the report").
// Two OBJ files are duplicates when their geometry lines match; the header comments (File ID, ...) may differ.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareIds } from './layer-rules.js';
import type { Vec3 } from './glb.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/**
 * Hashing every OBJ reads ~460 MB, so hashes (and centroids and lowest vertices, from the same pass) are cached per
 * file, keyed by its size and mtime.
 */
export const MESH_HASH_CACHE = join(ROOT, '.cache', 'mesh-hashes.json');
const CACHE_VERSION = 1;

interface HashCache {
  version: typeof CACHE_VERSION;
  /** Keyed by absolute file path. */
  files: Record<string, { size: number; mtimeMs: number; hash: string; centroid: Vec3; lowest: Vec3 }>;
}

const GEOMETRY_LINE = /^(?:v|vn|f) /;

export interface MeshScan {
  hash: string;
  /** The mean vertex position in glTF space (metres, Y-up), before the placement offset. */
  centroid: Vec3;
  /** The lowest vertex (least y) in the same space; the first in file order when several share the height. */
  lowest: Vec3;
}

/**
 * One pass over an OBJ: sha256 of the v/vn/f lines only (header comments, groups and materials ignored; CRLF read as
 * LF), and the mean and the lowest of the `v` lines, mapped from BodyParts3D millimetres to metres, Y-up
 * (`toYUpMeters`' mapping).
 */
export function scanObj(objText: string, id = 'OBJ'): MeshScan {
  const hash = createHash('sha256');
  const lines = objText.split('\n');
  let run: string[] = [];
  let vertices = 0;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  /** The lowest vertex so far, in BodyParts3D millimetres (z is up). */
  let low: [number, number, number] = [0, 0, Infinity];
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('v ')) {
      const [x, y, z] = line.slice(2).trim().split(/\s+/).map(Number);
      if (![x, y, z].every((n) => Number.isFinite(n))) throw new Error(`${id}: bad vertex line "${line}"`);
      sx += x!;
      sy += y!;
      sz += z!;
      vertices++;
      if (z! < low[2]) low = [x!, y!, z!];
    }
    if (GEOMETRY_LINE.test(line)) run.push(line);
    if (run.length >= 4096) {
      hash.update(`${run.join('\n')}\n`);
      run = [];
    }
  }
  if (vertices === 0) throw new Error(`${id}: no geometry lines`);
  if (run.length > 0) hash.update(`${run.join('\n')}\n`);
  // BodyParts3D (mm; +X left, -Y anterior, +Z superior) to Y-up metres: (x, y, z) -> (x, z, -y) / 1000, as coords.ts.
  const k = 1 / (1000 * vertices);
  return { hash: hash.digest('hex'), centroid: [sx * k, sz * k, -sy * k], lowest: [low[0] / 1000, low[2] / 1000, (0 - low[1]) / 1000] };
}

/** sha256 of the v/vn/f lines only (header comments, groups and materials ignored; CRLF read as LF). */
export function geometryHash(objText: string, id = 'OBJ'): string {
  return scanObj(objText, id).hash;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readCache(path: string): Promise<HashCache> {
  try {
    const cache = JSON.parse(await readFile(path, 'utf8')) as Partial<HashCache> | null;
    // Any other shape (a non-object root, a files table that is not an object) is a miss for every file.
    if (isObject(cache) && cache.version === CACHE_VERSION && isObject(cache.files)) return cache as HashCache;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
  }
  return { version: CACHE_VERSION, files: {} };
}

async function writeCache(path: string, cache: HashCache): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // A unique temporary name: test files that run in parallel may write the same cache.
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, JSON.stringify(cache));
  await rename(tmp, path);
}

export interface MeshScans {
  /** canonical (lowest FJ id) → the others, for groups of two or more, in canonical order. */
  duplicates: Map<string, string[]>;
  /** Mesh id → its centroid (see `MeshScan`). */
  centroids: Map<string, Vec3>;
  /** Mesh id → its lowest vertex (see `MeshScan`). */
  lowest: Map<string, Vec3>;
  /** Mesh id → the sha256 of its geometry lines (see `MeshScan`): its content. */
  hashes: Map<string, string>;
}

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

/**
 * Hashes `meshIds` (files `<id>.obj` in `objDir`) and finds their centroids and lowest vertices in one pass per file,
 * and groups them by geometry. All three are cached in `.cache/mesh-hashes.json` (or `opts.cachePath`); an entry
 * without a hash or a numeric centroid or lowest-vertex triple is a miss.
 */
export async function scanMeshes(objDir: string, meshIds: string[], opts: { cachePath?: string } = {}): Promise<MeshScans> {
  const ids = [...new Set(meshIds)];
  const cachePath = opts.cachePath ?? MESH_HASH_CACHE;
  const cache = await readCache(cachePath);
  let changed = false;
  const hashOf = new Map<string, string>();
  const centroids = new Map<string, Vec3>();
  const lowest = new Map<string, Vec3>();
  const BATCH = 16;
  for (let i = 0; i < ids.length; i += BATCH) {
    await Promise.all(
      ids.slice(i, i + BATCH).map(async (id) => {
        const path = resolve(objDir, `${id}.obj`);
        const { size, mtimeMs } = await stat(path);
        const cached = cache.files[path];
        if (
          isObject(cached) && typeof cached.hash === 'string' && isVec3(cached.centroid) && isVec3(cached.lowest) &&
          cached.size === size && cached.mtimeMs === mtimeMs
        ) {
          hashOf.set(id, cached.hash);
          centroids.set(id, cached.centroid);
          lowest.set(id, cached.lowest);
          return;
        }
        const scan = scanObj(await readFile(path, 'utf8'), id);
        cache.files[path] = { size, mtimeMs, ...scan };
        hashOf.set(id, scan.hash);
        centroids.set(id, scan.centroid);
        lowest.set(id, scan.lowest);
        changed = true;
      }),
    );
  }
  if (changed) await writeCache(cachePath, cache);

  const byHash = new Map<string, string[]>();
  for (const id of ids) {
    const h = hashOf.get(id)!;
    const same = byHash.get(h);
    if (same) same.push(id);
    else byHash.set(h, [id]);
  }
  const groups = [...byHash.values()]
    .filter((same) => same.length > 1)
    .map((same) => same.sort(compareIds))
    .sort((a, b) => compareIds(a[0]!, b[0]!));
  return { duplicates: new Map(groups.map(([canonical, ...others]) => [canonical!, others])), centroids, lowest, hashes: hashOf };
}

/** The duplicate groups of `scanMeshes`: canonical (lowest FJ id) → the others. */
export async function findDuplicateMeshes(objDir: string, meshIds: string[], opts: { cachePath?: string } = {}): Promise<Map<string, string[]>> {
  return (await scanMeshes(objDir, meshIds, opts)).duplicates;
}

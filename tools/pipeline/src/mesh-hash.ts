// Finds byte-identical BodyParts3D meshes (spec §9.1: "found automatically, dropped, and listed in the report").
// Two OBJ files are duplicates when their geometry lines match; the header comments (File ID, ...) may differ.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareIds } from './layer-rules.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Hashing every OBJ reads ~460 MB, so hashes are cached per file, keyed by its size and mtime. */
export const MESH_HASH_CACHE = join(ROOT, '.cache', 'mesh-hashes.json');
const CACHE_VERSION = 1;

interface HashCache {
  version: typeof CACHE_VERSION;
  /** Keyed by absolute file path. */
  files: Record<string, { size: number; mtimeMs: number; hash: string }>;
}

const GEOMETRY_LINE = /^(?:v|vn|f) /;

/** sha256 of the v/vn/f lines only (header comments, groups and materials ignored; CRLF read as LF). */
export function geometryHash(objText: string, id = 'OBJ'): string {
  const hash = createHash('sha256');
  const lines = objText.split('\n');
  let run: string[] = [];
  let vertices = 0;
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('v ')) vertices++;
    if (GEOMETRY_LINE.test(line)) run.push(line);
    if (run.length >= 4096) {
      hash.update(`${run.join('\n')}\n`);
      run = [];
    }
  }
  if (vertices === 0) throw new Error(`${id}: no geometry lines`);
  if (run.length > 0) hash.update(`${run.join('\n')}\n`);
  return hash.digest('hex');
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

/**
 * Groups `meshIds` (files `<id>.obj` in `objDir`) by geometry: canonical (lowest FJ id) → the others, for groups of
 * two or more, in canonical order. Hashes are cached in `.cache/mesh-hashes.json` (or `opts.cachePath`).
 */
export async function findDuplicateMeshes(
  objDir: string,
  meshIds: string[],
  opts: { cachePath?: string } = {},
): Promise<Map<string, string[]>> {
  const ids = [...new Set(meshIds)];
  const cachePath = opts.cachePath ?? MESH_HASH_CACHE;
  const cache = await readCache(cachePath);
  let changed = false;
  const hashOf = new Map<string, string>();
  const BATCH = 16;
  for (let i = 0; i < ids.length; i += BATCH) {
    await Promise.all(
      ids.slice(i, i + BATCH).map(async (id) => {
        const path = resolve(objDir, `${id}.obj`);
        const { size, mtimeMs } = await stat(path);
        const cached = cache.files[path];
        if (isObject(cached) && typeof cached.hash === 'string' && cached.size === size && cached.mtimeMs === mtimeMs) {
          hashOf.set(id, cached.hash);
          return;
        }
        const hash = geometryHash(await readFile(path, 'utf8'), id);
        cache.files[path] = { size, mtimeMs, hash };
        hashOf.set(id, hash);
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
  return new Map(groups.map(([canonical, ...others]) => [canonical!, others]));
}

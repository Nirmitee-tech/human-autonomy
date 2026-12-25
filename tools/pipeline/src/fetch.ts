import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';

export type SourceId =
  | 'bp3d-isa-obj' | 'fma-owl' | 'uberon-basic' | 'ncit-obo'
  | 'hubmap-lung-male' | 'hubmap-cord-male' | 'hubmap-cord-female'
  | 'hubmap-tonsil-male-right' | 'hubmap-tonsil-male-left' | 'hubmap-tonsil-female-right' | 'hubmap-tonsil-female-left'
  | 'vhf-skeleton' | 'vhf-gluteals' | 'vhf-skin' | 'vhf-body-map' | 'vhf-parts'
  | 'baby-male-map' | 'baby-female-map' | 'kid-male-map' | 'kid-female-map' | 'old-male-map' | 'old-female-map';

/** A source in sources.json: exactly one of `url` and `localPath`, pinned by sha256 either way. */
export interface Source {
  /** Downloaded into `.cache/<id>/`. */
  url?: string;
  /**
   * Read in place: a source archive built with tools/female or tools/ages, relative to tools/pipeline. It is checked like a download but never deleted or changed.
   */
  localPath?: string;
  sha256: string;
  unzip: boolean;
}

/** How to make a local source that is missing. */
const LOCAL_SOURCE_HINTS: Partial<Record<SourceId, string>> = {
  'vhf-skeleton': 'build it with tools/female (`python -m female export`, see tools/female/README.md)',
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = join(ROOT, '.cache');
const MAX_ATTEMPTS = 50;

async function loadSources(): Promise<Record<SourceId, Source>> {
  return JSON.parse(await readFile(join(ROOT, 'sources.json'), 'utf8'));
}

/** The sha256 a source is pinned to in sources.json (what `fetchSource` checks its file against). */
export async function pinnedSha256(id: SourceId): Promise<string> {
  const source = (await loadSources())[id];
  if (!source?.sha256) throw new Error(`source ${id} has no pinned sha256 in sources.json`);
  return source.sha256.toLowerCase();
}

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export async function verifySha256(path: string, expected: string): Promise<boolean> {
  return (await sha256Of(path)) === expected.toLowerCase();
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/**
 * Download to `dest`, resuming a `.part` file with HTTP Range and retrying on dropped
 * connections. Only finalises once the byte count matches the server-reported total
 * (when one is known); the caller verifies the sha256.
 */
export async function download(url: string, dest: string): Promise<void> {
  const part = `${dest}.part`;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const have = await sizeOf(part);
    let total: number | undefined;
    try {
      const headers: Record<string, string> = { 'Accept-Encoding': 'identity' };
      if (have > 0) headers.Range = `bytes=${have}-`;
      const res = await fetch(url, { headers });
      if (res.status === 416) {
        const m = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
        if (m && Number(m[1]) === have) break; // .part already holds the full file
        await rm(part, { force: true }); // unknown or different total: start fresh
        continue;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      let flags = 'w';
      if (res.status === 206) {
        const m = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(res.headers.get('content-range') ?? '');
        if (!m || Number(m[1]) !== have) {
          await res.body.cancel();
          await rm(part, { force: true }); // offset mismatch: never append, restart from zero
          continue;
        }
        flags = 'a';
        if (m[2] !== '*') total = Number(m[2]);
      } else {
        const len = res.headers.get('content-length');
        if (len !== null) total = Number(len);
      }
      await pipeline(res.body as unknown as NodeJS.ReadableStream, createWriteStream(part, { flags }));
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) throw new Error(`download failed for ${url}: ${err}`);
      console.warn(`  attempt ${attempt} interrupted (${err}); resuming...`);
      await new Promise((r) => setTimeout(r, 200));
      continue;
    }
    const size = await sizeOf(part);
    if (total === undefined || size === total) break;
    if (size > total) await rm(part, { force: true });
    if (attempt === MAX_ATTEMPTS) throw new Error(`download incomplete for ${url}: ${size}/${total} bytes`);
  }
  await rename(part, dest);
}

/** Ensure `file` exists and matches `sha256`; a bad cached or downloaded file is deleted, not resumed. */
export async function ensureVerifiedFile(id: string, url: string, sha256: string, file: string): Promise<string> {
  let present = (await sizeOf(file)) > 0;
  if (present && sha256 && !(await verifySha256(file, sha256))) {
    console.warn(`[${id}] cached file fails sha256; deleting and downloading afresh`);
    await rm(file, { force: true });
    await rm(`${file}.part`, { force: true });
    present = false;
  }
  if (!present) {
    console.log(`[${id}] downloading ${url}`);
    await download(url, file);
  }
  const actual = await sha256Of(file);
  if (!sha256) {
    console.error(`[${id}] sha256 not pinned. Computed: ${actual}\nPin it in tools/pipeline/sources.json and re-run.`);
    process.exit(1);
  }
  if (actual !== sha256.toLowerCase()) {
    await rm(file, { force: true });
    throw new Error(
      `[${id}] sha256 mismatch for ${url}\n  expected ${sha256}\n  actual   ${actual}\n` +
        'The upstream file may have changed (e.g. BodyParts3D LATEST). Deleted the bad download; refusing to continue.',
    );
  }
  return file;
}

function unzip(zipPath: string, outDir: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err);
      zip.on('error', reject);
      zip.on('end', () => resolvePromise());
      zip.on('entry', (entry: yauzl.Entry) => {
        const target = resolve(outDir, entry.fileName);
        if (!target.startsWith(`${resolve(outDir)}/`)) {
          return reject(new Error(`unsafe zip entry: ${entry.fileName}`));
        }
        if (entry.fileName.endsWith('/')) {
          mkdir(target, { recursive: true }).then(() => zip.readEntry(), reject);
          return;
        }
        mkdir(dirname(target), { recursive: true }).then(() => {
          zip.openReadStream(entry, (e, stream) => {
            if (e || !stream) return reject(e);
            pipeline(stream, createWriteStream(target)).then(() => zip.readEntry(), reject);
          });
        }, reject);
      });
      zip.readEntry();
    });
  });
}

/** A local source's file must be there and match its pinned sha256; a wrong file is reported and left alone. */
async function verifyLocalFile(id: string, file: string, sha256: string): Promise<void> {
  if ((await sizeOf(file)) === 0) {
    const hint = LOCAL_SOURCE_HINTS[id as SourceId];
    throw new Error(`[${id}] ${file} not found${hint ? `: ${hint}` : ''}`);
  }
  const actual = await sha256Of(file);
  if (!sha256) throw new Error(`[${id}] sha256 not pinned. Computed: ${actual}\nPin it in tools/pipeline/sources.json and re-run.`);
  if (actual !== sha256.toLowerCase()) {
    throw new Error(
      `[${id}] sha256 mismatch for ${file}\n  expected ${sha256}\n  actual   ${actual}\n` +
        'It is not the file sources.json pins: rebuild it, or pin the new sha256 once the new file is checked. The file is left in place.',
    );
  }
}

/**
 * Where a sources.json entry's file is: a `localPath` source's file (relative to `root`), or a `url` source's download in
 * `<cacheDir>/<id>/`. Throws unless exactly one of `url` and `localPath` is set. `prepareSource` reads it there.
 */
export function sourceFile(id: string, source: Source, { root = ROOT, cacheDir = CACHE_DIR } = {}): string {
  if ((source.url === undefined) === (source.localPath === undefined)) throw new Error(`source ${id} needs exactly one of url and localPath`);
  if (source.localPath !== undefined) return resolve(root, source.localPath);
  return join(cacheDir, id, basename(new URL(source.url!).pathname));
}

/**
 * Whether a source's file is there already (`sourceFile`: the local file, or the cached download), without checking
 * its sha256 or downloading anything. The build tests that need a source skip without it.
 */
export function sourceAvailable(id: string, source: Source, opts: { root?: string; cacheDir?: string } = {}): boolean {
  try {
    return statSync(sourceFile(id, source, opts)).size > 0;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/** Returns the cached file path, or the extracted directory for zip sources. */
export async function fetchSource(id: SourceId): Promise<string> {
  const source = (await loadSources())[id];
  if (!source) throw new Error(`unknown source: ${id}`);
  return prepareSource(id, source);
}

/**
 * `fetchSource` for one sources.json entry: a `url` source is downloaded into `<cacheDir>/<id>/`, a `localPath` source
 * (relative to `root`) is read in place; both are checked against the pinned sha256. A zip is extracted into
 * `<cacheDir>/<id>/<name>/`, afresh whenever the sha256 it was extracted from differs.
 */
export async function prepareSource(id: string, source: Source, { root = ROOT, cacheDir = CACHE_DIR } = {}): Promise<string> {
  const file = sourceFile(id, source, { root, cacheDir });
  const dir = join(cacheDir, id);
  await mkdir(dir, { recursive: true });
  if (source.localPath !== undefined) await verifyLocalFile(id, file, source.sha256);
  else await ensureVerifiedFile(id, source.url!, source.sha256, file);

  if (!source.unzip) return file;
  const outDir = join(dir, basename(file).replace(/\.zip$/, ''));
  const marker = join(outDir, '.extracted');
  if ((await sizeOf(marker)) === 0 || (await readFile(marker, 'utf8')) !== source.sha256) {
    console.log(`[${id}] extracting ${basename(file)}`);
    // Afresh: a file the new zip no longer holds must not linger from the old one.
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    await unzip(file, outDir);
    await writeFile(marker, source.sha256);
  }
  return outDir;
}

/** Directory of BodyParts3D is-a OBJ files (the zip wraps them in a folder of the same name). */
export async function bp3dObjDir(): Promise<string> {
  return join(await fetchSource('bp3d-isa-obj'), 'isa_BP3D_4.0_obj_99');
}

/** Every source, in fetch order: the downloads first, then the local female sources. */
const SOURCE_IDS: SourceId[] = [
  'bp3d-isa-obj', 'fma-owl', 'uberon-basic', 'ncit-obo', 'hubmap-lung-male', 'hubmap-cord-male', 'hubmap-cord-female',
  'hubmap-tonsil-male-right', 'hubmap-tonsil-male-left', 'hubmap-tonsil-female-right', 'hubmap-tonsil-female-left',
  'vhf-skeleton', 'vhf-gluteals', 'vhf-skin', 'vhf-body-map', 'vhf-parts',
];

/**
 * `pnpm pipeline:fetch`: downloads and checks every source. A `localPath` source that is not built yet (the female
 * skeleton's zip on a fresh clone) is skipped with a notice saying how to make it, so the downloads still finish; the
 * build then stops on it. A local file that is there but is not the pinned one still fails.
 */
export async function fetchAll(
  sources: Partial<Record<string, Source>>,
  ids: readonly string[] = SOURCE_IDS,
  opts: { root?: string; cacheDir?: string } = {},
): Promise<Record<string, string | null>> {
  const ready: Record<string, string | null> = {};
  for (const id of ids) {
    const source = sources[id];
    if (!source) throw new Error(`unknown source: ${id}`);
    if (source.localPath !== undefined && !sourceAvailable(id, source, opts)) {
      const hint = LOCAL_SOURCE_HINTS[id as SourceId];
      console.warn(`[${id}] skipped: ${sourceFile(id, source, opts)} is not built yet${hint ? `; ${hint}` : ''}. pnpm pipeline:build needs it.`);
      ready[id] = null;
      continue;
    }
    ready[id] = await prepareSource(id, source, opts);
    console.log(`[${id}] ready: ${ready[id]}`);
  }
  return ready;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await fetchAll(await loadSources());

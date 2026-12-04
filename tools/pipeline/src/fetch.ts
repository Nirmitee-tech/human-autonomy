import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';

export type SourceId = 'bp3d-isa-obj' | 'fma-owl' | 'uberon-basic' | 'ncit-obo' | 'hubmap-lung-male';

interface Source {
  url: string;
  sha256: string;
  unzip: boolean;
}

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

/** Returns the cached file path, or the extracted directory for zip sources. */
export async function fetchSource(id: SourceId): Promise<string> {
  const source = (await loadSources())[id];
  if (!source) throw new Error(`unknown source: ${id}`);
  const dir = join(CACHE_DIR, id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, basename(new URL(source.url).pathname));

  await ensureVerifiedFile(id, source.url, source.sha256, file);

  if (!source.unzip) return file;
  const outDir = file.replace(/\.zip$/, '');
  const marker = join(outDir, '.extracted');
  if ((await sizeOf(marker)) === 0 || (await readFile(marker, 'utf8')) !== source.sha256) {
    console.log(`[${id}] extracting ${basename(file)}`);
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

const SOURCE_IDS: SourceId[] = ['bp3d-isa-obj', 'fma-owl', 'uberon-basic', 'ncit-obo', 'hubmap-lung-male'];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const id of SOURCE_IDS) {
    console.log(`[${id}] ready: ${await fetchSource(id)}`);
  }
}

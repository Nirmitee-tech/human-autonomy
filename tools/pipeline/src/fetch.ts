import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';

export type SourceId = 'bp3d-isa-obj' | 'fma-owl' | 'uberon-basic' | 'ncit-obo';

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

/** Download to `dest`, resuming a `.part` file with HTTP Range and retrying on dropped connections. */
async function download(url: string, dest: string): Promise<void> {
  const part = `${dest}.part`;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const have = await sizeOf(part);
    try {
      const res = await fetch(url, { headers: have > 0 ? { Range: `bytes=${have}-` } : {} });
      if (res.status === 416) break; // already complete
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const resumed = res.status === 206;
      const out = createWriteStream(part, { flags: resumed ? 'a' : 'w' });
      await pipeline(res.body as unknown as NodeJS.ReadableStream, out);
      break;
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) throw new Error(`download failed for ${url}: ${err}`);
      console.warn(`  attempt ${attempt} interrupted (${err}); resuming...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  await rename(part, dest);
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

  let present = (await sizeOf(file)) > 0;
  if (present && source.sha256 && !(await verifySha256(file, source.sha256))) {
    console.warn(`[${id}] cached file fails sha256; re-downloading`);
    await rename(file, `${file}.part`).catch(() => {});
    present = false;
  }
  if (!present) {
    console.log(`[${id}] downloading ${source.url}`);
    await download(source.url, file);
  }

  const actual = await sha256Of(file);
  if (!source.sha256) {
    console.error(`[${id}] sha256 not pinned. Computed: ${actual}\nPin it in tools/pipeline/sources.json and re-run.`);
    process.exit(1);
  }
  if (actual !== source.sha256.toLowerCase()) {
    throw new Error(
      `[${id}] sha256 mismatch for ${source.url}\n  expected ${source.sha256}\n  actual   ${actual}\n` +
        'The upstream file may have changed (e.g. BodyParts3D LATEST). Refusing to continue.',
    );
  }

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

const SOURCE_IDS: SourceId[] = ['bp3d-isa-obj', 'fma-owl', 'uberon-basic', 'ncit-obo'];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const id of SOURCE_IDS) {
    console.log(`[${id}] ready: ${await fetchSource(id)}`);
  }
}

import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { fetchSource } from './fetch.js';

export type FmaIndex = Record<string, { label: string; isA: string[] }>;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_PATH = join(ROOT, '.cache', 'fma-index.json');

const CLASS_START = /<owl:Class rdf:about="[^"]*\/fma\/fma(\d+)"/;
const LABEL = /<rdfs:label[^>]*>([^<]*)<\/rdfs:label>/;
const PREFERRED = /<fma:preferred_name[^>]*>([^<]*)<\/fma:preferred_name>/;
const IS_A = /^\s*<rdfs:subClassOf rdf:resource="[^"]*\/fma\/fma(\d+)"\s*\/>\s*$/;

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Streams the OWL file line by line (it is ~200 MB) and indexes label + direct is_a parents. */
export async function buildFmaIndex(owlPath: string): Promise<FmaIndex> {
  const index: FmaIndex = {};
  let id: string | null = null;
  let label: string | null = null;
  let preferred: string | null = null;
  let isA: string[] = [];

  const finish = () => {
    const name = label ?? preferred;
    if (id !== null && name !== null) index[id] = { label: name, isA };
    id = null;
    label = null;
    preferred = null;
    isA = [];
  };

  const rl = createInterface({ input: createReadStream(owlPath, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (id === null) {
      const m = CLASS_START.exec(line);
      if (m) {
        id = `FMA${m[1]}`;
        if (/\/>\s*$/.test(line)) finish();
      }
      continue;
    }
    if (line.includes('</owl:Class>')) {
      finish();
      continue;
    }
    if (label === null) {
      const m = LABEL.exec(line);
      if (m) {
        label = unescapeXml(m[1] ?? '');
        continue;
      }
    }
    if (preferred === null) {
      const m = PREFERRED.exec(line);
      if (m) {
        preferred = unescapeXml(m[1] ?? '');
        continue;
      }
    }
    const p = IS_A.exec(line);
    if (p) isA.push(`FMA${p[1]}`);
  }
  finish();
  return index;
}

export async function loadFmaIndex(): Promise<FmaIndex> {
  try {
    return JSON.parse(await readFile(INDEX_PATH, 'utf8')) as FmaIndex;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const index = await buildFmaIndex(await fetchSource('fma-owl'));
  await mkdir(dirname(INDEX_PATH), { recursive: true });
  const tmp = `${INDEX_PATH}.tmp`;
  await writeFile(tmp, JSON.stringify(index));
  await rename(tmp, INDEX_PATH);
  return index;
}

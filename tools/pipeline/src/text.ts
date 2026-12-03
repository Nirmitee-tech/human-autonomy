import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { fetchSource } from './fetch.js';
import { loadFmaIndex, type FmaIndex } from './fma.js';

export interface UberonEntry {
  uberonId: string; // e.g. UBERON_0000981
  label: string;
  definition?: string; // raw Uberon definition (source tags not yet stripped)
  ncit?: string; // e.g. NCIT:C12717
  exact: string[]; // hasExactSynonym values
}

export interface TextSources {
  fma: FmaIndex;
  /** Best Uberon node per FMA id (`FMA<n>`). */
  uberon: Record<string, UberonEntry>;
  /** NCIt definitions, only for NCIt ids referenced by `uberon`. */
  ncit: Record<string, string>;
}

export interface ResolvedText {
  description?: string;
  synonyms: string[];
  sources: ('uberon' | 'ncit')[];
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_PATH = join(ROOT, '.cache', 'text-index.json');
const MAX_HOPS = 3;

const rank = (e: UberonEntry) => (e.ncit || e.definition ? 1 : 0);

/** Prefer a node with an NCIt xref or a definition; ties go to the lowest UBERON id. */
function better(a: UberonEntry, b: UberonEntry): boolean {
  if (rank(a) !== rank(b)) return rank(a) > rank(b);
  return a.uberonId < b.uberonId;
}

interface RawNode {
  id?: string;
  lbl?: string;
  meta?: {
    definition?: { val?: string };
    xrefs?: { val?: string }[];
    synonyms?: { pred?: string; val?: string }[];
  };
}

function indexUberon(nodes: RawNode[]): Record<string, UberonEntry> {
  const out: Record<string, UberonEntry> = {};
  for (const n of nodes) {
    const m = /\/(UBERON_\d+)$/.exec(n.id ?? '');
    if (!m || !n.lbl) continue;
    const xrefs = (n.meta?.xrefs ?? []).map((x) => x.val ?? '');
    const fmaIds = xrefs.filter((x) => /^FMA:\d+$/.test(x)).map((x) => `FMA${x.slice(4)}`);
    if (fmaIds.length === 0) continue;
    const entry: UberonEntry = {
      uberonId: m[1]!,
      label: n.lbl,
      exact: (n.meta?.synonyms ?? []).filter((s) => s.pred === 'hasExactSynonym' && s.val).map((s) => s.val!),
    };
    const def = n.meta?.definition?.val;
    if (def) entry.definition = def;
    const ncit = xrefs.find((x) => /^NCIT:C\d+$/.test(x));
    if (ncit) entry.ncit = ncit;
    for (const id of fmaIds) {
      const cur = out[id];
      if (!cur || better(entry, cur)) out[id] = entry;
    }
  }
  return out;
}

function unescapeObo(s: string): string {
  return s.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c));
}

/** Streams ncit.obo, keeping the `def:` text of `[Term]` stanzas whose id is in `wanted`. */
export async function parseNcitDefinitions(path: string, wanted: Set<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let inTerm = false;
  let id: string | null = null;
  const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.startsWith('[')) {
      inTerm = line.startsWith('[Term]');
      id = null;
    } else if (!inTerm) {
      continue;
    } else if (id === null) {
      if (line.startsWith('id: ')) id = line.slice(4).trim();
    } else if (line.startsWith('def: ') && wanted.has(id)) {
      const m = /^def: "((?:[^"\\]|\\.)*)"/.exec(line);
      if (m) out[id] = unescapeObo(m[1]!);
    }
  }
  return out;
}

/** Removes trailing source tags such as `[VSAO, modified]` (and a stray period after them). */
export function cleanUberonDefinition(def: string): string {
  let s = def.trim().replace(/(?:\s*\[[^\]]*\])+\.?\s*$/, '').trim();
  if (s && !/[.!?]$/.test(s)) s += '.';
  return s;
}

export async function buildTextSources(uberonPath: string, ncitPath: string, fma: FmaIndex): Promise<TextSources> {
  const raw = JSON.parse(await readFile(uberonPath, 'utf8')) as { graphs: { nodes: RawNode[] }[] };
  const uberon = indexUberon(raw.graphs.flatMap((g) => g.nodes));
  const wanted = new Set<string>();
  for (const e of Object.values(uberon)) if (e.ncit) wanted.add(e.ncit);
  return { fma, uberon, ncit: await parseNcitDefinitions(ncitPath, wanted) };
}

/** Loads the FMA index plus a compact Uberon/NCIt text index (cached in `.cache/text-index.json`). */
export async function loadTextSources(): Promise<TextSources> {
  const fma = await loadFmaIndex();
  try {
    const c = JSON.parse(await readFile(CACHE_PATH, 'utf8')) as Pick<TextSources, 'uberon' | 'ncit'>;
    return { fma, ...c };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const built = await buildTextSources(await fetchSource('uberon-basic'), await fetchSource('ncit-obo'), fma);
  await mkdir(dirname(CACHE_PATH), { recursive: true });
  const tmp = `${CACHE_PATH}.tmp`;
  await writeFile(tmp, JSON.stringify({ uberon: built.uberon, ncit: built.ncit }));
  await rename(tmp, CACHE_PATH);
  return built;
}

/** Breadth-first over FMA is_a (up to 3 hops); the first level with any Uberon match wins. */
function findUberon(fmaId: string, ctx: TextSources): UberonEntry | undefined {
  const seen = new Set([fmaId]);
  let level = [fmaId];
  for (let hop = 0; hop <= MAX_HOPS && level.length > 0; hop++) {
    let best: UberonEntry | undefined;
    for (const id of level) {
      const e = ctx.uberon[id];
      if (e && (!best || better(e, best))) best = e;
    }
    if (best) return best;
    const next: string[] = [];
    for (const id of level) {
      for (const p of ctx.fma[id]?.isA ?? []) {
        if (!seen.has(p)) {
          seen.add(p);
          next.push(p);
        }
      }
    }
    level = next;
  }
  return undefined;
}

export function resolveText(fmaId: string, ctx: TextSources): ResolvedText {
  const node = findUberon(fmaId, ctx);
  if (!node) return { synonyms: [], sources: [] };

  const synonyms: string[] = [];
  const partLabel = ctx.fma[fmaId]?.label;
  const seen = new Set<string>(partLabel === undefined ? [] : [partLabel.toLowerCase()]); // a synonym equal to the name adds nothing
  const add = (s: string) => {
    const k = s.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      synonyms.push(s);
    }
  };
  for (const s of node.exact) add(s);
  add(node.label); // skipped automatically when it equals the part's FMA label

  const ncitDef = node.ncit ? ctx.ncit[node.ncit] : undefined;
  if (ncitDef) return { description: ncitDef, synonyms, sources: ['uberon', 'ncit'] };
  const description = node.definition ? cleanUberonDefinition(node.definition) : undefined;
  return description ? { description, synonyms, sources: ['uberon'] } : { synonyms, sources: ['uberon'] };
}

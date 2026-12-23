import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { CURATION_DIR, readTable, TEXT_SKIP_FILE } from './curation.js';
import { fetchSource } from './fetch.js';
import { loadFmaIndex, type FmaIndex } from './fma.js';

export interface UberonEntry {
  uberonId: string; // e.g. UBERON_0000981
  label: string;
  /** Raw human-written Uberon definition (source tags not yet stripped); generated ones are left out. */
  definition?: string;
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
/** Bumped whenever indexUberon changes what it keeps, so an older cached index is rebuilt. */
export const TEXT_INDEX_VERSION = 3;
/** FMA is_a hops from a part to its first Uberon match. */
const MAX_HOPS = 3;
/** Further is_a hops, beyond the first Uberon match, to look for a description when the match has none. */
export const MAX_DESCRIPTION_HOPS = 3;

/** Uberon's template sentence for definitions generated from logical axioms ("A distal phalanx that is part of a hand digit 2."). */
const GENERATED_SENTENCE = /^An? .+ that is (?:part of|in the) /;

/** What marks template text as machine-made: a relation name with underscores, "a entire", or a wrong article ("A upper …", "A eye …"). */
const MACHINE_TELLTALE = /\b[a-z]+_[a-z_]+\b|\ban? entire\b|^A (?:[aeioAEIO]|upper\b|under)/;

/**
 * True for a definition Uberon generated from its logical axioms rather than one a curator wrote: tagged
 * `OBOL:automatic`, carrying the inline "[Automatically generated definition]" tag, or in the template form
 * with a machine telltale. Curators often write the template shape by hand ("A cardiac atrium that is in the
 * right side of the heart. It receives…"); those read fine and are kept. Only the telltales ("…in the right
 * side of a entire appendicular skeleton.") mark text that reads badly, which the pipeline treats as missing
 * (spec §9.2: plain clinical wording).
 */
export function isGeneratedDefinition(definition: string, xrefs: string[] = []): boolean {
  return (
    xrefs.includes('OBOL:automatic') ||
    /Automatically generated definition/i.test(definition) ||
    (GENERATED_SENTENCE.test(definition) && MACHINE_TELLTALE.test(definition))
  );
}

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
    definition?: { val?: string; xrefs?: string[] };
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
    const def = n.meta?.definition;
    if (def?.val && !isGeneratedDefinition(def.val, def.xrefs)) entry.definition = def.val;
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

/** The Uberon/NCIt part of a cached text index, or undefined when it was written by another index version. */
export function parseTextIndex(json: string): Pick<TextSources, 'uberon' | 'ncit'> | undefined {
  const c = JSON.parse(json) as { version?: number } & Pick<TextSources, 'uberon' | 'ncit'>;
  return c.version === TEXT_INDEX_VERSION ? { uberon: c.uberon, ncit: c.ncit } : undefined;
}

export interface TextSkipRow {
  uberon_id: string;
  /**
   * `definition`: only the node's own Uberon definition (defective upstream text, such as a typo); its NCIt text
   * and synonyms still apply. `ncit`: only the text of the NCIt term it points to, where that is defective or describes
   * something else; its own definition and synonyms still apply. `node`: the whole node, as if no FMA class matched it, so the parts that reached it
   * get none of its synonyms, definition or NCIt text.
   */
  drop: 'definition' | 'ncit' | 'node';
  reason: string;
}

const DROPS: readonly TextSkipRow['drop'][] = ['definition', 'ncit', 'node'];

/** Parses `curation/text-skip.csv` (`uberon_id,drop,reason`); a bad header, row, id, drop or empty reason throws. */
export function parseTextSkip(csv: string): TextSkipRow[] {
  const rows = readTable(csv, ['uberon_id', 'drop', 'reason'] as const, TEXT_SKIP_FILE);
  const comments = /^(?:#[^\n]*(?:\n|$))*/.exec(csv)![0].split('\n').length - 1;
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    if (!/^UBERON_\d+$/.test(r.uberon_id)) throw new Error(`${TEXT_SKIP_FILE} row ${i + 1}: "${r.uberon_id}" is not a UBERON id (UBERON_nnnnnnn)`);
    if (!(DROPS as string[]).includes(r.drop)) throw new Error(`${TEXT_SKIP_FILE} row ${i + 1}: drop must be "definition", "ncit" or "node", got "${r.drop}"`);
    if (!r.reason) throw new Error(`${TEXT_SKIP_FILE} row ${i + 1}: a reason is required`);
    if (seen.has(r.uberon_id)) throw new Error(`${TEXT_SKIP_FILE}: duplicate ${r.uberon_id} on line ${comments + i + 2}`);
    seen.add(r.uberon_id);
  });
  return rows as TextSkipRow[];
}

/**
 * Applies the skips: a `definition` row drops the node's own definition, so resolveText falls through to the next
 * described level exactly as for a generated definition (the node's NCIt xref text is still used); an `ncit` row drops
 * its NCIt xref; a `node` row drops the node from the index. This is curation, applied after the (cached) index is loaded.
 */
export function applyTextSkip(uberon: Record<string, UberonEntry>, rows: TextSkipRow[]): void {
  for (const { uberon_id, drop } of rows) {
    const hits = Object.entries(uberon).filter(([, e]) => e.uberonId === uberon_id);
    if (hits.length === 0) throw new Error(`${TEXT_SKIP_FILE}: ${uberon_id} is not in the Uberon index`);
    for (const [fmaId, e] of hits) {
      if (drop === 'node') delete uberon[fmaId];
      else if (drop === 'definition') delete e.definition;
      else if (e.ncit === undefined) throw new Error(`${TEXT_SKIP_FILE}: ${uberon_id} has no NCIt text to drop`);
      else delete e.ncit;
    }
  }
}

/** Loads the FMA index plus a compact Uberon/NCIt text index (cached in `.cache/text-index.json`), minus the curated skips. */
export async function loadTextSources(): Promise<TextSources> {
  const sources = await loadIndexedTextSources();
  applyTextSkip(sources.uberon, parseTextSkip(readFileSync(join(CURATION_DIR, TEXT_SKIP_FILE), 'utf8')));
  return sources;
}

async function loadIndexedTextSources(): Promise<TextSources> {
  const fma = await loadFmaIndex();
  try {
    const cached = parseTextIndex(await readFile(CACHE_PATH, 'utf8'));
    if (cached) return { fma, ...cached };
    console.log(`text index: ${CACHE_PATH} is from another index version; rebuilding`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const built = await buildTextSources(await fetchSource('uberon-basic'), await fetchSource('ncit-obo'), fma);
  await mkdir(dirname(CACHE_PATH), { recursive: true });
  const tmp = `${CACHE_PATH}.tmp`;
  await writeFile(tmp, JSON.stringify({ version: TEXT_INDEX_VERSION, uberon: built.uberon, ncit: built.ncit }));
  await rename(tmp, CACHE_PATH);
  return built;
}

/**
 * A part's text: resolveText's, without the description or the synonyms when an override drops them (the part's row
 * has `dropDescription` or `dropSynonyms`). Throws when there is nothing to drop: the override is stale.
 */
export function partText(row: { id: string; dropDescription?: true; dropSynonyms?: true }, ctx: TextSources): ResolvedText {
  let text = resolveText(row.id, ctx);
  if (row.dropDescription) {
    if (text.description === undefined) {
      throw new Error(`${row.id}: its description override drops nothing (the part has no description): remove it`);
    }
    text = { synonyms: text.synonyms, sources: ['uberon'] };
  }
  if (row.dropSynonyms) {
    if (text.synonyms.length === 0) {
      throw new Error(`${row.id}: its synonyms override drops nothing (the part has no synonyms): remove it`);
    }
    text = { ...text, synonyms: [] };
  }
  return text;
}

/** The Uberon matches of `fmaId` and its FMA is_a ancestors, level by level (breadth-first; level 0 is the part). */
function* uberonLevels(fmaId: string, ctx: TextSources): Generator<UberonEntry[]> {
  const seen = new Set([fmaId]);
  let level = [fmaId];
  while (level.length > 0) {
    yield level.flatMap((id) => (ctx.uberon[id] ? [ctx.uberon[id]] : []));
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
}

const bestOf = (entries: UberonEntry[]) => entries.reduce<UberonEntry | undefined>((b, e) => (!b || better(e, b) ? e : b), undefined);

/** A node's description: its NCIt definition (plain clinical wording), else its own human-written one. */
function describe(e: UberonEntry, ctx: TextSources): { text: string; source: 'ncit' | 'uberon' } | undefined {
  const ncit = e.ncit ? ctx.ncit[e.ncit] : undefined;
  if (ncit) return { text: ncit, source: 'ncit' };
  const own = e.definition ? cleanUberonDefinition(e.definition) : '';
  return own ? { text: own, source: 'uberon' } : undefined;
}

/**
 * Synonyms come from the closest Uberon match (the first is_a level with one, at most MAX_HOPS up). The
 * description comes from the closest level, starting there and at most MAX_DESCRIPTION_HOPS further up, with
 * a node that has one: e.g. "Right clavicle" (whose own Uberon definition is generated) is described by
 * "Clavicle"'s NCIt text.
 */
export function resolveText(fmaId: string, ctx: TextSources): ResolvedText {
  let node: UberonEntry | undefined;
  let description: ReturnType<typeof describe>;
  let hop = 0;
  let firstHop = 0;
  for (const level of uberonLevels(fmaId, ctx)) {
    if (!node) {
      if (hop > MAX_HOPS) break;
      node = bestOf(level);
      firstHop = hop;
    }
    if (node) {
      if (hop > firstHop + MAX_DESCRIPTION_HOPS) break;
      const described = bestOf(level.filter((e) => describe(e, ctx)));
      if (described) {
        description = describe(described, ctx);
        break;
      }
    }
    hop++;
  }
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

  if (!description) return { synonyms, sources: ['uberon'] };
  return { description: description.text, synonyms, sources: description.source === 'ncit' ? ['uberon', 'ncit'] : ['uberon'] };
}

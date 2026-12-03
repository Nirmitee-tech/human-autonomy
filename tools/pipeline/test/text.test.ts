import { existsSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { loadCuration, CURATION_DIR } from '../src/curation.js';
import type { FmaIndex } from '../src/fma.js';
import { buildTextSources, cleanUberonDefinition, loadTextSources, parseNcitDefinitions, resolveText, type TextSources } from '../src/text.js';

const fixture = (n: string) => new URL(`./fixtures/${n}`, import.meta.url).pathname;
const hasCache =
  existsSync(new URL('../.cache/uberon-basic', import.meta.url).pathname) &&
  existsSync(new URL('../.cache/ncit-obo', import.meta.url).pathname) &&
  existsSync(new URL('../.cache/fma-owl', import.meta.url).pathname);

const fma: FmaIndex = {
  FMA24474: { label: 'Right femur', isA: ['FMA9611'] },
  FMA9611: { label: 'Femur', isA: ['FMA30325'] },
  FMA24443: { label: 'Right trapezium', isA: ['FMA23721'] },
  FMA23721: { label: 'Trapezium', isA: [] },
  // Manubrium of sternum. The fixture node for FMA7486 has its NCIT xref removed on purpose,
  // so this id exercises the Uberon-definition fallback (and its source-tag stripping).
  FMA7486: { label: 'Manubrium of sternum', isA: [] },
  FMA1: { label: 'Nothing', isA: ['FMA2'] },
  FMA2: { label: 'Nothing parent', isA: [] },
};

let ctx: TextSources;
beforeAll(async () => {
  ctx = await buildTextSources(fixture('mini-uberon.json'), fixture('mini-ncit.obo'), fma);
});

test('sided bone reaches Uberon through FMA is_a and prefers NCIt wording', () => {
  const r = resolveText('FMA24474', ctx);
  expect(r).toMatchObject({ sources: ['uberon', 'ncit'], synonyms: expect.arrayContaining(['thigh bone', 'femur']) });
  expect(r.description).toBe('The upper leg bone positioned between the pelvis and the knee.');
});

test('Uberon node without a definition still gets NCIt text', () => {
  expect(resolveText('FMA24443', ctx).description).toBeTruthy(); // trapezium -> "distal carpal bone 1"
});

test('Uberon fallback strips source tags', () => {
  const r = resolveText('FMA7486', ctx);
  const d = r.description!;
  expect(d).not.toMatch(/\[/);
  expect(d.length).toBeGreaterThan(10);
  expect(d.endsWith('.')).toBe(true);
  expect(d.endsWith('..')).toBe(false);
  expect(r.sources).toEqual(['uberon']);
});

test('no match gives no description', () => {
  expect(resolveText('FMA1', ctx)).toEqual({ synonyms: [], sources: [] });
});

test('label is not duplicated when it equals the FMA label (case-insensitive)', () => {
  const r = resolveText('FMA7486', ctx);
  expect(r.synonyms.filter((s) => s.toLowerCase() === 'manubrium of sternum')).toEqual([]);
});

// Fixture note: UBERON_9999999 is SYNTHETIC (flagged `_synthetic` in mini-uberon.json).
test('a node with a definition/NCIT beats a bare node for the same FMA id (rank)', () => {
  const syn = resolveText('FMA9611', ctx).synonyms;
  expect(syn).toContain('thigh bone');
  expect(syn).not.toContain('femur duplicate'); // UBERON_9999999 has no definition or NCIT
});

// Fixture note: UBERON_9000002 and UBERON_9000001 are SYNTHETIC (flagged `_synthetic`); both
// carry a definition (equal rank) and FMA:88001, and the higher id is listed first on purpose.
test('equal-rank Uberon nodes for one FMA id: the lowest UBERON id wins', () => {
  const tied: FmaIndex = { ...fma, FMA88001: { label: 'Tie part', isA: [] } };
  const r = resolveText('FMA88001', { ...ctx, fma: tied });
  expect(r.synonyms).toContain('tie node low id');
  expect(r.synonyms).not.toContain('tie node high id');
  expect(r.description).toBe('Synthetic definition for tie node low id.');
});

test('cleanUberonDefinition', () => {
  expect(cleanUberonDefinition('Endochondral longbone.[VSAO, modified].')).toBe('Endochondral longbone.');
  expect(cleanUberonDefinition('It articulates with ribs[MP,WP].')).toBe('It articulates with ribs.');
  expect(cleanUberonDefinition('Text.[well established][VHOG]')).toBe('Text.');
});

// Fixture note: NCIT:C88888 and NCIT:C99999 in mini-ncit.obo are SYNTHETIC (marked with `!` comments).
test('parseNcitDefinitions keeps only wanted Term stanzas and unescapes quotes', async () => {
  const defs = await parseNcitDefinitions(fixture('mini-ncit.obo'), new Set(['NCIT:C12717', 'NCIT:C88888']));
  expect(Object.keys(defs).sort()).toEqual(['NCIT:C12717', 'NCIT:C88888']);
  expect(defs['NCIT:C88888']).toBe('A "quoted" word and a backslash \\ inside.');
  expect(defs['NCIT:C12717']).toBe('The upper leg bone positioned between the pelvis and the knee.');
});

test.skipIf(!hasCache)('real data: description coverage over the 275 curated parts', async () => {
  const real = await loadTextSources();
  const ids = loadCuration(CURATION_DIR).parts.map((p) => p.id);
  expect(ids.length).toBe(275);
  const withDesc = ids.filter((id) => resolveText(id, real).description);
  const viaNcit = ids.filter((id) => resolveText(id, real).sources.includes('ncit'));
  console.log(`description coverage: ${withDesc.length}/${ids.length} (${viaNcit.length} from NCIt)`);
  expect(withDesc.length).toBeGreaterThanOrEqual(248);
}, 600_000);

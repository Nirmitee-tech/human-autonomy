import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import { loadCuration, CURATION_DIR, readTable, TEXT_SKIP_FILE } from '../src/curation.js';
import { LAYER_PART_COLUMNS } from '../src/layer-curation.js';
import type { FmaIndex } from '../src/fma.js';
import {
  applyTextSkip,
  buildTextSources,
  cleanUberonDefinition,
  isGeneratedDefinition,
  loadTextSources,
  MAX_DESCRIPTION_HOPS,
  parseNcitDefinitions,
  parseTextIndex,
  parseTextSkip,
  partText,
  resolveText,
  TEXT_INDEX_VERSION,
  type TextSources,
} from '../src/text.js';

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
  FMA13322: { label: 'Right clavicle', isA: ['FMA13321'] },
  FMA13321: { label: 'Clavicle', isA: [] },
  // Synthetic ids (see the `_synthetic` fixture nodes): generated definitions, and the description hop bound.
  FMA88010: { label: 'Templated widget', isA: ['FMA9611'] },
  FMA88011: { label: 'Inline tagged widget', isA: ['FMA9611'] },
  FMA88012: { label: 'Generated only', isA: [] },
  FMA88040: { label: 'Defective widget', isA: ['FMA9611'] },
  FMA88020: { label: 'Chain, femur 3 hops up', isA: ['FMA88021'] },
  FMA88021: { label: 'Chain 1', isA: ['FMA88022'] },
  FMA88022: { label: 'Chain 2', isA: ['FMA9611'] },
  FMA88030: { label: 'Chain, femur 4 hops up', isA: ['FMA88031'] },
  FMA88031: { label: 'Chain 1', isA: ['FMA88032'] },
  FMA88032: { label: 'Chain 2', isA: ['FMA88033'] },
  FMA88033: { label: 'Chain 3', isA: ['FMA9611'] },
};
const FEMUR_NCIT = 'The upper leg bone positioned between the pelvis and the knee.';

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

// Uberon generates some definitions from its logical axioms ("A clavicle that is in the right side of a entire
// appendicular skeleton."). They read badly, so they count as missing (spec §9.2: plain clinical wording).
// Curated definitions that merely share the template shape are readable and are kept.
test('isGeneratedDefinition: tags, or the template sentence with a machine telltale', () => {
  expect(isGeneratedDefinition('A distal carpal bone that proximally_connected_to a forelimb.', ['OBOL:automatic'])).toBe(true);
  expect(isGeneratedDefinition('Any muscle organ that is part of a pes [Automatically generated definition].')).toBe(true);
  expect(isGeneratedDefinition('A clavicle that is in the right side of a entire appendicular skeleton.')).toBe(true);
  expect(isGeneratedDefinition('A bone that is part of a proximally_connected_to forelimb.')).toBe(true);
  expect(isGeneratedDefinition('A upper second secondary molar tooth that is in the right side of the upper jaw region.')).toBe(true);
  expect(isGeneratedDefinition('A distal phalanx that is part of a hand digit 2.', ['OBOL:automatic'])).toBe(true);
  // human-written, untagged: kept
  expect(isGeneratedDefinition('A distal phalanx that is part of a hand digit 2.')).toBe(false);
  expect(isGeneratedDefinition('A cardiac atrium that is in the right side of the heart. It receives deoxygenated blood.', ['https://orcid.org/0000-0002-6601-2165'])).toBe(false);
  expect(isGeneratedDefinition('A cardiac ventricle that is in the left side of the heart.')).toBe(false);
  expect(isGeneratedDefinition('A urethra that is part of a male reproductive system.')).toBe(false);
  expect(isGeneratedDefinition('The quadrilateral bone that forms the prominence of the cheek.', ['UBERON:cjm'])).toBe(false);
});

test('a generated Uberon definition is skipped: the description comes from an FMA parent (NCIt); synonyms from the closest node', () => {
  const r = resolveText('FMA13322', ctx); // right clavicle: its own Uberon node only has a generated definition
  expect(r.description).toBe('One of a pair of bones linking the scapula and the sternum. The clavicle is part of the pectoral girdle.');
  expect(r.sources).toEqual(['uberon', 'ncit']);
  expect(r.synonyms).toEqual([]); // 'right clavicle' equals the FMA label; the parent's synonyms are not borrowed
  expect(resolveText('FMA13321', ctx).synonyms).toEqual(['collarbone', 'clavicle bone']); // 'clavicle' is the FMA label
});

test('template-style and inline-tagged definitions are skipped too, in favour of a parent', () => {
  for (const id of ['FMA88010', 'FMA88011']) {
    const r = resolveText(id, ctx);
    expect(r.description).toBe(FEMUR_NCIT);
    expect(r.sources).toEqual(['uberon', 'ncit']);
  }
});

test('with only generated text in reach, a part keeps its synonyms but gets no description', () => {
  expect(resolveText('FMA88012', ctx)).toEqual({ synonyms: ['generated-only synonym'], sources: ['uberon'] });
});

test(`the description search goes at most ${MAX_DESCRIPTION_HOPS} is_a hops beyond the first Uberon match`, () => {
  expect(MAX_DESCRIPTION_HOPS).toBe(3);
  expect(resolveText('FMA88020', ctx)).toMatchObject({ description: FEMUR_NCIT, sources: ['uberon', 'ncit'] });
  expect(resolveText('FMA88030', ctx)).toEqual({ synonyms: ['bare chain node'], sources: ['uberon'] });
});

test('the cached text index is used only when its version matches', () => {
  const index = { uberon: {}, ncit: { 'NCIT:C1': 'x' } };
  expect(parseTextIndex(JSON.stringify({ version: TEXT_INDEX_VERSION, ...index }))).toEqual(index);
  expect(parseTextIndex(JSON.stringify(index))).toBeUndefined(); // written before generated definitions were dropped
  expect(parseTextIndex(JSON.stringify({ version: TEXT_INDEX_VERSION - 1, ...index }))).toBeUndefined();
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

test.skipIf(!hasCache)('real data: description coverage over the 275 curated FMA parts; the two variants have no text', async () => {
  const real = await loadTextSources();
  const parts = loadCuration(CURATION_DIR).parts;
  // The female's sixth lumbar vertebra and its disc have no FMA concept, so no Uberon or NCIt text reaches them.
  const variants = parts.filter((p) => p.variant).map((p) => p.id);
  expect(variants).toHaveLength(2);
  for (const id of variants) expect(resolveText(id, real)).toEqual({ synonyms: [], sources: [] });
  const ids = parts.filter((p) => !p.variant).map((p) => p.id);
  expect(ids.length).toBe(275);
  const withDesc = ids.filter((id) => resolveText(id, real).description);
  const viaNcit = ids.filter((id) => resolveText(id, real).sources.includes('ncit'));
  console.log(`description coverage: ${withDesc.length}/${ids.length} (${viaNcit.length} from NCIt)`);
  expect(withDesc.length).toBe(275);
  // No generated text survives: the descriptions come from NCIt or human-written Uberon definitions.
  const generated = withDesc.filter((id) => isGeneratedDefinition(resolveText(id, real).description!));
  expect(generated).toEqual([]);
  // Known upstream defects in curated Uberon disk definitions are skipped (curation/text-skip.csv).
  const defective = withDesc.filter((id) => /colummn|another thoracic vertebra/.test(resolveText(id, real).description!));
  expect(defective).toEqual([]);
}, 600_000);

// Ruling R12′: Uberon's "skin of limb" (UBERON_0001419), three is-a hops above Skin of buttock, gave it the
// synonym "skin of limb" (searchParts('skin of limb') found the buttock, and no arm or leg), and gave limb and
// buttock skin the vague "upper and lower extremities" description. Its text is skipped (curation/text-skip.csv).
test.skipIf(!hasCache)('real data: no skin part takes text from Uberon\'s "skin of limb"', async () => {
  const real = await loadTextSources();
  const csv = readFileSync(join(CURATION_DIR, 'skin-parts.csv'), 'utf8');
  const ids = readTable(csv, LAYER_PART_COLUMNS, 'skin-parts.csv').map((r) => r.id);
  expect(ids).toHaveLength(23);
  expect(resolveText('FMA45285', real).synonyms.filter((s) => /limb/i.test(s))).toEqual([]);
  const vague = ids.filter((id) => resolveText(id, real).description?.includes('upper and lower extremities'));
  expect(vague).toEqual([]);
}, 600_000);

// Ruling R12′, for the muscles: three Uberon nodes reached through non-sided is-a hops name a broader region or another
// structure, so their text is skipped (curation/text-skip.csv):
// - "pelvic complex muscle" described the extensor hallucis longus as "Muscles of the pelvic girdle, hindlimb or pelvic fin";
// - "musculature" called four muscle sets "musculature" and described each as "One of the contractile organs of the body";
// - "zone of organ" gave four parts of the trapezius "organ zone" synonyms, and through it "organ part" (two hops
//   higher) described them as "A multicellular structure that is a part of an organ". With "zone of organ" skipped,
//   "organ part" is four hops up, beyond those parts' first-match reach (MAX_HOPS), so it needs no row of its own (one
//   would drop its text from every part that reaches it, organs included).
// Category terms from is-a ancestors stay ("thenar muscle", "lumbrical of foot", "muscle head", "tendon").
test.skipIf(!hasCache)('real data: no muscle part takes text from a broader region or another structure', async () => {
  const real = await loadTextSources();
  const csv = readFileSync(join(CURATION_DIR, 'muscles-parts.csv'), 'utf8');
  const ids = readTable(csv, LAYER_PART_COLUMNS, 'muscles-parts.csv').map((r) => r.id);
  expect(ids).toHaveLength(403);
  const wrong = ids.flatMap((id) => {
    const t = resolveText(id, real);
    const bad = [
      ...(/pelvic fin|contractile organs of the body|part of an organ/.test(t.description ?? '') ? [t.description!] : []),
      ...t.synonyms.filter((s) => /^(musculature|musculi|organ zone|zone of organ|organ sector|organ zonal region)$/.test(s)),
    ];
    return bad.length > 0 ? [`${id}: ${bad.join(' | ')}`] : [];
  });
  expect(wrong).toEqual([]);
  // The category terms stay: the opponens pollicis is a thenar muscle, the triceps' heads are muscle heads.
  expect(resolveText('FMA37390', real).synonyms).toContain('thenar muscle');
  expect(resolveText('FMA37695', real).synonyms).toContain('muscle head');
  expect(resolveText('FMA22546', real).synonyms).toContain('lower leg muscle');
}, 600_000);

test('partText: resolveText, without the description of a part a description override drops; synonyms stay', () => {
  expect(partText({ id: 'FMA24474' }, ctx)).toEqual(resolveText('FMA24474', ctx));
  expect(partText({ id: 'FMA24474', dropDescription: true }, ctx)).toEqual({ synonyms: ['thigh bone', 'femur'], sources: ['uberon'] });
  // An override that drops nothing is stale, like one whose part is gone: the build fails on it.
  expect(resolveText('FMA1', ctx).description).toBeUndefined();
  expect(() => partText({ id: 'FMA1', dropDescription: true }, ctx)).toThrow(
    'FMA1: its description override drops nothing (the part has no description): remove it',
  );
});

test('partText: a synonyms override drops the synonyms and leaves the description; both together leave no text', () => {
  const { description } = resolveText('FMA24474', ctx);
  expect(description).toBeDefined();
  expect(partText({ id: 'FMA24474', dropSynonyms: true }, ctx)).toMatchObject({ description, synonyms: [] });
  const none = partText({ id: 'FMA24474', dropDescription: true, dropSynonyms: true }, ctx);
  expect(none.description).toBeUndefined();
  expect(none.synonyms).toEqual([]);
  expect(() => partText({ id: 'FMA1', dropSynonyms: true }, ctx)).toThrow(/^FMA1: its synonyms override drops nothing/);
});

test('a node listed in text-skip.csv loses its own definition, so the description falls through to the next level', () => {
  expect(resolveText('FMA88040', ctx).description).toBe('A widget that sits on the femur colummn.'); // before: the typo text is used
  const rows = parseTextSkip('uberon_id,drop,reason\nUBERON_9000040,definition,upstream typo\n');
  applyTextSkip(ctx.uberon, rows);
  const r = resolveText('FMA88040', ctx);
  expect(r.description).toBe(FEMUR_NCIT);
  expect(r.sources).toEqual(['uberon', 'ncit']);
});

test('a text-skip.csv row with drop "node" drops the whole node: no synonyms, definition or NCIt text from it', () => {
  const own = structuredClone(ctx); // applyTextSkip changes the index it is given
  expect(resolveText('FMA24474', own)).toMatchObject({ description: FEMUR_NCIT, synonyms: ['thigh bone', 'femur'] });
  // "definition" keeps the node's NCIt text and synonyms (femur has an NCIt xref).
  applyTextSkip(own.uberon, parseTextSkip('uberon_id,drop,reason\nUBERON_0000981,definition,test\n'));
  expect(resolveText('FMA24474', own)).toMatchObject({ description: FEMUR_NCIT, synonyms: ['thigh bone', 'femur'] });
  // "node" drops it as a match: Right femur, whose only match within reach it was, gets no text at all.
  applyTextSkip(own.uberon, parseTextSkip('uberon_id,drop,reason\nUBERON_0000981,node,test\n'));
  expect(resolveText('FMA24474', own)).toEqual({ synonyms: [], sources: [] });
  expect(resolveText('FMA24474', ctx)).toMatchObject({ synonyms: ['thigh bone', 'femur'] }); // the shared index is untouched
});

test('a text-skip.csv row with drop "ncit" drops the node\'s NCIt text alone: its own definition is used, and its synonyms stay', () => {
  const own = structuredClone(ctx);
  const [entry] = Object.values(own.uberon).filter((e) => e.uberonId === 'UBERON_0000981');
  entry!.definition = 'The bone of the thigh.';
  expect(resolveText('FMA24474', own).description).toBe(FEMUR_NCIT);
  applyTextSkip(own.uberon, parseTextSkip('uberon_id,drop,reason\nUBERON_0000981,ncit,test\n'));
  expect(resolveText('FMA24474', own)).toEqual({ description: 'The bone of the thigh.', synonyms: ['thigh bone', 'femur'], sources: ['uberon'] });
  // A node with no NCIt text has none to drop: the row is stale.
  expect(() => applyTextSkip(own.uberon, parseTextSkip('uberon_id,drop,reason\nUBERON_0000981,ncit,test\n'))).toThrow(/UBERON_0000981 has no NCIt text to drop/);
});

test('text-skip.csv: a malformed row, a missing reason, or an id not in the Uberon index fails loudly', () => {
  expect(() => parseTextSkip('uberon_id,reason\nUBERON_1,x\n')).toThrow(/header/); // the old two-column layout
  expect(() => parseTextSkip('uberon_id,drop,reason\nUBERON_1,definition\n')).toThrow(/expected 3 fields/);
  expect(() => parseTextSkip('uberon_id,drop,reason\nnot-an-id,definition,x\n')).toThrow(/UBERON_\\d\+|not a UBERON id/);
  expect(() => parseTextSkip('uberon_id,drop,reason\nUBERON_1,definition,\n')).toThrow(/reason/);
  expect(() => parseTextSkip('uberon_id,drop,reason\nUBERON_1,synonyms,x\n')).toThrow(
    'text-skip.csv row 1: drop must be "definition", "ncit" or "node", got "synonyms"',
  );
  expect(() => applyTextSkip(ctx.uberon, [{ uberon_id: 'UBERON_0000001', drop: 'definition', reason: 'x' }])).toThrow(/not in the Uberon index/);
});

test('text-skip.csv: a duplicate id fails with its line number', () => {
  expect(() => parseTextSkip('uberon_id,drop,reason\nUBERON_1,node,a\nUBERON_2,node,b\nUBERON_1,node,c\n')).toThrow(
    'text-skip.csv: duplicate UBERON_1 on line 4',
  );
  expect(() => parseTextSkip('# note\nuberon_id,drop,reason\nUBERON_1,node,a\nUBERON_1,node,c\n')).toThrow('text-skip.csv: duplicate UBERON_1 on line 4');
});

test('the committed text-skip.csv parses and every id is in the real Uberon index', async ({ skip }) => {
  if (!hasCache) skip();
  const real = await loadTextSources();
  expect(parseTextSkip(readFileSync(join(CURATION_DIR, TEXT_SKIP_FILE), 'utf8')).length).toBeGreaterThan(0);
  expect(real.uberon.FMA13895?.definition).toBeUndefined(); // cervical disk: skipped
});

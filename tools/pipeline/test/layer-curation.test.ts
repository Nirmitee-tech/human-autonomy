import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { GROUP_COLUMNS, readTable } from '../src/curation.js';
import {
  applyOverrides,
  checkFresh,
  EXCLUDED_COLUMNS,
  formatLayerCsvs,
  LAYER_PART_COLUMNS,
  layerCsvFile,
  OVERRIDE_COLUMNS,
  parseOverrides,
  writeLayerCsvs,
  type Override,
} from '../src/layer-curation.js';
import type { LayerPartRow, Proposal } from '../src/layer-rules.js';

// A synthetic proposal: made-up rows in the shape the rules produce, not generated from BodyParts3D.
const row = (id: string, name: string, groupId: string, maleMeshIds: string[], extra: Partial<LayerPartRow> = {}): LayerPartRow => ({
  id, name, kind: 'artery', side: 'midline', region: 'Abdomen', groupId, maleMeshIds, sensitive: false, ...extra,
});
const proposal = (): Proposal => ({
  groups: [
    { id: 'FMA49894', name: 'Systemic arterial tree', parentId: null },
    { id: 'FMA50722', name: 'Branch of abdominal aorta', parentId: 'FMA49894' },
  ],
  parts: [
    row('FMA50737', 'Celiac artery', 'FMA50722', ['FJ1846']),
    row('FMA14735', 'Lumbar artery', 'FMA50722', ['FJ3636', 'FJ3632']),
    row('FMA70250', 'Left femoral artery', 'FMA49894', ['FJ2074'], { side: 'left', region: 'Lower limb' }),
    row('FMA3734', 'Aorta', 'FMA49894', ['FJ1300', 'FJ999']),
  ],
  excluded: [{ meshId: 'FJ9001', reason: 'synthetic exclusion' }],
});
const ov = (target: string, field: Override['field'], value: string, reason = 'test'): Override => ({ target, field, value, reason });
const partOf = (p: Proposal, id: string) => p.parts.find((x) => x.id === id);

test('applyOverrides changes names, groups and the sensitive flag', () => {
  const input = proposal();
  const { proposal: out, unused } = applyOverrides(input, [
    ov('FMA50737', 'name', 'Coeliac trunk'),
    ov('FMA50737', 'group_id', 'FMA49894'),
    ov('FMA70250', 'sensitive', 'true'),
    ov('FMA70250', 'region', 'Pelvis'),
    ov('FMA14735', 'side', 'right'),
    ov('FMA14735', 'kind', 'vein'),
    ov('FMA50722', 'name', 'Abdominal aortic branch'), // a group's name
  ]);
  expect(unused).toEqual([]);
  expect(partOf(out, 'FMA50737')).toMatchObject({ name: 'Coeliac trunk', groupId: 'FMA49894' });
  expect(partOf(out, 'FMA70250')).toMatchObject({ sensitive: true, region: 'Pelvis' });
  expect(partOf(out, 'FMA14735')).toMatchObject({ side: 'right', kind: 'vein' });
  expect(out.groups[1]).toEqual({ id: 'FMA50722', name: 'Abdominal aortic branch', parentId: 'FMA49894' });
  expect(input).toEqual(proposal()); // the input is not changed
});

test('applyOverrides: exclude moves a mesh to excluded, and a part left with no mesh disappears', () => {
  const { proposal: out, unused } = applyOverrides(proposal(), [
    ov('FJ3636', 'exclude', 'second piece, drawn twice'),
    ov('FJ1846', 'exclude', 'not an artery'),
    ov('FJ9001', 'exclude', 'better reason'), // already excluded by the rules: the override's reason wins
  ]);
  expect(unused).toEqual([]);
  expect(partOf(out, 'FMA14735')!.maleMeshIds).toEqual(['FJ3632']);
  expect(partOf(out, 'FMA50737')).toBeUndefined();
  expect(out.excluded).toEqual([
    { meshId: 'FJ9001', reason: 'better reason' },
    { meshId: 'FJ3636', reason: 'second piece, drawn twice' },
    { meshId: 'FJ1846', reason: 'not an artery' },
  ]);
});

test('applyOverrides: exclude removes the mesh from every part that holds it', () => {
  const p = proposal();
  p.parts.push(row('FMA99001', 'Shared piece', 'FMA49894', ['FJ3636'])); // a second part holding FJ3636
  p.parts.push(row('FMA99002', 'Only that mesh', 'FMA49894', ['FJ3636']));
  const { proposal: out, unused } = applyOverrides(p, [ov('FJ3636', 'exclude', 'drawn twice')]);
  expect(unused).toEqual([]);
  expect(out.parts.flatMap((x) => x.maleMeshIds)).not.toContain('FJ3636');
  expect(partOf(out, 'FMA14735')!.maleMeshIds).toEqual(['FJ3632']);
  expect(partOf(out, 'FMA99001')).toBeUndefined();
  expect(partOf(out, 'FMA99002')).toBeUndefined();
  expect(out.excluded.filter((e) => e.meshId === 'FJ3636')).toEqual([{ meshId: 'FJ3636', reason: 'drawn twice' }]);

  // A mesh both excluded by the rules and held by a part is taken out of the part too.
  const q = proposal();
  q.excluded.push({ meshId: 'FJ3632', reason: 'rules' });
  const again = applyOverrides(q, [ov('FJ3632', 'exclude', 'fixed')]);
  expect(partOf(again.proposal, 'FMA14735')!.maleMeshIds).toEqual(['FJ3636']);
  expect(again.proposal.excluded.find((e) => e.meshId === 'FJ3632')!.reason).toBe('fixed');
});

test('applyOverrides: description drops a part\'s description (it never writes one), outside the committed lists', () => {
  const { proposal: out, unused } = applyOverrides(proposal(), [ov('FMA50737', 'description', '')]);
  expect(unused).toEqual([]);
  expect(partOf(out, 'FMA50737')!.dropDescription).toBe(true);
  expect(partOf(out, 'FMA14735')).not.toHaveProperty('dropDescription');
  // Text is not in the lists: they do not change (the overrides file and the report record the row).
  expect(formatLayerCsvs('arteries', out)).toEqual(formatLayerCsvs('arteries', proposal()));
  // Text is never written by hand: a value is refused.
  expect(() => applyOverrides(proposal(), [ov('FMA50737', 'description', 'A short artery.')])).toThrow(
    /description on FMA50737: invalid value "A short artery." \(expected an empty value/,
  );
  // A group, or an id not in the proposal, has no description to drop.
  const stale = [ov('FMA50722', 'description', ''), ov('FMA99999', 'description', '')];
  expect(applyOverrides(proposal(), stale).unused).toEqual(stale);
  const csv = 'target,field,value,reason\nFMA50737,description,,its text describes a broader concept\n';
  expect(parseOverrides(csv, 'o.csv')).toEqual([ov('FMA50737', 'description', '', 'its text describes a broader concept')]);
});

test('applyOverrides: synonyms drops a part\'s synonyms, and never writes them', () => {
  const { proposal: out, unused } = applyOverrides(proposal(), [ov('FMA50737', 'synonyms', '')]);
  expect(unused).toEqual([]);
  expect(partOf(out, 'FMA50737')!.dropSynonyms).toBe(true);
  expect(partOf(out, 'FMA50737')).not.toHaveProperty('dropDescription');
  expect(formatLayerCsvs('arteries', out)).toEqual(formatLayerCsvs('arteries', proposal()));
  expect(() => applyOverrides(proposal(), [ov('FMA50737', 'synonyms', 'short artery')])).toThrow(
    /synonyms on FMA50737: invalid value "short artery" \(expected an empty value/,
  );
});

test('applyOverrides returns overrides whose target is not in the proposal as unused', () => {
  const stale = [
    ov('FMA99999', 'name', 'Gone'),
    ov('FJ0001', 'exclude', 'no such mesh'),
    ov('FMA50722', 'kind', 'artery'), // a group has no kind
    ov('FMA50737', 'exclude', 'exclude takes a mesh id'),
  ];
  const { proposal: out, unused } = applyOverrides(proposal(), [ov('FMA50737', 'name', 'Coeliac trunk'), ...stale]);
  expect(unused).toEqual(stale);
  expect(partOf(out, 'FMA50737')!.name).toBe('Coeliac trunk');
});

// Ruling C9: an override that sets what the rules give already changes nothing; it comes back as redundant (the build
// fails on it), so a rules change that makes a hand fix unneeded also removes it.
test('applyOverrides returns overrides that set the value the rules give already as redundant, and changes nothing for them', () => {
  const noOps = [
    ov('FMA70250', 'region', 'Lower limb'),
    ov('FMA70250', 'side', 'left'),
    ov('FMA50737', 'kind', 'artery'),
    ov('FMA50737', 'group_id', 'FMA50722'),
    ov('FMA50737', 'sensitive', 'false'),
    ov('FMA14735', 'name', 'Lumbar artery'),
    ov('FMA50722', 'name', 'Branch of abdominal aorta'), // a group's name
  ];
  const changes = [ov('FMA70250', 'name', 'Left femoral artery proper'), ov('FMA14735', 'region', 'Pelvis')];
  const { proposal: out, unused, redundant } = applyOverrides(proposal(), [...changes, ...noOps]);
  expect(unused).toEqual([]);
  expect(redundant).toEqual(noOps);
  expect(partOf(out, 'FMA70250')).toMatchObject({ name: 'Left femoral artery proper', region: 'Lower limb', side: 'left' });
  expect(partOf(out, 'FMA14735')!.region).toBe('Pelvis');
  // A target the proposal lacks is unused, not redundant.
  expect(applyOverrides(proposal(), [ov('FMA99999', 'region', 'Abdomen')])).toMatchObject({ unused: [ov('FMA99999', 'region', 'Abdomen')], redundant: [] });
});

test('applyOverrides rejects invalid values', () => {
  expect(() => applyOverrides(proposal(), [ov('FMA50737', 'kind', 'blood vessel')])).toThrow(/kind on FMA50737: invalid value "blood vessel"/);
  expect(() => applyOverrides(proposal(), [ov('FMA50737', 'side', 'up')])).toThrow(/side on FMA50737/);
  expect(() => applyOverrides(proposal(), [ov('FMA50737', 'sensitive', 'yes')])).toThrow(/sensitive on FMA50737/);
  expect(() => applyOverrides(proposal(), [ov('FMA50737', 'group_id', 'FMA1')])).toThrow(/group_id on FMA50737: invalid value "FMA1"/);
  expect(() => applyOverrides(proposal(), [ov('FMA50737', 'name', '')])).toThrow(/name on FMA50737/);
});

test('parseOverrides reads the fixture and rejects bad rows', () => {
  const text = readFileSync(new URL('./fixtures/arteries-overrides.csv', import.meta.url), 'utf8');
  expect(OVERRIDE_COLUMNS).toEqual(['target', 'field', 'value', 'reason']);
  expect(parseOverrides(text, 'arteries-overrides.csv')).toEqual([
    { target: 'FMA50737', field: 'name', value: 'Coeliac trunk', reason: 'the toy test renames a part' },
    { target: 'FJ3636', field: 'exclude', value: 'second piece of the lumbar artery (toy test)', reason: '' },
  ]);
  const csv = (...rows: string[]) => ['target,field,value,reason', ...rows].join('\n');
  expect(() => parseOverrides(csv('FMA1,colour,red,x'), 'o.csv')).toThrow(/o.csv row 1: unknown field "colour"/);
  expect(() => parseOverrides(csv('FMA1,name,A,x', 'FMA1,name,B,y'), 'o.csv')).toThrow(/o.csv row 2: a second name override on FMA1/);
  expect(() => parseOverrides(csv('FMA1,name,A,'), 'o.csv')).toThrow(/o.csv row 1: needs a reason/);
  expect(() => parseOverrides(csv('FJ1,exclude,,'), 'o.csv')).toThrow(/o.csv row 1: an exclude row needs the reason in value/);
  expect(() => parseOverrides(csv(',name,A,x'), 'o.csv')).toThrow(/o.csv row 1: empty target/);
});

test('formatLayerCsvs: fixed columns, rows sorted by id, the same text for the same data', () => {
  const csvs = formatLayerCsvs('arteries', proposal());
  const shuffled = proposal();
  shuffled.parts.reverse();
  shuffled.groups.reverse();
  expect(formatLayerCsvs('arteries', shuffled)).toEqual(csvs);
  expect(formatLayerCsvs('arteries', structuredClone(proposal()))).toEqual(csvs);

  const marker = '# Generated by pnpm pipeline:generate arteries from BodyParts3D and FMA (rules: tools/pipeline/src/rules/vessels.ts; fixes: curation/arteries-overrides.csv). Do not edit by hand.\n';
  expect(csvs.parts).toBe(
    marker +
      [
        'id,name,kind,side,region,group_id,male_mesh_ids,sensitive',
        'FMA3734,Aorta,artery,midline,Abdomen,FMA49894,FJ999 FJ1300,false',
        'FMA14735,Lumbar artery,artery,midline,Abdomen,FMA50722,FJ3632 FJ3636,false',
        'FMA50737,Celiac artery,artery,midline,Abdomen,FMA50722,FJ1846,false',
        'FMA70250,Left femoral artery,artery,left,Lower limb,FMA49894,FJ2074,false',
        '',
      ].join('\n'),
  );
  expect(csvs.groups).toBe(`${marker}id,name,parent_id\nFMA49894,Systemic arterial tree,\nFMA50722,Branch of abdominal aorta,FMA49894\n`);
  expect(csvs.excluded).toBe(`${marker}mesh_id,reason\nFJ9001,synthetic exclusion\n`);
  for (const text of Object.values(csvs)) expect(text).not.toContain('\r');

  // readTable skips the leading comment line, so the generated files read like the skeleton's.
  expect(readTable(csvs.parts, LAYER_PART_COLUMNS, 'arteries-parts.csv')[1]).toEqual({
    id: 'FMA14735', name: 'Lumbar artery', kind: 'artery', side: 'midline', region: 'Abdomen', group_id: 'FMA50722',
    male_mesh_ids: 'FJ3632 FJ3636', sensitive: 'false',
  });
  expect(readTable(csvs.groups, GROUP_COLUMNS, 'arteries-groups.csv')).toHaveLength(2);
  expect(readTable(csvs.excluded, EXCLUDED_COLUMNS, 'arteries-excluded.csv')).toEqual([{ mesh_id: 'FJ9001', reason: 'synthetic exclusion' }]);
});

test('checkFresh names each stale or missing file and the command that fixes it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-curation-'));
  const csvs = formatLayerCsvs('skin', proposal());
  expect(layerCsvFile('skin', 'parts')).toBe('skin-parts.csv');
  expect(checkFresh('skin', csvs, dir)).toEqual([
    'curation/skin-parts.csv is missing: run pnpm pipeline:generate skin',
    'curation/skin-groups.csv is missing: run pnpm pipeline:generate skin',
    'curation/skin-excluded.csv is missing: run pnpm pipeline:generate skin',
  ]);
  writeLayerCsvs('skin', csvs, dir);
  expect(readFileSync(join(dir, 'skin-parts.csv'), 'utf8')).toBe(csvs.parts);
  expect(checkFresh('skin', csvs, dir)).toEqual([]);

  writeFileSync(join(dir, 'skin-parts.csv'), csvs.parts.replace('Aorta', 'Aorta (edited)'));
  rmSync(join(dir, 'skin-excluded.csv'));
  expect(checkFresh('skin', csvs, dir)).toEqual([
    'curation/skin-parts.csv is out of date: run pnpm pipeline:generate skin',
    'curation/skin-excluded.csv is missing: run pnpm pipeline:generate skin',
  ]);
});

// The arteries and the veins share one rules file; every other layer has its own.
test('formatLayerCsvs: the header names the real rules file (vessels.ts for arteries and veins)', () => {
  const head = (layer: 'arteries' | 'veins' | 'skin' | 'organs') => formatLayerCsvs(layer, proposal()).parts.split('\n')[0];
  expect(head('arteries')).toContain('(rules: tools/pipeline/src/rules/vessels.ts;');
  expect(head('veins')).toContain('(rules: tools/pipeline/src/rules/vessels.ts;');
  expect(head('skin')).toContain('(rules: tools/pipeline/src/rules/skin.ts;');
  expect(head('organs')).toContain('(rules: tools/pipeline/src/rules/organs.ts;');
});

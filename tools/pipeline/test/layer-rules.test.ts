import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { CURATION_DIR, loadCuration, readTable, sideFromName } from '../src/curation.js';
import { bp3dObjDir } from '../src/fetch.js';
import { loadFmaIndex, type FmaIndex } from '../src/fma.js';
import { generate, generateFromSources, generationErrors, resolveDuplicates, runGenerate, type GenerateInput } from '../src/generate.js';
import { checkFresh, LAYER_PART_COLUMNS, parseOverrides, writeLayerCsvs, type Override } from '../src/layer-curation.js';
import { checkLeftoverFiles } from '../src/layer-curation.js';
import { ASSIGNMENT_GATE, assignmentReport, compareIds, isRegisteredMesh, type LayerPartRow, type LayerRules } from '../src/layer-rules.js';
import { findDuplicateMeshes } from '../src/mesh-hash.js';
import { readMeshHeaders } from '../src/obj.js';
import { fakeRuleContext } from './fake-context.js';
import { LAYER_RULES } from '../src/rules/index.js';
import { collapseSingleChildGroups, isAChains, sidedWholeByName } from '../src/rules/shared.js';

const none = { skeleton: [], skin: [], muscles: [], organs: [], arteries: [], veins: [], nervous: [], lymphatic: [] };

test('every generated layer has rules, and an unassigned mesh fails the build', () => {
  expect(Object.keys(LAYER_RULES)).toEqual(['skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']);
  expect(ASSIGNMENT_GATE).toBe('fail');
});

// The rules modules import from layer-rules.ts; were it to import them back (the registry once lived there), a
// rules module loaded first would see its own entry in the registry still uninitialised.
test('layer-rules.ts imports no rules module', () => {
  const source = readFileSync(new URL('../src/layer-rules.ts', import.meta.url), 'utf8');
  expect(source.match(/^import .*$/gm)!.filter((line) => /from '\.\/rules\//.test(line))).toEqual([]);
});

test('assignmentReport counts assigned, excluded and unassigned meshes', () => {
  // Synthetic mesh ids.
  const all = ['FJ1', 'FJ2', 'FJ3', 'FJ4', 'FJ10', 'FJ9'];
  const r = assignmentReport(all, { ...none, skeleton: ['FJ1'], skin: ['FJ2'], arteries: ['FJ3'] }, [
    { meshId: 'FJ4', reason: 'duplicate of FJ1' },
  ]);
  expect(r).toEqual({ assigned: 3, excluded: 1, unassigned: ['FJ9', 'FJ10'], doubleAssigned: [], conflicts: [] });
});

test('assignmentReport: a mesh claimed by one layer and excluded by another (or the same) is a conflict', () => {
  const r = assignmentReport(['FJ1', 'FJ2', 'FJ3'], { ...none, skin: ['FJ1'], muscles: ['FJ2'] }, [
    { meshId: 'FJ1', reason: 'not skin', layer: 'muscles' },
    { meshId: 'FJ2', reason: 'oops', layer: 'muscles' },
    { meshId: 'FJ3', reason: 'fine', layer: 'organs' },
  ]);
  expect(r.conflicts).toEqual([
    { meshId: 'FJ1', claimedBy: 'skin', excludedBy: 'muscles' },
    { meshId: 'FJ2', claimedBy: 'muscles', excludedBy: 'muscles' },
  ]);
  expect(r).toMatchObject({ assigned: 2, excluded: 1, unassigned: [] });
});

test('checkLeftoverFiles flags curation lists of a layer with no rules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leftover-'));
  for (const f of ['skin-parts.csv', 'skin-overrides.csv', 'muscles-groups.csv', 'muscles-excluded.csv', 'skeleton-parts.csv', 'text-skip.csv', 'skin-notes.csv']) {
    writeFileSync(join(dir, f), 'x\n');
  }
  expect(checkLeftoverFiles(dir, [])).toEqual([
    'curation/muscles-excluded.csv belongs to muscles, which has no rules',
    'curation/muscles-groups.csv belongs to muscles, which has no rules',
    'curation/skin-overrides.csv belongs to skin, which has no rules',
    'curation/skin-parts.csv belongs to skin, which has no rules',
  ]);
  expect(checkLeftoverFiles(dir, ['skin'])).toEqual([
    'curation/muscles-excluded.csv belongs to muscles, which has no rules',
    'curation/muscles-groups.csv belongs to muscles, which has no rules',
  ]);
  expect(checkLeftoverFiles(dir, ['skin', 'muscles'])).toEqual([]);
  expect(checkLeftoverFiles(join(dir, 'missing'), [])).toEqual([]);
});

test('assignmentReport: a mesh claimed twice lands in doubleAssigned', () => {
  const r = assignmentReport(['FJ1', 'FJ2', 'FJ3'], { ...none, skin: ['FJ2'], muscles: ['FJ2', 'FJ3'], veins: ['FJ3'] }, []);
  expect(r.doubleAssigned).toEqual([
    { meshId: 'FJ2', layers: ['skin', 'muscles'] },
    { meshId: 'FJ3', layers: ['muscles', 'veins'] },
  ]);
  expect(r).toMatchObject({ assigned: 2, excluded: 0, unassigned: ['FJ1'] });
  // Two parts of one layer claiming a mesh count too.
  expect(assignmentReport(['FJ1'], { ...none, organs: ['FJ1', 'FJ1'] }, []).doubleAssigned).toEqual([{ meshId: 'FJ1', layers: ['organs', 'organs'] }]);
});

test('resolveDuplicates keeps the copy a layer claims, else the lowest FJ id', () => {
  const groups = new Map([
    ['FJ1846', ['FJ2013']],
    ['FJ2772', ['FJ3201']],
  ]);
  expect(resolveDuplicates(groups, new Set(['FJ3201']))).toEqual([
    { meshId: 'FJ2013', reason: 'duplicate of FJ1846' },
    { meshId: 'FJ2772', reason: 'duplicate of FJ3201' },
  ]);
  expect(resolveDuplicates(groups, new Set())).toEqual([
    { meshId: 'FJ2013', reason: 'duplicate of FJ1846' },
    { meshId: 'FJ3201', reason: 'duplicate of FJ2772' },
  ]);
  expect(() => resolveDuplicates(groups, new Set(['FJ2772', 'FJ3201']))).toThrow(/FJ2772 and FJ3201 are byte-identical but both claimed/);
});

// ---------------------------------------------------------------- toy rules on fixture headers

test('collapseSingleChildGroups: a group with one child goes, unless it is in keep; the root stays', () => {
  const row = (id: string, groupId: string): LayerPartRow => ({
    id, name: id, kind: 'artery', side: 'midline', region: 'Thorax', groupId, maleMeshIds: [], sensitive: false,
  });
  const groups = () => new Map([
    ['R', { id: 'R', name: 'R', parentId: null }],
    ['A', { id: 'A', name: 'A', parentId: 'R' }], // one child: part p1
    ['B', { id: 'B', name: 'B', parentId: 'R' }], // two children
  ]);
  const parts = () => [row('p1', 'A'), row('p2', 'B'), row('p3', 'B')];

  const [g, p] = [groups(), parts()];
  collapseSingleChildGroups(g, p);
  expect([...g.keys()]).toEqual(['R', 'B']);
  expect(p[0]!.groupId).toBe('R');

  const [gk, pk] = [groups(), parts()];
  collapseSingleChildGroups(gk, pk, new Set(['A']));
  expect([...gk.keys()]).toEqual(['R', 'A', 'B']);
  expect(pk[0]!.groupId).toBe('A');
});

test('sidedWholeByName: "<part> of right|left <X>" names Right|Left <X> when it is under one of the classes', () => {
  // Synthetic FMA excerpt: the cerebral artery under "Artery", and a sided concept that is not an artery.
  const synthetic: FmaIndex = {
    FMA50: { label: 'Artery', isA: [] },
    FMA51: { label: 'Cerebral artery', isA: ['FMA50'] },
    FMA52: { label: 'Right middle cerebral artery', isA: ['FMA51'] },
    FMA53: { label: 'Left middle cerebral artery', isA: ['FMA51'] },
    FMA60: { label: 'Right middle thing', isA: [] },
  };
  const whole = sidedWholeByName(synthetic, isAChains(synthetic), ['FMA50']);
  expect(whole('Insular part of right middle cerebral artery')).toBe('FMA52');
  expect(whole('Insular part of left middle cerebral artery')).toBe('FMA53');
  expect(whole('Insular part of right middle thing')).toBeUndefined(); // not under the classes
  expect(whole('Insular part of right nothing')).toBeUndefined(); // no such concept
  expect(whole('Middle cerebral artery')).toBeUndefined(); // not a "<part> of <side> <X>" name
});

/** Real BodyParts3D header excerpts with synthetic geometry; FJ2013/FJ1846 and FJ2772/FJ3201 share theirs. */
const objDir = fileURLToPath(new URL('./fixtures/layer-objs/', import.meta.url));
/** Synthetic FMA excerpt: just the label the toy rule needs. */
const fma: FmaIndex = { FMA49894: { label: 'Systemic arterial tree', isA: [] } };
/** A toy rule set: every mesh whose name contains "artery", one part per concept, all in one group. */
const toyArteries: LayerRules = {
  layer: 'arteries',
  propose(meshes, fmaIndex, ctx) {
    const parts = new Map<string, LayerPartRow>();
    for (const m of meshes) {
      if (!m.name.includes('artery')) continue;
      const part = parts.get(m.conceptId) ?? {
        id: m.conceptId, name: m.name, kind: 'artery', side: sideFromName(m.name), region: 'Abdomen',
        groupId: 'FMA49894', maleMeshIds: [], sensitive: false,
      };
      part.maleMeshIds.push(m.fileId);
      parts.set(m.conceptId, part);
    }
    return { parts: [...parts.values()], groups: [{ id: 'FMA49894', name: fmaIndex.FMA49894!.label, parentId: null }], excluded: [] };
  },
};

async function toyInput() {
  const meshes = [...(await readMeshHeaders(objDir)).values()];
  const cachePath = join(mkdtempSync(join(tmpdir(), 'layer-rules-')), 'mesh-hashes.json');
  const duplicates = await findDuplicateMeshes(objDir, meshes.map((m) => m.fileId), { cachePath });
  const overrides = parseOverrides(readFileSync(new URL('./fixtures/arteries-overrides.csv', import.meta.url), 'utf8'), 'arteries-overrides.csv');
  return { meshes, fma, duplicates, curated: { skeleton: ['FJ3201'] }, rules: { arteries: toyArteries }, overrides: { arteries: overrides }, ctx: fakeRuleContext };
}

test('toy rules: generate, apply overrides and check freshness on fixture headers', async () => {
  const input = await toyInput();
  const g = generate(input);
  // Duplicates are dropped before the rules see the meshes; the skeleton's FJ3201 stays the canonical hyoid.
  expect(g.duplicates).toEqual([
    { meshId: 'FJ2013', reason: 'duplicate of FJ1846' },
    { meshId: 'FJ2772', reason: 'duplicate of FJ3201' },
  ]);
  const arteries = g.layers.arteries!;
  expect(arteries.unused).toEqual([]);
  expect(arteries.csvs.parts.split('\n').slice(1)).toEqual([
    'id,name,kind,side,region,group_id,male_mesh_ids,sensitive',
    'FMA14735,Lumbar artery,artery,midline,Abdomen,FMA49894,FJ3632,false',
    'FMA50737,Coeliac trunk,artery,midline,Abdomen,FMA49894,FJ1846,false',
    'FMA70249,Right femoral artery,artery,right,Abdomen,FMA49894,FJ2143,false',
    'FMA70250,Left femoral artery,artery,left,Abdomen,FMA49894,FJ2074,false',
    '',
  ]);
  expect(arteries.csvs.excluded.split('\n').slice(1)).toEqual(['mesh_id,reason', 'FJ3636,second piece of the lumbar artery (toy test)', '']);
  // FJ3201 (skeleton) and four artery meshes assigned; two duplicates and one override exclusion; the vein left over.
  expect(g.assignment).toEqual({ assigned: 5, excluded: 3, unassigned: ['FJ1853'], doubleAssigned: [], conflicts: [] });

  // Freshness: the committed copies must match what the rules give.
  const dir = mkdtempSync(join(tmpdir(), 'layer-rules-curation-'));
  expect(generationErrors(g, dir, 'report')).toHaveLength(3);
  writeLayerCsvs('arteries', arteries.csvs, dir);
  expect(generationErrors(g, dir, 'report')).toEqual([]);
  writeFileSync(join(dir, 'arteries-parts.csv'), arteries.csvs.parts.replace('Coeliac trunk', 'Celiac artery'));
  expect(generationErrors(g, dir, 'report')).toEqual(['curation/arteries-parts.csv is out of date: run pnpm pipeline:generate arteries']);
  writeLayerCsvs('arteries', arteries.csvs, dir);
  expect(checkFresh('arteries', arteries.csvs, dir)).toEqual([]);

  // A stale override fails.
  const stale = { target: 'FMA99999', field: 'name' as const, value: 'Gone', reason: 'the part was renamed upstream' };
  const g2 = generate({ ...input, overrides: { arteries: [...input.overrides.arteries, stale] } });
  expect(g2.layers.arteries!.unused).toEqual([stale]);
  expect(generationErrors(g2, dir, 'report')).toEqual([
    'curation/arteries-overrides.csv: the name override on FMA99999 matches nothing in the arteries proposal: remove or fix it',
  ]);

  // So does one that sets what the rules give already (ruling C9): the toy rules put every part in the Abdomen.
  const noOp = { target: 'FMA70249', field: 'region' as const, value: 'Abdomen', reason: 'the rules said Lower limb once' };
  const g3 = generate({ ...input, overrides: { arteries: [...input.overrides.arteries, noOp] } });
  expect(g3.layers.arteries).toMatchObject({ unused: [], redundant: [noOp], used: 2 });
  expect(generationErrors(g3, dir, 'report')).toEqual([
    'curation/arteries-overrides.csv: the region override on FMA70249 sets what the arteries rules give already (Abdomen): remove it',
  ]);
});

// Spec §9.4 and the Task 6 brief: parts on meshes from another source (`hubmap:<node>`) are rows of the lists like any
// other, but claim no BodyParts3D mesh, so the assignment counts BodyParts3D meshes only.
test('registered parts join the proposal and the committed lists, and claim no source mesh', async () => {
  const input = await toyInput();
  const lobe: LayerPartRow = {
    id: 'FMA7333', name: 'Upper lobe of right lung', kind: 'artery', side: 'right', region: 'Thorax', groupId: 'FMA49894',
    maleMeshIds: ['hubmap:VH_M_lungs_R_upper_lobe'], sensitive: false,
  };
  const withLobe = (rows: LayerPartRow[]): LayerRules => ({ ...toyArteries, registered: () => rows });
  const plain = generate(input);
  const g = generate({ ...input, rules: { arteries: withLobe([lobe]) } });
  const arteries = g.layers.arteries!;
  expect(arteries.proposal.parts.map((p) => p.id)).toEqual([...plain.layers.arteries!.proposal.parts.map((p) => p.id), 'FMA7333'].sort(compareIds));
  expect(arteries.csvs.parts.split('\n')).toContain('FMA7333,Upper lobe of right lung,artery,right,Thorax,FMA49894,hubmap:VH_M_lungs_R_upper_lobe,false');
  // The list round-trips the id.
  const rows = readTable(arteries.csvs.parts, LAYER_PART_COLUMNS, 'arteries-parts.csv');
  expect(rows.find((r) => r.id === 'FMA7333')!.male_mesh_ids).toBe('hubmap:VH_M_lungs_R_upper_lobe');
  // No claim: the assignment and the claims are those without the lobe.
  expect(g.claims.arteries).toEqual(plain.claims.arteries);
  expect(g.assignment).toEqual(plain.assignment);
  expect(isRegisteredMesh('hubmap:VH_M_lungs_R_upper_lobe')).toBe(true);
  expect(isRegisteredMesh('drawn:right-ulnar-nerve')).toBe(true);
  expect(isRegisteredMesh('FJ3632')).toBe(false);

  // A registered part lists registered ids only; a rule's own proposal may not claim one.
  expect(() => generate({ ...input, rules: { arteries: withLobe([{ ...lobe, maleMeshIds: ['FJ3632'] }]) } })).toThrow(
    /^arteries: registered part FMA7333 lists FJ3632, which is not a registered mesh id \(hubmap:<node> or drawn:<name>\)$/,
  );
  const claimsLung: LayerRules = {
    ...toyArteries,
    propose: (m, f, c) => {
      const p = toyArteries.propose(m, f, c);
      return { ...p, parts: [...p.parts, lobe] };
    },
  };
  expect(() => generate({ ...input, rules: { arteries: claimsLung } })).toThrow(/arteries rules claim hubmap:VH_M_lungs_R_upper_lobe, which is not a source mesh/);
});

test('generationErrors fails on double assignment always, and on unassigned meshes under the fail gate (the default)', async () => {
  const input = await toyInput();
  /** A synthetic veins rule set that claims the meshes it is told to. */
  const veinsClaiming = (ids: string[]): LayerRules => ({
    layer: 'veins',
    propose: () => ({
      parts: [{ id: 'FMA1', name: 'Toy vein', kind: 'vein', side: 'midline', region: 'Abdomen', groupId: 'FMA2', maleMeshIds: ids, sensitive: false }],
      groups: [{ id: 'FMA2', name: 'Toy veins', parentId: null }],
      excluded: [],
    }),
  });
  const g = generate({ ...input, rules: { ...input.rules, veins: veinsClaiming(['FJ2074']) } });
  const dir = mkdtempSync(join(tmpdir(), 'layer-rules-curation-'));
  for (const layer of ['arteries', 'veins'] as const) writeLayerCsvs(layer, g.layers[layer]!.csvs, dir);
  expect(g.assignment.doubleAssigned).toEqual([{ meshId: 'FJ2074', layers: ['arteries', 'veins'] }]);
  expect(generationErrors(g, dir, 'report')).toEqual(['mesh FJ2074 is claimed by arteries and veins']);
  // The veins lists written above are leftovers once veins has no rules.
  expect(generationErrors(generate(input), dir)).toEqual([
    'curation/veins-excluded.csv belongs to veins, which has no rules',
    'curation/veins-groups.csv belongs to veins, which has no rules',
    'curation/veins-parts.csv belongs to veins, which has no rules',
    '1 mesh is neither assigned to a layer nor excluded: FJ1853',
  ]);
  // A rule may only claim meshes it was given (a dropped duplicate is not one).
  expect(() => generate({ ...input, rules: { veins: veinsClaiming(['FJ2013']) } })).toThrow(
    /veins rules claim FJ2013, which is not a source mesh or is a dropped duplicate/,
  );
});

test('generationErrors fails on a part with no region, or with no group of its layer', async () => {
  const input = await toyInput();
  /** A synthetic veins rule set: one good part, and three the overrides would still have to fix. */
  const veins: LayerRules = {
    layer: 'veins',
    propose: () => ({
      parts: [
        ['FMA1', 'Good vein', 'Abdomen', 'FMA2', 'FJ1853'],
        ['FMA3', 'Vein without region', '', 'FMA2', 'FJ2143'],
        ['FMA4', 'Vein without group', 'Thorax', '', 'FJ3632'],
        ['FMA5', 'Vein in a stray group', 'Thorax', 'FMA9', 'FJ3636'],
      ].map(([id, name, region, groupId, mesh]) => ({
        id: id!, name: name!, kind: 'vein' as const, side: 'midline' as const, region: region!, groupId: groupId!, maleMeshIds: [mesh!], sensitive: false,
      })),
      groups: [{ id: 'FMA2', name: 'Toy veins', parentId: null }],
      excluded: [],
    }),
  };
  const g = generate({ ...input, rules: { veins }, overrides: {} });
  const dir = mkdtempSync(join(tmpdir(), 'layer-rules-curation-'));
  writeLayerCsvs('veins', g.layers.veins!.csvs, dir);
  expect(generationErrors(g, dir, 'report')).toEqual([
    'veins: part FMA3 (Vein without region) has no region: set one in curation/veins-overrides.csv',
    'veins: part FMA4 (Vein without group) has no group: set one in curation/veins-overrides.csv',
    'veins: part FMA5 (Vein in a stray group) is in FMA9, which is not a veins group',
  ]);
});

/** A synthetic source mesh without a concept, as 17 BodyParts3D files are (none is in the fixture). */
const noConcept = (fileId: string) => ({ fileId, conceptId: '', name: '' });
const addMesh = (mesh: string, part: string): Override => ({ target: mesh, field: 'add_mesh', value: part, reason: 'synthetic: mirror of a claimed mesh' });

test('an add_mesh override gives a mesh without a concept to a part of the layer, which then claims it', async () => {
  const input = await toyInput();
  const g = generate({
    ...input,
    meshes: [...input.meshes, noConcept('FJ9100')],
    overrides: { arteries: [...input.overrides.arteries, addMesh('FJ9100', 'FMA70249')] },
  });
  const arteries = g.layers.arteries!;
  // Only its meshes change: kind, side, region and group stay the rules' (and the other overrides').
  expect(arteries.proposal.parts.find((p) => p.id === 'FMA70249')).toEqual({
    id: 'FMA70249', name: 'Right femoral artery', kind: 'artery', side: 'right', region: 'Abdomen', groupId: 'FMA49894',
    maleMeshIds: ['FJ2143', 'FJ9100'], sensitive: false,
  });
  expect(arteries).toMatchObject({ used: 3, unused: [] });
  expect(g.claims.arteries).toContain('FJ9100');
  expect(g.assignment.unassigned).not.toContain('FJ9100');
  expect(arteries.csvs.parts).toContain('FMA70249,Right femoral artery,artery,right,Abdomen,FMA49894,FJ2143 FJ9100,false\n');
});

test('add_mesh fails on an unknown part, a mesh with a concept or none at all, a mesh already claimed, and a mesh listed twice', async () => {
  const input = await toyInput();
  const run = (extra: Override[], change: Partial<GenerateInput> = {}) => () =>
    generate({
      ...input,
      meshes: [...input.meshes, noConcept('FJ9100'), noConcept('FJ9101')],
      ...change,
      overrides: { arteries: [...input.overrides.arteries, ...extra] },
    });
  expect(run([addMesh('FJ9100', 'FMA99999')])).toThrow(/^arteries: add_mesh FJ9100: part FMA99999 is not in the arteries proposal$/);
  expect(run([addMesh('FJ1853', 'FMA70249')])).toThrow(
    /^arteries: add_mesh FJ1853: the mesh has concept FMA\d+ \(.+\); add_mesh is for meshes without one$/,
  );
  expect(run([addMesh('FJ9999', 'FMA70249')])).toThrow(/^arteries: add_mesh FJ9999: not a source mesh, or a dropped duplicate$/);
  // Claimed by another layer (the skeleton here) or by a part of this layer's own rules.
  expect(run([addMesh('FJ9101', 'FMA70249')], { curated: { skeleton: ['FJ3201', 'FJ9101'] } })).toThrow(
    /^arteries: add_mesh FJ9101: the mesh is already claimed by skeleton$/,
  );
  const claimsIt: LayerRules = {
    layer: 'arteries',
    propose(meshes, fmaIndex, ctx) {
      const p = toyArteries.propose(meshes, fmaIndex, ctx);
      p.parts.find((x) => x.id === 'FMA70250')!.maleMeshIds.push('FJ9100');
      return p;
    },
  };
  expect(run([addMesh('FJ9100', 'FMA70249')], { rules: { arteries: claimsIt } })).toThrow(
    /^arteries: add_mesh FJ9100: the mesh is already claimed by arteries part FMA70250$/,
  );
  expect(run([addMesh('FJ9100', 'FMA70249'), addMesh('FJ9100', 'FMA70250')])).toThrow(/^arteries: add_mesh FJ9100 is listed twice$/);
  // In an overrides file, the second row is refused as the file is read.
  expect(() => parseOverrides('target,field,value,reason\nFJ9100,add_mesh,FMA70249,a\nFJ9100,add_mesh,FMA70250,b\n', 'x.csv')).toThrow(
    /^x\.csv row 2: a second add_mesh override on FJ9100$/,
  );
});

const moveMesh = (mesh: string, part: string): Override => ({ target: mesh, field: 'move_mesh', value: part, reason: 'synthetic: labelled with the other side' });

test('a move_mesh override moves a mesh to another part of the layer; a part left with no mesh disappears', async () => {
  const input = await toyInput();
  // Swap the femoral arteries' meshes, and move the coeliac trunk's only mesh to the lumbar artery.
  const moves = [moveMesh('FJ2143', 'FMA70250'), moveMesh('FJ2074', 'FMA70249'), moveMesh('FJ1846', 'FMA14735')];
  const g = generate({ ...input, overrides: { arteries: [...input.overrides.arteries, ...moves] } });
  const arteries = g.layers.arteries!;
  // Only the meshes change: kind, side, region and group stay the rules'.
  expect(arteries.proposal.parts).toEqual([
    { id: 'FMA14735', name: 'Lumbar artery', kind: 'artery', side: 'midline', region: 'Abdomen', groupId: 'FMA49894', maleMeshIds: ['FJ1846', 'FJ3632'], sensitive: false },
    { id: 'FMA70249', name: 'Right femoral artery', kind: 'artery', side: 'right', region: 'Abdomen', groupId: 'FMA49894', maleMeshIds: ['FJ2074'], sensitive: false },
    { id: 'FMA70250', name: 'Left femoral artery', kind: 'artery', side: 'left', region: 'Abdomen', groupId: 'FMA49894', maleMeshIds: ['FJ2143'], sensitive: false },
  ]);
  expect(arteries).toMatchObject({ used: 5, unused: [] });
  expect([...g.claims.arteries].sort()).toEqual(['FJ1846', 'FJ2074', 'FJ2143', 'FJ3632']);
  expect(g.assignment).toMatchObject({ doubleAssigned: [], conflicts: [] });
});

test('move_mesh fails on an unknown part, a mesh no part of the layer holds, a mesh listed twice, and a mesh with an exclude or add_mesh row', async () => {
  const input = await toyInput();
  const run = (extra: Override[]) => () =>
    generate({ ...input, meshes: [...input.meshes, noConcept('FJ9100')], overrides: { arteries: [...input.overrides.arteries, ...extra] } });
  expect(run([moveMesh('FJ2143', 'FMA99999')])).toThrow(/^arteries: move_mesh FJ2143: part FMA99999 is not in the arteries proposal$/);
  // FJ1853 is a vein no layer claims; FJ3201 is the skeleton's hyoid.
  expect(run([moveMesh('FJ1853', 'FMA70249')])).toThrow(/^arteries: move_mesh FJ1853: no arteries part holds the mesh$/);
  expect(run([moveMesh('FJ3201', 'FMA70249')])).toThrow(/^arteries: move_mesh FJ3201: no arteries part holds the mesh$/);
  expect(run([moveMesh('FJ2143', 'FMA70250'), moveMesh('FJ2143', 'FMA14735')])).toThrow(/^arteries: move_mesh FJ2143 is listed twice$/);
  // The fixture overrides exclude FJ3636.
  expect(run([moveMesh('FJ3636', 'FMA70249')])).toThrow(/^arteries: move_mesh FJ3636: the mesh also has an exclude row$/);
  expect(run([addMesh('FJ9100', 'FMA70250'), moveMesh('FJ9100', 'FMA70249')])).toThrow(/^arteries: move_mesh FJ9100: the mesh also has an add_mesh row$/);
  // In an overrides file, a second row for the mesh is refused as the file is read.
  expect(() => parseOverrides('target,field,value,reason\nFJ2143,move_mesh,FMA70250,a\nFJ2143,move_mesh,FMA14735,b\n', 'x.csv')).toThrow(
    /^x\.csv row 2: a second move_mesh override on FJ2143$/,
  );
});

test('a mesh shared by several parts of one layer needs split, and is then assigned once', async () => {
  const input = await toyInput();
  /** A synthetic veins rule set whose two parts share FJ2074, with or without a split. */
  const sharing = (split?: LayerRules['split']): LayerRules => ({
    layer: 'veins',
    propose: () => ({
      parts: ['FMA1', 'FMA3'].map((id) => ({ id, name: id, kind: 'vein', side: 'midline', region: 'Abdomen', groupId: 'FMA2', maleMeshIds: ['FJ2074'], sensitive: false })),
      groups: [{ id: 'FMA2', name: 'Toy veins', parentId: null }],
      excluded: [],
    }),
    ...(split ? { split } : {}),
  });
  expect(() => generate({ ...input, rules: { veins: sharing() } })).toThrow(/^veins: mesh FJ2074 is in parts FMA1, FMA3, but the veins rules define no split$/);
  const g = generate({ ...input, rules: { veins: sharing(() => new Map()) } });
  expect(g.claims.veins).toEqual(['FJ2074']);
  expect(g.assignment).toMatchObject({ assigned: 2, doubleAssigned: [], conflicts: [] });
});

// Ruling R5: the committed lists, the GLB table and the catalog share one order, so a rules change that only
// reorders what it proposes changes no output.
test('generate puts each proposal in one order: parts, each part\'s meshes, groups and exclusions by id', async () => {
  const input = await toyInput();
  /** The toy arteries plus a second group and a rule-level exclusion, every list in the order `order` gives. */
  const arteries = (order: <T>(xs: T[]) => T[]): LayerRules => ({
    layer: 'arteries',
    propose(meshes, fmaIndex, ctx) {
      const p = toyArteries.propose(meshes, fmaIndex, ctx);
      return {
        parts: order(p.parts.map((x) => ({ ...x, maleMeshIds: order(x.maleMeshIds) }))),
        groups: order([...p.groups, { id: 'FMA3734', name: 'Toy branch', parentId: 'FMA49894' }]),
        excluded: order([{ meshId: 'FJ1853', reason: 'toy: not an artery' }, { meshId: 'FJ3201', reason: 'toy: a bone' }]),
      };
    },
  });
  const run = (order: <T>(xs: T[]) => T[]) => generate({ ...input, rules: { arteries: arteries(order) }, overrides: {} }).layers.arteries!.proposal;
  const reversed = run((xs) => [...xs].reverse());
  expect(reversed.parts.map((p) => [p.id, p.maleMeshIds])).toEqual([
    ['FMA14735', ['FJ3632', 'FJ3636']],
    ['FMA50737', ['FJ1846']],
    ['FMA70249', ['FJ2143']],
    ['FMA70250', ['FJ2074']],
  ]);
  expect(reversed.groups.map((g) => g.id)).toEqual(['FMA3734', 'FMA49894']);
  expect(reversed.excluded.map((e) => e.meshId)).toEqual(['FJ1853', 'FJ3201']);
  expect(run((xs) => xs)).toEqual(reversed);
});

test('a part that lists a mesh twice is an error, whether or not the rules split', async () => {
  const input = await toyInput();
  const twice = (split?: LayerRules['split']): LayerRules => ({
    layer: 'veins',
    propose: () => ({
      parts: [{ id: 'FMA1', name: 'Toy vein', kind: 'vein', side: 'midline', region: 'Abdomen', groupId: 'FMA2', maleMeshIds: ['FJ2074', 'FJ2074'], sensitive: false }],
      groups: [{ id: 'FMA2', name: 'Toy veins', parentId: null }],
      excluded: [],
    }),
    ...(split ? { split } : {}),
  });
  expect(() => generate({ ...input, rules: { veins: twice() } })).toThrow(/^veins: part FMA1 lists mesh FJ2074 twice$/);
  expect(() => generate({ ...input, rules: { veins: twice(() => new Map()) } })).toThrow(/^veins: part FMA1 lists mesh FJ2074 twice$/);
});

test('pnpm pipeline:generate: needs a layer with rules', async () => {
  // Every generated layer has rules now: a registry without the vessels' (the test hook) stands for one that lacks them.
  const withoutVessels = { skin: LAYER_RULES.skin!, muscles: LAYER_RULES.muscles!, organs: LAYER_RULES.organs! };
  await expect(runGenerate(['arteries'], withoutVessels)).rejects.toThrow(/^no rules for arteries yet$/);
  await expect(runGenerate(['--', 'veins'], withoutVessels)).rejects.toThrow(/^no rules for veins yet$/);
  await expect(runGenerate(['skeleton'])).rejects.toThrow(/skeleton is curated by hand/);
  await expect(runGenerate(['liver'])).rejects.toThrow(/usage: pnpm pipeline:generate <skin\|muscles\|organs\|arteries\|veins\|nervous\|lymphatic>/);
  await expect(runGenerate([])).rejects.toThrow(/usage/);
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));

test.skipIf(!hasCache)('real data: every layer is assigned, and FJ2772 is excluded as a duplicate of FJ3201', async () => {
  const objDir = await bp3dObjDir();
  const [meshHeaders, fmaIndex] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const g = await generateFromSources({ objDir, meshHeaders, fma: fmaIndex, skeleton: loadCuration(CURATION_DIR), curationDir: CURATION_DIR });
  expect(Object.keys(g.layers)).toEqual(['skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']);
  expect(g.claims.skin).toEqual(['FJ2810', 'FJ2813', 'FJ2815']);
  expect(g.claims.muscles).toHaveLength(425);
  expect(g.claims.organs).toHaveLength(396);
  // The vessels' 1,027 meshes (three copies of artery meshes are dropped duplicates) and the four concept-less mirror
  // copies the artery overrides join to their twins' parts.
  expect(g.claims.arteries).toHaveLength(632 + 4);
  expect(g.claims.veins).toHaveLength(395);
  // The nerves round the eyes; the lymphatic layer has no BodyParts3D mesh.
  expect(g.claims.nervous).toHaveLength(36);
  expect(g.claims.lymphatic).toEqual([]);
  expect(g.duplicates).toContainEqual({ meshId: 'FJ2772', reason: 'duplicate of FJ3201' });
  expect(g.duplicates.map((d) => d.meshId)).not.toContain('FJ3201');
  expect(g.duplicates).toHaveLength(5);
  expect(g.assignment.doubleAssigned).toEqual([]);
  expect(g.assignment.conflicts).toEqual([]);
  expect(g.assignment.assigned).toBe(270 + 3 + 425 + 396 + 636 + 395 + 36);
  // The duplicates, the muscle overrides' six ligaments and six mirrored copies, and the organ rules' 58 spaces,
  // ligaments and the like but for the four check ligaments the muscle overrides exclude too.
  // and the two near-copies of FJ2548 and FJ2553 without a concept (exclude_mesh rows in the muscle overrides).
  expect(g.assignment.excluded).toBe(5 + 12 + 54 + 2);
  expect(g.assignment.unassigned).toEqual([]);
  expect(g.assignment.assigned + g.assignment.excluded).toBe(2234);
  expect(meshHeaders.size).toBe(2234);
  expect(generationErrors(g, CURATION_DIR)).toEqual([]);
}, 300_000);

const excludeMesh = (mesh: string, reason = 'synthetic: a copy of a claimed mesh'): Override => ({ target: mesh, field: 'exclude_mesh', value: reason, reason: '' });

test('an exclude_mesh override excludes a source mesh no part holds, with its reason, in the layer\'s list', async () => {
  const input = await toyInput();
  const g = generate({ ...input, overrides: { arteries: [...input.overrides.arteries, excludeMesh('FJ1853')] } });
  const arteries = g.layers.arteries!;
  expect(arteries.proposal.excluded).toContainEqual({ meshId: 'FJ1853', reason: 'synthetic: a copy of a claimed mesh' });
  expect(arteries.csvs.excluded).toContain('FJ1853,synthetic: a copy of a claimed mesh\n');
  expect(arteries).toMatchObject({ unused: [], redundant: [] });
  expect(g.assignment.unassigned).toEqual([]);
  expect(g.assignment.excluded).toBe(4);
});

test('exclude_mesh fails on a mesh a part holds (naming the part), one claimed elsewhere, a non-source mesh, and an unused row', async () => {
  const input = await toyInput();
  const run = (extra: Override[], change: Partial<GenerateInput> = {}) => () =>
    generate({ ...input, ...change, overrides: { arteries: [...input.overrides.arteries, ...extra] } });
  expect(run([excludeMesh('FJ2143')])).toThrow(/^arteries: exclude_mesh FJ2143: part FMA70249 holds the mesh; use an exclude row$/);
  expect(run([excludeMesh('FJ9999')])).toThrow(/^arteries: exclude_mesh FJ9999: not a source mesh, or a dropped duplicate$/);
  expect(run([excludeMesh('FJ3201')], { curated: { skeleton: ['FJ3201'] } })).toThrow(/^arteries: exclude_mesh FJ3201: the mesh is already claimed by skeleton$/);
  expect(run([excludeMesh('FJ1853'), excludeMesh('FJ1853', 'again')])).toThrow(/^arteries: exclude_mesh FJ1853 is listed twice$/);
  // A mesh the rules exclude already: the row changes nothing, so it is unused and the build fails on it.
  const excludesIt: LayerRules = {
    layer: 'arteries',
    propose(meshes, fmaIndex, ctx) {
      const p = toyArteries.propose(meshes, fmaIndex, ctx);
      p.excluded.push({ meshId: 'FJ1853', reason: 'by the rules' });
      return p;
    },
  };
  const g = generate({ ...input, rules: { arteries: excludesIt }, overrides: { arteries: [excludeMesh('FJ1853')] } });
  expect(g.layers.arteries!.unused).toEqual([excludeMesh('FJ1853')]);
  // In an overrides file: the reason is the value, as for exclude.
  expect(parseOverrides('target,field,value,reason\nFJ1450,exclude_mesh,copy of FJ2548,\n', 'x.csv')).toEqual([
    { target: 'FJ1450', field: 'exclude_mesh', value: 'copy of FJ2548', reason: '' },
  ]);
  expect(() => parseOverrides('target,field,value,reason\nFJ1450,exclude_mesh,,why\n', 'x.csv')).toThrow(/needs the reason in value/);
});

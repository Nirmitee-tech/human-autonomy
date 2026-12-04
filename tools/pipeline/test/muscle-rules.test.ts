// Imported first on purpose: the rules module must load on its own, before the registry (no import cycle).
import { musclesRules } from '../src/rules/muscles.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CURATION_DIR, loadCuration, readTable } from '../src/curation.js';
import { bp3dObjDir } from '../src/fetch.js';
import { loadFmaIndex, type FmaIndex } from '../src/fma.js';
import { generateFromSources, generationErrors } from '../src/generate.js';
import { applyOverrides, formatLayerCsvs, LAYER_PART_COLUMNS, loadOverrides } from '../src/layer-curation.js';
import { sortProposal, type LayerPartRow, type MeshInfo, type Proposal } from '../src/layer-rules.js';
import { parseObj, readMeshHeaders } from '../src/obj.js';
import { LAYER_RULES } from '../src/rules/index.js';
import { skinRules } from '../src/rules/skin.js';
import { fakeRuleContext } from './fake-context.js';
import { sideViolations } from './midline-side.js';

/**
 * Real OBJ headers of 14 BodyParts3D meshes, 3 more of muscle sets under Musculature (kept apart: ruling R17), and
 * the real FMA entries the rules read for them.
 */
const fixture = JSON.parse(readFileSync(new URL('./fixtures/muscle-headers.json', import.meta.url), 'utf8')) as {
  meshes: MeshInfo[];
  musculatureSets: MeshInfo[];
  fma: FmaIndex;
};
const propose = (meshes = fixture.meshes): Proposal => sortProposal(musclesRules.propose(meshes, fixture.fma, fakeRuleContext));
const partOf = (p: Proposal, id: string): LayerPartRow | undefined => p.parts.find((x) => x.id === id);
/** Group IDs from the root down to `id`. */
const lineage = (p: Proposal, id: string): string[] => {
  const parent = new Map(p.groups.map((g) => [g.id, g.parentId]));
  const chain: string[] = [];
  for (let cur: string | null = id; cur !== null; cur = parent.get(cur) ?? null) {
    if (!parent.has(cur)) throw new Error(`unknown group ${cur}`);
    chain.unshift(cur);
  }
  return chain;
};

test('the registry holds the muscle and the skin rules when the muscle rules load first', () => {
  expect(LAYER_RULES.muscles).toBe(musclesRules);
  expect(LAYER_RULES.skin).toBe(skinRules);
  expect(musclesRules.layer).toBe('muscles');
});

test('a whole muscle is a part: kind muscle, its side, the region its FMA ancestry names, under Musculature', () => {
  const p = propose();
  expect(partOf(p, 'FMA38928')).toEqual({
    id: 'FMA38928', name: 'Right rectus femoris', kind: 'muscle', side: 'right', region: 'Lower limb', groupId: 'FMA22470',
    maleMeshIds: ['FJ1433'], sensitive: false,
  });
  // Muscle of limb → Muscle of thigh: what is left of its is-a chain once single-child groups are gone.
  expect(lineage(p, 'FMA22470')).toEqual(['FMA32558', 'FMA0328100', 'FMA22470']);
  expect(p.excluded).toEqual([]);
});

test('a muscle head is a part in a group of its whole muscle, which the name rule finds', () => {
  const p = propose();
  expect(partOf(p, 'FMA45888')).toEqual({
    id: 'FMA45888', name: 'Long head of right biceps femoris', kind: 'muscle', side: 'right', region: 'Lower limb', groupId: 'FMA22360',
    maleMeshIds: ['FJ1395'], sensitive: false,
  });
  expect(partOf(p, 'FMA45891')).toMatchObject({ groupId: 'FMA22360', region: 'Lower limb' });
  expect(p.groups.find((g) => g.id === 'FMA22360')).toEqual({ id: 'FMA22360', name: 'Right biceps femoris', parentId: 'FMA22470' });
});

test('a part of a muscle that is no zone in FMA is claimed and grouped by the name rule alone', () => {
  // "Ascending part of right trapezius" is an organ zone, not a Zone of muscle organ: only its name ties it to the muscle.
  const chain = (id: string): string[] => (id ? [id, ...chain(fixture.fma[id]?.isA[0] ?? '')] : []);
  expect(chain('FMA33581')).not.toContain('FMA10474');
  const p = propose();
  expect(partOf(p, 'FMA33581')).toEqual({
    id: 'FMA33581', name: 'Ascending part of right trapezius', kind: 'muscle', side: 'right', region: 'Upper limb', groupId: 'FMA13419',
    maleMeshIds: ['FJ1520'], sensitive: false,
  });
  expect(partOf(p, 'FMA33586')).toMatchObject({ groupId: 'FMA13419' });
  expect(p.groups.find((g) => g.id === 'FMA13419')).toEqual({ id: 'FMA13419', name: 'Right trapezius', parentId: 'FMA0328100' });
});

test('tendons: by name (the calcaneal tendon is a ligament in FMA) or by Tendon ancestry', () => {
  const p = propose();
  expect(partOf(p, 'FMA258847')).toMatchObject({ name: 'Right calcaneal tendon', kind: 'tendon', side: 'right', maleMeshIds: ['FJ1405'] });
  // "Tendinous" does not contain "tendon": its kind comes from FMA9721 Tendon. Unsided, as FMA names it.
  expect(partOf(p, 'FMA46442')).toMatchObject({ name: 'Tendinous arch of levator ani', kind: 'tendon', side: 'midline', maleMeshIds: ['FJ2552'] });
});

test('the tendon of a muscle is grouped under the muscle; when the muscle is a part too, the tendon sits beside it', () => {
  const p = propose();
  const muscle = partOf(p, 'FMA49048')!;
  expect(muscle).toMatchObject({ name: 'Right levator palpebrae superioris', kind: 'muscle', region: 'Head', groupId: 'FMA49041' });
  // Under the group Right levator palpebrae superioris, its one child: that group collapses into Levator palpebrae
  // superioris, so the muscle's id stays a part id only (the catalog needs each id once, part or group).
  expect(partOf(p, 'FMA54159')).toEqual({
    id: 'FMA54159', name: 'Tendon of right levator palpebrae superioris', kind: 'tendon', side: 'right', region: 'Head', groupId: 'FMA49041',
    maleMeshIds: ['FJ1343'], sensitive: false,
  });
  expect(p.groups.map((g) => g.id)).not.toContain('FMA49048');
  expect(p.groups.find((g) => g.id === 'FMA49041')).toEqual({ id: 'FMA49041', name: 'Levator palpebrae superioris', parentId: 'FMA32558' });
});

test('a papillary muscle of the heart is not claimed', () => {
  const p = propose();
  expect(p.parts.flatMap((x) => x.maleMeshIds)).not.toContain('FJ2419');
  expect(partOf(p, 'FMA7260')).toBeUndefined();
});

test('a muscle set under Musculature is claimed, grouped by its is-a chain below Musculature, with no region yet', () => {
  const p = propose([...fixture.meshes, ...fixture.musculatureSets]);
  expect(partOf(p, 'FMA42398')).toEqual({
    id: 'FMA42398', name: 'Set of lumbricals of right hand', kind: 'muscle', side: 'right', region: '', groupId: 'FMA71318',
    maleMeshIds: ['FJ1510'], sensitive: false,
  });
  expect(partOf(p, 'FMA42399')).toMatchObject({ name: 'Set of lumbricals of left hand', side: 'left', region: '', groupId: 'FMA71318' });
  // Musculature of subdivision of trunk would hold only this set: it collapses, and the set sits in the root.
  expect(partOf(p, 'FMA71307')).toMatchObject({ name: 'Set of interspinales lumborum', side: 'midline', region: '', groupId: 'FMA32558' });
  // Set of lumbricals of hand holds both sides; the two Musculature of subdivision … classes above it had one child each.
  const before = new Set(propose().groups.map((g) => g.id));
  expect(p.groups.filter((g) => !before.has(g.id))).toEqual([{ id: 'FMA71318', name: 'Set of lumbricals of hand', parentId: 'FMA32558' }]);
  // The papillary muscle is still not claimed.
  expect(p.parts.flatMap((x) => x.maleMeshIds)).not.toContain('FJ2419');
});

test('a levator ani portion has no region or group until the overrides give them; one part holds both its meshes', () => {
  const p = propose();
  expect(partOf(p, 'FMA45858')).toEqual({
    id: 'FMA45858', name: 'Right iliococcygeus', kind: 'muscle', side: 'right', region: '', groupId: '', maleMeshIds: ['FJ2549'], sensitive: false,
  });
  expect(partOf(p, 'FMA45859')).toMatchObject({ name: 'Left iliococcygeus', side: 'left', region: '', groupId: '', maleMeshIds: ['FJ1453M', 'FJ2544'] });
  const ov = (field: 'region' | 'group_id', value: string) => ({ target: 'FMA45858', field, value, reason: 'test' });
  const { proposal, unused } = applyOverrides(p, [ov('region', 'Pelvis'), ov('group_id', 'FMA32558')]);
  expect(unused).toEqual([]);
  expect(partOf(proposal, 'FMA45858')).toMatchObject({ region: 'Pelvis', groupId: 'FMA32558' });
});

test('groups with one child collapse into their parent; the root stays', () => {
  expect(propose().groups).toEqual([
    { id: 'FMA13419', name: 'Right trapezius', parentId: 'FMA0328100' },
    { id: 'FMA22360', name: 'Right biceps femoris', parentId: 'FMA22470' },
    { id: 'FMA22470', name: 'Muscle of thigh', parentId: 'FMA0328100' },
    { id: 'FMA32558', name: 'Musculature', parentId: null },
    { id: 'FMA49041', name: 'Levator palpebrae superioris', parentId: 'FMA32558' },
    { id: 'FMA0328100', name: 'Muscle of limb', parentId: 'FMA32558' },
  ]);
  // Without the biceps femoris heads, Muscle of thigh keeps one child and goes: the rectus femoris moves up.
  const p = propose(fixture.meshes.filter((m) => !['FJ1395', 'FJ1444'].includes(m.fileId)));
  expect(p.groups.map((g) => g.id)).not.toContain('FMA22470');
  expect(partOf(p, 'FMA38928')!.groupId).toBe('FMA0328100');
});

test('the generated lists are byte-stable whatever the order of the meshes', () => {
  const csvs = formatLayerCsvs('muscles', propose());
  expect(formatLayerCsvs('muscles', propose([...fixture.meshes].reverse()))).toEqual(csvs);
  const shuffled = [...fixture.meshes].sort((a, b) => (a.name < b.name ? -1 : 1));
  expect(formatLayerCsvs('muscles', propose(shuffled))).toEqual(csvs);
  expect(csvs.parts.split('\n')[2]).toBe('FMA33581,Ascending part of right trapezius,muscle,right,Upper limb,FMA13419,FJ1520,false');
});

test('an FMA concept that would be both a part and a group fails', () => {
  // Synthetic: a mesh of the unsided class "Biceps femoris", whose concept is also an ancestor of both its sides.
  const fma: FmaIndex = { ...fixture.fma, FMA22361: { label: 'Left biceps femoris', isA: ['FMA22356'] } };
  const meshes: MeshInfo[] = [
    { fileId: 'FJ9001', conceptId: 'FMA22356', name: 'Biceps femoris' },
    { fileId: 'FJ9002', conceptId: 'FMA22360', name: 'Right biceps femoris' },
    { fileId: 'FJ9003', conceptId: 'FMA22361', name: 'Left biceps femoris' },
  ];
  expect(() => musclesRules.propose(meshes, fma, fakeRuleContext)).toThrow(/^muscle rules: FMA22356 \(Biceps femoris\) is both a part and a group$/);
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));
const BODY_REGIONS = ['Head', 'Neck', 'Thorax', 'Abdomen', 'Pelvis', 'Back', 'Upper limb', 'Lower limb'];

test.skipIf(!hasCache)('real data, with the committed overrides: every part has a body region and a group; no id clashes', async () => {
  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const skeleton = loadCuration(CURATION_DIR);
  const g = await generateFromSources({ objDir, meshHeaders, fma, skeleton, curationDir: CURATION_DIR });
  const { proposal, unused } = g.layers.muscles!;
  expect(unused).toEqual([]);
  expect(generationErrors(g, CURATION_DIR)).toEqual([]);
  expect(g.assignment).toMatchObject({ doubleAssigned: [], conflicts: [] });

  const groupIds = new Set(proposal.groups.map((x) => x.id));
  for (const part of proposal.parts) {
    expect(BODY_REGIONS, `${part.id} ${part.name}`).toContain(part.region);
    expect(groupIds.has(part.groupId), `${part.id} ${part.name} in ${part.groupId}`).toBe(true);
  }
  expect(proposal.groups.filter((x) => x.parentId === null).map((x) => x.id)).toEqual(['FMA32558']);
  // The catalog needs every part and group id once across the layers.
  const ids = [...proposal.parts.map((x) => x.id), ...groupIds];
  const elsewhere = new Set([
    ...skeleton.parts.map((x) => x.id), ...skeleton.groups.map((x) => x.id),
    ...g.layers.skin!.proposal.parts.map((x) => x.id), ...g.layers.skin!.proposal.groups.map((x) => x.id),
  ]);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.filter((id) => elsewhere.has(id))).toEqual([]);
  // No papillary muscle (cardiac: organs), every claimed mesh a muscle or a tendon.
  expect(proposal.parts.filter((x) => /papillary/i.test(x.name))).toEqual([]);
  expect(new Set(proposal.parts.map((x) => x.kind))).toEqual(new Set(['muscle', 'tendon']));
}, 300_000);

/**
 * For each vertex of `mesh` with x negated, the distance to the nearest vertex of `mirror` (same units), sorted;
 * and the largest gap between `mesh`'s bounding box, x negated, and `mirror`'s.
 */
function mirrorFit(mesh: Float32Array, mirror: Float32Array): { distances: number[]; boxGap: number } {
  const CELL = 2;
  const cell = (v: number) => Math.floor(v / CELL);
  const grid = new Map<string, number[]>();
  for (let j = 0; j < mirror.length; j += 3) {
    const key = `${cell(mirror[j]!)},${cell(mirror[j + 1]!)},${cell(mirror[j + 2]!)}`;
    grid.set(key, [...(grid.get(key) ?? []), j]);
  }
  /** Min x, y, z then max x, y, z, with x multiplied by `sx`. */
  const box = (p: Float32Array, sx: number) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = k === 0 ? sx * p[i]! : p[i + k]!;
        b[k] = Math.min(b[k]!, v);
        b[k + 3] = Math.max(b[k + 3]!, v);
      }
    }
    return b;
  };
  const distances: number[] = [];
  for (let i = 0; i < mesh.length; i += 3) {
    const [x, y, z] = [-mesh[i]!, mesh[i + 1]!, mesh[i + 2]!];
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of grid.get(`${cell(x) + dx},${cell(y) + dy},${cell(z) + dz}`) ?? []) {
        best = Math.min(best, Math.hypot(mirror[j]! - x, mirror[j + 1]! - y, mirror[j + 2]! - z));
      }
    }
    distances.push(best);
  }
  const a = box(mesh, -1);
  const b = box(mirror, 1);
  return { distances: distances.sort((p, q) => p - q), boxGap: Math.max(...a.map((v, k) => Math.abs(v - b[k]!))) };
}

// The right-side copies BodyParts3D left without a concept ID (R13'): each joins the part of its left mirror's
// concept, which FMA defines for both sides. The overrides rest on the mirror; this checks it.
test.skipIf(!hasCache)('real data: each add_mesh mesh has no concept and is the x-mirror of <mesh>M, whose concept is its part', async () => {
  const objDir = await bp3dObjDir();
  const read = (id: string) => parseObj(readFileSync(join(objDir, `${id}.obj`), 'utf8'));
  const added = loadOverrides('muscles', CURATION_DIR).filter((o) => o.field === 'add_mesh');
  expect(added.map((o) => o.target)).toEqual(['FJ1451', 'FJ1454', 'FJ1455', 'FJ1525', 'FJ1543', 'FJ1547', 'FJ1548', 'FJ1549', 'FJ1550', 'FJ1552', 'FJ1553']);
  for (const o of added) {
    const mesh = read(o.target);
    const mirror = read(`${o.target}M`);
    expect(o.reason, o.target).toMatch(new RegExp(`^mirror of ${o.target}M \\(x `));
    expect(mesh.conceptId, o.target).toBe('');
    expect(mirror.conceptId, o.target).toBe(o.value);
    // BodyParts3D millimetres, x across the body: 99% of the vertices within 0.1 mm of a mirrored one, all within 2 mm.
    const { distances, boxGap } = mirrorFit(mesh.positions, mirror.positions);
    expect(distances[Math.floor(0.99 * distances.length)]!, o.target).toBeLessThan(0.1);
    expect(distances.at(-1)!, o.target).toBeLessThan(2);
    expect(boxGap, o.target).toBeLessThan(0.1);
  }
}, 120_000);

/** The real source meshes whose is-a chain reaches `classId` (sorted), and those of them the muscle rules leave unclaimed. */
async function meshesUnder(classId: string): Promise<{ under: string[]; unclaimed: string[] }> {
  const [headers, fma] = await Promise.all([bp3dObjDir().then(readMeshHeaders), loadFmaIndex()]);
  const meshes = [...headers.values()].map(({ fileId, conceptId, name }) => ({ fileId, conceptId, name }));
  const chain = (id: string): string[] => {
    const parent = fma[id]?.isA[0];
    return parent ? [parent, ...chain(parent)] : [];
  };
  const under = meshes.filter((m) => chain(m.conceptId).includes(classId)).map((m) => m.fileId).sort();
  const claimed = new Set(musclesRules.propose(meshes, fma, fakeRuleContext).parts.flatMap((p) => p.maleMeshIds));
  return { under, unclaimed: under.filter((id) => !claimed.has(id)) };
}

// Ruling R17: the claim through Musculature reaches exactly these muscle sets, and nothing else in BodyParts3D.
test.skipIf(!hasCache)('real data: the claim through Musculature adds exactly the 14 muscle-set meshes', async () => {
  expect(await meshesUnder('FMA32558')).toEqual({
    under: [
      'FJ1462', 'FJ1462M', 'FJ1463', 'FJ1463M', 'FJ1509', 'FJ1509M', 'FJ1510', 'FJ1510M', 'FJ1511', 'FJ1511M',
      'FJ1549M', 'FJ1550M', 'FJ1552M', 'FJ1553M',
    ],
    unclaimed: [],
  });
}, 120_000);

// Ruling R19: the claim through Segment of skeletal muscle reaches exactly the adductor minimus, right and left.
test.skipIf(!hasCache)('real data: the claim through Segment of skeletal muscle adds exactly the adductor minimus pair', async () => {
  expect(await meshesUnder('FMA312068')).toEqual({ under: ['FJ1404', 'FJ1404M'], unclaimed: [] });
}, 120_000);

/** Muscles that cross the midline by nature: the side test allows them, each for its reason. */
const CROSSING_MIDLINE: Record<string, string> = {
  FMA46584: 'Right oblique arytenoid: the two oblique arytenoids cross behind the arytenoid cartilages (an X), each reaching the other side',
  FMA46585: 'Left oblique arytenoid: the two oblique arytenoids cross behind the arytenoid cartilages (an X), each reaching the other side',
};

// Ruling R18: BodyParts3D swaps the right and left labels of some meshes (its person's right is -x); a side filter or
// a tap must not name the other side's muscle.
test.skipIf(!hasCache)('real data: every right or left muscle part lies on its own side of the body', async () => {
  const objDir = await bp3dObjDir();
  const read = (id: string) => parseObj(readFileSync(join(objDir, `${id}.obj`), 'utf8'));
  const csv = readFileSync(join(CURATION_DIR, 'muscles-parts.csv'), 'utf8');
  const parts = readTable(csv, LAYER_PART_COLUMNS, 'muscles-parts.csv').map((r) => ({
    id: r.id, name: r.name, side: r.side, maleMeshIds: r.male_mesh_ids.split(' '),
  }));
  expect(sideViolations(parts, read, new Set(Object.keys(CROSSING_MIDLINE)))).toEqual([]);
  // Each allowed part does cross; an entry that no longer needs to be here must go.
  for (const id of Object.keys(CROSSING_MIDLINE)) expect(sideViolations(parts.filter((p) => p.id === id), read), id).toHaveLength(1);
}, 120_000);

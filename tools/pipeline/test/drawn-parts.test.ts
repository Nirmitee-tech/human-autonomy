// The drawn layers' written parts, and the pieces that place them: names and sides, joints, ids, the cord laid along
// another spine, and the rows the rules give. Synthetic bodies; no downloads.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CURATION_DIR, readTable } from '../src/curation.js';
import { cordLine, layCord, SEGMENTS, segmentAt, segmentSpan } from '../src/drawn/cord.js';
import { resample } from '../src/drawn/curve.js';
import { drawIn, meshOf, rowsOf, type DrawnSpec } from '../src/drawn/draw.js';
import { cordNode, HIS_SEGMENT_ALONE, layTonsil, segmentsOf, TONSIL_SCALE, tonsilNode } from '../src/drawn/hubmap.js';
import { drawnMeshId, fmaId, ownId } from '../src/drawn/ids.js';
import { flip, Guides, Side } from '../src/drawn/kit.js';
import { LYMPH } from '../src/drawn/lymph.js';
import { NERVES } from '../src/drawn/nerves.js';
import { tube } from '../src/drawn/shapes.js';
import { Space } from '../src/drawn/space.js';
import { LAYER_PART_COLUMNS } from '../src/layer-curation.js';
import type { ObjMesh } from '../src/obj.js';
import { dist, type Vec3 } from '../src/skin/vec.js';

/** A closed box, wound outwards. */
function box(min: Vec3, max: Vec3, name: string): ObjMesh {
  const p = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [0, 1, 2].map((a) => ((i >> a) & 1 ? max[a]! : min[a]!)));
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  const indices = quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
  return { fileId: name, conceptId: name, name, positions: Float32Array.from(p.flat()), normals: new Float32Array(24), indices: Uint32Array.from(indices) };
}

// A body with one upright bone each side, 5 to 7 cm from the midline.
const bones = new Map([
  ['Right bone', box([-0.07, 0.1, -0.01], [-0.05, 0.5, 0.01], 'Right bone')],
  ['Left bone', box([0.05, 0.1, -0.01], [0.07, 0.5, 0.01], 'Left bone')],
]);
const guides = new Guides(
  'male',
  (name) => bones.get(name)!,
  (name) => resample(name.startsWith('Right') ? [[-0.02, 0.5, 0], [-0.03, 0.1, 0]] : [[0.02, 0.5, 0], [0.03, 0.1, 0]], 0.005),
  { canal: new Map(), below: new Map([['Axis', { right: { at: [-0.01, 0.45, 0], room: 0.005 }, left: { at: [0.012, 0.45, 0], room: 0.005 } }]]) },
  (p) => p,
);
const space = new Space([...bones].map(([name, mesh]) => ({ name, mesh })), box([-0.2, 0, -0.1], [0.2, 0.6, 0.1], 'skin'));
const spec = (label: string, draw: DrawnSpec['draw'], more: Partial<DrawnSpec> = {}): DrawnSpec => ({ label, kind: 'nerve', region: 'Thorax', group: 'G', draw, ...more });

test('flip: right to left and no other word', () => {
  expect(flip('Right ulnar nerve')).toBe('Left ulnar nerve');
  expect(flip('Trunk of right oculomotor nerve')).toBe('Trunk of left oculomotor nerve');
  expect(flip('Brightness')).toBe('Brightness');
});

test('Side: the same words are the mirror places on the left; a midline part keeps its names', () => {
  const [right, left] = [new Side(guides, 'right'), new Side(guides, 'left')];
  expect(right.at(30, 200, 5)).toEqual([-0.03, 0.2, 0.005]);
  expect(left.at(30, 200, 5)).toEqual([0.03, 0.2, 0.005]);
  expect(right.beside('Right bone', 0.5, [1, 0, 0], 2)[0]).toBeCloseTo(-0.072, 5); // outwards, 2 mm off
  expect(left.beside('Right bone', 0.5, [1, 0, 0], 2)[0]).toBeCloseTo(0.072, 5);
  expect(left.opening('Axis')[0]).toBe(0.012); // each side's own opening, not a mirrored one
  expect(new Side(guides, 'left', true).name('Right bone')).toBe('Right bone');
  expect(() => right.opening('Atlas')).toThrow(/^no opening below Atlas$/);
  expect(() => right.before('Right bone', 200, 300)).toThrow(/^Right bone has no front at 200, 300$/);
});

test('rowsOf: a right and a left part, one in the midline, or one side alone', () => {
  const none = () => ({});
  const rows = rowsOf([spec('Right nerve', none), spec('Middle', none, { midline: 'one' }), spec('Right duct', none, { only: 'right' }), spec('Set of right branches', none, { name: 'Branches of right hand' })]);
  expect(rows.map((r) => [r.label, r.name, r.side])).toEqual([
    ['Right nerve', 'Right nerve', 'right'], ['Left nerve', 'Left nerve', 'left'], ['Middle', 'Middle', 'midline'], ['Right duct', 'Right duct', 'right'],
    ['Set of right branches', 'Branches of right hand', 'right'], ['Set of left branches', 'Branches of left hand', 'left'],
  ]);
});

test('drawIn: a branch starts on the line it leaves, a line through a bone goes round it, and both sides are drawn', () => {
  const trunk = spec('Right trunk', (s) => ({ lines: [{ path: [s.at(60, 560, 0), s.at(60, 40, 0)], mm: 2 }] })); // straight down through the bone
  const branch = spec('Right branch', (s) => ({ lines: [{ path: [s.on('Right trunk', 0.5), s.at(120, 200, 0)], mm: 1 }] }));
  const drawn = drawIn([trunk, branch], guides, space, () => [0, 0, 0]);
  expect([...drawn.keys()]).toEqual(['Right trunk', 'Left trunk', 'Right branch', 'Left branch']);
  for (const side of ['Right', 'Left']) {
    const line = drawn.get(`${side} trunk`)!.lines[0]!.points;
    expect(line.filter((p) => space.boneAt(p))).toEqual([]);
    const from = drawn.get(`${side} branch`)!.lines[0]!.points[0]!;
    expect(Math.min(...line.map((p) => dist(p, from)))).toBeLessThan(0.002);
    expect(Math.sign(from[0])).toBe(side === 'Right' ? -1 : 1);
  }
  // Drawn again, it is the same to the last bit.
  expect(drawIn([trunk, branch], guides, space, () => [0, 0, 0])).toEqual(drawn);
  expect(() => drawIn([branch], guides, space, () => [0, 0, 0])).toThrow(/^nothing drawn yet for line 0 of Right trunk$/);
  expect(() => drawIn([trunk, trunk], guides, space, () => [0, 0, 0])).toThrow(/^Right trunk is drawn twice$/);
});

test('drawIn: a chain strings its nodes along its line, joined by a thin vessel, all under the skin', () => {
  const chain = spec('Right nodes', (s) => ({ chains: [{ path: [s.at(110, 100, 0), s.at(110, 400, 0)], nodes: 5, mm: 4 }] }), { kind: 'lymph-node' });
  const d = drawIn([chain], guides, space, () => [0, 0, 0]).get('Right nodes')!;
  expect(d.beads).toHaveLength(5);
  expect(d.lines).toHaveLength(1);
  for (const b of d.beads) {
    expect(b.mm).toBeGreaterThan(3);
    expect(b.mm).toBeLessThan(5);
    expect(space.depth(b.at)).toBeGreaterThan(b.mm / 1000);
  }
  const mesh = meshOf(d, 'drawn:right-nodes', 'Right nodes');
  expect(mesh).toMatchObject({ fileId: 'drawn:right-nodes', name: 'Right nodes' });
  expect(mesh.indices.length).toBeGreaterThan(0);
  expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
});

test('ids: from the label; FMA must have that very label', () => {
  expect(drawnMeshId('Right first cervical nerve')).toBe('drawn:right-first-cervical-nerve');
  expect(ownId('Palmar digital branches of left median nerve')).toBe('own:palmar-digital-branches-of-left-median-nerve');
  const fma = { FMA1: { label: 'Right ulnar nerve', isA: [] } };
  expect(fmaId(fma, 'Right ulnar nerve')).toBe('FMA1');
  expect(() => fmaId(fma, 'right ulnar nerve')).toThrow('FMA has no concept "right ulnar nerve"');
});

test('the cord\'s segments share its length in order, and are laid along another line with their width kept', () => {
  expect(SEGMENTS).toHaveLength(30);
  let end = 0;
  for (const s of SEGMENTS) {
    const [a, b] = segmentSpan(s);
    expect(a).toBeCloseTo(end, 9);
    expect(b).toBeGreaterThan(a);
    end = b;
  }
  expect(end).toBeCloseTo(1, 9);
  expect(() => segmentSpan('C9')).toThrow(/^no spinal cord segment C9$/);

  // A straight cord 30 cm long and 1 cm wide, laid along a line that leans forward by a third.
  const donor = new Map(SEGMENTS.map((s) => {
    const [a, b] = segmentSpan(s);
    const t = tube([[0, 0.3 * (1 - a), 0], [0, 0.3 * (1 - (a + b) / 2), 0], [0, 0.3 * (1 - b), 0]], 0.005, 0.005);
    return [s, { fileId: s, conceptId: '', name: s, positions: Float32Array.from(t.positions), normals: Float32Array.from(t.normals), indices: Uint32Array.from(t.indices) }];
  }));
  const line = resample([[0.01, 0.45, 0], [0.01, 0, 0.15]], 0.002);
  const laid = layCord(donor, line);
  expect([...laid.keys()]).toEqual(SEGMENTS);
  for (const s of ['C5', 'T6', 'L3']) {
    const P = laid.get(s)!.positions;
    const middle = [0, 1, 2].map((a) => P.filter((_, i) => i % 3 === a).reduce((x, y) => x + y, 0) / (P.length / 3)) as unknown as Vec3;
    expect(dist(middle, segmentAt(line, s))).toBeLessThan(0.006);
    const x = P.filter((_, i) => i % 3 === 0);
    expect(Math.max(...x) - Math.min(...x)).toBeCloseTo(0.01, 3);
  }
  expect(() => layCord(new Map([['X1', donor.get('C1')!]]), line)).toThrow(/^unknown spinal cord segments: X1$/);
});

test('the cord\'s line only goes down: a vertebra whose canal is level with the brainstem\'s end, or above it, is passed by', () => {
  const at = (y: number, z: number) => ({ at: [0, y, z] as Vec3, room: 0.008 });
  const canal = new Map([['Atlas', at(1.47, 0.06)], ['Axis', at(1.45, 0.062)], ['Third cervical vertebra', at(1.43, 0.065)], ['First lumbar vertebra', at(1.1, 0.03)], ['Second lumbar vertebra', at(1.06, 0.04)]]);
  const line = cordLine([0.003, 1.466, 0.057], { canal, below: new Map() });
  for (const [i, p] of line.entries()) if (i > 0) expect(p[1], `point ${i}`).toBeLessThan(line[i - 1]![1]);
  expect(line[0]).toEqual([0.003, 1.466, 0.057]);
  expect(line.at(-1)![1]).toBeCloseTo(1.084, 3); // two fifths of the way from L1 to L2
});

test('HuBMAP\'s node names, his and hers; the tonsil is laid by its middle', () => {
  expect(cordNode('male', 'C1')).toBe('VH_M_C1_segment_of_cervical_spinal_cord');
  expect(cordNode('male', 'T8')).toBe('VH_M_eighth_thoracic_spinal_cord_segment');
  expect(cordNode('female', 'T8')).toBe('VH_F_eigth_thoracic_spinal_cord_segment'); // as her file spells it
  expect(cordNode('female', 'L5')).toBe('VH_F_fifth_lumbar_spinal_cord_segment');
  expect(tonsilNode('female', 'left')).toBe('VH_F_palatine_tonsil_L');
  expect(SEGMENTS.filter((s) => !segmentsOf('female').includes(s))).toEqual([HIS_SEGMENT_ALONE]);
  const P = layTonsil(box([1, 1, 1], [1.02, 1.03, 1.01], 'tonsil'), [0.1, 0.2, 0.3]).positions;
  expect(P[0]).toBeCloseTo(0.1 - 0.01 * TONSIL_SCALE, 6);
  expect(P[22]).toBeCloseTo(0.2 + 0.015 * TONSIL_SCALE, 6);
});

test.each([['nervous', NERVES], ['lymphatic', LYMPH]] as const)('the %s part list has every written part once, on its own mesh, in a group the list has', (layer, specs) => {
  const read = <T extends string>(kind: string, columns: readonly T[]) => readTable(readFileSync(join(CURATION_DIR, `${layer}-${kind}.csv`), 'utf8'), columns, `${layer}-${kind}.csv`);
  const parts = read('parts', LAYER_PART_COLUMNS);
  const groups = new Set(read('groups', ['id', 'name', 'parent_id']).map((g) => g.id));
  const drawn = parts.filter((p) => p.male_mesh_ids.startsWith('drawn:'));
  const rows = rowsOf(specs);
  expect(drawn.map((p) => p.male_mesh_ids).sort()).toEqual(rows.map((r) => drawnMeshId(r.label)).sort());
  expect(new Set(parts.map((p) => p.id)).size).toBe(parts.length);
  expect(new Set(parts.map((p) => p.name)).size).toBe(parts.length);
  for (const r of rows) {
    const part = drawn.find((p) => p.male_mesh_ids === drawnMeshId(r.label))!;
    expect(part, r.label).toMatchObject({ name: r.name, side: r.side, kind: r.spec.kind, region: r.spec.region, group_id: r.spec.group });
    // An own id only where the spec says FMA has no concept.
    expect(part.id.startsWith('own:'), r.label).toBe(r.spec.own === true);
    expect(groups.has(part.group_id), r.label).toBe(true);
  }
});

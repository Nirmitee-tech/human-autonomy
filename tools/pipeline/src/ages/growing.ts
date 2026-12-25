// The bones a child still has in pieces. Our baby and kid are the adults reshaped, whose bones are whole; here the adult's
// are cut where their parts have yet to join, before they are reshaped, and the gaps are filled with the growth cartilage
// that is there at that age. The lines follow anatomy references, not a scan of a child. Bones still all cartilage at an
// age keep their shape and are only marked so (`CARTILAGE_IN`). The ends of the long bones are left whole.
import type { AgeGroup, BodyPart, Sex } from '../../../../packages/human-body/src/core/types.js';
import type { Vec3 } from '../glb.js';
import type { SimplifiedPart } from '../layer-glb.js';
import { solveSpd } from '../lungs/warp.js';
import { add, cross, dot, length, scale, sub, unit, vertexAt } from '../skin/vec.js';
import { beyond, inset, piece, plane, type Cell, type Plane } from './divide.js';

export interface Piece {
  id: string;
  name: string;
  kind: BodyPart['kind'];
  side: BodyPart['side'];
  description: string;
}
/** A bone in pieces at some ages: they take its place in those bodies. */
export interface Growing {
  /** The whole bone's id. */
  whole: string;
  groups: readonly AgeGroup[];
  pieces: readonly Piece[];
  /** Per piece, in order, the cells of the adult's bone it is made of (metres, the model's own space). */
  cells: (sex: Sex, group: AgeGroup, bone: SimplifiedPart, up: Vec3) => Cell[][];
}

const own = (name: string) => `own:${name.toLowerCase().replaceAll(' ', '-')}`;
const mm = (...v: Vec3): Vec3 => [v[0] / 1000, v[1] / 1000, v[2] / 1000];
const flip = (v: Vec3): Vec3 => scale(v, -1);
const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];

// ---------------------------------------------------------------- hip bones

/** Where the three bones meet in the hip's socket: (forward, up) in the adult models' millimetres, and the way each join runs from there. */
const SOCKET: Record<Sex, { right: [number, number]; left: [number, number]; pubisIlium: [number, number]; iliumIschium: [number, number]; ischiumPubis: [number, number] }> = {
  male: { right: [-20, 895], left: [-20, 895], pubisIlium: [25, 10], iliumIschium: [-37, 23], ischiumPubis: [11, -50] },
  female: { right: [-8, 813], left: [-2, 815], pubisIlium: [25, 10], iliumIschium: [-45, 25], ischiumPubis: [3, -52] },
};
/** The cartilage's width in the adult model (mm): about 5 mm in the baby once reshaped, 3 mm in the kid. */
const SOCKET_GAP: Partial<Record<AgeGroup, number>> = { baby: 9, kid: 4 };

function hipBone(side: 'right' | 'left', whole: string, [ilium, ischium, pubis]: [string, string, string]): Growing {
  const Side = side === 'right' ? 'Right' : 'Left';
  const joins = 'The hip bone\'s three parts meet in the socket of the hip and join into one bone in the teens.';
  const bone = (id: string, name: string, what: string): Piece => ({ id, name: `${Side} ${name}`, kind: 'bone', side, description: `${what} ${joins}` });
  const cartilage = `Growth cartilage of ${side} hip bone`;
  return {
    whole,
    groups: ['baby', 'kid'],
    pieces: [
      bone(ilium, 'ilium', 'The broad upper part of the hip bone.'),
      bone(ischium, 'ischium', 'The lower back part of the hip bone, which bears the weight in sitting.'),
      bone(pubis, 'pubis', 'The lower front part of the hip bone.'),
      { id: own(cartilage), name: cartilage, kind: 'cartilage', side, description: `The cartilage between the ilium, ischium and pubis (in the socket, the triradiate cartilage). ${joins}` },
    ],
    cells: (sex, group) => {
      const at = SOCKET[sex];
      const [z, y] = at[side];
      const centre = mm(0, y, z);
      const half = SOCKET_GAP[group]! / 2000;
      const ray = ([f, u]: [number, number]): Vec3 => unit([0, u, f]);
      // Going round from the front over the top: each join, and the way round from it.
      const rays = [at.pubisIlium, at.iliumIschium, at.ischiumPubis].map(ray);
      const round = (r: Vec3): Vec3 => unit([0, r[2], -r[1]]);
      const between = (i: number): Cell[] => {
        const [from, to] = [rays[i]!, rays[(i + 1) % 3]!];
        return [{ caps: [plane(centre, round(from), half), plane(centre, flip(round(to)), half)] }];
      };
      // The cartilage: along each join, up to half way round to the next.
      const middle = rays.map((r, i): Vec3 => {
        const next = rays[(i + 1) % 3]!;
        return unit([0, r[1] + next[1], r[2] + next[2]]);
      });
      const strips = rays.map((r, i): Cell => ({
        caps: [plane(centre, round(r), -half), plane(centre, flip(round(r)), -half)],
        seams: [plane(centre, flip(round(middle[i]!))), plane(centre, round(middle[(i + 2) % 3]!))],
      }));
      return [between(0), between(1), between(2), strips];
    },
  };
}

// ---------------------------------------------------------------- bones in a row: the sacrum, the body of the sternum

/** A bone cut across into a row of pieces, with `gap` of cartilage at each cut. The planes keep what comes before them. */
function inARow(cuts: readonly Plane[], gap: number): Cell[][] {
  const half = gap / 2;
  const bones = [...cuts, undefined].map((cut, i): Cell[] => [{ caps: [...(i > 0 ? [beyond(cuts[i - 1]!, half)] : []), ...(cut ? [inset(cut, half)] : [])] }]);
  return [...bones, cuts.map((c): Cell => ({ caps: [inset(c, -half), beyond(c, -half)] }))];
}

/** Between the sacrum's five vertebrae, by its four pairs of openings for the nerves: (forward, up) at the front and the back, mm. */
const SACRUM: Record<Sex, [[number, number], [number, number]][]> = {
  male: [[[-53, 958], [-71, 973]], [[-74, 948], [-84, 958]], [[-83, 935], [-95, 937]], [[-88, 917], [-99, 917]]],
  female: [[[-56, 892], [-70, 909]], [[-81, 881], [-91, 896]], [[-94, 871], [-105, 880]], [[-101, 857], [-116, 864]]],
};
const SACRUM_GAP: Partial<Record<AgeGroup, number>> = { baby: 5, kid: 2.5 };

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth'];

const sacrum: Growing = {
  whole: 'FMA16202',
  groups: ['baby', 'kid'],
  pieces: [
    ...['FMA13077', 'FMA13078', 'FMA13079', 'FMA13080', 'FMA13081'].map((id, i): Piece => ({
      id, name: `${ORDINALS[i]} sacral vertebra`, kind: 'bone', side: 'midline',
      description: `One of the five vertebrae at the base of the spine${i === 4 ? '; the boy\'s has the coccyx with it' : ''}. They start to join into the sacrum at about six years.`,
    })),
    { id: own('Growth cartilage of sacrum'), name: 'Growth cartilage of sacrum', kind: 'cartilage', side: 'midline', description: 'The cartilage between the five vertebrae that will become the sacrum.' },
  ],
  cells: (sex, group) => inARow(SACRUM[sex].map(([[z0, y0], [z1, y1]]) => plane(mm(0, y0, z0), [0, z0 - z1, y1 - y0])), SACRUM_GAP[group]! / 1000),
};

/** Across the body of the sternum, at the notches of the third, fourth and fifth ribs: (forward, up), mm, and the way it runs down. */
const STERNUM: Record<Sex, { notches: [number, number][]; down: [number, number] }> = {
  male: { notches: [[84, 1329], [93, 1305], [101, 1284]], down: [34, -95] },
  female: { notches: [[31, 1287], [35, 1265], [38, 1248]], down: [19, -95] },
};
const sternum: Growing = {
  whole: 'FMA7487',
  groups: ['baby'],
  pieces: [
    ...[0, 1, 2, 3].map((i): Piece => {
      const name = `${ORDINALS[i]} segment of body of sternum`;
      return { id: own(name), name, kind: 'bone', side: 'midline', description: 'One of the segments (sternebrae) the body of the breastbone grows from. How many there are, and when they join, differs widely between children.' };
    }),
    { id: own('Growth cartilage of body of sternum'), name: 'Growth cartilage of body of sternum', kind: 'cartilage', side: 'midline', description: 'The cartilage between the segments of the body of the breastbone.' },
  ],
  cells: (sex) => {
    const { notches, down: [f, u] } = STERNUM[sex];
    return inARow(notches.map(([z, y]) => plane(mm(0, y, z), [0, -u, -f])), 0.007);
  },
};

// ---------------------------------------------------------------- the back of the skull, and the soft spot on top

/** The big opening at the base of the skull (mm): its middle from side to side, and where the front and back joins would meet in it. */
const OPENING: Record<Sex, { x: number; front: number; back: number }> = { male: { x: 0, front: -37, back: -54 }, female: { x: 10, front: -43, back: -60 } };

const joinsOccipital = 'The occipital bone\'s four parts join between one and seven years.';
const occipital: Growing = {
  whole: 'FMA52735',
  groups: ['baby'],
  pieces: [
    { id: 'FMA52860', name: 'Squamous part of occipital bone', kind: 'bone', side: 'midline', description: `The broad plate at the back of the skull. ${joinsOccipital}` },
    { id: 'FMA52864', name: 'Right lateral part of occipital bone', kind: 'bone', side: 'right', description: `The part beside the opening for the spinal cord, which rests on the first vertebra. ${joinsOccipital}` },
    { id: 'FMA52865', name: 'Left lateral part of occipital bone', kind: 'bone', side: 'left', description: `The part beside the opening for the spinal cord, which rests on the first vertebra. ${joinsOccipital}` },
    { id: 'FMA52858', name: 'Basilar part of occipital bone', kind: 'bone', side: 'midline', description: `The part in front of the opening for the spinal cord. ${joinsOccipital}` },
    { id: own('Growth cartilage of occipital bone'), name: 'Growth cartilage of occipital bone', kind: 'cartilage', side: 'midline', description: 'The cartilage between the four parts of the occipital bone.' },
  ],
  cells: (sex) => {
    const { x, front, back } = OPENING[sex];
    const half = 0.0015;
    // Per side (−1 his right): the front join runs out and forward from the opening, the back one out and a little back.
    const ahead = (s: number) => plane(mm(x, 0, front), [-s * 6, 0, 7]);
    const behind = (s: number) => plane(mm(x, 0, back), [-s * 8, 0, -50]);
    const strip = (p: Plane, s: number): Cell => ({ caps: [inset(p, -half), beyond(p, -half), plane(mm(x, 0, 0), [s, 0, 0])] });
    const lateral = (s: number): Cell[] => [{ caps: [beyond(ahead(s), half), beyond(behind(s), half)] }];
    return [
      [{ caps: [inset(behind(-1), half), inset(behind(1), half)] }],
      lateral(-1),
      lateral(1),
      [{ caps: [inset(ahead(-1), half), inset(ahead(1), half)] }],
      [-1, 1].flatMap((s) => [strip(ahead(s), s), strip(behind(s), s)]),
    ];
  },
};

/** The bones round the soft spot, which keep their ids. */
const ROOF = ['FMA52734', 'FMA52788', 'FMA52789'];
export const FONTANELLE: Piece = {
  id: 'FMA75439', name: 'Anterior fontanelle', kind: 'membrane', side: 'midline',
  description: 'The soft spot on top of a baby\'s head, where the bones of the skull have not met yet and only a tough membrane covers the brain. It usually closes between one and two years.',
};
/** Where the three bones meet on top of the head, and the middle of the skull (mm). */
const CROWN: Record<Sex, { top: Vec3; middle: Vec3 }> = { male: { top: [0, 1707, 10], middle: [0, 1635, -21] }, female: { top: [6.4, 1645, 10], middle: [7.5, 1580, -23] } };
/** The soft spot's reach from there, to the front and back and to each side (mm). */
const SOFT = { along: 12, across: 9 };
/** How deep the membrane lies under the skull's curve, how thick it is (metres), and how far it runs in under the bone. */
const SUNK = 0.0008;
const THICK = 0.0015;
const RIM = 1.04;

const CORNERS = [[1, 1], [1, -1], [-1, -1], [-1, 1]] as const;

/** The bones of the roof with a diamond open where they meet, and the membrane over it: one smooth sheet, a little sunken. */
function openRoof(sex: Sex, parts: readonly SimplifiedPart[]): { bones: Map<string, SimplifiedPart>; soft: SimplifiedPart } {
  const top = mm(...CROWN[sex].top);
  const out = unit(sub(CROWN[sex].top, CROWN[sex].middle));
  const ahead = unit(cross(X, out));
  const across = cross(out, ahead);
  const go = (a: number, s: number, o: number): Vec3 => add(top, add(add(scale(ahead, a), scale(across, s)), scale(out, o)));
  const [along, side] = [SOFT.along / 1000, SOFT.across / 1000];
  // Outside each side of the diamond, and in its quarter: four cells that meet along the quarters' edges.
  const outside = CORNERS.map(([f, s]): Cell => ({
    caps: [plane(go(f * along, 0, 0), add(scale(ahead, f / along), scale(across, s / side)))],
    seams: [plane(top, scale(ahead, f)), plane(top, scale(across, s))],
  }));
  const roof = ROOF.map((id) => parts.find((p) => p.id === id)!);

  // The curve of the skull round the opening, by least squares: height over the plane through `top`, to the second degree.
  const terms = (a: number, s: number) => [1, a, s, a * a, a * s, s * s];
  const n = 6;
  const normal = new Float64Array(n * n);
  const right = new Float64Array(n * 3); // the solver takes three at a time: this is the first
  for (const bone of roof) {
    for (let v = 0; v < bone.positions.length / 3; v++) {
      const p = sub(vertexAt(bone.positions, v), top);
      if (dot(vertexAt(bone.normals, v), out) < 0.6 || length(p) > 0.025) continue;
      const [t, o] = [terms(dot(p, ahead) * 100, dot(p, across) * 100), dot(p, out)];
      for (let i = 0; i < n; i++) {
        right[i * 3]! += t[i]! * o;
        for (let j = 0; j < n; j++) normal[i * n + j]! += t[i]! * t[j]!;
      }
    }
  }
  const curve = solveSpd(normal, right, n);
  const height = (a: number, s: number) => terms(a * 100, s * 100).reduce((sum, t, i) => sum + t * curve[i * 3]!, 0);

  // The sheet: a net over the diamond, its rim just inside the bone, and the same net a little deeper as its underside.
  const STEPS = 8;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const row = STEPS + 1;
  for (const [deep, face] of [[SUNK, 1], [SUNK + THICK, -1]] as const) {
    const base = positions.length / 3;
    for (let i = 0; i < row; i++) {
      for (let j = 0; j < row; j++) {
        const [u, v] = [(i / STEPS) * 2 - 1, (j / STEPS) * 2 - 1];
        const [a, s] = [((u + v) / 2) * along * RIM, ((u - v) / 2) * side * RIM];
        positions.push(...go(a, s, height(a, s) - deep));
        const e = 1e-4;
        const slope = unit(sub(out, add(scale(ahead, (height(a + e, s) - height(a, s)) / e), scale(across, (height(a, s + e) - height(a, s)) / e))));
        normals.push(...scale(slope, face));
      }
    }
    for (let i = 0; i < STEPS; i++) {
      for (let j = 0; j < STEPS; j++) {
        const [a, b, c, d] = [base + i * row + j, base + (i + 1) * row + j, base + (i + 1) * row + j + 1, base + i * row + j + 1];
        indices.push(...(face === 1 ? [a, c, b, a, d, c] : [a, b, c, a, c, d]));
      }
    }
  }
  const soft = { id: FONTANELLE.id, positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
  return { bones: new Map(roof.map((b) => [b.id, piece(b.id, b, outside)])), soft };
}

// ---------------------------------------------------------------- vertebrae

/** The spine from the top down: id, name, the body's id. Her sixth lumbar vertebra has none in FMA. */
const SPINE: readonly { id: string; name: string; body?: string }[] = [
  { id: 'FMA12519', name: 'Atlas', body: 'FMA23976' },
  { id: 'FMA12520', name: 'Axis', body: 'FMA24044' },
  ...[['FMA12521', 'FMA24231'], ['FMA12522', 'FMA24781'], ['FMA12523', 'FMA24782'], ['FMA12524', 'FMA24783'], ['FMA12525', 'FMA24784']].map(([id, body], i) => ({ id: id!, body: body!, name: `${ORDINALS[i + 2]} cervical vertebra` })),
  ...[
    ['FMA9165', 'FMA9166'], ['FMA9187', 'FMA9188'], ['FMA9209', 'FMA9210'], ['FMA9248', 'FMA9249'], ['FMA9922', 'FMA9923'], ['FMA9945', 'FMA9946'],
    ['FMA9968', 'FMA9969'], ['FMA9991', 'FMA9992'], ['FMA10014', 'FMA10015'], ['FMA10037', 'FMA10038'], ['FMA10059', 'FMA10060'], ['FMA10081', 'FMA10082'],
  ].map(([id, body], i) => ({ id: id!, body: body!, name: `${ORDINALS[i]} thoracic vertebra` })),
  ...[['FMA13072', 'FMA16082'], ['FMA13073', 'FMA16083'], ['FMA13074', 'FMA16084'], ['FMA13075', 'FMA16085'], ['FMA13076', 'FMA16086']].map(([id, body], i) => ({ id: id!, body: body!, name: `${ORDINALS[i]} lumbar vertebra` })),
  { id: 'variant:sixth-lumbar-vertebra', name: 'Sixth lumbar vertebra' },
];

/** How far out from the middle the joins start on the canal's front wall (a share of its half width), and how steeply they run forward. */
function joinOf(name: string): { from: number; slope: number } {
  if (name === 'Atlas') return { from: 0.6, slope: 65 };
  if (name === 'Axis') return { from: 0.65, slope: 82 };
  return { from: 0.7, slope: /cervical/.test(name) ? 45 : /thoracic/.test(name) ? 30 : 25 };
}
/** The height of the join between the axis's body and its peg (mm). */
const PEG: Record<Sex, number> = { male: 1536, female: 1488 };
const ARCH_GAP = 0.004;

export interface Canal {
  /** The middle of the opening, and the ways out of it: ahead (to the body), to the left. */
  middle: Vec3;
  ahead: Vec3;
  left: Vec3;
  /** From the middle to the front wall, and half its width (metres). */
  front: number;
  half: number;
  /** Half the width of the spinous process. */
  spine: number;
}

const CELL = 0.0005;
/** The opening for the spinal cord: the largest hole in the vertebra seen along the spine (`up`). */
export function canalOf(bone: SimplifiedPart, up: Vec3): Canal {
  const first = unit(cross(X, up)); // about forward
  const side = cross(up, first);
  const count = bone.positions.length / 3;
  const at = (v: number): Vec3 => vertexAt(bone.positions, v);
  const flat = Array.from({ length: count }, (_, v): [number, number] => [dot(at(v), side) / CELL, dot(at(v), first) / CELL]);
  const lo = [0, 1].map((a) => Math.floor(Math.min(...flat.map((p) => p[a]!))) - 2) as [number, number];
  const [w, h] = [0, 1].map((a) => Math.ceil(Math.max(...flat.map((p) => p[a]!))) - lo[a]! + 3) as [number, number];
  // 0: not seen yet, 1: bone, from 2: a patch of nothing.
  const map = new Int32Array(w * h);
  for (let t = 0; t < bone.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => flat[bone.indices[t + k]!]!.map((x, r) => x - lo[r]!)) as [number[], number[], number[]];
    const area = (b[0]! - a[0]!) * (c[1]! - a[1]!) - (c[0]! - a[0]!) * (b[1]! - a[1]!);
    if (area === 0) continue;
    for (let y = Math.floor(Math.min(a[1]!, b[1]!, c[1]!)); y <= Math.max(a[1]!, b[1]!, c[1]!); y++) {
      for (let x = Math.floor(Math.min(a[0]!, b[0]!, c[0]!)); x <= Math.max(a[0]!, b[0]!, c[0]!); x++) {
        const e = [[a, b], [b, c], [c, a]].map(([p, q]) => ((q![0]! - p![0]!) * (y - p![1]!) - (x - p![0]!) * (q![1]! - p![1]!)) / area);
        if (e.every((v) => v >= -1e-9)) map[y * w + x] = 1;
      }
    }
  }
  const patches: number[][] = [];
  for (let s = 0; s < map.length; s++) {
    if (map[s] !== 0) continue;
    const patch = [s];
    map[s] = patches.length + 2;
    for (let i = 0; i < patch.length; i++) {
      const [x, y] = [patch[i]! % w, Math.floor(patch[i]! / w)];
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || map[ny * w + nx] !== 0) continue;
        map[ny * w + nx] = patches.length + 2;
        patch.push(ny * w + nx);
      }
    }
    patches.push(patch);
  }
  // The first patch is all round the bone.
  const hole = patches.slice(1).sort((a, b) => b.length - a.length)[0];
  if (!hole || hole.length * CELL * CELL < 0.00006) throw new Error(`${bone.id}: no canal seen along the spine`);
  const cells = hole.map((i): [number, number] => [((i % w) + lo[0]) * CELL, (Math.floor(i / w) + lo[1]) * CELL]);
  const mean = [0, 1].map((a) => cells.reduce((sum, c) => sum + c[a]!, 0) / cells.length) as [number, number];
  const height = Array.from({ length: count }, (_, v) => dot(at(v), up)).reduce((a, b) => a + b, 0) / count;
  const middle = [0, 1, 2].map((r) => side[r]! * mean[0] + first[r]! * mean[1] + up[r]! * height) as Vec3;
  // Straight ahead is from the tip of the spinous process through the middle.
  const rearmost = Math.min(...flat.map((p) => p[1]));
  const tip = flat.filter((p) => p[1] < rearmost + 0.002 / CELL);
  const [ts, tf] = [0, 1].map((a) => mean[a]! - (tip.reduce((sum, p) => sum + p[a]!, 0) / tip.length) * CELL) as [number, number];
  const ahead = unit([0, 1, 2].map((r) => side[r]! * ts + first[r]! * tf) as Vec3);
  const left = cross(up, ahead);
  const seen = cells.map(([s, f]) => {
    const p = [0, 1, 2].map((r) => side[r]! * (s - mean[0]) + first[r]! * (f - mean[1])) as Vec3;
    return [dot(p, left), dot(p, ahead)] as const;
  });
  const centre = seen.filter(([l]) => Math.abs(l) < 0.003).map(([, f]) => f);
  const widest = seen.map(([l]) => l);
  const rear = Math.min(...centre);
  // The spinous process, from well behind the canal on.
  let spine = 0.004;
  for (let v = 0; v < count; v++) {
    const p = at(v).map((x, r) => x - middle[r]!) as Vec3;
    const l = Math.abs(dot(p, left));
    if (dot(p, ahead) < rear - 0.009 && l < 0.007) spine = Math.max(spine, l + 0.0003);
  }
  return { middle, ahead, left, front: Math.max(...centre), half: (Math.max(...widest) - Math.min(...widest)) / 2, spine };
}

function vertebra({ id, name, body }: (typeof SPINE)[number]): Growing {
  const of = name.toLowerCase();
  const joins = 'A vertebra\'s parts join between about one and six years, the two halves of the arch first.';
  const half = (side: 'right' | 'left'): Piece => {
    const n = `${side === 'right' ? 'Right' : 'Left'} half of arch of ${of}`;
    return { id: own(n), name: n, kind: 'bone', side, description: `One side of the ring of bone round the spinal cord. ${joins}` };
  };
  const bodyName = name === 'Atlas' ? 'Anterior arch of atlas' : `Body of ${of}`;
  const cartilage = `Growth cartilage of ${of}`;
  const peg: Piece[] = name === 'Axis'
    ? [{ id: 'FMA24043', name: 'Dens of axis', kind: 'bone', side: 'midline', description: `The peg the first vertebra turns on. ${joins}` }]
    : [];
  return {
    whole: id,
    groups: ['baby'],
    pieces: [
      { id: body ?? `variant:${bodyName.toLowerCase().replaceAll(' ', '-')}`, name: bodyName, kind: 'bone', side: 'midline', description: `${name === 'Atlas' ? 'The front of the ring of the first vertebra.' : 'The block of bone at the front of the vertebra.'} ${joins}` },
      ...peg,
      half('right'),
      half('left'),
      { id: own(cartilage), name: cartilage, kind: 'cartilage', side: 'midline', description: 'The cartilage between the body and the two halves of the arch, with the spinous process, which turns to bone last.' },
    ],
    cells: (sex, _group, bone, up) => {
      const { middle, ahead, left, front, half: wide, spine } = canalOf(bone, up);
      const { from, slope } = joinOf(name);
      const lean = (slope * Math.PI) / 180;
      const go = (a: number, l: number): Vec3 => middle.map((m, r) => m + ahead[r]! * a + left[r]! * l) as Vec3;
      // Per side (−1 the right): in front of the join, which starts on the canal's front wall and runs out and forward.
      const join = (s: number) => plane(go(front, s * from * wide), ahead.map((a, r) => a * Math.cos(lean) - s * left[r]! * Math.sin(lean)) as Vec3);
      const beside = (s: number, by: number) => plane(middle, left.map((l) => l * s) as Vec3, by);
      // Only as far back as the canal's middle, for the body, the joins and the arch before them: further on the joins' lines cross.
      const fore = [join(-1), join(1), plane(middle, ahead)];
      const [before, after] = [plane(middle, ahead), plane(middle, flip(ahead))];
      const arch = (s: number): Cell[] => [{ caps: [beyond(join(s), ARCH_GAP), beside(s, spine)], seams: [before] }, { caps: [beside(s, spine)], seams: [after] }];
      const strips = [
        ...[-1, 1].map((s): Cell => ({ caps: [beyond(join(s)), inset(join(s), -ARCH_GAP)], seams: [beside(s, 0), before] })),
        { caps: [beside(-1, -spine), beside(1, -spine)], seams: [after] },
      ];
      if (name !== 'Axis') return [[{ caps: fore }], arch(-1), arch(1), strips];
      const level = plane(mm(0, PEG[sex], 0), Y);
      const gap = ARCH_GAP / 2;
      return [
        [{ caps: [...fore, beyond(level, gap)] }],
        [{ caps: [...fore, inset(level, gap)] }],
        arch(-1),
        arch(1),
        [...strips, { caps: [...fore, inset(level, -gap), beyond(level, -gap)] }],
      ];
    },
  };
}

// ---------------------------------------------------------------- all of them

export const GROWING: readonly Growing[] = [
  hipBone('right', 'FMA16586', ['FMA16590', 'FMA16593', 'FMA16596']),
  hipBone('left', 'FMA16587', ['FMA16591', 'FMA16594', 'FMA16597']),
  sacrum,
  sternum,
  occipital,
  ...SPINE.map(vertebra),
];

const BABY: readonly AgeGroup[] = ['baby'];
const CHILD: readonly AgeGroup[] = ['baby', 'kid'];
/** The bones that are still cartilage throughout at an age, by id: they turn to bone from about two to twelve years. */
export const CARTILAGE_IN: ReadonlyMap<string, readonly AgeGroup[]> = new Map([
  // Kneecaps
  ...['FMA24486', 'FMA24487'].map((id) => [id, BABY] as const),
  // Wrist: all but the capitate and hamate; the pisiform is the last, at about eight to twelve
  ...['FMA24435', 'FMA24436', 'FMA24437', 'FMA24438', 'FMA24439', 'FMA24440', 'FMA24443', 'FMA24444', 'FMA23725', 'FMA24445'].map((id) => [id, BABY] as const),
  ...['FMA24441', 'FMA24442'].map((id) => [id, CHILD] as const),
  // Foot: the navicular, the inner and middle cuneiforms, and the small bones under the big toe
  ...['FMA24500', 'FMA24501', 'FMA24521', 'FMA24522', 'FMA24523', 'FMA24524', 'FMA45097', 'FMA45098'].map((id) => [id, BABY] as const),
  // The lower tip of the breastbone
  ['FMA7488', BABY],
]);

/** The ways up the spine at each vertebra: along its neighbours' middles; straight up for the top two. */
function ups(parts: readonly SimplifiedPart[]): Map<string, Vec3> {
  const spine = SPINE.flatMap(({ id }) => parts.filter((p) => p.id === id));
  const middles = spine.map((p) => [0, 1, 2].map((a) => {
    let sum = 0;
    for (let i = a; i < p.positions.length; i += 3) sum += p.positions[i]!;
    return (sum * 3) / p.positions.length;
  }) as Vec3);
  return new Map(spine.map((p, i) => {
    const [above, below] = [middles[Math.max(0, i - 1)]!, middles[Math.min(spine.length - 1, i + 1)]!];
    return [p.id, i < 2 ? Y : unit(above.map((a, r) => a - below[r]!) as Vec3)];
  }));
}

/** The adult's skeleton with the bones that are in pieces in `group` so cut: each whole bone gives way to its pieces, in place. */
export function inPieces(parts: readonly SimplifiedPart[], sex: Sex, group: AgeGroup): SimplifiedPart[] {
  const cut = new Map(GROWING.filter((g) => g.groups.includes(group)).map((g) => [g.whole, g]));
  if (cut.size === 0) return [...parts];
  // His spine has five lumbar vertebrae.
  const missing = [...cut.keys(), ...ROOF].filter((id) => !parts.some((p) => p.id === id) && !(sex === 'male' && id.startsWith('variant:')));
  if (missing.length > 0) throw new Error(`the ${sex} skeleton has no ${missing.join(', ')}`);
  const up = ups(parts);
  const roof = group === 'baby' ? openRoof(sex, parts) : undefined;
  return [
    ...parts.flatMap((p) => {
      const g = cut.get(p.id);
      if (!g) return [roof?.bones.get(p.id) ?? p];
      return g.cells(sex, group, p, up.get(p.id) ?? Y).map((cells, i) => piece(g.pieces[i]!.id, p, cells));
    }),
    ...(roof ? [roof.soft] : []),
  ];
}

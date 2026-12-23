// Turns the written routes into lines and nodes in a body, his or hers. Every line is smooth, starts on the part it
// branches from, keeps clear of that body's bones and stays under its skin.
import { createHash } from 'node:crypto';
import type { BodyPart } from '../../../../packages/human-body/src/core/types.js';
import type { ObjMesh } from '../obj.js';
import { add, dist, scale, sub, type Vec3 } from '../skin/vec.js';
import { curveLength, nearestOn, pointAt, relax, resample, through } from './curve.js';
import { flip, isJoint, Side, type Guides, type Joint, type SideName } from './kit.js';
import { joined, node, tube, type Shape } from './shapes.js';
import type { Space } from './space.js';

/** One line of a part, as written. */
export interface Route {
  /** The places it runs through, in order: a smooth curve is laid through them. Only the ends may be joints. */
  path: readonly (Vec3 | Joint | readonly Vec3[])[];
  /** Its radius in millimetres, or the radii at its start and end. */
  mm: number | readonly [number, number];
  /** Bones it really runs through (canals and foramina), written for the right. */
  inside?: readonly string[];
  /** From `from` to `to` along it, it lies `mm` under the skin. */
  shallow?: { from: number; to: number; mm: number };
}

/** Lymph nodes strung along a line, as written. */
export interface Chain {
  path: readonly (Vec3 | readonly Vec3[])[];
  nodes: number;
  /** The nodes' radius in millimetres. */
  mm: number;
  /** How far nodes stray from the line (millimetres). */
  spread?: number;
  /** The radius of the vessel that joins them; 0 for none. Default 0.6 mm. */
  vessel?: number;
  shallow?: number;
  inside?: readonly string[];
  /** The part whose first line the nodes sit on, written for the right: each moves to the nearest place on it. */
  onto?: string;
}

export interface Drawing {
  lines?: readonly Route[];
  chains?: readonly Chain[];
}

/** A drawn part: what it is, and how to draw it. */
export interface DrawnSpec {
  /** Its FMA label, written for the right; or, with `own`, a name FMA has no concept for. */
  label: string;
  own?: true;
  /** The name shown, when the FMA label does not read as one ("Set of right …"). */
  name?: string;
  kind: BodyPart['kind'];
  region: string;
  group: string;
  /** One part in the midline: drawn from both sides' routes, or once, its places given from the left and its names as written. */
  midline?: 'both' | 'one';
  /** It is on this side alone (the right lymphatic duct). */
  only?: SideName;
  draw(s: Side): Drawing;
}

export interface Line {
  points: Vec3[];
  mm: readonly [number, number];
  start?: Joint;
  end?: Joint;
  inside: readonly string[];
  shallow?: Route['shallow'];
}
export interface Bead {
  at: Vec3;
  /** Where it sits on a line, when it is part of one (a ganglion on its nerve). */
  joint?: Joint;
  mm: number;
  axis: Vec3;
}
/** A part's lines and nodes in one body. */
export interface Drawn {
  lines: Line[];
  beads: Bead[];
}

const STEP_M = 0.0025;
/** The stretch over which a line bends to start or end on its joint, at most (metres). */
const BLEND_M = 0.03;

const isPlace = (p: Vec3 | Joint | readonly Vec3[]): p is Vec3 | Joint => !Array.isArray(p) || typeof p[0] === 'number';
const isPoint = (p: Vec3 | readonly Vec3[]): p is Vec3 => typeof p[0] === 'number';

/** Moves an end of `points` onto `to`, the shift fading out along the line. */
function pinned(points: readonly Vec3[], to: Vec3, end: 'start' | 'end'): Vec3[] {
  const p = end === 'start' ? points : [...points].reverse();
  const shift = sub(to, p[0]!);
  const reach = Math.max(1e-6, Math.min(BLEND_M, curveLength(p) * 0.6));
  let done = 0;
  const out = p.map((q, i) => {
    if (i > 0) done += dist(p[i - 1]!, q);
    const s = Math.max(0, 1 - done / reach);
    return add(q, scale(shift, s * s * (3 - 2 * s)));
  });
  return end === 'start' ? out : out.reverse();
}

/**
 * The move at `i` as most of its neighbours make it: where the skin of the arm meets that of the chest, the nearest skin
 * is now one and now the other, and a line must not jump between them.
 */
function middleOf(moves: readonly Vec3[], i: number): Vec3 {
  const near = moves.slice(Math.max(0, i - 3), i + 4);
  return [0, 1, 2].map((a) => near.map((m) => m[a]!).sort((x, y) => x - y)[near.length >> 1]!) as Vec3;
}

/** The parts drawn in one body, for joints to find. */
export class Canvas {
  readonly parts = new Map<string, Drawn>();

  /** `cord` gives the middle of a spinal cord segment in this body. */
  constructor(private readonly space: Space, private readonly cord: (segment: string) => Vec3) {}

  /** Where a joint is in this body. */
  place(j: Joint): Vec3 {
    if ('cord' in j) return add(this.cord(j.cord), j.offset);
    const line = this.parts.get(j.on)?.lines[j.line];
    if (!line) throw new Error(`nothing drawn yet for line ${j.line} of ${j.on}`);
    return pointAt(line.points, j.t);
  }

  /** Fits a line to this body: onto its joints, to its depth, out of bone and under the skin. */
  private fit(l: Line): Line {
    const [start, end] = [l.start && this.place(l.start), l.end && this.place(l.end)];
    let points = resample(l.points, STEP_M);
    const pin = () => {
      if (start) points = pinned(points, start, 'start');
      if (end) points = pinned(points, end, 'end');
    };
    pin();
    if (l.shallow) {
      const { from, to, mm } = l.shallow;
      const ramp = 0.12;
      const coarse = resample(points, 0.01);
      const moves = coarse.map((p, i): Vec3 => {
        const t = i / (coarse.length - 1);
        const s = Math.max(0, Math.min(1, from === 0 ? 1 : (t - from) / ramp, to === 1 ? 1 : (to - t) / ramp));
        return s === 0 ? [0, 0, 0] : scale(sub(this.space.atDepth(p, mm / 1000), p), s * s * (3 - 2 * s));
      });
      points = through(relax(coarse.map((p, i) => add(p, middleOf(moves, i))), 3), STEP_M);
      pin();
    }
    const radius = Math.max(...l.mm) / 1000;
    // The first few millimetres are inside the part it leaves: that part has made room for them.
    points = this.space.settle(points, radius, { inside: l.inside, hold: { start: start ? radius * 2 : 0, end: end ? radius * 2 : 0 } });
    return { ...l, points };
  }

  /** Starts a part. */
  open(name: string): void {
    if (this.parts.has(name)) throw new Error(`${name} is drawn twice`);
    this.parts.set(name, { lines: [], beads: [] });
  }

  /** Adds to a part, line by line: a part's later lines may start on its earlier ones. */
  line(name: string, l: Line): void {
    this.parts.get(name)!.lines.push(this.fit(l));
  }
  bead(name: string, b: Bead): Bead {
    const placed = { ...b, at: b.joint ? this.place(b.joint) : this.space.free(b.at, (b.mm * 1.2) / 1000) };
    this.parts.get(name)!.beads.push(placed);
    return placed;
  }
}

/** Even-looking but always the same: a number in [−1, 1) for the k-th draw of `name`. */
const scatter = (name: string, k: number): number => createHash('sha256').update(`${name}:${k}`).digest().readUInt32LE(0) / 2 ** 31 - 1;

/** Draws a spec's lines and nodes for one side into `canvas`. */
function sketch(spec: DrawnSpec, s: Side, name: string, canvas: Canvas, space: Space): void {
  const { lines = [], chains = [] } = spec.draw(s);
  const inside = (bones: readonly string[] = []) => bones.map(s.name);
  for (const r of lines) {
    const places = r.path.flatMap((p): readonly (Vec3 | Joint)[] => (isPlace(p) ? [p] : p));
    const [first, last] = [places[0]!, places.at(-1)!];
    if (places.slice(1, -1).some(isJoint)) throw new Error(`${name}: only the ends of a line may be joints`);
    canvas.line(name, {
      points: through(places.map((p) => (isJoint(p) ? canvas.place(p) : p)), STEP_M),
      mm: typeof r.mm === 'number' ? [r.mm, r.mm] : r.mm,
      ...(isJoint(first) ? { start: first } : {}),
      ...(isJoint(last) ? { end: last } : {}),
      inside: inside(r.inside),
      ...(r.shallow ? { shallow: r.shallow } : {}),
    });
  }
  for (const [n, c] of chains.entries()) {
    let points = through(c.path.flatMap((p): readonly Vec3[] => (isPoint(p) ? [p] : p)), STEP_M);
    if (c.shallow !== undefined) points = points.map((p) => space.atDepth(p, c.shallow! / 1000));
    const beads = Array.from({ length: c.nodes }, (_, i): Bead => {
      const t = c.nodes === 1 ? 0.5 : i / (c.nodes - 1);
      const roll = (k: number) => scatter(`${name}:${s.side}:${n}:${i}`, k);
      const stray = [0, 1, 2].map((a) => (roll(a) * (c.spread ?? 1.5)) / 1000) as unknown as Vec3;
      const axis = sub(pointAt(points, Math.min(1, t + 0.05)), pointAt(points, Math.max(0, t - 0.05)));
      const at = add(pointAt(points, t), stray);
      const on = c.onto === undefined ? undefined : s.name(c.onto);
      return canvas.bead(name, {
        at,
        ...(on === undefined ? {} : { joint: { on, line: 0, t: nearestOn(canvas.parts.get(on)!.lines[0]!.points, at).t } }),
        mm: c.mm * (1 + 0.22 * roll(3)),
        axis: Math.hypot(...axis) > 1e-6 ? axis : [0, 1, 0],
      });
    });
    const vessel = c.vessel ?? 0.6;
    if (vessel > 0 && beads.length > 1) canvas.line(name, { points: through(beads.map((b) => b.at), STEP_M), mm: [vessel, vessel], inside: inside(c.inside) });
  }
}

export interface DrawnRow {
  spec: DrawnSpec;
  /** Its FMA label (or own name), the name shown, and its side. */
  label: string;
  name: string;
  side: SideName | 'midline';
}

/** Every part the specs make: a right and a left one, or one in the midline. */
export function rowsOf(specs: readonly DrawnSpec[]): DrawnRow[] {
  return specs.flatMap((spec): DrawnRow[] => {
    const name = spec.name ?? spec.label;
    if (spec.midline) return [{ spec, label: spec.label, name, side: 'midline' }];
    const right: DrawnRow = { spec, label: spec.label, name, side: 'right' };
    return spec.only ? [{ ...right, side: spec.only }] : [right, { spec, label: flip(spec.label), name: flip(name), side: 'left' }];
  });
}

/** Draws the specs in one body, along its own bones and vessels. */
export function drawIn(specs: readonly DrawnSpec[], guides: Guides, space: Space, cord: (segment: string) => Vec3): Map<string, Drawn> {
  const canvas = new Canvas(space, cord);
  const sides = { right: new Side(guides, 'right'), left: new Side(guides, 'left'), midline: new Side(guides, 'left', true) };
  for (const { spec, label, side } of rowsOf(specs)) {
    const from = side === 'midline' ? (spec.midline === 'both' ? [sides.right, sides.left] : [sides.midline]) : [sides[side]];
    canvas.open(label);
    for (const one of from) sketch(spec, one, label, canvas, space);
  }
  return canvas.parts;
}

/** A drawn part's mesh. */
export function meshOf(d: Drawn, id: string, name: string): ObjMesh {
  const shapes: Shape[] = [
    ...d.lines.map((l) => tube(l.points, l.mm[0] / 1000, l.mm[1] / 1000)),
    ...d.beads.map((b) => node(b.at, b.mm / 1000, b.axis)),
  ];
  return joined(shapes, id, name);
}

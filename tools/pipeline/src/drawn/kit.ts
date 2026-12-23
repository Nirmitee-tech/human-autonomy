// What the drawn routes are written with: places on a body's own bones and along its vessels, by name, for either side, so
// that one route can be laid in his body and in hers. Routes are written for the right; on the left the same words mean
// the left's own bones and vessels. Offsets and gaps are in millimetres, as [away from the midline, up, forward];
// everything handed back is glTF space, metres.
import type { Sex } from '../../../../packages/human-body/src/core/types.js';
import type { ObjMesh } from '../obj.js';
import { add, cross, dot, scale, sub, unit, vertexAt, type Vec3 } from '../skin/vec.js';
import { centreline } from './centreline.js';
import { nearestOn, pointAt, relax, resample, slice, type Curve } from './curve.js';
import { bodyHeight, type Spine } from './spine.js';

export type SideName = 'right' | 'left';
/** [away from the midline, up, forward], in millimetres. */
export type Offset = readonly [number, number, number];

/** A place on another drawn part's line, or on the spinal cord: where one nerve leaves or joins another. */
export type Joint = { on: string; t: number; line: number } | { cord: string; offset: Vec3 };
export const isJoint = (p: Vec3 | Joint): p is Joint => !Array.isArray(p);

export const flip = (name: string): string => name.replace(/\b(R|r)ight\b/g, (_, r: string) => (r === 'R' ? 'Left' : 'left'));

const SOFT: Offset = [0, 0, 0];

interface Shaft {
  centre: Vec3;
  /** Along the bone, from its near end to its far end. */
  axis: Vec3;
  from: number;
  to: number;
}

/** A body's bones and vessels by name, with what is worked out from them kept. */
export class Guides {
  private readonly shafts = new Map<string, Shaft>();

  constructor(
    readonly sex: Sex,
    readonly bone: (name: string) => ObjMesh,
    /** A vessel's middle line, from its end nearest the heart. */
    readonly vessel: (name: string) => Curve,
    readonly spine: Spine,
    /** Where a place given in his body is in this one. */
    readonly place: (his: Vec3) => Vec3,
  ) {}

  /** A long bone's axis (its direction of greatest spread), from its upper, inner or hind end. */
  shaft(name: string): Shaft {
    let s = this.shafts.get(name);
    if (s) return s;
    const P = this.bone(name).positions;
    const n = P.length / 3;
    let centre: Vec3 = [0, 0, 0];
    for (let v = 0; v < n; v++) centre = add(centre, scale(vertexAt(P, v), 1 / n));
    let axis: Vec3 = [0.31, 0.77, 0.55];
    for (let round = 0; round < 60; round++) {
      let next: Vec3 = [0, 0, 0];
      for (let v = 0; v < n; v++) {
        const d = sub(vertexAt(P, v), centre);
        next = add(next, scale(d, dot(d, axis)));
      }
      axis = unit(next);
    }
    const [x, y, z] = axis.map(Math.abs) as Vec3;
    const away = y > 0.5 ? -axis[1] : x > z ? axis[0] * Math.sign(centre[0]) : axis[2];
    if (away < 0) axis = scale(axis, -1);
    let [from, to] = [Infinity, -Infinity];
    for (let v = 0; v < n; v++) {
      const d = dot(sub(vertexAt(P, v), centre), axis);
      from = Math.min(from, d);
      to = Math.max(to, d);
    }
    s = { centre, axis, from, to };
    this.shafts.set(name, s);
    return s;
  }
}

export class Side {
  readonly sign: 1 | -1;

  /** With `asWritten`, names mean what they say: for a part in the midline, placed from the left. */
  constructor(readonly guides: Guides, readonly side: SideName, private readonly asWritten = false) {
    this.sign = side === 'left' ? 1 : -1;
  }

  readonly name = (right: string): string => (this.side === 'left' && !this.asWritten ? flip(right) : right);
  private readonly turn = (o: Offset): Vec3 => [this.sign * o[0], o[1], o[2]];
  private readonly shift = (p: Vec3, o: Offset): Vec3 => add(p, scale(this.turn(o), 0.001));

  /** A place given in his body, in millimetres: in hers, the like place. */
  readonly at = (lateral: number, y: number, z: number): Vec3 => this.guides.place(this.exactly(lateral, y, z));
  /** A place in this body itself, in millimetres. */
  readonly exactly = (lateral: number, y: number, z: number): Vec3 => [(this.sign * lateral) / 1000, y / 1000, z / 1000];
  /** A place moved by an offset. */
  readonly from = (p: Vec3, o: Offset): Vec3 => this.shift(p, o);

  /** A place along a vessel, `t` from its end nearest the heart. */
  readonly by = (vessel: string, t: number, o: Offset = SOFT): Vec3 => this.shift(pointAt(this.guides.vessel(this.name(vessel)), t), o);

  /** A stretch of a vessel, the offset running from `o` to `end`. */
  readonly along = (vessel: string, from: number, to: number, o: Offset = SOFT, end: Offset = o): Vec3[] => {
    const line = resample(slice(this.guides.vessel(this.name(vessel)), from, to), 0.012);
    return line.map((p, i) => {
      const s = i / (line.length - 1);
      return this.shift(p, [0, 1, 2].map((a) => o[a]! + (end[a]! - o[a]!) * s) as unknown as Offset);
    });
  };

  /** Beside a long bone, `f` along it from its near end, `gap` off its surface in the direction `way`. */
  readonly beside = (bone: string, f: number, way: Offset, gap = 3): Vec3 => {
    const name = this.name(bone);
    const s = this.guides.shaft(name);
    const P = this.guides.bone(name).positions;
    const at = s.from + (s.to - s.from) * f;
    // Its outline there: where its triangles cross the plane across the bone.
    const ring: Vec3[] = [];
    const I = this.guides.bone(name).indices;
    for (let t = 0; t < I.length; t += 3) {
      const corners = [0, 1, 2].map((k) => vertexAt(P, I[t + k]!));
      const heights = corners.map((p) => dot(sub(p, s.centre), s.axis) - at);
      for (let k = 0; k < 3; k++) {
        const [h, j] = [heights[k]!, heights[(k + 1) % 3]!];
        if (h < 0 !== j < 0) ring.push(add(corners[k]!, scale(sub(corners[(k + 1) % 3]!, corners[k]!), h / (h - j))));
      }
    }
    if (ring.length === 0) throw new Error(`${name} has no outline at ${f}`);
    const middle = add(s.centre, scale(s.axis, at));
    const w = this.turn(way);
    const out = unit(sub(w, scale(s.axis, dot(w, s.axis))));
    const across = unit(cross(s.axis, out));
    const spread = (d: Vec3) => ring.map((p) => dot(sub(p, middle), d));
    const o = spread(out);
    const a = spread(across);
    const mid = (Math.min(...a) + Math.max(...a)) / 2;
    return add(add(middle, scale(across, mid)), scale(out, Math.max(...o) + gap / 1000));
  };

  /** In front of a bone: `gap` before its foremost surface at a place across and up, in this body's own millimetres. */
  readonly before = (bone: string, lateral: number, y: number, gap = 3): Vec3 => {
    const name = this.name(bone);
    const { positions: P, indices: I } = this.guides.bone(name);
    const [px, py] = [(this.sign * lateral) / 1000, y / 1000];
    let z = -Infinity;
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => vertexAt(P, I[t + k]!)) as [Vec3, Vec3, Vec3];
      const whole = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(whole) < 1e-14) continue;
      const u = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / whole;
      const v = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / whole;
      if (u >= 0 && v >= 0 && u + v <= 1) z = Math.max(z, u * a[2] + v * b[2] + (1 - u - v) * c[2]);
    }
    if (z === -Infinity) throw new Error(`${name} has no front at ${lateral}, ${y}`);
    return [px, py, z + gap / 1000];
  };

  /** On the front of a vertebra's body, halfway up it, `gap` off it. */
  readonly onBody = (vertebra: string, lateral: number, gap = 3): Vec3 => {
    const { low, high } = bodyHeight(this.guides.bone(vertebra));
    return this.before(vertebra, lateral, (low + high) * 500, gap);
  };

  /** Along the lower edge of a rib, just inside it, from its neck to its front end. */
  readonly underRib = (rib: string): Vec3[] => {
    const mesh = this.guides.bone(this.name(rib));
    let line = centreline([mesh]);
    if (line[0]![2] > line.at(-1)![2]) line = line.reverse();
    const P = mesh.positions;
    const low = resample(line, 0.012).map((p): Vec3 => {
      let y = p[1];
      for (let v = 0; v < P.length / 3; v++) {
        if (Math.hypot(P[v * 3]! - p[0], P[v * 3 + 2]! - p[2]) < 0.007 && Math.abs(P[v * 3 + 1]! - p[1]) < 0.025) y = Math.min(y, P[v * 3 + 1]!);
      }
      const inward = unit([-p[0], 0, 0.09 - p[2]]);
      return add([p[0], y - 0.0015, p[2]], scale(inward, 0.002));
    });
    return relax(low, 3);
  };

  /** Where the spinal nerve below a vertebra leaves the canal. */
  readonly opening = (vertebra: string, o: Offset = SOFT): Vec3 => {
    const found = this.guides.spine.below.get(vertebra);
    if (!found) throw new Error(`no opening below ${vertebra}`);
    return this.shift(found[this.side].at, o);
  };

  readonly on = (part: string, t: number, line = 0): Joint => ({ on: this.name(part), t, line });
  readonly cord = (segment: string, o: Offset): Joint => ({ cord: segment, offset: scale(this.turn(o), 0.001) });
  /** How far along a vessel comes nearest to a place. */
  readonly level = (vessel: string, p: Vec3): number => nearestOn(this.guides.vessel(this.name(vessel)), p).t;
}

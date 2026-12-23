// Where the spinal cord and the spinal nerves lie in one body, read from its own vertebrae: the middle of the vertebral
// canal at each vertebra, and the opening each spinal nerve leaves it by.
import type { ObjMesh } from '../obj.js';
import type { Vec3 } from '../skin/vec.js';

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth'];
const numbered = (region: string, from: number, to: number) => ORDINALS.slice(from - 1, to).map((o) => `${o} ${region} vertebra`);
/** The vertebrae above the sacrum, top to bottom, as the skeleton names them. */
export const VERTEBRAE: readonly string[] = ['Atlas', 'Axis', ...numbered('cervical', 3, 7), ...numbered('thoracic', 1, 12), ...numbered('lumbar', 1, 5)];

type Segment = readonly [number, number, number, number];

/**
 * Where a mesh meets the plane `axis` = `at`, as line segments in the other two axes (in x, y, z order). Each runs the
 * way its triangle's winding has it, so that `solid` can tell the bone's side of it.
 */
function section(meshes: readonly ObjMesh[], axis: 0 | 1, at: number): Segment[] {
  const [u, v] = axis === 0 ? [1, 2] : [0, 2];
  const out: Segment[] = [];
  for (const m of meshes) {
    const P = m.positions;
    for (let t = 0; t < m.indices.length; t += 3) {
      let down: number[] | undefined;
      let up: number[] | undefined;
      for (let k = 0; k < 3; k++) {
        const a = m.indices[t + k]! * 3;
        const b = m.indices[t + ((k + 1) % 3)]! * 3;
        const [da, db] = [P[a + axis]! - at, P[b + axis]! - at];
        if (da > 0 === db > 0) continue;
        const s = da / (da - db);
        const q = [P[a + u!]! + s * (P[b + u!]! - P[a + u!]!), P[a + v!]! + s * (P[b + v!]! - P[a + v!]!)];
        if (da > 0) down = q;
        else up = q;
      }
      if (down && up) out.push([...down, ...up] as unknown as Segment);
    }
  }
  return out;
}

const RAYS = 16;
/** A wall further off than this is no wall of the hole (metres), and what each ray that finds none costs a hole. */
const REACH_M = 0.03;
const OPEN_COST_M = 0.001;
/** What each metre from where a hole is looked for costs it, and the room a spinal nerve wants. */
const AWAY_COST = 0.12;
const ENOUGH_M = 0.0042;
/** The spinal cord needs this much on every side: a hole with less is not the canal. */
const CANAL_ROOM_M = 0.0045;

/** How many of RAYS directions from (u, v) meet nothing of a section within REACH_M. */
function open(s: readonly Segment[], u: number, v: number): number {
  let met = 0;
  for (const [au, av, bu, bv] of s) {
    const from = (Math.atan2(av - v, au - u) * RAYS) / (2 * Math.PI);
    let turn = (Math.atan2(bv - v, bu - u) * RAYS) / (2 * Math.PI) - from;
    if (turn > RAYS / 2) turn -= RAYS;
    if (turn < -RAYS / 2) turn += RAYS;
    // The rays between its two ends.
    const [lo, hi] = turn < 0 ? [from + turn, from] : [from, from + turn];
    for (let k = Math.ceil(lo); k <= hi; k++) {
      const bit = 1 << (((k % RAYS) + RAYS) % RAYS);
      if (met & bit) continue;
      const [c, d] = [Math.cos((2 * Math.PI * k) / RAYS), Math.sin((2 * Math.PI * k) / RAYS)];
      const [eu, ev] = [bu - au, bv - av];
      const far = ((au - u) * ev - (av - v) * eu) / (c * ev - d * eu);
      if (far > 0 && far <= REACH_M) met |= bit;
    }
  }
  let n = 0;
  for (let k = 0; k < RAYS; k++) if (!(met & (1 << k))) n++;
  return n;
}

/** Whether (u, v) is inside the bone a section cuts: its outlines wind round it. */
function solid(s: readonly Segment[], u: number, v: number): boolean {
  let turns = 0;
  for (const [au, av, bu, bv] of s) {
    if (av > v === bv > v) continue;
    if (au + ((v - av) / (bv - av)) * (bu - au) > u) turns += bv > av ? 1 : -1;
  }
  return turns !== 0;
}

/** How far (u, v) is from the nearest outline of a section. */
function clearance(s: readonly Segment[], u: number, v: number): number {
  let least = Infinity;
  for (const [au, av, bu, bv] of s) {
    const [eu, ev] = [bu - au, bv - av];
    const k = Math.max(0, Math.min(1, ((u - au) * eu + (v - av) * ev) / (eu * eu + ev * ev || 1)));
    const d = (au + k * eu - u) ** 2 + (av + k * ev - v) ** 2;
    if (d < least) least = d;
  }
  return Math.sqrt(least);
}

interface Hole {
  u: number;
  v: number;
  room: number;
  score: number;
}

/**
 * The middle of a hole in a section: where its nearest wall is furthest, among holes at most `most` of the rays get out
 * of. With `near`, more than `enough` room does not count, and the hole nearest to that place wins.
 */
function hole(s: readonly Segment[], us: readonly number[], vs: readonly number[], most: number, { ring = s, near, enough = Infinity }: { ring?: readonly Segment[]; near?: readonly [number, number]; enough?: number } = {}): Hole | undefined {
  let best: Hole | undefined;
  for (const u of us)
    for (const v of vs) {
      const room = clearance(s, u, v);
      const worth = Math.min(room, enough) - (near ? Math.hypot(u - near[0], v - near[1]) * AWAY_COST : 0);
      if ((best && worth <= best.score) || solid(s, u, v)) continue;
      const out = open(ring, u, v);
      const score = worth - out * OPEN_COST_M;
      if (out <= most && (!best || score > best.score)) best = { u, v, room, score };
    }
  return best;
}

const steps = (from: number, to: number, by: number): number[] => Array.from({ length: Math.floor((to - from) / by + 1e-9) + 1 }, (_, i) => from + i * by);

export interface Opening {
  at: Vec3;
  /** How far bone is from it, in the plane it was found in (metres). */
  room: number;
}

export interface Spine {
  /** The middle of the canal at each vertebra (VERTEBRAE), top to bottom. */
  canal: Map<string, Opening>;
  /** Vertebra → the openings below it, between its pedicles and the next one's. C1 to C7's nerves leave above theirs. */
  below: Map<string, { right: Opening; left: Opening }>;
}

const boxOf = (m: ObjMesh): { min: Vec3; max: Vec3 } => {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  m.positions.forEach((x, i) => {
    const a = (i % 3) as 0 | 1 | 2;
    min[a] = Math.min(min[a], x);
    max[a] = Math.max(max[a], x);
  });
  return { min, max };
};

/** The bottom and top of the front of a vertebra's body. */
export function bodyHeight(m: ObjMesh): { low: number; high: number } {
  const front = boxOf(m).max[2] - 0.008;
  let [low, high] = [Infinity, -Infinity];
  for (let v = 0; v < m.positions.length; v += 3) {
    if (m.positions[v + 2]! < front) continue;
    low = Math.min(low, m.positions[v + 1]!);
    high = Math.max(high, m.positions[v + 1]!);
  }
  return { low, high };
}

/** Reads the spine from a body's bones by name (glTF space, before the offset); `sacrum` and the discs close its openings. */
export function readSpine(bone: (name: string) => ObjMesh, discs: readonly ObjMesh[]): Spine {
  const canal = new Map<string, Opening>();
  const meshes = VERTEBRAE.map(bone);
  const sacrum = bone('Sacrum');
  for (const [i, name] of VERTEBRAE.entries()) {
    const here = [meshes[i]!, ...(i > 0 ? [meshes[i - 1]!] : []), ...(i + 1 < meshes.length ? [meshes[i + 1]!] : [])];
    const { min, max } = boxOf(meshes[i]!);
    const middle = (min[0] + max[0]) / 2;
    let best: (Opening & { score: number }) | undefined;
    const look = (low: number, high: number) => {
      for (const y of steps(low, high, 0.003)) {
        // Closed by this vertebra's own ring (the atlas's is wide and low); the ones beside it are walls too.
        const h = hole(section(here, 1, y), steps(middle - 0.003, middle + 0.003, 0.0015), steps(min[2], max[2], 0.0015), i === 0 ? 5 : 2, { ring: section([meshes[i]!], 1, y) });
        if (h && (!best || h.score > best.score)) best = { at: [h.u, y, h.v], room: h.room, score: h.score };
      }
    };
    // At its body's upper half, where the pedicles are; the neck's are low and wide, and need no such care. Where the arch
    // is notched there, its ring closes lower down.
    const body = bodyHeight(meshes[i]!);
    if (i < 7) look(min[1] + (max[1] - min[1]) * 0.25, max[1]);
    else look(body.low + (body.high - body.low) * 0.4, body.high - 0.002);
    if (i >= 7 && (!best || (best as Opening).room < CANAL_ROOM_M)) look(body.low - 0.002, body.low + (body.high - body.low) * 0.4);
    if (!best) throw new Error(`${name}: no vertebral canal found`);
    canal.set(name, { at: best.at, room: best.room });
  }
  const below = new Map<string, { right: Opening; left: Opening }>();
  for (const [i, name] of VERTEBRAE.entries()) {
    if (i === 0) continue; // the first two cervical nerves leave behind their joints, not between pedicles
    const upper = canal.get(name)!;
    const lower = i + 1 < VERTEBRAE.length ? canal.get(VERTEBRAE[i + 1]!)!.at : ([upper.at[0], boxOf(sacrum).max[1] - 0.012, upper.at[2] - 0.004] as Vec3);
    const walls = [meshes[i]!, meshes[i + 1] ?? sacrum, ...discs.filter((d) => Math.abs(boxOf(d).min[1] - lower[1]) < 0.05)];
    const find = (sign: number): Opening => {
      let found: (Opening & { score: number }) | undefined;
      const mean = (upper.at[2] + lower[2]) / 2;
      for (const lateral of [0.004, 0.006, 0.008, 0.01]) {
        const x = upper.at[0] + sign * (upper.room + lateral);
        // Where the joint behind an opening gapes, some rays run out through the gap.
        const h = hole(section(walls, 0, x), steps(lower[1], upper.at[1], 0.0015), steps(mean - 0.012, mean + 0.02, 0.0015), 6, { near: [(upper.at[1] + lower[1]) / 2, mean + (i < 7 ? 0.007 : 0.003)], enough: ENOUGH_M });
        if (h && (!found || h.score > found.score)) found = { at: [x, h.u, h.v], room: h.room, score: h.score };
      }
      if (!found) throw new Error(`${name}: no opening below it on the ${sign < 0 ? 'right' : 'left'}`);
      return { at: found.at, room: found.room };
    };
    below.set(name, { right: find(-1), left: find(1) });
  }
  return { canal, below };
}

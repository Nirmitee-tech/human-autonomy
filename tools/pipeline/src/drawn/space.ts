// The space in one body that a drawn nerve or lymph vessel may use: outside its bones and under its skin. `settle`
// moves a drawn curve the little it takes to keep to that space.
import { SkinBand, TUCK_FROM_M } from '../female-map.js';
import type { ObjMesh } from '../obj.js';
import { surfaces } from '../skin/surface.js';
import { add, dist, scale, sub, type Vec3 } from '../skin/vec.js';
import type { Curve } from './curve.js';

/** The least room between a drawn tube and a bone, and between it and the skin (metres). */
export const BONE_GAP_M = 0.0006;
export const SKIN_GAP_M = 0.0015;

interface Bone {
  name: string;
  mesh: ObjMesh;
  min: Vec3;
  max: Vec3;
  /** Built when something first comes near. */
  band?: SkinBand;
}

/** The skin mesh's outward surfaces alone: his skin is a shell whose inner wall would make its inside hollow. */
export function outerSkin(mesh: ObjMesh): ObjMesh {
  const s = surfaces(mesh);
  const indices: number[] = [];
  for (let t = 0; t < s.of.length; t++) if (s.outward[s.of[t]!] === 1) indices.push(...mesh.indices.subarray(t * 3, t * 3 + 3));
  return { ...mesh, indices: Uint32Array.from(indices) };
}

export interface SettleOptions {
  /** Bones the curve really runs through (a canal or foramen), by name: these do not push it. */
  inside?: readonly string[];
  /** Points this far from an end, by length, are not moved: they join another part (metres). */
  hold?: { start?: number; end?: number };
}

export class Space {
  private readonly bones: Bone[];
  private readonly skin: SkinBand;

  /** `bones` and `skin` (its outer surface) in glTF space, before the offset. */
  constructor(bones: Iterable<{ name: string; mesh: ObjMesh }>, skin: ObjMesh) {
    this.bones = [...bones].map(({ name, mesh }) => {
      const min: Vec3 = [Infinity, Infinity, Infinity];
      const max: Vec3 = [-Infinity, -Infinity, -Infinity];
      mesh.positions.forEach((v, i) => {
        const a = (i % 3) as 0 | 1 | 2;
        min[a] = Math.min(min[a], v);
        max[a] = Math.max(max[a], v);
      });
      return { name, mesh, min, max };
    });
    this.skin = new SkinBand([skin]);
  }

  private *near(p: Vec3, reach: number, except: readonly string[]): Generator<Bone & { band: SkinBand }> {
    for (const b of this.bones) {
      if ([0, 1, 2].some((a) => p[a]! < b.min[a]! - reach || p[a]! > b.max[a]! + reach) || except.includes(b.name)) continue;
      b.band ??= new SkinBand([b.mesh]);
      yield b as Bone & { band: SkinBand };
    }
  }

  /** The bone that `p` is inside, if any. */
  boneAt(p: Vec3, except: readonly string[] = []): string | undefined {
    for (const b of this.near(p, 0, except)) if (b.band.contains(p)) return b.name;
    return undefined;
  }

  underSkin(p: Vec3): boolean {
    return this.skin.contains(p);
  }

  /** How far `p` is under the skin (negative outside), looking at most 8 mm; Infinity when deeper. */
  depth(p: Vec3): number {
    const inside = this.skin.contains(p);
    const near = this.skin.nearest(p, !inside);
    return near ? (inside ? 1 : -1) * near.distance : Infinity;
  }

  /** The point `depth` under the skin nearest to `p`. */
  atDepth(p: Vec3, depth: number): Vec3 {
    const near = this.skin.nearest(p, true)!;
    const s = this.skin.contains(p) ? 1 : -1;
    if (near.distance < 1e-6) return p;
    return add(near.point, scale(sub(p, near.point), (s * depth) / near.distance));
  }

  /**
   * Where a tube of `radius` at `p` has room: `p` itself, or the nearest place clear of bone and under the skin. `spare`
   * is how far from there it could still move before that has to be asked again.
   */
  private fitted(p: Vec3, radius: number, inside: readonly string[]): { at: Vec3; spare: number } {
    const gap = radius + BONE_GAP_M;
    const room = radius + SKIN_GAP_M;
    let q = p;
    let spare = 0;
    for (let k = 0; k < 4; k++) {
      let moved = false;
      spare = TUCK_FROM_M - Math.max(gap, room);
      for (const b of this.near(q, TUCK_FROM_M, inside)) {
        const within = b.band.contains(q);
        const near = b.band.nearest(q, within);
        if (!near || near.distance < 1e-7) continue;
        if (!within && near.distance >= gap - 1e-7) {
          spare = Math.min(spare, near.distance - gap);
          continue;
        }
        q = add(near.point, scale(sub(q, near.point), ((within ? -1 : 1) * gap) / near.distance));
        moved = true;
      }
      const depth = this.depth(q);
      spare = Math.min(spare, depth - room);
      if (depth < room - 1e-7) {
        q = this.atDepth(q, room);
        moved = true;
      }
      if (!moved) return { at: q, spare: Math.max(0, spare) };
    }
    return { at: q, spare: 0 };
  }

  /** Where a tube of `radius` at `p` has room: `p` itself, or the nearest place clear of bone and under the skin. */
  free(p: Vec3, radius: number, inside: readonly string[] = []): Vec3 {
    return this.fitted(p, radius, inside).at;
  }

  /**
   * `c`, moved where it must be so that a tube of `radius` along it is clear of bone and under the skin. What moves is
   * smoothed along the curve, so a push does not leave a kink. Points are taken as they are: resample first.
   */
  settle(c: Curve, radius: number, { inside = [], hold = {} }: SettleOptions = {}): Vec3[] {
    const along: number[] = [0];
    for (let i = 1; i < c.length; i++) along.push(along[i - 1]! + dist(c[i - 1]!, c[i]!));
    const total = along.at(-1)!;
    const held = along.map((d) => d < (hold.start ?? 0) || total - d < (hold.end ?? 0));
    let move = c.map((): Vec3 => [0, 0, 0]);
    const known: ({ at: Vec3; spare: number } | undefined)[] = c.map(() => undefined);
    const push = () => {
      let any = false;
      move = move.map((m, i) => {
        if (held[i]) return m;
        const p = add(c[i]!, m);
        const k = known[i];
        if (k && dist(k.at, p) < k.spare) return m;
        const fit = this.fitted(p, radius, inside);
        known[i] = fit;
        if (dist(p, fit.at) > 1e-7) any = true;
        return sub(fit.at, c[i]!);
      });
      return any;
    };
    if (!push()) return c.map((p): Vec3 => [...p]);
    for (let round = 0; round < 6; round++) {
      for (let k = 0; k < 4; k++) {
        move = move.map((m, i) => {
          if (held[i]) return m;
          const mean = scale(add(move[Math.max(0, i - 1)]!, move[Math.min(move.length - 1, i + 1)]!), 0.5);
          return add(scale(m, 0.4), scale(mean, 0.6));
        });
      }
      push();
    }
    return c.map((p, i) => add(p, move[i]!));
  }
}

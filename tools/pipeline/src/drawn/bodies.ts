// The two bodies the nerves and lymph vessels are drawn in: their bones by name, their skin, and their spines.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sex } from '../../../../packages/human-body/src/core/types.js';
import { toYUpMeters } from '../coords.js';
import type { Curation } from '../curation.js';
import { carry, type BodyMap } from '../female-map.js';
import type { LayerPart } from '../layer-glb.js';
import { parseObj, type ObjMesh } from '../obj.js';
import { add, dist, scale, vertexAt, type Vec3 } from '../skin/vec.js';
import { cordLine, segmentAt } from './cord.js';
import type { Curve } from './curve.js';
import { drawIn, type Drawn, type DrawnSpec } from './draw.js';
import { centreline } from './centreline.js';
import { Guides } from './kit.js';
import { joined } from './shapes.js';
import { outerSkin, Space } from './space.js';
import { readSpine } from './spine.js';

/** One body, ready to be drawn in. */
export interface DrawnBody {
  guides: Guides;
  space: Space;
  /** The spinal cord's line. */
  cord: Curve;
}

function bonesOf(curation: Curation, parts: readonly LayerPart[]): Map<string, ObjMesh> {
  const names = new Map(curation.parts.map((p) => [p.id, p.name]));
  return new Map(parts.map((p) => [names.get(p.id)!, joined(p.meshes, p.id, names.get(p.id)!)]));
}

function bodyOf(sex: Sex, bones: ReadonlyMap<string, ObjMesh>, skin: ObjMesh, brainstem: Vec3, vessel: (name: string) => Curve, place: (his: Vec3) => Vec3): DrawnBody {
  const bone = (name: string): ObjMesh => {
    const mesh = bones.get(name);
    if (!mesh) throw new Error(`no bone named ${name}`);
    return mesh;
  };
  const spine = readSpine(bone, [...bones].filter(([name]) => /intervertebral disk/i.test(name)).map(([, mesh]) => mesh));
  const space = new Space([...bones].map(([name, mesh]) => ({ name, mesh })), skin);
  const lines = new Map<string, Curve>();
  const kept = (name: string): Curve => {
    let line = lines.get(name);
    if (!line) lines.set(name, (line = vessel(name)));
    return line;
  };
  return { guides: new Guides(sex, bone, kept, spine, place), space, cord: cordLine(brainstem, spine) };
}

/** The middle of the lower end of his medulla oblongata. */
function lowerEnd(medulla: ObjMesh): Vec3 {
  const P = medulla.positions;
  let low = Infinity;
  for (let v = 1; v < P.length; v += 3) low = Math.min(low, P[v]!);
  let sum: Vec3 = [0, 0, 0];
  let n = 0;
  for (let v = 0; v < P.length / 3; v++) {
    if (P[v * 3 + 1]! > low + 0.004) continue;
    sum = add(sum, vertexAt(P, v));
    n++;
  }
  return scale(sum, 1 / n);
}

/** What his body is read from: BodyParts3D's meshes, in glTF space before the offset. */
export interface HisSources {
  curation: Curation;
  skeleton: readonly LayerPart[];
  skin: ObjMesh;
  medulla: ObjMesh;
  /** His arteries and veins, by name. */
  vessels: readonly { name: string; maleMeshIds: readonly string[] }[];
  objDir: string;
}

/** About where his heart is: vessels run from it. */
const HEART: Vec3 = [0, 1.25, 0.1];

/** A vessel's middle line in his body, from its end nearest the heart. */
function hisVessel(from: HisSources): (name: string) => Curve {
  const meshIds = new Map(from.vessels.map((v) => [v.name, v.maleMeshIds]));
  return (name) => {
    const ids = meshIds.get(name);
    if (!ids?.length) throw new Error(`no vessel named ${name}`);
    const line = centreline(ids.map((id) => {
      const m = parseObj(readFileSync(join(from.objDir, `${id}.obj`), 'utf8'));
      return { ...m, positions: toYUpMeters(m.positions) };
    }));
    return dist(line.at(-1)!, HEART) < dist(line[0]!, HEART) ? line.reverse() : line;
  };
}

/** His body, from BodyParts3D. */
export function hisBody(from: HisSources): DrawnBody {
  return bodyOf('male', bonesOf(from.curation, from.skeleton), outerSkin(from.skin), lowerEnd(from.medulla), hisVessel(from), (p) => p);
}

/**
 * Her body: her own bones, skin and spine. Her vessels are his, carried onto her (female-layers.ts), as is every place
 * given in his body.
 */
export function herBody(from: HisSources, her: { skeleton: readonly LayerPart[]; skin: ObjMesh; map: BodyMap }): DrawnBody {
  const carried = (ps: readonly Vec3[]): Vec3[] => {
    const positions = Float32Array.from(ps.flat());
    const moved = carry(her.map, { positions, normals: new Float32Array(positions.length) }, [0, 0, 0], [0, 0, 0]).positions;
    return ps.map((_, i) => vertexAt(moved, i));
  };
  const his = hisVessel(from);
  return bodyOf('female', bonesOf(from.curation, her.skeleton), her.skin, carried([lowerEnd(from.medulla)])[0]!, (name) => carried(his(name)), (p) => carried([p])[0]!);
}

/** Draws `specs` in a body: each part's lines and nodes, by its label. */
export const drawBody = (specs: readonly DrawnSpec[], body: DrawnBody): Map<string, Drawn> =>
  drawIn(specs, body.guides, body.space, (segment) => segmentAt(body.cord, segment));

// The parts of the nervous and lymphatic layers that are not drawn: the spinal cord's segments and the palatine tonsils of
// HuBMAP's reference organs (CC BY 4.0), a man's and a woman's.
import { NodeIO } from '@gltf-transform/core';
import type { Sex } from '../../../../packages/human-body/src/core/types.js';
import type { SourceId } from '../fetch.js';
import { worldMesh } from '../lungs/hubmap.js';
import type { ObjMesh } from '../obj.js';
import { add, scale, sub, vertexAt, type Vec3 } from '../skin/vec.js';
import { SEGMENTS } from './cord.js';
import type { SideName } from './kit.js';

export const CORD_SOURCE: Record<Sex, SourceId> = { male: 'hubmap-cord-male', female: 'hubmap-cord-female' };
export const CORD_DATASET: Record<Sex, string> = { male: 'HuBMAP VH_M Spinal Cord v1.1', female: 'HuBMAP VH_F Spinal Cord v1.1' };
export const TONSIL_SOURCE: Record<Sex, Record<SideName, SourceId>> = {
  male: { right: 'hubmap-tonsil-male-right', left: 'hubmap-tonsil-male-left' },
  female: { right: 'hubmap-tonsil-female-right', left: 'hubmap-tonsil-female-left' },
};
export const TONSIL_DATASET: Record<Sex, string> = { male: 'HuBMAP VH_M Palatine Tonsil v1.2', female: 'HuBMAP VH_F Palatine Tonsil v1.2' };

const LETTER: Record<Sex, string> = { male: 'M', female: 'F' };
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const REGIONS: Readonly<Record<string, string>> = { T: 'thoracic', L: 'lumbar', S: 'sacral' };

/** HuBMAP's node for a spinal cord segment ("C1" to "S5"). */
export function cordNode(sex: Sex, segment: string): string {
  const n = Number(segment.slice(1));
  const start = `VH_${LETTER[sex]}_`;
  if (segment[0] === 'C') return `${start}${segment}_segment_of_cervical_spinal_cord`;
  // HuBMAP's spelling, in her file alone.
  const ordinal = sex === 'female' && segment === 'T8' ? 'eigth' : ORDINALS[n - 1]!;
  return `${start}${ordinal}_${REGIONS[segment[0]!]}_spinal_cord_segment`;
}
export const tonsilNode = (sex: Sex, side: SideName): string => `VH_${LETTER[sex]}_palatine_tonsil_${side === 'right' ? 'R' : 'L'}`;

/** She was modelled without a fifth sacral segment. */
export const HIS_SEGMENT_ALONE = 'S5';
export const segmentsOf = (sex: Sex): readonly string[] => (sex === 'male' ? SEGMENTS : SEGMENTS.filter((s) => s !== HIS_SEGMENT_ALONE));

/** The meshes of a reference organ's nodes, by node name, in its donor's own space (metres, Y-up). */
async function readNodes(glbPath: string): Promise<Map<string, ObjMesh>> {
  const doc = await new NodeIO().read(glbPath);
  return new Map(doc.getRoot().listNodes().filter((n) => n.getMesh()).map((n) => [n.getName(), worldMesh(n)]));
}

/** A donor's spinal cord, by segment. */
export async function readCord(glbPath: string, sex: Sex): Promise<Map<string, ObjMesh>> {
  const nodes = await readNodes(glbPath);
  const segments = segmentsOf(sex);
  if (nodes.size !== segments.length) throw new Error(`${glbPath}: ${nodes.size} segments, not ${segments.length}`);
  return new Map(segments.map((s) => {
    const mesh = nodes.get(cordNode(sex, s));
    if (!mesh) throw new Error(`${glbPath}: no node ${cordNode(sex, s)}`);
    return [s, mesh];
  }));
}

export async function readTonsil(glbPath: string, sex: Sex, side: SideName): Promise<ObjMesh> {
  const mesh = (await readNodes(glbPath)).get(tonsilNode(sex, side));
  if (!mesh) throw new Error(`${glbPath}: no node ${tonsilNode(sex, side)}`);
  return mesh;
}

/** Where his right tonsil lies (mm): between the arches of the palate, beside the back of the tongue. */
export const TONSIL_AT = [18, 1456, 109] as const;
/** The tonsils are made this much smaller, to the room there is between the muscles of our bodies' throats. */
export const TONSIL_SCALE = 0.68;

/** A tonsil made `TONSIL_SCALE` of its size, its middle at `at`. */
export function layTonsil(mesh: ObjMesh, at: Vec3): ObjMesh {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < mesh.positions.length; v++) {
    lo[v % 3] = Math.min(lo[v % 3]!, mesh.positions[v]!);
    hi[v % 3] = Math.max(hi[v % 3]!, mesh.positions[v]!);
  }
  const middle = scale(add(lo, hi), 0.5);
  const positions = new Float32Array(mesh.positions.length);
  for (let v = 0; v < positions.length; v += 3) positions.set(add(at, scale(sub(vertexAt(mesh.positions, v / 3), middle), TONSIL_SCALE)), v);
  return { ...mesh, positions };
}

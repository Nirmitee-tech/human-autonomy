// What the lung fit and the lung gates read from BodyParts3D (spec §9.4, ruling C21), defined once for the build gate
// and the tests: each side's segmental bronchial trees, the ribs, the heart walls and the diaphragm.
import type { Vec3 } from '../glb.js';
import { readPartMeshes } from '../layer-input.js';
import type { ObjMesh } from '../obj.js';
import type { LungCheckInput } from './checks.js';
import type { LungSide } from './hubmap.js';

/** A BodyParts3D segmental bronchial tree (the lingular trees included), by its FMA label. */
export const isSegmentalTree = (name: string) => /(segmental|lingular) bronchial tree$/i.test(name);
/** A rib: a skeleton part whose name has the word "rib". Costal cartilages are not ribs. */
export const isRib = (name: string) => /\brib\b/i.test(name);
/** The heart wall the lungs may not press into: the organs layer's parts with these FMA labels. */
export const HEART_WALLS = ['Wall of left atrium', 'Wall of right atrium', 'Wall of ventricle'] as const;
/** The diaphragm: this muscles-layer part (its mesh is FJ3131). */
export const DIAPHRAGM_PART = 'FMA13295';

/** The rows the inputs are picked from, in the shape of the layer lists (a proposal's parts, or the committed CSVs read). */
export interface LungSourceRows {
  /** The organs layer's parts: the segmental trees, with their lung's side, and the heart walls. */
  organs: readonly { name: string; side: string; maleMeshIds: readonly string[] }[];
  /** The muscles layer's parts: the diaphragm. */
  muscles: readonly { id: string; name: string; maleMeshIds: readonly string[] }[];
  /** The skeleton's parts: the ribs. */
  skeleton: readonly { name: string; maleMeshIds: readonly string[] }[];
}

export interface LungInputPart {
  name: string;
  meshIds: string[];
}

/** The parts the lungs are fitted to and checked against, in the order of their rows. */
export interface LungInputParts {
  /** Each side's segmental bronchial trees: the airway the lungs must hold, and the fit's targets (`AIRWAY_PAIRS`). */
  trees: (LungInputPart & { side: LungSide })[];
  ribs: LungInputPart[];
  /** The three heart walls, in `HEART_WALLS` order. */
  heart: LungInputPart[];
  diaphragm: LungInputPart;
}

const part = (r: { name: string; maleMeshIds: readonly string[] }): LungInputPart => ({ name: r.name, meshIds: [...r.maleMeshIds] });

/** Picks the lung inputs from the layers' rows; throws when one is missing, or a tree has no lung side. */
export function lungInputParts(rows: LungSourceRows): LungInputParts {
  const trees = rows.organs.filter((r) => isSegmentalTree(r.name)).map((r) => {
    if (r.side !== 'right' && r.side !== 'left') throw new Error(`lung inputs: ${r.name} has side ${r.side}, not its lung's`);
    return { ...part(r), side: r.side as LungSide };
  });
  for (const side of ['right', 'left'] as const) {
    if (!trees.some((t) => t.side === side)) throw new Error(`lung inputs: no ${side} segmental bronchial tree in the organs layer`);
  }
  const heart = HEART_WALLS.map((name) => {
    const found = rows.organs.filter((r) => r.name === name);
    if (found.length !== 1 || found[0]!.maleMeshIds.length === 0) throw new Error(`lung inputs: the organs layer needs one heart wall "${name}" with meshes`);
    return part(found[0]!);
  });
  const diaphragm = rows.muscles.find((r) => r.id === DIAPHRAGM_PART);
  if (!diaphragm?.maleMeshIds.length) throw new Error(`lung inputs: the muscles layer has no diaphragm ${DIAPHRAGM_PART} with meshes`);
  const ribs = rows.skeleton.filter((r) => isRib(r.name) && r.maleMeshIds.length > 0).map(part);
  if (ribs.length === 0) throw new Error('lung inputs: no ribs in the skeleton');
  return { trees, ribs, heart, diaphragm: part(diaphragm) };
}

/** Every BodyParts3D mesh the inputs read, once each, sorted. */
export function lungInputMeshIds(p: LungInputParts): string[] {
  const ids = [...p.trees, ...p.ribs, ...p.heart, p.diaphragm].flatMap((x) => x.meshIds);
  return [...new Set(ids)].sort();
}

const verticesOf = (meshes: ObjMesh[]): Vec3[] =>
  meshes.flatMap((m) => Array.from({ length: m.positions.length / 3 }, (_, i): Vec3 => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!]));

/**
 * Reads the inputs' meshes: the trees by FMA label (what `fitLungs` pairs), and the gate points, each side's airway
 * the vertices of its trees (glTF space, before the offset).
 */
export async function readLungInputs(objDir: string, p: LungInputParts): Promise<{ trees: Map<string, ObjMesh[]>; input: LungCheckInput }> {
  const read = async (parts: LungInputPart[]) => readPartMeshes(objDir, parts.flatMap((x) => x.meshIds));
  const trees = new Map<string, ObjMesh[]>();
  for (const t of p.trees) trees.set(t.name, await readPartMeshes(objDir, t.meshIds));
  const airway = { right: [] as Vec3[], left: [] as Vec3[] };
  for (const t of p.trees) airway[t.side].push(...verticesOf(trees.get(t.name)!));
  return {
    trees,
    input: { airway, ribs: verticesOf(await read(p.ribs)), heart: verticesOf(await read(p.heart)), diaphragm: verticesOf(await read([p.diaphragm])) },
  };
}

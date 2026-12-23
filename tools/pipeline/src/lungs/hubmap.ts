// HuBMAP's male lung (HRA 3D Reference Organ "Lung, Male" v1.4, source `hubmap-lung-male`), read in its own space
// (metres, Y-up, +x the body's left, +z anterior: the same axes as our glTF space). Its bronchopulmonary segment
// surfaces are open pieces that, with the lobe's hilum piece, tile one closed surface per lobe; they are merged into
// the five lobes (spec §9.4). The bronchi are read only to fit the lobes into our body: they are not shipped.
import { NodeIO, type Node } from '@gltf-transform/core';
import type { Vec3 } from '../glb.js';
import { mergeMeshes } from '../glb.js';
import type { ObjMesh } from '../obj.js';

/** FMA lobe id → the HuBMAP node whose children are the lobe's surfaces (Global Constraints). */
export const LOBE_NODES = {
  FMA7333: 'VH_M_lungs_R_upper_lobe',
  FMA7383: 'VH_M_lungs_R_middle_lobe',
  FMA7337: 'VH_M_lungs_R_lower_lobe',
  FMA7370: 'VH_M_lungs_L_upper_lobe',
  FMA7371: 'VH_M_lungs_L_lower_lobe',
} as const satisfies Readonly<Record<string, string>>;

export type LungSide = 'right' | 'left';

/** The side of a lobe id of `LOBE_NODES`. */
export function lobeSide(lobeId: string): LungSide {
  const node = (LOBE_NODES as Record<string, string>)[lobeId];
  if (!node) throw new Error(`${lobeId} is not a lobe of LOBE_NODES`);
  return node.startsWith('VH_M_lungs_R_') ? 'right' : 'left';
}

// The lung-level hilum pieces VH_M_hilum_R and VH_M_hilum_L are not read: each repeats its lobes' hilum pieces
// exactly (VH_M_hilum_R is VH_M_hilum_upper_R, _middle_R and _lower_R again, triangle for triangle), and every lobe
// keeps its own hilum piece (ruling C15).
const AIRWAY_ROOT = 'VH_M_tracheobronchial_tree';

export interface HubmapLung {
  /** By FMA lobe id, in `LOBE_NODES` order: the merged surfaces (the lobe node's children) and their node names. */
  lobes: Map<string, { mesh: ObjMesh; sourceIds: string[] }>;
  /** Every bronchus node under the tracheobronchial tree (cartilage excluded), by node name. */
  bronchi: Map<string, ObjMesh>;
}

/** Column-major 4×4 `m` applied to point `p`. */
function transformPoint(m: ArrayLike<number>, x: number, y: number, z: number): Vec3 {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

/** The inverse transpose of the upper 3×3 of column-major `m`, row-major: it carries normals. */
function normalMatrix(m: ArrayLike<number>): number[] {
  // a = the 3×3, row-major: a[r][c] = m[c * 4 + r].
  const a = [m[0]!, m[4]!, m[8]!, m[1]!, m[5]!, m[9]!, m[2]!, m[6]!, m[10]!];
  const cof = [
    a[4]! * a[8]! - a[5]! * a[7]!, a[5]! * a[6]! - a[3]! * a[8]!, a[3]! * a[7]! - a[4]! * a[6]!,
    a[2]! * a[7]! - a[1]! * a[8]!, a[0]! * a[8]! - a[2]! * a[6]!, a[1]! * a[6]! - a[0]! * a[7]!,
    a[1]! * a[5]! - a[2]! * a[4]!, a[2]! * a[3]! - a[0]! * a[5]!, a[0]! * a[4]! - a[1]! * a[3]!,
  ];
  // The cofactor matrix is det · (A⁻¹)ᵀ; normals are normalised later, so only det's sign matters.
  const det = a[0]! * cof[0]! + a[1]! * cof[1]! + a[2]! * cof[2]!;
  if (det === 0) throw new Error('a HuBMAP node has a singular world matrix');
  return cof.map((c) => c * Math.sign(det));
}

/** A node's own mesh in world space (all its triangle primitives), as an ObjMesh named after the node. */
export function worldMesh(node: Node, conceptId = ''): ObjMesh {
  const name = node.getName();
  const mesh = node.getMesh();
  if (!mesh) throw new Error(`${name}: no mesh`);
  const world = node.getWorldMatrix();
  const nm = normalMatrix(world);
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== 4) throw new Error(`${name}: a primitive is not a triangle list (mode ${prim.getMode()})`);
    const pos = prim.getAttribute('POSITION');
    const nor = prim.getAttribute('NORMAL');
    if (!pos || !nor) throw new Error(`${name}: a primitive has no ${pos ? 'NORMAL' : 'POSITION'}`);
    const base = positions.length / 3;
    const p: number[] = [];
    const n: number[] = [];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, p);
      nor.getElement(i, n);
      positions.push(...transformPoint(world, p[0]!, p[1]!, p[2]!));
      normals.push(nm[0]! * n[0]! + nm[1]! * n[1]! + nm[2]! * n[2]!, nm[3]! * n[0]! + nm[4]! * n[1]! + nm[5]! * n[2]!, nm[6]! * n[0]! + nm[7]! * n[1]! + nm[8]! * n[2]!);
    }
    const idx = prim.getIndices();
    const count = idx ? idx.getCount() : pos.getCount();
    for (let i = 0; i < count; i++) indices.push(base + (idx ? idx.getScalar(i) : i));
  }
  return { fileId: name, conceptId, name, positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

/** Several node meshes as one (normals unit length), named `name`. */
function merged(meshes: ObjMesh[], name: string, conceptId: string): ObjMesh {
  return { fileId: name, conceptId, name, ...mergeMeshes(meshes, [0, 0, 0]) };
}

function subtree(n: Node): Node[] {
  return [n, ...n.listChildren().flatMap(subtree)];
}

/** The lobes (merged surfaces) and bronchi of HuBMAP's male lung GLB, in its own space (metres). */
export async function readHubmapLung(glbPath: string): Promise<HubmapLung> {
  const doc = await new NodeIO().read(glbPath);
  const byName = new Map<string, Node>();
  for (const n of doc.getRoot().listNodes()) {
    if (byName.has(n.getName())) throw new Error(`${glbPath}: two nodes named ${n.getName()}`);
    byName.set(n.getName(), n);
  }
  const node = (name: string): Node => {
    const n = byName.get(name);
    if (!n) throw new Error(`${glbPath}: no node ${name}`);
    return n;
  };

  const lobes: HubmapLung['lobes'] = new Map();
  for (const [id, name] of Object.entries(LOBE_NODES)) {
    const children = node(name).listChildren();
    if (children.length === 0) throw new Error(`${name}: no surfaces`);
    lobes.set(id, { mesh: merged(children.map((c) => worldMesh(c)), name, id), sourceIds: children.map((c) => c.getName()) });
  }

  const bronchi = new Map<string, ObjMesh>();
  for (const n of subtree(node(AIRWAY_ROOT))) {
    if (n.getMesh() && !/cartilage/i.test(n.getName())) bronchi.set(n.getName(), worldMesh(n));
  }
  return { lobes, bronchi };
}

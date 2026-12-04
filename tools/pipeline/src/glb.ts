import { Document, getBounds, Logger, NodeIO } from '@gltf-transform/core';
import { KHRMeshQuantization } from '@gltf-transform/extensions';
import { quantize, simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import type { ObjMesh } from './obj.js';

export type Vec3 = [number, number, number];

export interface GlbPart {
  /** FMA ID; becomes both the node name and the mesh name. */
  id: string;
  /** Meshes in glTF space (metres, Y-up); merged into one primitive. */
  meshes: ObjMesh[];
}

export interface GlbOptions {
  /** Target fraction of triangles to keep (meshoptimizer stops earlier if `error` would be exceeded). */
  ratio: number;
  /** Maximum simplification error, relative to each part's size (0.002 = 0.2%). */
  error: number;
  /** Added to every position before anything else. */
  offset: Vec3;
}

/** Largest vertex count whose indices fit in uint16 without using 65535 (reserved by glTF). */
const MAX_UINT16_VERTICES = 65_535;

const io = () => new NodeIO().registerExtensions([KHRMeshQuantization]);

/** Concatenates meshes into one indexed triangle list, shifting positions by `offset` and normalising normals. */
export function mergeMeshes(meshes: ObjMesh[], offset: Vec3) {
  const vertexCount = meshes.reduce((n, m) => n + m.positions.length / 3, 0);
  const indexCount = meshes.reduce((n, m) => n + m.indices.length, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  let v = 0;
  let k = 0;
  for (const m of meshes) {
    if (m.normals.length !== m.positions.length) throw new Error(`${m.fileId}: normal count differs from vertex count`);
    for (let i = 0; i < m.positions.length; i += 3) {
      const o = v * 3 + i;
      for (let a = 0; a < 3; a++) positions[o + a] = m.positions[i + a]! + offset[a]!;
      const x = m.normals[i]!;
      const y = m.normals[i + 1]!;
      const z = m.normals[i + 2]!;
      const len = Math.hypot(x, y, z) || 1;
      normals[o] = x / len;
      normals[o + 1] = y / len;
      normals[o + 2] = z / len;
    }
    for (const i of m.indices) indices[k++] = i + v;
    v += m.positions.length / 3;
  }
  return { positions, normals, indices };
}

/**
 * Writes a GLB with one node per part (`node.name = mesh.name = part id`), each part's meshes merged
 * into one primitive, then weld → meshoptimizer simplify → quantize (positions int16, normals int8,
 * `KHR_mesh_quantization`). Indices are uint16 whenever a primitive has fewer than 65,536 vertices.
 * No materials, textures, Draco or meshopt compression.
 */
export async function buildGlb(parts: GlbPart[], opts: GlbOptions): Promise<Uint8Array> {
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);

  const seen = new Set<string>();
  for (const part of parts) {
    if (seen.has(part.id)) throw new Error(`${part.id}: duplicate part id`);
    seen.add(part.id);
    if (part.meshes.length === 0) throw new Error(`${part.id}: no meshes`);
    const { positions, normals, indices } = mergeMeshes(part.meshes, opts.offset);
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer));
    scene.addChild(doc.createNode(part.id).setMesh(doc.createMesh(part.id).addPrimitive(prim)));
  }

  await doc.transform(
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: opts.ratio, error: opts.error }),
    quantize({ pattern: /^(POSITION|NORMAL)$/, quantizePosition: 16, quantizeNormal: 8 }),
  );

  const nodes = doc.getRoot().listNodes();
  for (const part of parts) {
    const node = nodes.find((n) => n.getName() === part.id);
    const prims = node?.getMesh()?.listPrimitives() ?? [];
    if (prims.length !== 1 || !prims[0]!.getIndices()?.getCount()) {
      throw new Error(`${part.id}: simplification left no triangles`);
    }
  }
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const indices = prim.getIndices()!;
      const array = indices.getArray()!;
      if (prim.getAttribute('POSITION')!.getCount() <= MAX_UINT16_VERTICES && !(array instanceof Uint16Array)) {
        indices.setArray(new Uint16Array(array));
      }
    }
  }
  return io().writeBinary(doc);
}

export interface GlbBounds {
  min: Vec3;
  max: Vec3;
}

export interface GlbInfo {
  nodes: { name: string; triangles: number; vertices: number; bounds: GlbBounds }[];
  triangles: number;
  vertices: number;
  /** World-space bounds of the default scene. */
  bounds: GlbBounds;
}

/** Reads a GLB back and summarises it per node (world-space bounds include node transforms). */
export async function inspectGlb(bytes: Uint8Array): Promise<GlbInfo> {
  const root = (await io().readBinary(bytes)).getRoot();
  const nodes = root.listNodes().map((node) => {
    const prims = node.getMesh()?.listPrimitives() ?? [];
    return {
      name: node.getName(),
      triangles: prims.reduce((n, p) => n + (p.getIndices()?.getCount() ?? 0) / 3, 0),
      vertices: prims.reduce((n, p) => n + (p.getAttribute('POSITION')?.getCount() ?? 0), 0),
      bounds: getBounds(node) as GlbBounds,
    };
  });
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) throw new Error('GLB has no scene');
  return {
    nodes,
    triangles: nodes.reduce((n, x) => n + x.triangles, 0),
    vertices: nodes.reduce((n, x) => n + x.vertices, 0),
    bounds: getBounds(scene) as GlbBounds,
  };
}

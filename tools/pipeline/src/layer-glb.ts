import { Document, Logger, NodeIO } from '@gltf-transform/core';
import type { Node } from '@gltf-transform/core';
import { KHRMeshQuantization } from '@gltf-transform/extensions';
import { quantize, simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mergeMeshes } from './glb.js';
import type { GlbBounds, Vec3 } from './glb.js';
import type { ObjMesh } from './obj.js';

export type LayerId = 'skeleton' | 'skin' | 'muscles' | 'organs' | 'arteries' | 'veins';

/** One part of a layer: its meshes are in glTF space (metres, Y-up), before the offset. */
export interface LayerPart {
  id: string;
  meshes: ObjMesh[];
}

export interface LayerGlbOptions {
  layer: LayerId;
  ratio: number;
  error: number;
  offset: Vec3;
}

export interface LayerGlbPart {
  id: string;
  triangles: number;
  vertices: number;
  box: GlbBounds;
}

export interface LayerGlbInfo {
  layer: LayerId;
  parts: LayerGlbPart[];
  triangles: number;
  vertices: number;
  bounds: GlbBounds;
}

/** The node extras key and its shape (the package reads the same shape). */
export const LAYER_EXTRAS_KEY = 'humanBody';
export interface LayerExtras {
  formatVersion: 1;
  layer: LayerId;
  parts: string[];
  boxes: [number, number, number, number, number, number][];
}

const MAX_PARTS = 65_535;
const MAX_UINT16_VERTICES = 65_535;
const PART_ATTRIBUTE = '_PART';

const io = () => new NodeIO().registerExtensions([KHRMeshQuantization]);
const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * Writes one GLB for a whole layer: a single node and a single primitive (both named after the layer)
 * holding every part, with a per-vertex `_PART` index (UNSIGNED_SHORT, not normalised) and the part
 * table (ids and world boxes) in `node.extras.humanBody`. Each part is welded and simplified on its own
 * (never across parts); POSITION and NORMAL are quantised (int16, int8) only after merging.
 */
export async function buildLayerGlb(parts: LayerPart[], opts: LayerGlbOptions): Promise<Uint8Array> {
  if (parts.length > MAX_PARTS) throw new Error(`too many parts: ${parts.length} (max ${MAX_PARTS})`);
  const seen = new Set<string>();
  for (const part of parts) {
    if (seen.has(part.id)) throw new Error(`${part.id}: duplicate part id`);
    seen.add(part.id);
    if (part.meshes.length === 0) throw new Error(`${part.id}: no meshes`);
  }

  // Pass 1: per-part nodes, welded and simplified independently.
  const work = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const workBuffer = work.createBuffer();
  const workScene = work.createScene();
  work.getRoot().setDefaultScene(workScene);
  const nodes: Node[] = parts.map((part) => {
    const { positions, normals, indices } = mergeMeshes(part.meshes, opts.offset);
    const prim = work
      .createPrimitive()
      .setAttribute('POSITION', work.createAccessor().setType('VEC3').setArray(positions).setBuffer(workBuffer))
      .setAttribute('NORMAL', work.createAccessor().setType('VEC3').setArray(normals).setBuffer(workBuffer))
      .setIndices(work.createAccessor().setType('SCALAR').setArray(indices).setBuffer(workBuffer));
    const node = work.createNode(part.id).setMesh(work.createMesh(part.id).addPrimitive(prim));
    workScene.addChild(node);
    return node;
  });
  await work.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: opts.ratio, error: opts.error }));

  // Pass 2: read each part back and concatenate into one primitive.
  const simplified = parts.map((part, p) => {
    const prims = nodes[p]!.getMesh()?.listPrimitives() ?? [];
    if (prims.length !== 1 || !prims[0]!.getIndices()?.getCount()) {
      throw new Error(`${part.id}: simplification left no triangles`);
    }
    return {
      positions: prims[0]!.getAttribute('POSITION')!.getArray() as Float32Array,
      normals: prims[0]!.getAttribute('NORMAL')!.getArray() as Float32Array,
      indices: prims[0]!.getIndices()!.getArray()!,
    };
  });
  const vertexCount = simplified.reduce((n, s) => n + s.positions.length / 3, 0);
  const indexCount = simplified.reduce((n, s) => n + s.indices.length, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const partIndex = new Uint16Array(vertexCount);
  const indices = new Uint32Array(indexCount);
  const boxes: LayerExtras['boxes'] = [];
  let v = 0;
  let k = 0;
  simplified.forEach((s, p) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < s.positions.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        const x = s.positions[i + a]!;
        box[a] = Math.min(box[a]!, x);
        box[a + 3] = Math.max(box[a + 3]!, x);
      }
    }
    boxes.push(box.map(round4) as LayerExtras['boxes'][number]);
    positions.set(s.positions, v * 3);
    normals.set(s.normals, v * 3);
    const count = s.positions.length / 3;
    partIndex.fill(p, v, v + count);
    for (const i of s.indices) indices[k++] = i + v;
    v += count;
  });

  // Pass 3: the final document, with a single node, mesh and primitive.
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer))
    .setAttribute(PART_ATTRIBUTE, doc.createAccessor().setType('SCALAR').setArray(partIndex).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer));
  const extras: LayerExtras = { formatVersion: 1, layer: opts.layer, parts: parts.map((p) => p.id), boxes };
  scene.addChild(
    doc
      .createNode(opts.layer)
      .setMesh(doc.createMesh(opts.layer).addPrimitive(prim))
      .setExtras({ [LAYER_EXTRAS_KEY]: extras }),
  );
  await doc.transform(quantize({ pattern: /^(POSITION|NORMAL)$/, quantizePosition: 16, quantizeNormal: 8 }));

  const final = doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
  const finalIndices = final.getIndices()!;
  if (final.getAttribute('POSITION')!.getCount() <= MAX_UINT16_VERTICES) {
    finalIndices.setArray(new Uint16Array(finalIndices.getArray()!));
  }
  return io().writeBinary(doc);
}

/** Reads a layer GLB back; per-part counts come from `_PART`, boxes from the dequantised positions. */
export async function inspectLayerGlb(bytes: Uint8Array): Promise<LayerGlbInfo> {
  const root = (await io().readBinary(bytes)).getRoot();
  const node = root.listNodes()[0];
  const prim = node?.getMesh()?.listPrimitives()[0];
  if (!node || !prim) throw new Error('layer GLB has no node with a mesh');
  const extras = (node.getExtras() as Record<string, LayerExtras | undefined>)[LAYER_EXTRAS_KEY];
  if (!extras) throw new Error(`layer GLB node has no ${LAYER_EXTRAS_KEY} extras`);
  const position = prim.getAttribute('POSITION')!;
  const partAttr = prim.getAttribute(PART_ATTRIBUTE);
  if (!partAttr) throw new Error(`layer GLB has no ${PART_ATTRIBUTE} attribute`);
  const index = prim.getIndices()!.getArray()!;
  const m = node.getWorldMatrix();

  const parts: LayerGlbPart[] = extras.parts.map((id) => ({
    id,
    triangles: 0,
    vertices: 0,
    box: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
  }));
  const el = [0, 0, 0];
  const bounds: GlbBounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < position.getCount(); i++) {
    position.getElement(i, el);
    const part = parts[partAttr.getScalar(i)]!;
    part.vertices++;
    for (let a = 0; a < 3; a++) {
      // Column-major affine transform of the dequantised position.
      const w = m[a]! * el[0]! + m[a + 4]! * el[1]! + m[a + 8]! * el[2]! + m[a + 12]!;
      part.box.min[a] = Math.min(part.box.min[a]!, w);
      part.box.max[a] = Math.max(part.box.max[a]!, w);
      bounds.min[a] = Math.min(bounds.min[a]!, w);
      bounds.max[a] = Math.max(bounds.max[a]!, w);
    }
  }
  for (let t = 0; t < index.length; t += 3) parts[partAttr.getScalar(index[t]!)]!.triangles++;
  return {
    layer: extras.layer,
    parts,
    triangles: index.length / 3,
    vertices: position.getCount(),
    bounds,
  };
}

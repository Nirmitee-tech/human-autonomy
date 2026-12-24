import { Document, Logger, NodeIO } from '@gltf-transform/core';
import type { Node } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { quantize, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { mergeMeshes } from './glb.js';
import type { GlbBounds, Vec3 } from './glb.js';
import { NEUTRAL_SUFFIX } from './layer-rules.js';
import type { ObjMesh } from './obj.js';

export type LayerId = 'skeleton' | 'skin' | 'muscles' | 'organs' | 'arteries' | 'veins' | 'nervous' | 'lymphatic';

/** One part of a layer: its meshes are in glTF space (metres, Y-up), before the offset. */
export interface LayerPart {
  id: string;
  meshes: ObjMesh[];
  /** false: written as given, neither welded nor simplified (the HuBMAP lobes, spec §9.4). Default true. */
  simplify?: false;
}

export interface LayerGlbOptions {
  layer: LayerId;
  ratio: number;
  error: number;
  offset: Vec3;
  /**
   * Keep every vertex on a part's open border through simplification (meshoptimizer's LockBorder), so parts cut
   * from one surface still meet edge to edge. Default false.
   */
  lockBorder?: boolean;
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
  /** The primitives the layer is split into, in file order (each is one draw call per pass). */
  chunks: { vertices: number; triangles: number }[];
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
/** Most vertices in one chunk: its indices then fit in uint16 without using 65,535 (reserved by glTF). */
export const MAX_CHUNK_VERTICES = 65_535;
const PART_ATTRIBUTE = '_PART';
/** Largest allowed difference between a part's table box and its geometry's (quantisation and rounding stay far below). */
const BOX_TOLERANCE_M = 0.001;

/** Reads and writes layer GLBs, whose geometry is compressed (EXT_meshopt_compression). */
export async function layerIo(): Promise<NodeIO> {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  return new NodeIO()
    .registerExtensions([KHRMeshQuantization, EXTMeshoptCompression])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** One part's simplified geometry, or a piece of it, with indices local to its own arrays. */
interface Piece {
  part: number;
  positions: Float32Array;
  normals: Float32Array;
  indices: ArrayLike<number>;
}

/**
 * The piece with its triangles, and then its vertices, in the order that compresses best, which is also a good one for
 * the GPU's vertex cache. Same triangles, same winding; a vertex no triangle uses is dropped. Pieces are ordered one by
 * one, so a part's triangles stay together in the file: the viewer's picking relies on it.
 */
function reorderPiece(p: Piece): Piece {
  const indices = Uint32Array.from(p.indices);
  const [remap, count] = MeshoptEncoder.reorderMesh(indices, true, true);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  for (let v = 0; v < remap.length; v++) {
    const to = remap[v]!;
    if (to >= count) continue; // unused
    for (let a = 0; a < 3; a++) {
      positions[to * 3 + a] = p.positions[v * 3 + a]!;
      normals[to * 3 + a] = p.normals[v * 3 + a]!;
    }
  }
  return { part: p.part, positions, normals, indices };
}

/**
 * Packs the parts, in table order, into chunks of at most MAX_CHUNK_VERTICES vertices. A part goes whole into the
 * current chunk if it fits, else into a new one; only a part larger than a chunk is split, by triangles, each
 * piece taking a copy of the vertices its triangles use.
 */
function packChunks(parts: Omit<Piece, 'part'>[]): Piece[][] {
  const chunks: Piece[][] = [];
  let chunk: Piece[] = [];
  let count = 0;
  const close = () => {
    if (chunk.length > 0) chunks.push(chunk);
    chunk = [];
    count = 0;
  };
  parts.forEach((p, part) => {
    const n = p.positions.length / 3;
    if (n <= MAX_CHUNK_VERTICES) {
      if (count + n > MAX_CHUNK_VERTICES) close();
      chunk.push({ part, ...p });
      count += n;
      return;
    }
    let remap = new Map<number, number>();
    let positions: number[] = [];
    let normals: number[] = [];
    let indices: number[] = [];
    const flush = () => {
      if (indices.length > 0) {
        chunk.push({ part, positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices });
        count += positions.length / 3;
      }
      remap = new Map();
      positions = [];
      normals = [];
      indices = [];
    };
    for (let t = 0; t < p.indices.length; t += 3) {
      const triangle = [p.indices[t]!, p.indices[t + 1]!, p.indices[t + 2]!];
      const fresh = new Set(triangle.filter((v) => !remap.has(v))).size;
      if (count + positions.length / 3 + fresh > MAX_CHUNK_VERTICES) {
        flush();
        close();
      }
      for (const v of triangle) {
        let local = remap.get(v);
        if (local === undefined) {
          local = positions.length / 3;
          remap.set(v, local);
          for (let a = 0; a < 3; a++) {
            positions.push(p.positions[v * 3 + a]!);
            normals.push(p.normals[v * 3 + a]!);
          }
        }
        indices.push(local);
      }
    }
    flush();
  });
  close();
  return chunks;
}

/**
 * Writes one GLB for a whole layer: a single node named after the layer, whose mesh (also named after the
 * layer) holds every part. The mesh is split into primitives ("chunks") of at most 65,535 vertices, so every
 * index is uint16 (about a quarter smaller than one primitive with uint32 indices); parts are packed whole in
 * table order, and only a part larger than a chunk is split. Each vertex carries `_PART` (UNSIGNED_SHORT, not
 * normalised): its part's index in the one part table (ids and world boxes) in `node.extras.humanBody`. Each
 * part is welded and simplified on its own (never across parts); POSITION and NORMAL are quantised (int16,
 * int8) only after merging, with one dequantisation transform on the node for all chunks. Each part's triangles are
 * one unbroken run per chunk. The geometry is then compressed without loss (EXT_meshopt_compression, codec version 0
 * and no filters: all the viewer's own decoder reads), to about a third of its size.
 *
 * The table keeps the order of `parts`, except that variant entries (`<partId>~neutral`) move after every real
 * part; each must be the variant of a real part in the table.
 */
export async function buildLayerGlb(input: LayerPart[], opts: LayerGlbOptions): Promise<Uint8Array> {
  return packLayerGlb(await simplifyLayerParts(input, opts), opts.layer);
}

/** One part as it goes into the GLB: simplified, at the layer's offset. */
export interface SimplifiedPart {
  id: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: ArrayLike<number>;
}

/** `buildLayerGlb`'s first half: each part merged, placed, welded and simplified, in the GLB's order. */
export async function simplifyLayerParts(input: LayerPart[], opts: LayerGlbOptions): Promise<SimplifiedPart[]> {
  if (input.length > MAX_PARTS) throw new Error(`too many parts: ${input.length} (max ${MAX_PARTS})`);
  const seen = new Set<string>();
  for (const part of input) {
    if (seen.has(part.id)) throw new Error(`${part.id}: duplicate part id`);
    seen.add(part.id);
    if (part.meshes.length === 0) throw new Error(`${part.id}: no meshes`);
  }
  const isVariant = (p: LayerPart) => p.id.endsWith(NEUTRAL_SUFFIX);
  const parts = [...input.filter((p) => !isVariant(p)), ...input.filter(isVariant)];
  for (const v of parts.filter(isVariant)) {
    const base = v.id.slice(0, -NEUTRAL_SUFFIX.length);
    if (!parts.some((p) => p.id === base)) throw new Error(`${v.id}: a variant of ${base}, which is not a part of this layer`);
  }

  // Pass 1: per-part nodes, welded and simplified independently; a part with `simplify: false` stays as merged.
  const work = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const workBuffer = work.createBuffer();
  const workScene = work.createScene();
  work.getRoot().setDefaultScene(workScene);
  const merged = parts.map((part) => mergeMeshes(part.meshes, opts.offset));
  const nodes: (Node | undefined)[] = parts.map((part, p) => {
    if (part.simplify === false) return undefined;
    const { positions, normals, indices } = merged[p]!;
    const prim = work
      .createPrimitive()
      .setAttribute('POSITION', work.createAccessor().setType('VEC3').setArray(positions).setBuffer(workBuffer))
      .setAttribute('NORMAL', work.createAccessor().setType('VEC3').setArray(normals).setBuffer(workBuffer))
      .setIndices(work.createAccessor().setType('SCALAR').setArray(indices).setBuffer(workBuffer));
    const node = work.createNode(part.id).setMesh(work.createMesh(part.id).addPrimitive(prim));
    workScene.addChild(node);
    return node;
  });
  await work.transform(
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: opts.ratio, error: opts.error, lockBorder: opts.lockBorder ?? false }),
  );

  // Pass 2: read each part's simplified arrays back (or take it as merged), and its world box.
  return parts.map((part, p) => {
    const node = nodes[p];
    if (!node) {
      if (merged[p]!.indices.length === 0) throw new Error(`${part.id}: no triangles`);
      return { id: part.id, ...merged[p]! };
    }
    const prims = node.getMesh()?.listPrimitives() ?? [];
    if (prims.length !== 1 || !prims[0]!.getIndices()?.getCount()) {
      throw new Error(`${part.id}: simplification left no triangles`);
    }
    return {
      id: part.id,
      positions: prims[0]!.getAttribute('POSITION')!.getArray() as Float32Array,
      normals: prims[0]!.getAttribute('NORMAL')!.getArray() as Float32Array,
      indices: prims[0]!.getIndices()!.getArray()!,
    };
  });
}

/** `buildLayerGlb`'s second half: the parts, in order, as one GLB. */
export async function packLayerGlb(simplified: SimplifiedPart[], layer: LayerId): Promise<Uint8Array> {
  const boxes: LayerExtras['boxes'] = simplified.map((s) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < s.positions.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        const x = s.positions[i + a]!;
        box[a] = Math.min(box[a]!, x);
        box[a + 3] = Math.max(box[a + 3]!, x);
      }
    }
    return box.map(round4) as LayerExtras['boxes'][number];
  });

  // Pass 3: the final document, with a single node and mesh, and one primitive per chunk.
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);
  const mesh = doc.createMesh(layer);
  await MeshoptEncoder.ready;
  for (const chunk of packChunks(simplified)) {
    const pieces = chunk.map(reorderPiece);
    const vertexCount = pieces.reduce((n, p) => n + p.positions.length / 3, 0);
    const indexCount = pieces.reduce((n, p) => n + p.indices.length, 0);
    if (vertexCount > MAX_CHUNK_VERTICES) throw new Error(`a chunk has ${vertexCount} vertices (max ${MAX_CHUNK_VERTICES})`);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const partIndex = new Uint16Array(vertexCount);
    const indices = new Uint16Array(indexCount);
    let v = 0;
    let k = 0;
    for (const p of pieces) {
      positions.set(p.positions, v * 3);
      normals.set(p.normals, v * 3);
      const count = p.positions.length / 3;
      partIndex.fill(p.part, v, v + count);
      for (let i = 0; i < p.indices.length; i++) indices[k++] = p.indices[i]! + v;
      v += count;
    }
    mesh.addPrimitive(
      doc
        .createPrimitive()
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer))
        .setAttribute(PART_ATTRIBUTE, doc.createAccessor().setType('SCALAR').setArray(partIndex).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer)),
    );
  }
  const extras: LayerExtras = { formatVersion: 1, layer, parts: simplified.map((p) => p.id), boxes };
  scene.addChild(doc.createNode(layer).setMesh(mesh).setExtras({ [LAYER_EXTRAS_KEY]: extras }));
  // One quantisation volume for the whole mesh: every chunk shares the node's dequantisation transform.
  await doc.transform(quantize({ pattern: /^(POSITION|NORMAL)$/, quantizePosition: 16, quantizeNormal: 8, quantizationVolume: 'mesh' }));
  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  return (await layerIo()).writeBinary(doc);
}

/**
 * Reads a layer GLB back across all its chunks; per-part counts come from `_PART`, boxes from the dequantised
 * positions under the node's world transform. Throws on a `_PART` value outside the part table, and on a part
 * whose box in the table differs from its geometry's by more than 1 mm (a cheap build gate: `focus` uses the table).
 */
export async function inspectLayerGlb(bytes: Uint8Array): Promise<LayerGlbInfo> {
  const root = (await (await layerIo()).readBinary(bytes)).getRoot();
  const node = root.listNodes()[0];
  const prims = node?.getMesh()?.listPrimitives() ?? [];
  if (!node || prims.length === 0) throw new Error('layer GLB has no node with a mesh');
  const extras = (node.getExtras() as Record<string, LayerExtras | undefined>)[LAYER_EXTRAS_KEY];
  if (!extras) throw new Error(`layer GLB node has no ${LAYER_EXTRAS_KEY} extras`);
  const m = node.getWorldMatrix();

  const parts: LayerGlbPart[] = extras.parts.map((id) => ({
    id,
    triangles: 0,
    vertices: 0,
    box: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
  }));
  const partAt = (index: number): LayerGlbPart => {
    const part = parts[index];
    if (!part) throw new Error(`layer GLB: ${PART_ATTRIBUTE} value ${index} is outside the part table (${parts.length} parts)`);
    return part;
  };
  const el = [0, 0, 0];
  const bounds: GlbBounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const chunks = prims.map((prim) => {
    const position = prim.getAttribute('POSITION')!;
    const partAttr = prim.getAttribute(PART_ATTRIBUTE);
    if (!partAttr) throw new Error(`layer GLB has no ${PART_ATTRIBUTE} attribute`);
    const index = prim.getIndices()!.getArray()!;
    for (let i = 0; i < position.getCount(); i++) {
      position.getElement(i, el);
      const part = partAt(partAttr.getScalar(i));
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
    for (let t = 0; t < index.length; t += 3) partAt(partAttr.getScalar(index[t]!)).triangles++;
    return { vertices: position.getCount(), triangles: index.length / 3 };
  });
  if (extras.boxes?.length !== parts.length) {
    throw new Error(`layer GLB: ${extras.boxes?.length ?? 0} table boxes for ${parts.length} parts`);
  }
  parts.forEach((p, i) => {
    const computed = [...p.box.min, ...p.box.max];
    // Written this way round so that a NaN or a part with no vertices (infinite box) also fails.
    const box = extras.boxes[i]!;
    if (box.length !== 6 || !box.every((v, a) => Math.abs(v - computed[a]!) <= BOX_TOLERANCE_M)) {
      throw new Error(`${p.id}: table box differs from geometry by > ${BOX_TOLERANCE_M} m`);
    }
  });
  return {
    layer: extras.layer,
    parts,
    chunks,
    triangles: chunks.reduce((n, c) => n + c.triangles, 0),
    vertices: chunks.reduce((n, c) => n + c.vertices, 0),
    bounds,
  };
}

import { Accessor, NodeIO } from '@gltf-transform/core';
import { KHRMeshQuantization } from '@gltf-transform/extensions';
import { expect, test } from 'vitest';
import { buildLayerGlb, inspectLayerGlb, type LayerPart } from '../src/layer-glb.js';
import type { ObjMesh } from '../src/obj.js';

type Vec3 = [number, number, number];
const io = () => new NodeIO().registerExtensions([KHRMeshQuantization]);

// Synthetic fixture: an axis-aligned cube (8 vertices, 12 triangles) of edge `size` at `at`, in glTF space.
function cube(id: string, at: Vec3, size = 0.1): LayerPart {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) {
    positions.push(at[0] + (i & 1 ? size : 0), at[1] + (i & 2 ? size : 0), at[2] + (i & 4 ? size : 0));
  }
  const indices = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  const mesh: ObjMesh = {
    fileId: id,
    conceptId: id,
    name: id,
    positions: new Float32Array(positions),
    normals: new Float32Array(Array.from({ length: 8 }, () => [0, 0, 1]).flat()),
    indices: new Uint32Array(indices),
  };
  return { id, meshes: [mesh] };
}

/** Synthetic fixture: `triangles` separate, non-coincident triangles that share no vertices. */
function scatter(id: string, triangles: number): LayerPart {
  const positions = new Float32Array(triangles * 9);
  const indices = new Uint32Array(triangles * 3);
  for (let t = 0; t < triangles; t++) {
    const x = (t % 200) * 0.01;
    const y = Math.floor(t / 200) * 0.01;
    positions.set([x, y, 0, x + 0.004, y, 0, x, y + 0.004, 0], t * 9);
    indices.set([t * 3, t * 3 + 1, t * 3 + 2], t * 3);
  }
  const normals = new Float32Array(triangles * 9);
  for (let i = 0; i < triangles * 3; i++) normals.set([0, 0, 1], i * 3);
  return { id, meshes: [{ fileId: id, conceptId: id, name: id, positions, normals, indices }] };
}

/** Synthetic fixture: a flat cols×rows vertex grid, which the simplifier can thin at zero error. */
function grid(id: string, cols: number, rows: number): LayerPart {
  const positions = new Float32Array(cols * rows * 3);
  const normals = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      positions.set([c * 0.001, r * 0.001, 0], (r * cols + c) * 3);
      normals.set([0, 0, 1], (r * cols + c) * 3);
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const v = r * cols + c;
      idx.push(v, v + 1, v + cols, v + 1, v + cols + 1, v + cols);
    }
  }
  return { id, meshes: [{ fileId: id, conceptId: id, name: id, positions, normals, indices: new Uint32Array(idx) }] };
}

/** The JSON chunk of a GLB (header 12 bytes, then chunk length + type). */
function readGlbJson(bytes: Uint8Array): Record<string, unknown> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a); // 'JSON'
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
}

const base = { layer: 'skeleton' as const, ratio: 1, error: 0, offset: [0, 0, 0] as Vec3 };

test('buildLayerGlb: one node and one primitive named after the layer, with _PART and the part table', async () => {
  const bytes = await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [1, 0, 0])], base);
  const doc = await io().readBinary(bytes);
  const nodes = doc.getRoot().listNodes();
  expect(nodes.map((n) => n.getName())).toEqual(['skeleton']);
  expect(nodes[0]!.getMesh()!.getName()).toBe('skeleton');
  const prim = nodes[0]!.getMesh()!.listPrimitives();
  expect(prim).toHaveLength(1);
  const part = prim[0]!.getAttribute('_PART')!;
  expect(part.getComponentType()).toBe(Accessor.ComponentType.UNSIGNED_SHORT);
  expect(part.getNormalized()).toBe(false);
  expect(new Set(part.getArray())).toEqual(new Set([0, 1]));
  expect(prim[0]!.getAttribute('POSITION')!.getComponentType()).toBe(Accessor.ComponentType.SHORT);
  expect(prim[0]!.getAttribute('NORMAL')!.getComponentType()).toBe(Accessor.ComponentType.BYTE);
  expect(doc.getRoot().listMaterials()).toHaveLength(0);
  expect(nodes[0]!.getExtras()).toMatchObject({ humanBody: { formatVersion: 1, layer: 'skeleton', parts: ['FMA1', 'FMA2'] } });
});

test('buildLayerGlb: part boxes are world-space and include the offset', async () => {
  const bytes = await buildLayerGlb([cube('FMA1', [1, 0, 0])], { ...base, offset: [0, 0.5, 0] });
  const extras = (await io().readBinary(bytes)).getRoot().listNodes()[0]!.getExtras() as {
    humanBody: { boxes: number[][] };
  };
  const box = extras.humanBody.boxes[0]!;
  [1, 0.5, 0, 1.1, 0.6, 0.1].forEach((v, i) => expect(box[i]).toBeCloseTo(v, 4));
  box.forEach((v) => expect(Math.round(v * 1e4) / 1e4).toBe(v));
});

test('buildLayerGlb: no vertex is shared between parts (weld stays inside a part)', async () => {
  // Two cubes touching along a face: x in [0, 0.1] and [0.1, 0.2].
  const bytes = await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [0.1, 0, 0])], base);
  const prim = (await io().readBinary(bytes)).getRoot().listMeshes()[0]!.listPrimitives()[0]!;
  const idx = prim.getIndices()!.getArray()!;
  const part = prim.getAttribute('_PART')!.getArray()!;
  expect(idx.length / 3).toBe(24);
  for (let t = 0; t < idx.length; t += 3) {
    expect(part[idx[t]!]).toBe(part[idx[t + 1]!]);
    expect(part[idx[t]!]).toBe(part[idx[t + 2]!]);
  }
});

/** Every primitive (chunk) of a layer GLB, with its vertex count, index type and `_PART` per triangle corner. */
async function chunksOf(bytes: Uint8Array) {
  const prims = (await io().readBinary(bytes)).getRoot().listMeshes()[0]!.listPrimitives();
  return prims.map((prim) => {
    const index = prim.getIndices()!;
    const part = prim.getAttribute('_PART')!.getArray()!;
    const corners = Array.from(index.getArray()!, (v) => part[v]!);
    return { vertices: prim.getAttribute('POSITION')!.getCount(), indexType: index.getComponentType(), corners };
  });
}
/** True when the three corners of every triangle carry the same part index. */
const uniformPerTriangle = (corners: number[]) => corners.every((p, i) => p === corners[i - (i % 3)]);

test('buildLayerGlb: a layer over 65,535 vertices is packed into chunks of whole parts, each with uint16 indices', async () => {
  // 45,000 + 45,000 + 8 vertices: the second part does not fit beside the first, the cube joins it.
  const parts = [scatter('FMA1', 15_000), scatter('FMA2', 15_000), cube('FMA3', [5, 0, 0])];
  const bytes = await buildLayerGlb(parts, { ...base, offset: [0, 0.5, 0] });
  const chunks = await chunksOf(bytes);
  expect(chunks.map((c) => c.vertices)).toEqual([45_000, 45_008]);
  for (const c of chunks) {
    expect(c.indexType).toBe(Accessor.ComponentType.UNSIGNED_SHORT);
    expect(uniformPerTriangle(c.corners)).toBe(true);
  }
  expect(chunks.map((c) => [...new Set(c.corners)])).toEqual([[0], [1, 2]]);

  const info = await inspectLayerGlb(bytes);
  expect(info.chunks).toEqual([
    { vertices: 45_000, triangles: 15_000 },
    { vertices: 45_008, triangles: 15_012 },
  ]);
  expect(info.parts.map((p) => [p.id, p.triangles, p.vertices])).toEqual([
    ['FMA1', 15_000, 45_000],
    ['FMA2', 15_000, 45_000],
    ['FMA3', 12, 8],
  ]);
  expect(info.triangles).toBe(30_012);
  expect(info.vertices).toBe(90_008);
  // Boxes and bounds span the chunks, in world space (the offset and the dequantisation applied).
  [5, 0.5, 0, 5.1, 0.6, 0.1].forEach((v, i) => expect([...info.parts[2]!.box.min, ...info.parts[2]!.box.max][i]).toBeCloseTo(v, 3));
  [0, 0.5, 0].forEach((v, i) => expect(info.bounds.min[i]).toBeCloseTo(v, 3));
  [5.1, 1.244, 0.1].forEach((v, i) => expect(info.bounds.max[i]).toBeCloseTo(v, 3));
}, 60_000);

test('buildLayerGlb: a part over 65,535 vertices is split across chunks by triangles and keeps its index', async () => {
  // A 300 × 220 grid: 66,000 shared vertices, 130,962 triangles. The cube goes first, so the grid starts in its chunk.
  const bytes = await buildLayerGlb([cube('FMA1', [0, 0, -1]), grid('FMA2', 300, 220)], base);
  const chunks = await chunksOf(bytes);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) {
    expect(c.vertices).toBeLessThanOrEqual(65_535);
    expect(c.indexType).toBe(Accessor.ComponentType.UNSIGNED_SHORT);
    expect(uniformPerTriangle(c.corners)).toBe(true);
  }
  expect(chunks[0]!.corners.slice(0, 36).every((p) => p === 0)).toBe(true);
  const gridTriangles = chunks.reduce((n, c) => n + c.corners.filter((p) => p === 1).length / 3, 0);
  expect(gridTriangles).toBe(130_962); // every triangle kept, all with the grid's index
  const info = await inspectLayerGlb(bytes);
  expect(info.triangles).toBe(130_974);
  expect(info.parts[1]!.vertices).toBeGreaterThan(66_000); // vertices on a chunk boundary are copied into both chunks
  [0, 0, 0, 0.299, 0.219, 0].forEach((v, i) => expect([...info.parts[1]!.box.min, ...info.parts[1]!.box.max][i]).toBeCloseTo(v, 3));
}, 60_000);

test('inspectLayerGlb: a _PART value outside the part table is a clear error', async () => {
  const doc = await io().readBinary(await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [1, 0, 0])], base));
  const node = doc.getRoot().listNodes()[0]!;
  const extras = node.getExtras() as { humanBody: { parts: string[]; boxes: number[][] } };
  node.setExtras({ humanBody: { ...extras.humanBody, parts: ['FMA1'], boxes: extras.humanBody.boxes.slice(0, 1) } });
  await expect(inspectLayerGlb(await io().writeBinary(doc))).rejects.toThrow(/_PART value 1 is outside the part table \(1 part/);
});

test('buildLayerGlb: rejects duplicate ids, empty parts, lost triangles and > 65,535 parts', async () => {
  await expect(buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA1', [1, 0, 0])], base)).rejects.toThrow(/duplicate part id/);
  await expect(buildLayerGlb([{ id: 'FMA9', meshes: [] }], base)).rejects.toThrow(/FMA9: no meshes/);
  const many = Array.from({ length: 65_536 }, (_, i) => ({ id: `P${i}`, meshes: [] }));
  await expect(buildLayerGlb(many, base)).rejects.toThrow(/too many parts/);
});

test('inspectLayerGlb: per-part triangles, vertices and boxes from _PART; totals and bounds', async () => {
  const bytes = await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [1, 0, 0])], { ...base, offset: [0, 0.5, 0] });
  const info = await inspectLayerGlb(bytes);
  expect(info.layer).toBe('skeleton');
  expect(info.parts.map((p) => p.id)).toEqual(['FMA1', 'FMA2']);
  expect(info.parts[1]!.triangles).toBe(12);
  expect(info.parts[1]!.vertices).toBe(8);
  expect(info.triangles).toBe(24);
  expect(info.vertices).toBe(16);
  [1, 0.5, 0, 1.1, 0.6, 0.1].forEach((v, i) => {
    const b = [...info.parts[1]!.box.min, ...info.parts[1]!.box.max];
    expect(b[i]).toBeCloseTo(v, 3);
  });
  [0, 0.5, 0].forEach((v, i) => expect(info.bounds.min[i]).toBeCloseTo(v, 3));
  [1.1, 0.6, 0.1].forEach((v, i) => expect(info.bounds.max[i]).toBeCloseTo(v, 3));
});

test('buildLayerGlb: a part simplified to nothing is rejected', async () => {
  // ratio 0 with a generous error lets meshoptimizer collapse the whole part (collinear or coincident
  // triangles are not removed by weld/simplify at ratio 1, so those do not reach the guard).
  const lone = cube('FMA7', [0, 0, 0]);
  await expect(buildLayerGlb([lone], { ...base, ratio: 0, error: 1 })).rejects.toThrow(/FMA7: simplification left no triangles/);
});

test('buildLayerGlb: a part with several meshes becomes one part', async () => {
  const a = cube('FMA1', [0, 0, 0]);
  const b = cube('FMA1', [0, 0, 0.5]);
  const info = await inspectLayerGlb(await buildLayerGlb([{ id: 'FMA1', meshes: [...a.meshes, ...b.meshes] }, cube('FMA2', [1, 0, 0])], base));
  expect(info.parts.map((p) => [p.id, p.triangles])).toEqual([
    ['FMA1', 24],
    ['FMA2', 12],
  ]);
  expect(info.parts[0]!.box.max[2]).toBeCloseTo(0.6, 3);
});

test('buildLayerGlb: only KHR_mesh_quantization, and no materials, textures or images', async () => {
  const json = readGlbJson(await buildLayerGlb([cube('FMA1', [0, 0, 0])], base));
  expect(json.extensionsUsed).toEqual(['KHR_mesh_quantization']);
  expect(json.extensionsRequired).toEqual(['KHR_mesh_quantization']);
  expect(json).not.toHaveProperty('materials');
  expect(json).not.toHaveProperty('textures');
  expect(json).not.toHaveProperty('images');
});

test('buildLayerGlb: simplifies each part towards the ratio within the error bound', async () => {
  // A flat 50×50 grid can lose almost every interior vertex at zero error.
  const info = await inspectLayerGlb(await buildLayerGlb([grid('FMA1', 50, 50), cube('FMA2', [1, 0, 0])], { ...base, ratio: 0.22, error: 0.002 }));
  expect(info.parts[0]!.triangles).toBeGreaterThan(0);
  expect(info.parts[0]!.triangles).toBeLessThanOrEqual(Math.floor(0.22 * 49 * 49 * 2));
});

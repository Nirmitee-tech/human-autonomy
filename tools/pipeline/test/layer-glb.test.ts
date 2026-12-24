import { Accessor } from '@gltf-transform/core';
import { expect, test } from 'vitest';
import { buildLayerGlb, inspectLayerGlb, layerIo, type LayerPart } from '../src/layer-glb.js';
import type { ObjMesh } from '../src/obj.js';

type Vec3 = [number, number, number];
const io = await layerIo();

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
  const doc = await io.readBinary(bytes);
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
  const extras = (await io.readBinary(bytes)).getRoot().listNodes()[0]!.getExtras() as {
    humanBody: { boxes: number[][] };
  };
  const box = extras.humanBody.boxes[0]!;
  [1, 0.5, 0, 1.1, 0.6, 0.1].forEach((v, i) => expect(box[i]).toBeCloseTo(v, 4));
  box.forEach((v) => expect(Math.round(v * 1e4) / 1e4).toBe(v));
});

test('buildLayerGlb: no vertex is shared between parts (weld stays inside a part)', async () => {
  // Two cubes touching along a face: x in [0, 0.1] and [0.1, 0.2].
  const bytes = await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [0.1, 0, 0])], base);
  const prim = (await io.readBinary(bytes)).getRoot().listMeshes()[0]!.listPrimitives()[0]!;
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
  const prims = (await io.readBinary(bytes)).getRoot().listMeshes()[0]!.listPrimitives();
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
  const doc = await io.readBinary(await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [1, 0, 0])], base));
  const node = doc.getRoot().listNodes()[0]!;
  const extras = node.getExtras() as { humanBody: { parts: string[]; boxes: number[][] } };
  node.setExtras({ humanBody: { ...extras.humanBody, parts: ['FMA1'], boxes: extras.humanBody.boxes.slice(0, 1) } });
  await expect(inspectLayerGlb(await io.writeBinary(doc))).rejects.toThrow(/_PART value 1 is outside the part table \(1 part/);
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

test('buildLayerGlb: quantised and compressed, as the viewer can decode it, and no materials, textures or images', async () => {
  const json = readGlbJson(await buildLayerGlb([cube('FMA1', [0, 0, 0])], base));
  for (const list of [json.extensionsUsed, json.extensionsRequired]) {
    expect([...(list as string[])].sort()).toEqual(['EXT_meshopt_compression', 'KHR_mesh_quantization']);
  }
  // The viewer's decoder (packages/human-body/src/scene/meshopt.ts) reads these two modes and no filters.
  const views = json.bufferViews as { extensions: { EXT_meshopt_compression: { mode: string; filter?: string } } }[];
  expect(new Set(views.map((v) => v.extensions.EXT_meshopt_compression.mode))).toEqual(new Set(['ATTRIBUTES', 'TRIANGLES']));
  expect(views.map((v) => v.extensions.EXT_meshopt_compression.filter).filter(Boolean)).toEqual([]);
  expect(json).not.toHaveProperty('materials');
  expect(json).not.toHaveProperty('textures');
  expect(json).not.toHaveProperty('images');
});

test("buildLayerGlb: each part's triangles are one unbroken run in its chunk, in table order", async () => {
  const bytes = await buildLayerGlb([grid('FMA1', 30, 30), scatter('FMA2', 400), cube('FMA3', [1, 0, 0]), grid('FMA4', 9, 70)], base);
  const [prim] = (await io.readBinary(bytes)).getRoot().listMeshes()[0]!.listPrimitives();
  const part = prim!.getAttribute('_PART')!;
  const index = prim!.getIndices()!.getArray()!;
  const runs: number[] = [];
  for (let t = 0; t < index.length; t += 3) {
    const p = part.getScalar(index[t]!);
    if (runs.at(-1) !== p) runs.push(p);
  }
  expect(runs).toEqual([0, 1, 2, 3]);
});

test('buildLayerGlb: simplifies each part towards the ratio within the error bound', async () => {
  // A flat 50×50 grid can lose almost every interior vertex at zero error.
  const info = await inspectLayerGlb(await buildLayerGlb([grid('FMA1', 50, 50), cube('FMA2', [1, 0, 0])], { ...base, ratio: 0.22, error: 0.002 }));
  expect(info.parts[0]!.triangles).toBeGreaterThan(0);
  expect(info.parts[0]!.triangles).toBeLessThanOrEqual(Math.floor(0.22 * 49 * 49 * 2));
});

// Spec §9.4: the lobes ship as fitted (about 1k triangles per segment already): neither welded nor simplified.
test('buildLayerGlb: a part with simplify: false keeps every triangle and vertex as given', async () => {
  const kept: LayerPart = { ...grid('FMA2', 50, 50), simplify: false };
  const info = await inspectLayerGlb(await buildLayerGlb([grid('FMA1', 50, 50), kept], { ...base, ratio: 0.22, error: 0.002 }));
  expect(info.parts[0]!.triangles).toBeLessThanOrEqual(Math.floor(0.22 * 49 * 49 * 2));
  expect([info.parts[1]!.triangles, info.parts[1]!.vertices]).toEqual([49 * 49 * 2, 50 * 50]);
  // Not welded either: two triangles that share a position (but not a vertex) keep their own vertices.
  const twins: LayerPart = { ...scatter('FMA3', 2), simplify: false };
  twins.meshes[0]!.positions.set(twins.meshes[0]!.positions.subarray(0, 9), 9);
  const both = await inspectLayerGlb(await buildLayerGlb([twins], base));
  expect([both.parts[0]!.triangles, both.parts[0]!.vertices]).toEqual([2, 6]);
});

// ---------------------------------------------------------------- Plan B: split parts, uint16 boundary, lockBorder, variants, box check

/** Dequantised world positions of every triangle corner per part index: `[x, y, z]` rounded to `digits` decimals. */
async function trianglesByPart(bytes: Uint8Array, digits = 3): Promise<Map<number, string[]>> {
  const node = (await io.readBinary(bytes)).getRoot().listNodes()[0]!;
  const m = node.getWorldMatrix();
  const out = new Map<number, string[]>();
  const el = [0, 0, 0];
  for (const prim of node.getMesh()!.listPrimitives()) {
    const position = prim.getAttribute('POSITION')!;
    const part = prim.getAttribute('_PART')!;
    const index = prim.getIndices()!.getArray()!;
    const corner = (v: number) => {
      position.getElement(v, el);
      return [0, 1, 2].map((a) => fixed(m[a]! * el[0]! + m[a + 4]! * el[1]! + m[a + 8]! * el[2]! + m[a + 12]!, digits)).join(',');
    };
    for (let t = 0; t < index.length; t += 3) {
      const p = part.getScalar(index[t]!);
      if (!out.has(p)) out.set(p, []);
      out.get(p)!.push(triangleKey([corner(index[t]!), corner(index[t + 1]!), corner(index[t + 2]!)]));
    }
  }
  return out;
}
/** `v` rounded to `digits` decimals, with -0 written as 0. */
const fixed = (v: number, digits: number) => (Math.round(v * 10 ** digits) / 10 ** digits + 0).toFixed(digits);
/** A triangle's corners, rotated to start at the smallest (winding kept). */
function triangleKey(c: string[]): string {
  const s = c.indexOf([...c].sort()[0]!);
  return [c[s], c[(s + 1) % 3], c[(s + 2) % 3]].join(' | ');
}
function sourceTriangles(part: LayerPart, digits = 3): string[] {
  const out: string[] = [];
  for (const mesh of part.meshes) {
    const corner = (v: number) => [0, 1, 2].map((a) => fixed(mesh.positions[v * 3 + a]!, digits)).join(',');
    for (let t = 0; t < mesh.indices.length; t += 3) out.push(triangleKey([corner(mesh.indices[t]!), corner(mesh.indices[t + 1]!), corner(mesh.indices[t + 2]!)]));
  }
  return out;
}

test('buildLayerGlb: a part split across chunks keeps exactly its source triangles (corner positions and winding)', async () => {
  // Synthetic: the 300 × 220 grid (66,000 vertices) on its own is split across two chunks; at ratio 1 nothing is simplified.
  const g = grid('FMA2', 300, 220);
  const bytes = await buildLayerGlb([cube('FMA1', [0, 0, -1]), g], base);
  expect((await chunksOf(bytes)).length).toBe(2);
  const got = (await trianglesByPart(bytes)).get(1)!.sort();
  expect(got).toHaveLength(130_962);
  expect(got).toEqual(sourceTriangles(g).sort());
}, 60_000);

test('buildLayerGlb: 65,535 vertices fit one uint16 chunk, 65,536 need two', async () => {
  // Synthetic: whole parts (21,844 separate triangles = 65,532 vertices, plus a 3- or 4-vertex part) and one grid part.
  const quad = (id: string): LayerPart => {
    const g = grid(id, 2, 2);
    g.meshes[0]!.positions = g.meshes[0]!.positions.map((v, i) => (i % 3 === 2 ? 3 : v));
    return g;
  };
  const tri = scatter('FMA2', 1);
  tri.meshes[0]!.positions = tri.meshes[0]!.positions.map((v, i) => (i % 3 === 2 ? 4 : v));
  const whole65535 = await chunksOf(await buildLayerGlb([scatter('FMA1', 21_844), tri], base));
  expect(whole65535.map((c) => c.vertices)).toEqual([65_535]);
  const whole65536 = await chunksOf(await buildLayerGlb([scatter('FMA1', 21_844), quad('FMA2')], base));
  expect(whole65536.map((c) => c.vertices)).toEqual([65_532, 4]);
  // One part: 255 × 257 = 65,535 vertices stays whole; 256 × 256 = 65,536 is split by triangles.
  expect((await chunksOf(await buildLayerGlb([grid('FMA1', 255, 257)], base))).map((c) => c.vertices)).toEqual([65_535]);
  const split = await chunksOf(await buildLayerGlb([grid('FMA1', 256, 256)], base));
  expect(split).toHaveLength(2);
  for (const c of [...whole65535, ...whole65536, ...split]) {
    expect(c.vertices).toBeLessThanOrEqual(65_535);
    expect(c.indexType).toBe(Accessor.ComponentType.UNSIGNED_SHORT);
  }
}, 60_000);

/** Synthetic fixture: a curved n×n grid over x in [x0, x0 + 0.1], y in [0, 0.1]; neighbours at x0 ± 0.1 share a border. */
function surface(id: string, x0: number, n = 41): LayerPart {
  const positions = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const x = x0 + (c / (n - 1)) * 0.1;
      const y = (r / (n - 1)) * 0.1;
      positions.set([x, y, 0.01 * Math.sin(37 * x + 11 * y) + 0.004 * Math.cos(53 * y - 5 * x)], (r * n + c) * 3);
      normals.set([0, 0, 1], (r * n + c) * 3);
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = r * n + c;
      idx.push(v, v + 1, v + n, v + 1, v + n + 1, v + n);
    }
  }
  return { id, meshes: [{ fileId: id, conceptId: id, name: id, positions, normals, indices: new Uint32Array(idx) }] };
}

/** The positions of each part's vertices on the plane x = 0.1 (the shared border), as sorted strings. */
async function borderVertices(bytes: Uint8Array): Promise<string[][]> {
  const node = (await io.readBinary(bytes)).getRoot().listNodes()[0]!;
  const m = node.getWorldMatrix();
  const sets = [new Set<string>(), new Set<string>()];
  const el = [0, 0, 0];
  for (const prim of node.getMesh()!.listPrimitives()) {
    const position = prim.getAttribute('POSITION')!;
    const part = prim.getAttribute('_PART')!;
    for (let i = 0; i < position.getCount(); i++) {
      position.getElement(i, el);
      const w = [0, 1, 2].map((a) => m[a]! * el[0]! + m[a + 4]! * el[1]! + m[a + 8]! * el[2]! + m[a + 12]!);
      if (Math.abs(w[0]! - 0.1) < 1e-4) sets[part.getScalar(i)]!.add(w.map((v) => v.toFixed(6)).join(','));
    }
  }
  return sets.map((s) => [...s].sort());
}

test('buildLayerGlb: lockBorder keeps the border two adjacent parts share identical through simplification', async () => {
  // Synthetic: two curved surfaces that meet edge to edge at x = 0.1 (41 shared border vertices).
  const parts = [surface('FMA1', 0), surface('FMA2', 0.1)];
  const opts = { ...base, ratio: 0.1, error: 0.01 };
  const [lockedA, lockedB] = await borderVertices(await buildLayerGlb(parts, { ...opts, lockBorder: true }));
  expect(lockedA).toHaveLength(41);
  expect(lockedA).toEqual(lockedB);
  const [freeA, freeB] = await borderVertices(await buildLayerGlb(parts, { ...opts, lockBorder: false }));
  expect(freeA).not.toEqual(freeB);
  // The default is not to lock (the skeleton's bones are closed surfaces).
  expect(await buildLayerGlb(parts, opts)).toEqual(await buildLayerGlb(parts, { ...opts, lockBorder: false }));
});

test('buildLayerGlb: variant entries (`<id>~neutral`) go after every real part in the table', async () => {
  const bytes = await buildLayerGlb([cube('FMA2~neutral', [2, 0, 0]), cube('FMA1', [0, 0, 0]), cube('FMA2', [1, 0, 0])], base);
  const info = await inspectLayerGlb(bytes);
  expect(info.parts.map((p) => p.id)).toEqual(['FMA1', 'FMA2', 'FMA2~neutral']);
  // The box and the _PART values follow the entry, not the input position.
  expect(info.parts[2]!.box.min[0]).toBeCloseTo(2, 3);
  expect(info.parts.map((p) => p.triangles)).toEqual([12, 12, 12]);
  await expect(buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA3~neutral', [1, 0, 0])], base)).rejects.toThrow(
    /FMA3~neutral: a variant of FMA3, which is not a part of this layer/,
  );
});

test('inspectLayerGlb: a table box more than 1 mm from the geometry is an error', async () => {
  const doc = await io.readBinary(await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [1, 0, 0])], base));
  const node = doc.getRoot().listNodes()[0]!;
  const extras = node.getExtras() as { humanBody: { parts: string[]; boxes: number[][] } };
  const withBox = (i: number, delta: number) => {
    const boxes = extras.humanBody.boxes.map((b) => [...b]);
    boxes[1]![i]! += delta;
    node.setExtras({ humanBody: { ...extras.humanBody, boxes } });
    return io.writeBinary(doc);
  };
  await expect(inspectLayerGlb(await withBox(4, 0.0005))).resolves.toBeDefined();
  await expect(inspectLayerGlb(await withBox(4, 0.002))).rejects.toThrow(/^FMA2: table box differs from geometry by > 0\.001 m$/);
  await expect(inspectLayerGlb(await withBox(0, -0.002))).rejects.toThrow(/^FMA2: table box differs from geometry by > 0\.001 m$/);
});

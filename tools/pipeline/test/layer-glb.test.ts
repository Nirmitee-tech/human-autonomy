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

test('buildLayerGlb: uint32 indices above 65,535 vertices, uint16 at or below', async () => {
  const type = async (parts: LayerPart[]) => {
    const prim = (await io().readBinary(await buildLayerGlb(parts, base))).getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    return [prim.getAttribute('POSITION')!.getCount(), prim.getIndices()!.getComponentType()];
  };
  expect(await type([cube('FMA1', [0, 0, 0])])).toEqual([8, Accessor.ComponentType.UNSIGNED_SHORT]);
  expect(await type([scatter('FMA1', 23_334)])).toEqual([70_002, Accessor.ComponentType.UNSIGNED_INT]);
}, 60_000);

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

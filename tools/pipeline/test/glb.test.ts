import { getBounds, NodeIO } from '@gltf-transform/core';
import { KHRMeshQuantization } from '@gltf-transform/extensions';
import { expect, test } from 'vitest';
import { buildGlb, inspectGlb } from '../src/glb.js';
import type { ObjMesh } from '../src/obj.js';

type Vec3 = [number, number, number];
const opts = { ratio: 0.22, error: 0.002, offset: [0, 0, 0] as Vec3 };

/** One triangle in glTF space (metres, Y-up), shifted by `d`. */
function tri(d: Vec3 = [0, 0, 0]): ObjMesh {
  const [x, y, z] = d;
  return {
    fileId: 'FJ0',
    conceptId: 'FMA0',
    name: 'triangle',
    positions: new Float32Array([x, y, z, x + 0.1, y, z, x, y + 0.1, z]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

/** A flat cols×rows vertex grid (unsimplifiable at ratio 1). */
function grid(cols: number, rows: number): ObjMesh {
  const n = cols * rows;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = r * cols + c;
      positions.set([c * 0.001, r * 0.001, 0], v * 3);
      normals.set([0, 0, 1], v * 3);
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const v = r * cols + c;
      idx.push(v, v + 1, v + cols, v + 1, v + cols + 1, v + cols);
    }
  }
  return { fileId: 'FJ1', conceptId: 'FMA1', name: 'grid', positions, normals, indices: new Uint32Array(idx) };
}

const io = () => new NodeIO().registerExtensions([KHRMeshQuantization]);

async function readGlb(bytes: Uint8Array) {
  const root = (await io().readBinary(bytes)).getRoot();
  return {
    nodes: root.listNodes().map((n) => ({ name: n.getName(), mesh: n.getMesh()?.getName() })),
    meshes: root.listMeshes().map((m) => ({ name: m.getName(), primitives: m.listPrimitives() })),
  };
}

interface GlbJson {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  accessors: { componentType: number; normalized?: boolean; count: number }[];
  meshes: { name: string; primitives: { attributes: Record<string, number>; indices: number; material?: number }[] }[];
  materials?: unknown[];
  textures?: unknown[];
  images?: unknown[];
}

/** Parses the JSON chunk of a GLB (header 12 bytes, then chunk length + type). */
function readGlbJson(bytes: Uint8Array): GlbJson {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46546c67); // 'glTF'
  const length = view.getUint32(12, true);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a); // 'JSON'
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
}

test('buildGlb names nodes by FMA id and merges a part’s meshes', async () => {
  const doc = await readGlb(await buildGlb([{ id: 'FMA52749', meshes: [tri(), tri([0, 0, 0.05])] }], opts));
  expect(doc.nodes.map((n) => n.name)).toEqual(['FMA52749']);
  expect(doc.meshes.map((m) => m.name)).toEqual(['FMA52749']);
  expect(doc.meshes[0]!.primitives).toHaveLength(1);
  expect(doc.meshes[0]!.primitives[0]!.getIndices()!.getCount()).toBe(6);
});

test('buildGlb uses only KHR_mesh_quantization and uint16 indices', async () => {
  const json = readGlbJson(await buildGlb([{ id: 'FMA24474', meshes: [tri()] }], opts));
  expect(json.extensionsUsed).toEqual(['KHR_mesh_quantization']);
  expect(json.extensionsRequired).toEqual(['KHR_mesh_quantization']);
  expect(json.accessors[json.meshes[0]!.primitives[0]!.indices]!.componentType).toBe(5123);
});

test('buildGlb quantizes positions to int16 and normals to int8, with no textures or materials', async () => {
  const json = readGlbJson(await buildGlb([{ id: 'FMA24474', meshes: [tri()] }], opts));
  const { attributes, material } = json.meshes[0]!.primitives[0]!;
  expect(Object.keys(attributes).sort()).toEqual(['NORMAL', 'POSITION']);
  expect(json.accessors[attributes.POSITION!]).toMatchObject({ componentType: 5122, normalized: true });
  expect(json.accessors[attributes.NORMAL!]).toMatchObject({ componentType: 5120, normalized: true });
  expect(material).toBeUndefined();
  expect(json.materials).toBeUndefined();
  expect(json.textures).toBeUndefined();
  expect(json.images).toBeUndefined();
});

test('buildGlb keeps one node per part, in input order', async () => {
  const doc = await readGlb(
    await buildGlb(
      [
        { id: 'FMA24474', meshes: [tri()] },
        { id: 'FMA24475', meshes: [tri([0.5, 0, 0])] },
      ],
      opts,
    ),
  );
  expect(doc.nodes).toEqual([
    { name: 'FMA24474', mesh: 'FMA24474' },
    { name: 'FMA24475', mesh: 'FMA24475' },
  ]);
});

test('buildGlb applies the offset to every position', async () => {
  const bytes = await buildGlb([{ id: 'FMA24474', meshes: [tri([1, 2, 3])] }], { ...opts, offset: [-1, -2, -3] });
  const { min, max } = getBounds((await io().readBinary(bytes)).getRoot().getDefaultScene()!);
  [0, 0, 0].forEach((v, i) => expect(min[i]).toBeCloseTo(v, 4));
  [0.1, 0.1, 0].forEach((v, i) => expect(max[i]).toBeCloseTo(v, 4));
});

test('buildGlb simplifies within the error bound', async () => {
  // A flat 50×50 grid can lose almost every interior vertex at zero error.
  const json = readGlbJson(await buildGlb([{ id: 'FMA24474', meshes: [grid(50, 50)] }], opts));
  const indices = json.accessors[json.meshes[0]!.primitives[0]!.indices]!;
  expect(indices.count / 3).toBeLessThanOrEqual(Math.floor(0.22 * 49 * 49 * 2));
  expect(indices.count).toBeGreaterThan(0);
});

test('buildGlb uses uint16 indices below 65,536 vertices and uint32 from there', async () => {
  const keepAll = { ...opts, ratio: 1 };
  const indexType = async (mesh: ObjMesh) => {
    const json = readGlbJson(await buildGlb([{ id: 'FMA24474', meshes: [mesh] }], keepAll));
    const prim = json.meshes[0]!.primitives[0]!;
    return [json.accessors[prim.attributes.POSITION!]!.count, json.accessors[prim.indices]!.componentType];
  };
  expect(await indexType(grid(3, 21845))).toEqual([65535, 5123]);
  expect(await indexType(grid(4, 16384))).toEqual([65536, 5125]);
}, 60_000);

test('buildGlb refuses a part without meshes and duplicate part ids', async () => {
  await expect(buildGlb([{ id: 'FMA20229', meshes: [] }], opts)).rejects.toThrow(/FMA20229: no meshes/);
  const twice = [{ id: 'FMA24474', meshes: [tri()] }, { id: 'FMA24474', meshes: [tri()] }];
  await expect(buildGlb(twice, opts)).rejects.toThrow(/FMA24474: duplicate/);
});

test('inspectGlb reports nodes, triangles and world bounds', async () => {
  const info = await inspectGlb(
    await buildGlb(
      [
        { id: 'FMA24474', meshes: [tri([0.2, 0, 0])] },
        { id: 'FMA24475', meshes: [tri(), tri([0, 0, 0.05])] },
      ],
      opts,
    ),
  );
  expect(info.nodes.map((n) => [n.name, n.triangles])).toEqual([
    ['FMA24474', 1],
    ['FMA24475', 2],
  ]);
  expect(info.triangles).toBe(3);
  [0, 0, 0].forEach((v, i) => expect(info.bounds.min[i]).toBeCloseTo(v, 4));
  [0.3, 0.1, 0.05].forEach((v, i) => expect(info.bounds.max[i]).toBeCloseTo(v, 4));
  expect(info.nodes[0]!.bounds.min[0]).toBeCloseTo(0.2, 4);
});

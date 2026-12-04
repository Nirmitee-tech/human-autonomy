// A stand-in for GLTFLoader's output on a layer GLB (tools/pipeline/src/layer-glb.ts): a scene group holding
// one Mesh named after the layer. Like the real file, positions are int16 and normals int8 (normalised,
// KHR_mesh_quantization) with the dequantisation as the node's transform, the per-vertex part index is the
// custom attribute `_part` (GLTFLoader lower-cases `_PART`), and the node extras land in `userData`.
import { Box3, BoxGeometry, BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import type { LayerExtras } from '../src/scene/layer-state';

export interface FakePart {
  id: string;
  /** World-space centre of the part's cube, metres. */
  at: [number, number, number];
  /** Edge length, metres (default 0.1). */
  size?: number;
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** One cube per part, merged into a single quantised primitive in table order. */
export function fakeLayerSource(parts: FakePart[], layer = 'skeleton'): Object3D {
  const cubes = parts.map(({ at, size = 0.1 }) => new BoxGeometry(size, size, size).translate(...at));
  const vertexCount = cubes.reduce((n, g) => n + g.attributes.position!.count, 0);
  const indexCount = cubes.reduce((n, g) => n + g.index!.count, 0);
  const world = new Float32Array(vertexCount * 3);
  const normals = new Int8Array(vertexCount * 3);
  const part = new Uint16Array(vertexCount);
  const index = new Uint16Array(indexCount);
  const boxes: LayerExtras['boxes'] = [];
  let v = 0;
  let k = 0;
  cubes.forEach((g, p) => {
    const pos = g.attributes.position!.array as Float32Array;
    const nrm = g.attributes.normal!.array as Float32Array;
    world.set(pos, v * 3);
    for (let i = 0; i < nrm.length; i++) normals[v * 3 + i] = Math.round(nrm[i]! * 127);
    part.fill(p, v, v + pos.length / 3);
    for (const i of g.index!.array) index[k++] = i + v;
    v += pos.length / 3;
    g.computeBoundingBox();
    const { min, max } = g.boundingBox!;
    boxes.push([min.x, min.y, min.z, max.x, max.y, max.z].map(round4) as LayerExtras['boxes'][number]);
  });

  // Quantise as gltf-transform does: a uniform scale and an offset on the node, int16 in [-1, 1].
  const bounds = new Box3().setFromArray(world);
  const centre = bounds.getCenter(bounds.min.clone());
  const size = bounds.getSize(bounds.max.clone());
  const scale = Math.max(size.x, size.y, size.z) / 2 || 1;
  const quantised = new Int16Array(world.length);
  for (let i = 0; i < world.length; i++) {
    quantised[i] = Math.round(((world[i]! - centre.getComponent(i % 3)) / scale) * 32767);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(quantised, 3, true));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3, true));
  geometry.setAttribute('_part', new BufferAttribute(part, 1, false));
  geometry.setIndex(new BufferAttribute(index, 1));

  const mesh = new Mesh(geometry, new MeshStandardMaterial());
  mesh.name = layer;
  mesh.position.copy(centre);
  mesh.scale.setScalar(scale);
  const extras: LayerExtras = { formatVersion: 1, layer, parts: parts.map((p) => p.id), boxes };
  mesh.userData = { name: layer, humanBody: extras };
  const scene = new Group();
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  return scene;
}

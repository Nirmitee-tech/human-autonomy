// A stand-in for GLTFLoader's output on a layer GLB (tools/pipeline/src/layer-glb.ts). The file has one node named
// after the layer whose mesh has one primitive per chunk. GLTFLoader turns a one-chunk node into a Mesh named after
// the layer, and a node of several chunks into a Group named after the layer, with one child Mesh per chunk (named
// `<layer>_1`, `<layer>_2`, …). Either way the node extras (the part table) land in that object's `userData`, and the
// node's transform is the dequantisation shared by every chunk. Like the real file, positions are int16 and normals
// int8 (normalised, KHR_mesh_quantization), and the per-vertex part index is the custom attribute `_part`
// (GLTFLoader lower-cases `_PART`), a global index into the one part table.
import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  ShaderLib,
  Vector3,
  type DataTexture,
  type Material,
  type Object3D,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import type { LayerExtras } from '../src/scene/layer-state';

export interface FakePart {
  id: string;
  /** World-space centre of the part's cube, metres. */
  at: [number, number, number];
  /** Edge length, metres (default 0.1). */
  size?: number;
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * One cube per entry, in order, packed `partsPerChunk` cubes to a chunk (default: all in one) and quantised in one
 * volume for the whole layer. An id listed more than once is one part drawn as several cubes, with one table entry
 * (at its first listing) whose box holds them all: with cubes packed apart, a part split across chunks, as the
 * pipeline splits a part too big for one chunk.
 */
export function fakeLayerSource(parts: FakePart[], layer = 'skeleton', partsPerChunk = parts.length): Object3D {
  const cubes = parts.map(({ at, size = 0.1 }) => new BoxGeometry(size, size, size).translate(...at));
  for (const g of cubes) g.computeBoundingBox();
  const ids = [...new Set(parts.map((p) => p.id))];
  const partOf = parts.map((p) => ids.indexOf(p.id));
  const boxes: LayerExtras['boxes'] = ids.map((_, i) => {
    const { min, max } = cubes.reduce((box, g, j) => (partOf[j] === i ? box.union(g.boundingBox!) : box), new Box3());
    return [min.x, min.y, min.z, max.x, max.y, max.z].map(round4) as LayerExtras['boxes'][number];
  });

  // Quantise as gltf-transform does: a uniform scale and an offset on the node, int16 in [-1, 1].
  const bounds = cubes.reduce((b, g) => b.union(g.boundingBox!), new Box3());
  const centre = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  const scale = Math.max(size.x, size.y, size.z) / 2 || 1;

  const chunks: Mesh[] = [];
  for (let first = 0; first < cubes.length; first += Math.max(1, partsPerChunk)) {
    const members = cubes.slice(first, first + Math.max(1, partsPerChunk));
    const vertexCount = members.reduce((n, g) => n + g.attributes.position!.count, 0);
    const indexCount = members.reduce((n, g) => n + g.index!.count, 0);
    const position = new Int16Array(vertexCount * 3);
    const normal = new Int8Array(vertexCount * 3);
    const part = new Uint16Array(vertexCount);
    const index = new Uint16Array(indexCount);
    let v = 0;
    let k = 0;
    members.forEach((g, i) => {
      const pos = g.attributes.position!.array as Float32Array;
      const nrm = g.attributes.normal!.array as Float32Array;
      for (let j = 0; j < pos.length; j++) {
        position[v * 3 + j] = Math.round(((pos[j]! - centre.getComponent(j % 3)) / scale) * 32767);
        normal[v * 3 + j] = Math.round(nrm[j]! * 127);
      }
      part.fill(partOf[first + i]!, v, v + pos.length / 3);
      for (const x of g.index!.array) index[k++] = x + v;
      v += pos.length / 3;
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3, true));
    geometry.setAttribute('normal', new BufferAttribute(normal, 3, true));
    geometry.setAttribute('_part', new BufferAttribute(part, 1, false));
    geometry.setIndex(new BufferAttribute(index, 1));
    chunks.push(new Mesh(geometry, new MeshStandardMaterial()));
  }

  const extras: LayerExtras = { formatVersion: 1, layer, parts: ids, boxes };
  let node: Object3D;
  if (chunks.length === 1) {
    node = chunks[0]!;
  } else {
    node = new Group();
    chunks.forEach((chunk, i) => {
      chunk.name = `${layer}_${i + 1}`;
      node.add(chunk);
    });
  }
  node.name = layer;
  node.userData = { name: layer, humanBody: extras };
  node.position.copy(centre);
  node.scale.setScalar(scale);
  const scene = new Group();
  scene.add(node);
  scene.updateMatrixWorld(true);
  return scene;
}

/** The state texture a layer mesh's material samples, found the way three finds it: through the shader hook. */
export function stateOf(mesh: Mesh): DataTexture {
  const shader = {
    vertexShader: ShaderLib.standard.vertexShader,
    fragmentShader: ShaderLib.standard.fragmentShader,
    uniforms: {} as Record<string, { value: unknown }>,
  };
  (mesh.material as Material).onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, null as unknown as WebGLRenderer);
  return shader.uniforms.partState!.value as DataTexture;
}

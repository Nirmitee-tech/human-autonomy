import { useStore, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo } from 'react';
import {
  Box3,
  DataTexture,
  Matrix4,
  Mesh,
  NearestFilter,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  type MeshStandardMaterial,
  type Object3D,
} from 'three';
import { kindInAgeGroup } from '../core/age-groups';
import type { Catalog } from '../core/catalog';
import type { BodyPart, ModelInfo } from '../core/types';
import type { PartVisual } from '../core/visuals';
import { compileSeeThrough, createLayerMaterials, seeThroughRenderOrder } from './layer-material';
import { hasPartIndex, indexParts, layerRaycast } from './layer-raycast';
import { baseIdOf, LAYER_EXTRAS_KEY, ownColorOf, passesOf, stateTextureSize, writeLayerState, type LayerExtras } from './layer-state';
import { useModelScene } from './useModelScene';

/** A loaded layer as placed in this scene: its own copy of the nodes, state texture and materials. */
export interface LoadedLayer {
  url: string;
  info: ModelInfo;
  root: Object3D;
  /** The part table: a vertex's `_part` value indexes it. It may hold neutral variant entries (`X~neutral`). */
  partIds: readonly string[];
  /** World-space bounds of each part, from the table; a part's box holds its neutral variant's too. */
  partBoxes: Map<string, Box3>;
  /** World-space bounds of the whole layer. */
  box: Box3;
}

const isBox = (b: unknown): b is LayerExtras['boxes'][number] =>
  Array.isArray(b) && b.length === 6 && b.every((v) => typeof v === 'number');

/** Added to each side of a part's table box for picking: the pipeline lets table and geometry differ by up to 1 mm. */
const BOX_SLACK_M = 0.002;

/** The part boxes in `mesh`'s own space, where its vertices are, from the space of the loaded file (`source`). */
function boxesIn(mesh: Mesh, source: Object3D, boxes: readonly Box3[]): Box3[] {
  const toFile = new Matrix4();
  for (let o: Object3D | null = mesh; o; o = o === source ? null : o.parent) {
    o.updateMatrix();
    toFile.premultiply(o.matrix);
  }
  const fromFile = toFile.invert();
  return boxes.map((b) => b.clone().expandByScalar(BOX_SLACK_M).applyMatrix4(fromFile));
}

/**
 * The chunk meshes of a loaded layer GLB, with its one part table. The table is in the `userData` of the layer's
 * node: the Mesh itself for a one-chunk layer, else a Group with one child Mesh per chunk. Throws if `source` is not
 * a layer model, including when a vertex's `_part` value is outside the table, when a neutral variant entry
 * (`X~neutral`) is not of a part `X` in the table, or when it holds another layer than `layer` (a system id) when
 * that is given. The table is checked on every call. Each geometry is read (its `_part` values checked, and its parts'
 * triangles noted for picking) only the first time it is seen: the loader's geometries never change, and every copy of
 * a loaded model shares them.
 */
export function readLayer(source: Object3D, layer?: string): { meshes: Mesh[]; partIds: string[]; boxes: Box3[] } {
  const found: Object3D[] = [];
  source.traverse((o) => void (o.userData[LAYER_EXTRAS_KEY] !== undefined && found.push(o)));
  const node = found[0];
  if (!node) throw new Error(`not a layer model: no ${LAYER_EXTRAS_KEY} part table`);
  if (found.length > 1) throw new Error(`not a layer model: ${found.length} objects have a ${LAYER_EXTRAS_KEY} part table`);
  const extras = node.userData[LAYER_EXTRAS_KEY] as Partial<LayerExtras>;
  if (extras.formatVersion !== 1) throw new Error(`unsupported layer format version: ${String(extras.formatVersion)}`);
  if (layer !== undefined && extras.layer !== layer) {
    throw new Error(`wrong layer: expected the ${JSON.stringify(layer)} layer, the file holds ${JSON.stringify(extras.layer)}`);
  }
  const { parts, boxes } = extras;
  if (!Array.isArray(parts) || !parts.every((p) => typeof p === 'string')) throw new Error('not a layer model: bad part list');
  if (!Array.isArray(boxes) || boxes.length !== parts.length || !boxes.every(isBox)) {
    throw new Error('not a layer model: the part boxes do not match the part list');
  }
  const ids = new Set(parts);
  for (const id of parts) {
    const base = baseIdOf(id);
    if (base !== id && (baseIdOf(base) !== base || !ids.has(base))) {
      throw new Error(`not a layer model: ${id} is a variant of ${base}, which is not a part in the table`);
    }
  }
  const meshes: Mesh[] = [];
  node.traverse((o) => void ((o as Mesh).isMesh && meshes.push(o as Mesh)));
  if (meshes.length === 0) throw new Error('not a layer model: the part table has no mesh');
  const partBoxes = boxes.map(([x0, y0, z0, x1, y1, z1]) => new Box3(new Vector3(x0, y0, z0), new Vector3(x1, y1, z1)));
  for (const mesh of meshes) {
    if (!hasPartIndex(mesh.geometry)) indexParts(mesh.geometry, boxesIn(mesh, source, partBoxes));
  }
  return { meshes, partIds: [...parts], boxes: partBoxes };
}

interface LayerMount {
  layer: LoadedLayer;
  /** The see-through pass meshes, the pre-pass and colour pass of each chunk in turn. */
  seeThroughMeshes: Mesh[];
  kinds: BodyPart['kind'][];
  /** Part id → its own default colour, for the parts that have one (see `ownColorOf`). */
  defaultColors: Map<string, string>;
  /** The state texture's bytes (see layer-state.ts). */
  data: Uint8Array;
  texture: DataTexture;
  materials: { opaque: MeshStandardMaterial; seeThroughDepth: MeshStandardMaterial; seeThrough: MeshStandardMaterial };
}

function buildLayer(source: Object3D, info: ModelInfo, url: string, catalog: Catalog): LayerMount {
  // A copy per mount: the loader caches `source`, and two viewers must not share parents, materials or
  // state. Geometry (and what is noted about it for picking) stays shared with the cache.
  const root = source.clone(true);
  const { meshes, partIds, boxes } = readLayer(root, info.system); // a mis-keyed modelUrls entry fails here

  const { width, height } = stateTextureSize(partIds.length);
  const data = new Uint8Array(width * height * 4);
  const texture = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType);
  // The texels hold sRGB-encoded colour (alpha stays linear): three uploads it as SRGB8_ALPHA8, and the GPU decodes it
  // to the linear working space on every fetch. Eight bits hold dark colours far more precisely in sRGB than linear.
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  const materials = createLayerMaterials(texture);
  const order = seeThroughRenderOrder(info.system);

  // Every chunk has three meshes, one per pass, all with the layer's one texture and set of materials (spec §9.7). A
  // pass draws only while some part of the layer is in it (see LayerModel).
  const seeThroughMeshes: Mesh[] = [];
  for (const mesh of meshes) {
    // Opaque pass: the chunk mesh itself, which also does the picking for every pass (at most one hit per chunk;
    // the scene picks among the chunks by the same rule).
    mesh.material = materials.opaque;
    mesh.userData = { sex: info.sex, system: info.system };
    mesh.raycast = (raycaster, intersects) => layerRaycast(mesh, raycaster, intersects, data, partIds);
    // See-through passes: the same geometry and transform (as children), drawn after every opaque mesh, in the
    // layer's place in the inside-out order: first the depth pre-pass, then the colour pass. They never pick.
    const passes: [string, MeshStandardMaterial, number][] = [
      ['see-through-depth', materials.seeThroughDepth, order.depth],
      ['see-through', materials.seeThrough, order.colour],
    ];
    for (const [suffix, material, renderOrder] of passes) {
      const pass = new Mesh(mesh.geometry, material);
      pass.name = `${mesh.name}:${suffix}`;
      pass.raycast = () => {};
      pass.renderOrder = renderOrder;
      mesh.add(pass);
      seeThroughMeshes.push(pass);
    }
  }
  root.updateMatrixWorld(true);

  // Per part, not per entry: a neutral variant's box joins its part's, so focusing the part frames both.
  const partBoxes = new Map<string, Box3>();
  partIds.forEach((id, i) => {
    const base = baseIdOf(id);
    const known = partBoxes.get(base);
    if (known) known.union(boxes[i]!);
    else partBoxes.set(base, boxes[i]!.clone());
  });
  const box = boxes.reduce((all, b) => all.union(b), new Box3());
  // Table entries the catalog does not know (the neutral variants, all of skin) take the skin colour.
  const kinds = partIds.map((id) => {
    const part = catalog.getPart(id);
    return part && 'kind' in part ? kindInAgeGroup(part, info.ageGroup) : 'skin';
  });
  const defaultColors = new Map<string, string>();
  for (const id of partIds) {
    const part = catalog.getPart(baseIdOf(id));
    const own = part && 'kind' in part ? ownColorOf(part, info.ageGroup) : undefined;
    if (own) defaultColors.set(baseIdOf(id), own);
  }
  const layer = { url, info, root, partIds, partBoxes, box };
  return { layer, seeThroughMeshes, kinds, defaultColors, data, texture, materials };
}

/**
 * One body layer drawn as its merged mesh: up to three draw calls per chunk (opaque, see-through pre-pass, see-through
 * colour), with each part's look in a state texture. A pass is drawn only while some part of the layer is in it: a
 * fully opaque layer draws one call per chunk, a fully see-through one two.
 */
export function LayerModel(props: {
  url: string;
  info: ModelInfo;
  catalog: Catalog;
  visuals: Map<string, PartVisual>;
  /** Whether neutral variant entries give way to the real anatomy (default false: the variants are drawn). */
  showGenitals?: boolean;
  /** Called once the layer is in the scene; returns the cleanup for when it leaves. */
  onLoaded: (layer: LoadedLayer) => () => void;
}): React.JSX.Element {
  const { url, info, catalog, visuals, showGenitals = false, onLoaded } = props;
  const source = useModelScene(url);
  const built = useMemo(() => buildLayer(source, info, url, catalog), [source, info, url, catalog]);
  const store = useStore();
  const gl = useThree((s) => s.gl);
  // Visuals and showGenitals only rewrite texels, and switch passes on or off: the layer is not rebuilt.
  useLayoutEffect(() => {
    const written = writeLayerState(built.data, built.layer.partIds, built.kinds, visuals, { showGenitals }, built.defaultColors);
    if (written) built.texture.needsUpdate = true;
    // A pass with no parts is not drawn. Its material is switched off, not its mesh: the opaque mesh picks for the
    // layer and is the parent of the see-through ones, and taps go by object visibility (Scene's `shown`).
    const passes = passesOf(built.data, built.layer.partIds.length);
    const { opaque, seeThroughDepth, seeThrough } = built.materials;
    const switched = opaque.visible !== passes.opaque || seeThrough.visible !== passes.seeThrough;
    opaque.visible = passes.opaque;
    seeThroughDepth.visible = passes.seeThrough;
    seeThrough.visible = passes.seeThrough;
    if (written || switched) store.getState().invalidate(); // neither triggers a frame on its own
  }, [built, visuals, showGenitals, store]);
  useLayoutEffect(() => onLoaded(built.layer), [built, onLoaded]);
  // The see-through program, once per mount, so the first x-ray or opacity change does not wait for a compile.
  useEffect(() => {
    const { scene, camera } = store.getState();
    compileSeeThrough(gl, scene, camera, built.seeThroughMeshes);
  }, [built, gl, store]);
  useEffect(
    () => () => {
      built.texture.dispose();
      built.materials.opaque.dispose();
      built.materials.seeThroughDepth.dispose();
      built.materials.seeThrough.dispose();
    },
    [built],
  );
  return <primitive object={built.layer.root} />;
}

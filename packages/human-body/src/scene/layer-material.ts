// The three materials that draw a merged layer mesh (spec §9.7):
// 1. an opaque pass for fully opaque parts;
// 2. a depth-only pre-pass of the see-through parts, leaving each pixel the depth of the layer's nearest
//    see-through surface;
// 3. a see-through colour pass (blended, no depth write, depth test "less or equal"), so only that nearest surface
//    blends over what lies behind it.
// All are MeshStandardMaterial with the per-part colour and state read in the shader from the layer's state texture
// (see layer-state.ts).
//
// A pass draws only its own parts. The vertex shader moves every vertex of a part outside the pass (hidden parts
// included) outside the clip volume, so its triangles are dropped before rasterisation. A fragment `discard` would
// do the same, but it stops tile-based phone GPUs from rejecting hidden fragments by depth early, for the whole draw.
import {
  LessEqualDepth,
  MeshStandardMaterial,
  type Camera,
  type DataTexture,
  type Material,
  type Mesh,
  type Scene,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import type { SystemId } from '../core/types';
import { STATE_COLUMNS } from './layer-state';

/** The part's texel, by its index (the texture is `STATE_COLUMNS` texels wide). */
const FETCH = `vec4 partTexel = texelFetch(partState, ivec2(vPart % ${STATE_COLUMNS}, vPart / ${STATE_COLUMNS}), 0);`;
// Every vertex of a triangle belongs to the same part, so the part index needs no interpolation: a flat varying.
const VERTEX_DECLARATIONS = `attribute float _part;
uniform sampler2D partState;
flat out int vPart;`;
const VERTEX_FETCH = `vPart = int(_part);
${FETCH}`;
const FRAGMENT_DECLARATIONS = `uniform sampler2D partState;
flat in int vPart;`;

// Alpha is opacity × 255: 0 is hidden, 255 fully opaque. The thresholds sit half a step from each value.
const CULL = 'gl_Position = vec4(2.0, 2.0, 2.0, 1.0);';
/** The opaque pass culls every part that is not fully opaque: hidden or see-through. */
const OPAQUE_CULL = `if (partTexel.a < 254.5 / 255.0) ${CULL}`;
/** The see-through passes cull every part that is hidden or fully opaque. */
const SEE_THROUGH_CULL = `if (partTexel.a < 0.5 / 255.0 || partTexel.a >= 254.5 / 255.0) ${CULL}`;
const OPAQUE_FRAGMENT = `${FETCH}
diffuseColor.rgb = partTexel.rgb;`;
const SEE_THROUGH_FRAGMENT = `${FETCH}
diffuseColor = vec4(partTexel.rgb, partTexel.a);`;

/**
 * The see-through layers' drawing order, inside out (spec §9.7): opaque meshes draw first (render order 0), then
 * each layer's see-through pre-pass and colour pass together, skeleton first and skin, the outermost, last. A
 * layer's pre-pass then never hides a see-through layer beneath it, which has already been drawn.
 */
export const SEE_THROUGH_ORDER: readonly SystemId[] = [
  'skeleton',
  'organs',
  'arteries',
  'veins',
  'nervous',
  'lymphatic',
  'muscles',
  'skin',
];

/**
 * The render orders of a layer's see-through pre-pass and colour pass: `1 + 2·rank` and `2 + 2·rank`, where rank is
 * the system's place in `SEE_THROUGH_ORDER` (a system not in it, from untyped data, draws after every listed one).
 */
export function seeThroughRenderOrder(system: SystemId): { depth: number; colour: number } {
  const listed = SEE_THROUGH_ORDER.indexOf(system);
  const rank = listed === -1 ? SEE_THROUGH_ORDER.length : listed;
  return { depth: 1 + 2 * rank, colour: 2 + 2 * rank };
}

type Pass = 'opaque' | 'see-through-depth' | 'see-through';

function layerMaterial(state: DataTexture, pass: Pass): MeshStandardMaterial {
  const opaque = pass === 'opaque';
  const material = new MeshStandardMaterial({
    roughness: 0.6,
    metalness: 0,
    // The pre-pass is transparent too, so three sorts it with the see-through colour passes by render order (the
    // opaque list always draws first, whatever the order); it writes no colour, so it blends nothing.
    transparent: !opaque,
    colorWrite: pass !== 'see-through-depth',
    depthWrite: pass !== 'see-through',
    depthFunc: LessEqualDepth,
  });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.partState = { value: state };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_DECLARATIONS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_FETCH}`)
      // After the projection, which sets gl_Position.
      .replace('#include <project_vertex>', `#include <project_vertex>\n${opaque ? OPAQUE_CULL : SEE_THROUGH_CULL}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_DECLARATIONS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${opaque ? OPAQUE_FRAGMENT : SEE_THROUGH_FRAGMENT}`);
  };
  // One program per pass, shared by every layer's material of that pass (each keeps its own uniforms). The
  // pre-pass shares the colour pass program: the same parts, and the same depth for each surface by construction
  // (the colour pass tests "less or equal" against it), with one program fewer to compile.
  const key = opaque ? 'human-body-layer-opaque' : 'human-body-layer-see-through';
  material.customProgramCacheKey = () => key;
  return material;
}

/** The materials of one layer mount, all reading `state`: the opaque pass, the see-through pre-pass and colour pass. */
export function createLayerMaterials(state: DataTexture): {
  opaque: MeshStandardMaterial;
  seeThroughDepth: MeshStandardMaterial;
  seeThrough: MeshStandardMaterial;
} {
  return {
    opaque: layerMaterial(state, 'opaque'),
    seeThroughDepth: layerMaterial(state, 'see-through-depth'),
    seeThrough: layerMaterial(state, 'see-through'),
  };
}

/**
 * Compiles the shader program of a layer's see-through passes now, as the layer loads. Otherwise three compiles it in
 * the first frame that draws a see-through part (the first x-ray, opacity or skin change), which stalls that frame on
 * a phone. `meshes` are the layer's see-through pass meshes: their materials are switched on (`visible`) for the call,
 * as a pass with no parts is off, and back as they were after. `scene` is the scene they are drawn in: its lights are
 * part of the program, so the first see-through frame finds it built.
 *
 * `gl.compile` rather than `compileAsync` on every platform (web and `expo-gl`): `compileAsync` is the same compile
 * followed by a poll for completion, which nothing here waits for. Either way three hands the compile and link to the
 * driver now and reads their result only at the program's first draw.
 */
export function compileSeeThrough(gl: WebGLRenderer, scene: Scene, camera: Camera, meshes: readonly Mesh[]): void {
  const materials = [...new Set(meshes.map((m) => m.material as Material))];
  const drawn = materials.map((m) => m.visible);
  for (const m of materials) m.visible = true;
  try {
    for (const mesh of meshes) gl.compile(mesh, camera, scene);
  } finally {
    materials.forEach((m, i) => void (m.visible = drawn[i]!));
  }
}

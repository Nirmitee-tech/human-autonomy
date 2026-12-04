// The three materials that draw a merged layer mesh (spec §9.7):
// 1. an opaque pass for fully opaque parts;
// 2. a depth-only pre-pass of the see-through parts, leaving each pixel the depth of the layer's nearest
//    see-through surface;
// 3. a see-through colour pass (blended, no depth write, depth test "less or equal"), so only that nearest surface
//    blends over what lies behind it.
// All are MeshStandardMaterial with the per-part colour and state read in the shader from the layer's state texture
// (see layer-state.ts).
import { LessEqualDepth, MeshStandardMaterial, type DataTexture, type WebGLProgramParametersWithUniforms } from 'three';
import type { SystemId } from '../core/types';
import { STATE_COLUMNS } from './layer-state';

const VERTEX_DECLARATIONS = `attribute float _part;
uniform sampler2D partState;
varying vec4 vPartState;`;
// Every vertex of a triangle belongs to the same part, so the varying is constant across the triangle.
const VERTEX_FETCH = `vPartState = texelFetch(partState, ivec2(int(_part) % ${STATE_COLUMNS}, int(_part) / ${STATE_COLUMNS}), 0);`;

// Alpha is opacity × 255: 0 is hidden, 255 fully opaque. The thresholds sit half a step from each value.
const OPAQUE_FRAGMENT = `if (vPartState.a < 254.5 / 255.0) discard;
diffuseColor.rgb = vPartState.rgb;`;
const SEE_THROUGH_FRAGMENT = `if (vPartState.a < 0.5 / 255.0 || vPartState.a >= 254.5 / 255.0) discard;
diffuseColor = vec4(vPartState.rgb, vPartState.a);`;

/**
 * The see-through layers' drawing order, inside out (spec §9.7): opaque meshes draw first (render order 0), then
 * each layer's see-through pre-pass and colour pass together, skeleton first and skin after the layers it covers. A
 * layer's pre-pass then never hides a see-through layer beneath it, which has already been drawn.
 */
export const SEE_THROUGH_ORDER: readonly SystemId[] = [
  'skeleton',
  'organs',
  'arteries',
  'veins',
  'muscles',
  'skin',
  'nervous',
  'lymphatic',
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
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_FETCH}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vPartState;')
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

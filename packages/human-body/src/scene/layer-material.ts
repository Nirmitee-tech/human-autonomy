// The two materials that draw a merged layer mesh (spec §9.7): an opaque pass for fully opaque parts and a
// see-through pass (blended, no depth write) for the rest that are drawn. Both are MeshStandardMaterial with
// the per-part colour and state read in the shader from the layer's state texture (see layer-state.ts).
import { MeshStandardMaterial, type DataTexture, type WebGLProgramParametersWithUniforms } from 'three';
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

function layerMaterial(state: DataTexture, pass: 'opaque' | 'see-through'): MeshStandardMaterial {
  const seeThrough = pass === 'see-through';
  const material = new MeshStandardMaterial({ roughness: 0.6, metalness: 0, transparent: seeThrough, depthWrite: !seeThrough });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.partState = { value: state };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_DECLARATIONS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_FETCH}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vPartState;')
      .replace('#include <color_fragment>', `#include <color_fragment>\n${seeThrough ? SEE_THROUGH_FRAGMENT : OPAQUE_FRAGMENT}`);
  };
  // One program per pass, shared by every layer's material of that pass (each keeps its own uniforms).
  material.customProgramCacheKey = () => `human-body-layer-${pass}`;
  return material;
}

/** The opaque and see-through materials of one layer mount, both reading `state`. */
export function createLayerMaterials(state: DataTexture): { opaque: MeshStandardMaterial; seeThrough: MeshStandardMaterial } {
  return { opaque: layerMaterial(state, 'opaque'), seeThrough: layerMaterial(state, 'see-through') };
}

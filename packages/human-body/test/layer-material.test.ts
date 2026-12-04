import { DataTexture, MeshStandardMaterial, ShaderLib, type WebGLProgramParametersWithUniforms, type WebGLRenderer } from 'three';
import { describe, expect, test } from 'vitest';
import { createLayerMaterials } from '../src/scene/layer-material';

/** Runs a material's shader hook on the standard material's sources, as three does before compiling. */
function compile(material: MeshStandardMaterial) {
  const shader = {
    vertexShader: ShaderLib.standard.vertexShader,
    fragmentShader: ShaderLib.standard.fragmentShader,
    uniforms: {} as Record<string, { value: unknown }>,
  };
  material.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, null as unknown as WebGLRenderer);
  return shader;
}

describe('layer materials', () => {
  const state = new DataTexture(new Uint8Array(256 * 4), 256, 1);
  const { opaque, seeThrough } = createLayerMaterials(state);

  test('both passes are standard materials (roughness 0.6, metalness 0); only the see-through one blends', () => {
    for (const m of [opaque, seeThrough]) {
      expect(m).toBeInstanceOf(MeshStandardMaterial);
      expect([m.roughness, m.metalness]).toEqual([0.6, 0]);
    }
    expect([opaque.transparent, opaque.depthWrite]).toEqual([false, true]);
    expect([seeThrough.transparent, seeThrough.depthWrite]).toEqual([true, false]);
  });

  test('the vertex shader reads each vertex part state from the texture', () => {
    for (const m of [opaque, seeThrough]) {
      const shader = compile(m);
      expect(shader.vertexShader).toContain('attribute float _part;');
      expect(shader.vertexShader).toContain('texelFetch(partState, ivec2(int(_part) % 256, int(_part) / 256), 0)');
      expect(shader.uniforms.partState!.value).toBe(state);
    }
  });

  test('the opaque pass draws only fully opaque parts; the see-through pass only the rest that are drawn', () => {
    const solid = compile(opaque).fragmentShader;
    expect(solid).toContain('discard');
    expect(solid).toContain('if (vPartState.a < 254.5 / 255.0) discard;');
    expect(solid).toContain('diffuseColor.rgb = vPartState.rgb;');
    const clear = compile(seeThrough).fragmentShader;
    expect(clear).toContain('if (vPartState.a < 0.5 / 255.0 || vPartState.a >= 254.5 / 255.0) discard;');
    expect(clear).toContain('diffuseColor = vec4(vPartState.rgb, vPartState.a);');
    // Injected after the colour is set up and before lighting reads it.
    expect(clear.indexOf('diffuseColor = vec4(vPartState')).toBeGreaterThan(clear.indexOf('#include <color_fragment>'));
    expect(clear.indexOf('diffuseColor = vec4(vPartState')).toBeLessThan(clear.indexOf('#include <lights_fragment_begin>'));
  });

  test('the two passes compile to different programs', () => {
    expect(opaque.customProgramCacheKey()).not.toBe(seeThrough.customProgramCacheKey());
  });

  test('each call makes its own materials on its own texture', () => {
    const other = new DataTexture(new Uint8Array(256 * 4), 256, 1);
    const second = createLayerMaterials(other);
    expect(second.opaque).not.toBe(opaque);
    expect(compile(second.opaque).uniforms.partState!.value).toBe(other);
    expect(compile(opaque).uniforms.partState!.value).toBe(state);
  });
});

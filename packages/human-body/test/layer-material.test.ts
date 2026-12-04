import {
  DataTexture,
  LessEqualDepth,
  MeshStandardMaterial,
  ShaderLib,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import { describe, expect, test } from 'vitest';
import { SYSTEM_IDS } from '../src/core/validate';
import { createLayerMaterials, SEE_THROUGH_ORDER, seeThroughRenderOrder } from '../src/scene/layer-material';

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
  const { opaque, seeThroughDepth, seeThrough } = createLayerMaterials(state);
  /** [transparent, colorWrite, depthWrite, depthFunc is less-or-equal]. */
  const flags = (m: MeshStandardMaterial) => [m.transparent, m.colorWrite, m.depthWrite, m.depthFunc === LessEqualDepth];

  test('all three passes are standard materials (roughness 0.6, metalness 0)', () => {
    for (const m of [opaque, seeThroughDepth, seeThrough]) {
      expect(m).toBeInstanceOf(MeshStandardMaterial);
      expect([m.roughness, m.metalness]).toEqual([0.6, 0]);
    }
  });

  test('flags: opaque writes colour and depth; the pre-pass depth only; the colour pass blends, tests depth ≤ and writes none', () => {
    expect(flags(opaque)).toEqual([false, true, true, true]);
    // Transparent too, so it sorts among the see-through passes by render order, just before its colour pass.
    expect(flags(seeThroughDepth)).toEqual([true, false, true, true]);
    expect(flags(seeThrough)).toEqual([true, true, false, true]);
  });

  test('the vertex shader reads each vertex part state from the texture', () => {
    for (const m of [opaque, seeThroughDepth, seeThrough]) {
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
    // The pre-pass covers exactly the parts its colour pass draws.
    expect(compile(seeThroughDepth).fragmentShader).toBe(clear);
  });

  test('cache keys: the opaque pass has its own program; the pre-pass shares the colour pass program', () => {
    expect(opaque.customProgramCacheKey()).toBe('human-body-layer-opaque');
    expect(seeThrough.customProgramCacheKey()).toBe('human-body-layer-see-through');
    // One program, so the pre-pass and the colour pass compute the same depth for a surface (the colour pass
    // tests "less or equal" against it), and a phone compiles one program fewer.
    expect(seeThroughDepth.customProgramCacheKey()).toBe(seeThrough.customProgramCacheKey());
  });

  test('each call makes its own materials on its own texture', () => {
    const other = new DataTexture(new Uint8Array(256 * 4), 256, 1);
    const second = createLayerMaterials(other);
    expect(second.opaque).not.toBe(opaque);
    expect(second.seeThroughDepth).not.toBe(seeThroughDepth);
    expect(compile(second.opaque).uniforms.partState!.value).toBe(other);
    expect(compile(second.seeThroughDepth).uniforms.partState!.value).toBe(other);
    expect(compile(opaque).uniforms.partState!.value).toBe(state);
  });
});

describe('see-through drawing order', () => {
  test('inside out: skeleton first, skin after muscles, nervous and lymphatic last', () => {
    expect(SEE_THROUGH_ORDER).toEqual(['skeleton', 'organs', 'arteries', 'veins', 'muscles', 'skin', 'nervous', 'lymphatic']);
    expect([...SEE_THROUGH_ORDER].sort()).toEqual([...SYSTEM_IDS].sort()); // every system, once
  });

  test('each layer pre-pass draws just before its own colour pass, after every layer inside it', () => {
    expect(seeThroughRenderOrder('skeleton')).toEqual({ depth: 1, colour: 2 });
    expect(seeThroughRenderOrder('skin')).toEqual({ depth: 11, colour: 12 });
    const orders = SEE_THROUGH_ORDER.flatMap((s) => {
      const { depth, colour } = seeThroughRenderOrder(s);
      return [depth, colour];
    });
    expect(orders).toEqual(Array.from({ length: 16 }, (_, i) => i + 1)); // 1..16, after the opaque meshes (0)
  });
});

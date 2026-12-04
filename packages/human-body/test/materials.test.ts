import { BoxGeometry, Color, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, test } from 'vitest';
import type { PartVisual } from '../src/core/visuals';
import { BASE_COLORS, HIGHLIGHT_TINT, SELECTED_TINT } from '../src/scene/layer-state';
import { createModelPart, updateVisuals, type ModelPart } from '../src/scene/materials';

const none: PartVisual = { visible: true, emphasis: 'none', color: null, opacity: 1 };
const part = (id: string, kind: ModelPart['kind'] = 'bone') => createModelPart(id, kind, new Mesh(new BoxGeometry()));
const hex = (p: ModelPart) => `#${p.material.color.getHexString()}`;
const mix = (a: string, b: string) => `#${new Color(a).lerp(new Color(b), 0.5).getHexString()}`;

describe('part materials', () => {
  test('each part gets its own standard material in its kind colour', () => {
    const a = part('A');
    const b = part('B', 'cartilage');
    expect(a.material).toBeInstanceOf(MeshStandardMaterial);
    expect(a.mesh.material).toBe(a.material);
    expect(a.material).not.toBe(b.material);
    updateVisuals([a, b], new Map([['A', none], ['B', none]]));
    expect(hex(a)).toBe(BASE_COLORS.bone);
    expect(hex(b)).toBe(BASE_COLORS.cartilage);
  });
  test('base colours', () =>
    expect(BASE_COLORS).toEqual({ bone: '#e8dcc4', cartilage: '#b9d3e6', disc: '#9fc5e8', tooth: '#f5f1e6' }));
  test('selection and highlight tint the colour at 50%; a part colour wins over the base', () => {
    const [a, b, c] = [part('A'), part('B'), part('C')];
    updateVisuals(
      [a, b, c],
      new Map<string, PartVisual>([
        ['A', { ...none, emphasis: 'selected' }],
        ['B', { ...none, emphasis: 'highlighted', color: '#ff0000' }],
        ['C', { ...none, color: '#00ff00' }],
      ]),
    );
    expect(hex(a)).toBe(mix(BASE_COLORS.bone, SELECTED_TINT));
    expect(hex(b)).toBe(mix('#ff0000', HIGHLIGHT_TINT));
    expect(hex(c)).toBe('#00ff00');
    expect([SELECTED_TINT, HIGHLIGHT_TINT]).toEqual(['#3b82f6', '#f59e0b']);
  });
  test('see-through and hidden', () => {
    const a = part('A');
    updateVisuals([a], new Map([['A', { ...none, opacity: 0.15, visible: false }]]));
    expect(a.material.transparent).toBe(true);
    expect(a.material.opacity).toBe(0.15);
    expect(a.material.depthWrite).toBe(false);
    expect(a.mesh.visible).toBe(false);
    updateVisuals([a], new Map([['A', none]]));
    expect(a.material.transparent).toBe(false);
    expect(a.material.opacity).toBe(1);
    expect(a.material.depthWrite).toBe(true);
    expect(a.mesh.visible).toBe(true);
  });
  test('only parts whose visual changed are updated', () => {
    const parts = [part('A'), part('B'), part('C')];
    expect(updateVisuals(parts, new Map([['A', none], ['B', none], ['C', none]]))).toEqual(['A', 'B', 'C']);
    expect(updateVisuals(parts, new Map([['A', none], ['B', { ...none }], ['C', none]]))).toEqual([]);
    expect(updateVisuals(parts, new Map([['A', none], ['B', { ...none, emphasis: 'selected' }], ['C', none]]))).toEqual(['B']);
  });
  test('a part missing from the visuals map shows as default', () => {
    const a = part('A');
    updateVisuals([a], new Map([['A', { ...none, visible: false }]]));
    expect(updateVisuals([a], new Map())).toEqual(['A']);
    expect(a.mesh.visible).toBe(true);
  });
});

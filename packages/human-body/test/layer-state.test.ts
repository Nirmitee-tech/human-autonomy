import { Color } from 'three';
import { describe, expect, test } from 'vitest';
import type { BodyPart } from '../src/core/types';
import { XRAY_OPACITY, type PartVisual } from '../src/core/visuals';
import {
  BASE_COLORS,
  HIGHLIGHT_TINT,
  SELECTED_TINT,
  STATE_COLUMNS,
  stateAt,
  stateTextureSize,
  texelOf,
  writeLayerState,
} from '../src/scene/layer-state';

const none: PartVisual = { visible: true, emphasis: 'none', color: null, opacity: 1 };
/** Three's linear working-space colour × 255, as the texels hold it. */
const rgb = (c: Color) => [c.r, c.g, c.b].map((x) => Math.round(x * 255));
const mix = (a: string, b: string) => rgb(new Color(a).lerp(new Color(b), 0.5));
const texel = (data: Uint8Array, i: number) => [...data.subarray(i * 4, i * 4 + 4)];

function layer(ids: string[], kinds: BodyPart['kind'][] = ids.map(() => 'bone')) {
  const { width, height } = stateTextureSize(ids.length);
  return { ids, kinds, data: new Uint8Array(width * height * 4) };
}

describe('layer state texture', () => {
  test('stateTextureSize and texelOf wrap at 256 columns', () => {
    expect(STATE_COLUMNS).toBe(256);
    expect(stateTextureSize(1)).toEqual({ width: 256, height: 1 });
    expect(stateTextureSize(256)).toEqual({ width: 256, height: 1 });
    expect(stateTextureSize(268)).toEqual({ width: 256, height: 2 });
    expect(stateTextureSize(0)).toEqual({ width: 256, height: 1 });
    expect(texelOf(0)).toEqual({ x: 0, y: 0 });
    expect(texelOf(267)).toEqual({ x: 11, y: 1 });
  });

  test('base colours and tints (moved from materials.ts)', () => {
    expect(BASE_COLORS).toEqual({
      bone: '#e8dcc4',
      cartilage: '#b9d3e6',
      disc: '#9fc5e8',
      tooth: '#f5f1e6',
      skin: '#e0b49a',
      hair: '#3b2a20',
      muscle: '#b5473a',
      tendon: '#e6dcc8',
      organ: '#c98b7d',
      artery: '#c0392b',
      vein: '#2f5fa7',
    });
    expect([SELECTED_TINT, HIGHLIGHT_TINT]).toEqual(['#3b82f6', '#f59e0b']);
  });

  test('writeLayerState: hidden → a=0; opacity 0.5 → 128 (solid); 0.49 → see-through; selected tints towards #3b82f6', () => {
    const ids = ['H', 'HALF', 'LESS', 'SEL', 'XRAY', 'CART', 'HI', 'ZERO'];
    const { kinds, data } = layer(ids, ids.map((id) => (id === 'CART' ? 'cartilage' : 'bone')));
    const visuals = new Map<string, PartVisual>([
      ['H', { ...none, visible: false }],
      ['HALF', { ...none, opacity: 0.5 }],
      ['LESS', { ...none, opacity: 0.49 }],
      ['SEL', { ...none, emphasis: 'selected' }],
      ['XRAY', { ...none, opacity: XRAY_OPACITY }],
      ['CART', none],
      ['HI', { ...none, emphasis: 'highlighted', color: '#ff0000' }],
      ['ZERO', { ...none, opacity: 0 }],
    ]);
    expect(writeLayerState(data, ids, kinds, visuals)).toBe(true);
    const bone = rgb(new Color(BASE_COLORS.bone));
    expect(texel(data, 0)).toEqual([...bone, 0]);
    expect(stateAt(data, 0)).toEqual({ hidden: true, seeThrough: true });
    expect(texel(data, 1)).toEqual([...bone, 128]);
    expect(stateAt(data, 1)).toEqual({ hidden: false, seeThrough: false });
    expect(texel(data, 2)).toEqual([...bone, 125]);
    expect(stateAt(data, 2)).toEqual({ hidden: false, seeThrough: true });
    expect(texel(data, 3)).toEqual([...mix(BASE_COLORS.bone, SELECTED_TINT), 255]);
    expect(stateAt(data, 3)).toEqual({ hidden: false, seeThrough: false });
    expect(texel(data, 4)).toEqual([...bone, 38]);
    expect(stateAt(data, 4)).toEqual({ hidden: false, seeThrough: true });
    expect(texel(data, 5)).toEqual([...rgb(new Color(BASE_COLORS.cartilage)), 255]);
    expect(texel(data, 6)).toEqual([...mix('#ff0000', HIGHLIGHT_TINT), 255]);
    expect(texel(data, 7)[3]).toBe(1); // drawn (barely), so still see-through rather than hidden
    expect(stateAt(data, 7)).toEqual({ hidden: false, seeThrough: true });
  });

  test('writeLayerState: the part at index 267 gets its own colour (second row)', () => {
    const ids = Array.from({ length: 268 }, (_, i) => `P${i}`);
    const { kinds, data } = layer(ids);
    expect(data.length).toBe(256 * 2 * 4);
    const visuals = new Map(ids.map((id) => [id, id === 'P267' ? { ...none, color: '#00ff00' } : none]));
    writeLayerState(data, ids, kinds, visuals);
    const { x, y } = texelOf(267);
    expect(texel(data, y * STATE_COLUMNS + x)).toEqual([...rgb(new Color('#00ff00')), 255]);
    expect(texel(data, 266)).toEqual([...rgb(new Color(BASE_COLORS.bone)), 255]);
    expect(texel(data, 268)).toEqual([0, 0, 0, 0]); // past the table: untouched
  });

  test('writeLayerState: content-equal visuals change nothing and return false', () => {
    const { ids, kinds, data } = layer(['A', 'B']);
    const make = () => new Map<string, PartVisual>([['A', { ...none, emphasis: 'selected' }], ['B', { ...none, opacity: 0.3 }]]);
    expect(writeLayerState(data, ids, kinds, make())).toBe(true);
    const before = data.slice();
    expect(writeLayerState(data, ids, kinds, make())).toBe(false);
    expect(data).toEqual(before);
    expect(writeLayerState(data, ids, kinds, new Map([['A', none], ['B', { ...none, opacity: 0.3 }]]))).toBe(true);
  });

  test('writeLayerState: a part missing from the visuals shows as default', () => {
    const { ids, kinds, data } = layer(['A']);
    writeLayerState(data, ids, kinds, new Map([['A', { ...none, visible: false }]]));
    expect(writeLayerState(data, ids, kinds, new Map())).toBe(true);
    expect(texel(data, 0)).toEqual([...rgb(new Color(BASE_COLORS.bone)), 255]);
  });
});

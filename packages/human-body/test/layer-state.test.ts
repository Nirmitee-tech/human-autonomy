import { Color, SRGBColorSpace } from 'three';
import { describe, expect, test } from 'vitest';
import type { BodyPart } from '../src/core/types';
import { XRAY_OPACITY, type PartVisual } from '../src/core/visuals';
import {
  BASE_COLORS,
  baseIdOf,
  HIGHLIGHT_TINT,
  NEUTRAL_SUFFIX,
  SELECTED_TINT,
  STATE_COLUMNS,
  stateAt,
  stateTextureSize,
  texelOf,
  writeLayerState,
  GREY_HAIR,
  ownColorOf,
} from '../src/scene/layer-state';

const none: PartVisual = { visible: true, emphasis: 'none', color: null, opacity: 1 };
/**
 * The colour bytes a texel holds for a final colour (three's linear working space): its sRGB encoding × 255. The
 * texture is sRGB, so the GPU decodes them back to the linear colour.
 */
const rgb = (c: Color) => {
  const srgb = c.getRGB(new Color(), SRGBColorSpace);
  return [srgb.r, srgb.g, srgb.b].map((x) => Math.round(x * 255));
};
/** The bytes of `#rrggbb`: what a texel holds for that colour, untinted. */
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** Tints mix in the linear working space, then the result is sRGB-encoded. */
const mix = (a: string, b: string) => rgb(new Color(a).lerp(new Color(b), 0.5));
const texel = (data: Uint8Array, i: number) => [...data.subarray(i * 4, i * 4 + 4)];
const HIDE_GENITALS = { showGenitals: false };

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
      membrane: '#dcaaa0',
      disc: '#9fc5e8',
      tooth: '#f5f1e6',
      skin: '#e0b49a',
      hair: '#3b2a20',
      muscle: '#b5473a',
      tendon: '#e6dcc8',
      organ: '#c98b7d',
      artery: '#c0392b',
      vein: '#2f5fa7',
      nerve: '#e3bd3f',
      ganglion: '#d39a2c',
      'spinal-cord': '#efdc9a',
      'lymph-vessel': '#6fae6b',
      'lymph-node': '#4b8f55',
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
    expect(writeLayerState(data, ids, kinds, visuals, HIDE_GENITALS)).toBe(true);
    const bone = hex(BASE_COLORS.bone);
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
    expect(texel(data, 5)).toEqual([...hex(BASE_COLORS.cartilage), 255]);
    expect(texel(data, 6)).toEqual([...mix('#ff0000', HIGHLIGHT_TINT), 255]);
    expect(texel(data, 7)[3]).toBe(1); // drawn (barely), so still see-through rather than hidden
    expect(stateAt(data, 7)).toEqual({ hidden: false, seeThrough: true });
  });

  test('writeLayerState: the part at index 267 gets its own colour (second row)', () => {
    const ids = Array.from({ length: 268 }, (_, i) => `P${i}`);
    const { kinds, data } = layer(ids);
    expect(data.length).toBe(256 * 2 * 4);
    const visuals = new Map(ids.map((id) => [id, id === 'P267' ? { ...none, color: '#00ff00' } : none]));
    writeLayerState(data, ids, kinds, visuals, HIDE_GENITALS);
    const { x, y } = texelOf(267);
    expect(texel(data, y * STATE_COLUMNS + x)).toEqual([0, 255, 0, 255]);
    expect(texel(data, 266)).toEqual([...hex(BASE_COLORS.bone), 255]);
    expect(texel(data, 268)).toEqual([0, 0, 0, 0]); // past the table: untouched
  });

  test('writeLayerState: content-equal visuals change nothing and return false', () => {
    const { ids, kinds, data } = layer(['A', 'B']);
    const make = () => new Map<string, PartVisual>([['A', { ...none, emphasis: 'selected' }], ['B', { ...none, opacity: 0.3 }]]);
    expect(writeLayerState(data, ids, kinds, make(), HIDE_GENITALS)).toBe(true);
    const before = data.slice();
    expect(writeLayerState(data, ids, kinds, make(), HIDE_GENITALS)).toBe(false);
    expect(data).toEqual(before);
    expect(writeLayerState(data, ids, kinds, new Map([['A', none], ['B', { ...none, opacity: 0.3 }]]), HIDE_GENITALS)).toBe(true);
  });

  test('writeLayerState: a part missing from the visuals shows as default', () => {
    const { ids, kinds, data } = layer(['A']);
    writeLayerState(data, ids, kinds, new Map([['A', { ...none, visible: false }]]), HIDE_GENITALS);
    expect(writeLayerState(data, ids, kinds, new Map(), HIDE_GENITALS)).toBe(true);
    expect(texel(data, 0)).toEqual([...hex(BASE_COLORS.bone), 255]);
  });
});

describe('sRGB colour bytes', () => {
  test('a texel holds the sRGB bytes of its colour: #b5473a (muscle) is 181, 71, 58', () => {
    const { ids, kinds, data } = layer(['M', 'C', 'S', 'H'], ['muscle', 'bone', 'bone', 'bone']);
    const visuals = new Map<string, PartVisual>([
      ['C', { ...none, color: '#b5473a', opacity: 0.3 }],
      ['S', { ...none, emphasis: 'selected' }],
      ['H', { ...none, emphasis: 'highlighted', color: '#ff0000' }],
    ]);
    writeLayerState(data, ids, kinds, visuals, HIDE_GENITALS);
    expect(texel(data, 0)).toEqual([181, 71, 58, 255]);
    expect(texel(data, 1)).toEqual([181, 71, 58, 77]); // alpha stays linear: opacity × 255
    // A tint mixes in the linear working space, then the mix is encoded (not the mean of the sRGB bytes).
    expect(texel(data, 2)).toEqual([174, 182, 223, 255]);
    expect(texel(data, 3)).toEqual([250, 115, 6, 255]);
  });

  // The texels held linear bytes before they held sRGB bytes. What the shader reads (the GPU decodes sRGB to the linear
  // working space) must stay within 1/255 per channel of what the linear bytes gave it.
  test('every visual combination decodes to the colour the linear texels gave the shader, within 1/255 per channel', () => {
    const cases: [BodyPart['kind'], Partial<PartVisual>][] = [
      ['bone', {}],
      ['cartilage', {}],
      ['skin', {}],
      ['organ', {}],
      ['muscle', {}],
      ['artery', {}],
      ['vein', {}],
      ['nerve', {}],
      ['ganglion', {}],
      ['spinal-cord', {}],
      ['lymph-vessel', {}],
      ['lymph-node', {}],
      ['bone', { emphasis: 'selected' }],
      ['bone', { emphasis: 'highlighted', color: '#ff0000' }],
      ['bone', { color: '#00ff00' }],
      ['bone', { emphasis: 'highlighted', color: '#00ff00' }],
      ['organ', { color: '#7a2e22' }],
      ['organ', { emphasis: 'selected', color: '#7a2e22' }],
    ];
    const ids = cases.map((_, i) => `P${i}`);
    const { kinds, data } = layer(ids, cases.map(([kind]) => kind));
    writeLayerState(data, ids, kinds, new Map(cases.map(([, v], i) => [ids[i]!, { ...none, ...v }])), HIDE_GENITALS);
    cases.forEach(([kind, v], i) => {
      // The final colour in the linear working space, and the bytes the linear texture held for it.
      const final = new Color(v.color ?? BASE_COLORS[kind]);
      if (v.emphasis) final.lerp(new Color(v.emphasis === 'selected' ? SELECTED_TINT : HIGHLIGHT_TINT), 0.5);
      const linearBytes = [final.r, final.g, final.b].map((x) => Math.round(x * 255));
      const [r, g, b] = texel(data, i);
      const decoded = new Color().setRGB(r! / 255, g! / 255, b! / 255, SRGBColorSpace); // as the GPU decodes it
      [decoded.r, decoded.g, decoded.b].forEach((x, c) => expect(Math.abs(x * 255 - linearBytes[c]!)).toBeLessThanOrEqual(1));
    });
  });
});

describe('per-part default colours', () => {
  const ids = ['LIVER', 'PLAIN', 'LIVER~neutral'];
  const defaults = new Map([['LIVER', '#7a2e22']]);
  const run = (visuals: Map<string, PartVisual>) => {
    const { kinds, data } = layer(ids, ['organ', 'organ', 'organ']);
    writeLayerState(data, ids, kinds, visuals, HIDE_GENITALS, defaults);
    return data;
  };

  test('a part with a default colour and no part colour writes that colour; others keep their kind colour', () => {
    const data = run(new Map());
    expect(texel(data, 0)).toEqual([0x7a, 0x2e, 0x22, 255]);
    expect(texel(data, 1)).toEqual([...hex(BASE_COLORS.organ), 255]);
  });

  test('a part colour overrides it, and a selected part is tinted from it', () => {
    expect(texel(run(new Map([['LIVER', { ...none, color: '#00ff00' }]])), 0)).toEqual([0, 255, 0, 255]);
    expect(texel(run(new Map([['LIVER', { ...none, emphasis: 'selected' }]])), 0)).toEqual([...mix('#7a2e22', SELECTED_TINT), 255]);
  });

  test('a neutral variant entry uses its part default colour', () => {
    expect(texel(run(new Map()), 2)).toEqual(texel(run(new Map()), 0));
  });
});

describe('ownColorOf', () => {
  test('hair is grey in the old body alone; a part\'s own colour wins; other kinds keep theirs', () => {
    expect(ownColorOf({ kind: 'hair' }, 'old')).toBe(GREY_HAIR);
    for (const age of ['baby', 'kid', 'young'] as const) expect(ownColorOf({ kind: 'hair' }, age)).toBeUndefined();
    expect(ownColorOf({ kind: 'hair', defaultColor: '#123456' }, 'old')).toBe('#123456');
    expect(ownColorOf({ kind: 'skin' }, 'old')).toBeUndefined();
    expect(ownColorOf({ kind: 'organ', defaultColor: '#7a2e22' }, 'young')).toBe('#7a2e22');
  });
});

describe('neutral variant entries', () => {
  test('NEUTRAL_SUFFIX and baseIdOf: a variant entry names its part; any other id is its own', () => {
    expect(NEUTRAL_SUFFIX).toBe('~neutral');
    expect(baseIdOf('FMA22984~neutral')).toBe('FMA22984');
    expect(baseIdOf('FMA22984')).toBe('FMA22984');
    expect(baseIdOf('FMA22984~neutralish')).toBe('FMA22984~neutralish');
  });

  // Skin of pelvis (P), the genital skin (S, sensitive) and the neutral patch over where S is cut out (P~neutral).
  const ids = ['P', 'S', 'P~neutral'];
  const kinds: BodyPart['kind'][] = ['skin', 'skin', 'skin'];
  const P: PartVisual = { ...none, emphasis: 'highlighted', color: '#00ff00', opacity: 1 };

  test('showGenitals false: the variant draws exactly as its part; the sensitive part (hidden by resolveVisuals) has alpha 0', () => {
    const { data } = layer(ids, kinds);
    writeLayerState(data, ids, kinds, new Map([['P', P], ['S', { ...none, visible: false }]]), { showGenitals: false });
    expect(texel(data, 2)).toEqual(texel(data, 0));
    expect(texel(data, 0)).toEqual([...mix('#00ff00', HIGHLIGHT_TINT), 255]);
    expect(texel(data, 1)[3]).toBe(0);
    // It follows the part's opacity and hiding too.
    writeLayerState(data, ids, kinds, new Map([['P', { ...P, emphasis: 'none', opacity: 0.3 }], ['S', { ...none, visible: false }]]), {
      showGenitals: false,
    });
    expect(texel(data, 2)).toEqual(texel(data, 0));
    expect(texel(data, 2)[3]).toBe(77);
    const hidden = new Map([['P', { ...P, visible: false }], ['S', { ...none, visible: false }]]);
    writeLayerState(data, ids, kinds, hidden, { showGenitals: false });
    expect(texel(data, 2)[3]).toBe(0);
  });

  test('showGenitals true: the variant has alpha 0; the sensitive part follows its own visual', () => {
    const { data } = layer(ids, kinds);
    const skin = hex(BASE_COLORS.skin);
    writeLayerState(data, ids, kinds, new Map([['P', P], ['S', { ...none, visible: false }]]), { showGenitals: false });
    const changed = writeLayerState(data, ids, kinds, new Map([['P', P], ['S', { ...none, opacity: 0.4 }]]), { showGenitals: true });
    expect(changed).toBe(true);
    expect(texel(data, 2)[3]).toBe(0);
    expect(texel(data, 1)).toEqual([...skin, 102]);
    expect(texel(data, 0)).toEqual([...mix('#00ff00', HIGHLIGHT_TINT), 255]); // the part itself is unchanged
    expect(stateAt(data, 2)).toEqual({ hidden: true, seeThrough: true }); // never hit
  });

  test('showGenitals that is truthy but not true (from untyped hosts) counts as off: the variant is drawn', () => {
    const { data } = layer(ids, kinds);
    // resolveVisuals hides the sensitive part for anything but true; the patch must cover the hole.
    const visuals = new Map([['P', P], ['S', { ...none, visible: false }]]);
    for (const showGenitals of ['false', 1, 'true', {}] as never[]) {
      writeLayerState(data, ids, kinds, visuals, { showGenitals });
      expect(texel(data, 2)).toEqual(texel(data, 0));
      expect(texel(data, 2)[3]).toBe(255);
      expect(texel(data, 1)[3]).toBe(0);
    }
  });
});

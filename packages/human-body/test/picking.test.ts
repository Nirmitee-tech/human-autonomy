import { describe, expect, test } from 'vitest';
import type { PartVisual } from '../src/core/visuals';
import { pickPart, TAP_MOVE_TOLERANCE_PX, toPressInfo } from '../src/scene/picking';

const vis = (m: Record<string, Partial<PartVisual>>) =>
  new Map<string, PartVisual>(
    Object.entries(m).map(([id, v]) => [id, { visible: true, emphasis: 'none', color: null, opacity: 1, ...v }]),
  );

describe('pickPart', () => {
  test('pickPart prefers a solid part over a nearer see-through one', () =>
    expect(pickPart([{ partId: 'A', distance: 1 }, { partId: 'B', distance: 2 }], vis({ A: { opacity: 0.15 }, B: { opacity: 0.5 } }))).toBe('B'));
  test('pickPart ignores hidden parts', () => expect(pickPart([{ partId: 'A', distance: 1 }], vis({ A: { visible: false } }))).toBeNull());
  test('nearest opaque wins regardless of order', () =>
    expect(pickPart([{ partId: 'B', distance: 3 }, { partId: 'A', distance: 2 }], vis({ A: {}, B: {} }))).toBe('A'));
  test('nearest see-through part when nothing solid is hit', () =>
    expect(
      pickPart(
        [{ partId: 'A', distance: 3 }, { partId: 'B', distance: 2 }, { partId: 'C', distance: 1 }],
        vis({ A: { opacity: 0.3 }, B: { opacity: 0.49 }, C: { visible: false } }),
      ),
    ).toBe('B'));
  test('no hits, or hits on parts without a visual, pick nothing', () => {
    expect(pickPart([], vis({ A: {} }))).toBeNull();
    expect(pickPart([{ partId: 'Z', distance: 1 }], vis({ A: {} }))).toBeNull();
  });
});

describe('toPressInfo', () => {
  test('maps the pointer to canvas pixels and copies the point', () => {
    const info = toPressInfo({ point: { x: 1, y: 2, z: 3 }, pointer: { x: 0.5, y: -0.5 } }, { width: 400, height: 200 }, 'male', 'skeleton');
    expect(info).toEqual({ point: [1, 2, 3], screen: { x: 300, y: 150 }, sex: 'male', system: 'skeleton' });
  });
  test('corners', () => {
    const at = (x: number, y: number) => toPressInfo({ point: { x: 0, y: 0, z: 0 }, pointer: { x, y } }, { width: 400, height: 200 }, 'male', 'skeleton').screen;
    expect(at(-1, 1)).toEqual({ x: 0, y: 0 });
    expect(at(1, -1)).toEqual({ x: 400, y: 200 });
  });
  test('tap tolerance is 6 px', () => expect(TAP_MOVE_TOLERANCE_PX).toBe(6));
});

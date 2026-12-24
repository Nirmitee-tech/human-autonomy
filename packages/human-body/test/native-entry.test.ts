// The React Native entry (HumanBody.native.tsx, picked by Metro) next to the web one: same props and
// handle, a <View> around R3F native's <Canvas>, the same Scene.
import { createElement, createRef, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import type { HumanBody as WebHumanBody } from '../src/HumanBody';
import type { HumanBody as NativeHumanBody } from '../src/HumanBody.native';
import type { HumanBodyHandle } from '../src/props';
import { CANVAS_CAMERA, Scene } from '../src/scene/Scene';

// What the native entry hands to react-native's View and to R3F native's Canvas (whose children need GL).
const seen = vi.hoisted(() => ({ view: null as Record<string, unknown> | null, canvas: null as Record<string, unknown> | null }));
vi.mock('react-native', () => ({
  View: (props: Record<string, unknown>) => {
    seen.view = props;
    return props.children;
  },
  PixelRatio: { get: () => 3 },
}));
vi.mock('@react-three/fiber/native', () => ({
  Canvas: (props: Record<string, unknown>) => {
    seen.canvas = props;
    return null;
  },
}));

// Compile-time: both entries take exactly the same prop keys (one HumanBodyProps, different style types).
type WebKeys = keyof ComponentProps<typeof WebHumanBody>;
type NativeKeys = keyof ComponentProps<typeof NativeHumanBody>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameKeys: Same<WebKeys, NativeKeys> = true;
// Native styles are React Native styles (arrays and falsy entries allowed).
const nativeStyle: ComponentProps<typeof NativeHumanBody>['style'] = [{ flex: 1 }, false, { height: 300 }];

const flatten = (style: unknown): Record<string, unknown> =>
  Object.assign({}, ...[style].flat(Infinity).filter((s): s is object => typeof s === 'object' && s !== null));

describe('React Native HumanBody', () => {
  test('both entries export a HumanBody component', async () => {
    const web = await import('../src/HumanBody');
    const native = await import('../src/HumanBody.native');
    expect(sameKeys && nativeStyle).toBeTruthy();
    expect(typeof web.HumanBody).toBe('function');
    expect(typeof native.HumanBody).toBe('function');
    expect(native.HumanBody).not.toBe(web.HumanBody);
  });

  test('renders a View with the style around a Canvas holding the shared Scene', async () => {
    const { HumanBody } = await import('../src/HumanBody.native');
    const ref = createRef<HumanBodyHandle>();
    const onPartPress = () => {};
    renderToString(
      createElement(HumanBody, {
        sex: 'male',
        ageGroup: 'old',
        xray: true,
        className: 'ignored',
        style: [{ height: 300 }, null],
        onPartHover: () => {},
        onPartPress,
        ref,
      }),
    );
    // Fills its parent unless the style says otherwise; className means nothing on native.
    expect(flatten(seen.view?.style)).toEqual({ width: '100%', height: 300 });
    expect(seen.view).not.toHaveProperty('className');
    expect(seen.canvas?.camera).toBe(CANVAS_CAMERA);
    const scene = seen.canvas?.children as ReactElement<Record<string, unknown>>;
    expect(scene.type).toBe(Scene);
    // Everything else reaches the Scene unchanged, ref included; no hover on touch screens.
    expect(scene.props).toEqual({ sex: 'male', ageGroup: 'old', xray: true, onPartPress, ref });
  });
});

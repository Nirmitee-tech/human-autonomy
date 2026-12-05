// React Native controls adapter (controls-platform.native.ts) on a stand-in for R3F native's pseudo-canvas.
import { PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { adaptControls, controlSpeedScale } from '../src/scene/controls-platform.native';

vi.mock('react-native', () => ({ PixelRatio: { get: () => 2.625 } }));

type Touch = { identifier: number; pageX: number; pageY: number; locationX: number; locationY: number };
type Logged = { type: string; pointerId: number; pageX?: number; pageY?: number; offsetX?: number; offsetY?: number; pointerType?: string };

/** Like R3F native's canvas (onContextCreate): a listener list per type, no dedupe, no propagation control. */
function pseudoCanvas() {
  const listeners = new Map<string, ((event: object) => void)[]>();
  const canvas = {
    style: {},
    clientWidth: 1170,
    clientHeight: 2532,
    addEventListener(type: string, listener: (event: object) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type: string, listener: (event: object) => void) {
      const list = listeners.get(type) ?? [];
      const i = list.indexOf(listener);
      if (i !== -1) list.splice(i, 1);
    },
    dispatchEvent(event: object) {
      Object.assign(event, { target: canvas });
      for (const listener of listeners.get((event as { type: string }).type) ?? []) listener(event);
      return true;
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    getRootNode: () => canvas,
    ownerDocument: null as unknown,
    count: (type: string) => listeners.get(type)?.length ?? 0,
  };
  canvas.ownerDocument = canvas;
  return canvas;
}
type Canvas = ReturnType<typeof pseudoCanvas>;

const touch = (identifier: number, x: number, y: number): Touch => ({ identifier, pageX: x, pageY: y, locationX: x, locationY: y - 100 });

/** R3F native's handleTouch for one RN Fabric event: one pointer event, fields of the first changed touch. */
function r3f(canvas: Canvas, type: string, changed: Touch[]) {
  const [first] = changed as [Touch];
  const nativeEvent = { ...first, changedTouches: changed, touches: changed };
  canvas.dispatchEvent(
    Object.assign(nativeEvent, { type, offsetX: first.locationX, offsetY: first.locationY, pointerType: 'touch', pointerId: first.identifier }),
  );
}
/** A platform that delivers one RN event per changed touch, all sharing changedTouches: R3F forwards every finger. */
function r3fEachTouch(canvas: Canvas, type: string, changed: Touch[]) {
  for (const t of changed) {
    canvas.dispatchEvent(Object.assign(t, { changedTouches: changed, type, offsetX: t.locationX, offsetY: t.locationY, pointerType: 'touch', pointerId: t.identifier }));
  }
}

/** Ends the current task: queued microtasks (the adapter's flush) run first. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const TYPES = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'];
/** Records pointer events in arrival order, listening after the adapter like OrbitControls' move/up listeners. */
function record(canvas: Canvas) {
  const events: Logged[] = [];
  for (const type of TYPES) canvas.addEventListener(type, (e) => void events.push({ ...(e as Logged) }));
  return { events, names: () => events.map((e) => `${e.type} ${e.pointerId}`) };
}

const detachers: (() => void)[] = [];
const adapt = (canvas: Canvas) => {
  const detach = adaptControls(canvas as unknown as HTMLElement, {} as OrbitControls);
  detachers.push(detach);
  return detach;
};
afterEach(() => detachers.splice(0).forEach((detach) => detach()));

describe('touch fan-out', () => {
  test('one finger passes straight through', async () => {
    const canvas = pseudoCanvas();
    adapt(canvas);
    const log = record(canvas);
    r3f(canvas, 'pointerdown', [touch(0, 100, 300)]);
    r3f(canvas, 'pointermove', [touch(0, 120, 300)]);
    r3f(canvas, 'pointerup', [touch(0, 120, 300)]);
    canvas.dispatchEvent({ type: 'pointermove', changedTouches: [touch(0, 1, 1), touch(1, 2, 2)] }); // no pointerId: left alone
    await nextTask();
    expect(log.names()).toEqual(['pointerdown 0', 'pointermove 0', 'pointerup 0', 'pointermove undefined']);
  });

  test('two fingers in one RN event: the finger R3F left out gets its own down, move and up', async () => {
    const canvas = pseudoCanvas();
    adapt(canvas);
    const log = record(canvas);
    r3f(canvas, 'pointerdown', [touch(0, 100, 300), touch(1, 200, 300)]);
    await nextTask();
    r3f(canvas, 'pointermove', [touch(0, 90, 300), touch(1, 260, 320)]);
    await nextTask();
    r3f(canvas, 'pointerup', [touch(0, 90, 300), touch(1, 260, 320)]);
    await nextTask();
    expect(log.names()).toEqual(['pointerdown 0', 'pointerdown 1', 'pointermove 0', 'pointermove 1', 'pointerup 0', 'pointerup 1']);
    expect(log.events[3]).toMatchObject({ type: 'pointermove', pointerId: 1, pointerType: 'touch', pageX: 260, pageY: 320, offsetX: 260, offsetY: 220 });
  });

  test('double forwarding: touches R3F already dispatched are not sent again', async () => {
    const canvas = pseudoCanvas();
    adapt(canvas);
    const log = record(canvas);
    r3fEachTouch(canvas, 'pointerdown', [touch(0, 100, 300), touch(1, 200, 300)]);
    r3fEachTouch(canvas, 'pointermove', [touch(0, 90, 300), touch(1, 260, 320)]);
    r3fEachTouch(canvas, 'pointerup', [touch(0, 90, 300), touch(1, 260, 320)]);
    await nextTask();
    expect(log.names()).toEqual(['pointerdown 0', 'pointerdown 1', 'pointermove 0', 'pointermove 1', 'pointerup 0', 'pointerup 1']);
  });

  test('a new RN event in the same task first sends what the previous one left out', async () => {
    const canvas = pseudoCanvas();
    adapt(canvas);
    const log = record(canvas);
    r3f(canvas, 'pointerdown', [touch(0, 100, 300), touch(1, 200, 300)]);
    r3f(canvas, 'pointermove', [touch(0, 90, 300), touch(1, 230, 300)]);
    r3f(canvas, 'pointermove', [touch(0, 80, 300), touch(1, 260, 300)]); // same RN shape again: latest position wins
    await nextTask();
    expect(log.names()).toEqual(['pointerdown 0', 'pointerdown 1', 'pointermove 0', 'pointermove 0', 'pointermove 1']);
    expect(log.events[4]).toMatchObject({ pageX: 260 });
  });

  test('when the gesture ends, pointers still down are cancelled', async () => {
    const canvas = pseudoCanvas();
    adapt(canvas);
    const log = record(canvas);
    // Taken away by another responder mid-pinch (R3F native: lostpointercapture).
    r3f(canvas, 'pointerdown', [touch(0, 100, 300), touch(1, 200, 300)]);
    await nextTask();
    r3f(canvas, 'lostpointercapture', [touch(0, 100, 300)]);
    expect(log.names()).toEqual(['pointerdown 0', 'pointerdown 1', 'pointercancel 0', 'pointercancel 1']);
    // All fingers up (R3F native: pointerleave) but one end never arrived.
    log.events.length = 0;
    r3f(canvas, 'pointerdown', [touch(2, 100, 300)]);
    r3f(canvas, 'pointerdown', [touch(3, 200, 300)]);
    r3f(canvas, 'pointerup', [touch(2, 100, 300)]);
    r3f(canvas, 'pointerleave', [touch(2, 100, 300)]);
    expect(log.names()).toEqual(['pointerdown 2', 'pointerdown 3', 'pointerup 2', 'pointercancel 3']);
    // A clean release cancels nothing, also when the last finger's up was still waiting to be sent.
    log.events.length = 0;
    r3f(canvas, 'pointerdown', [touch(4, 100, 300), touch(5, 200, 300)]);
    await nextTask();
    r3f(canvas, 'pointerup', [touch(4, 100, 300), touch(5, 200, 300)]);
    r3f(canvas, 'pointerleave', [touch(4, 100, 300), touch(5, 200, 300)]);
    await nextTask();
    expect(log.names()).toEqual(['pointerdown 4', 'pointerdown 5', 'pointerup 4', 'pointerup 5']);
  });

  test('detach removes every listener and drops a pending send', async () => {
    const canvas = pseudoCanvas();
    const before = ['pointerdown', 'pointermove', 'pointerup', 'pointerleave', 'lostpointercapture'].map((t) => canvas.count(t));
    const detach = adapt(canvas);
    const log = record(canvas);
    r3f(canvas, 'pointerdown', [touch(0, 100, 300), touch(1, 200, 300)]);
    detach();
    await nextTask();
    r3f(canvas, 'pointermove', [touch(0, 90, 300), touch(1, 260, 320)]);
    r3f(canvas, 'lostpointercapture', [touch(0, 90, 300)]);
    await nextTask();
    expect(log.names()).toEqual(['pointerdown 0', 'pointermove 0']);
    const after = ['pointerdown', 'pointermove', 'pointerup', 'pointerleave', 'lostpointercapture'].map((t) => canvas.count(t) - (TYPES.includes(t) ? 1 : 0));
    expect(after).toEqual(before);
  });
});

describe('with OrbitControls', () => {
  function rig(adapted: boolean) {
    const canvas = pseudoCanvas();
    const camera = new PerspectiveCamera(40, 390 / 844, 0.01, 100);
    camera.position.set(0, 0, 4);
    const controls = new OrbitControls(camera, canvas as unknown as HTMLElement);
    controls.update();
    if (adapted) adapt(canvas);
    const distance = () => camera.position.distanceTo(controls.target);
    // OrbitControls listens for moves on its document (the canvas here) while it holds a pointer.
    const holding = () => canvas.count('pointermove') - (adapted ? 1 : 0) > 0;
    return { canvas, camera, controls, distance, holding };
  }
  /** Fingers land one after the other, spread to twice their distance in one RN event, lift together. */
  async function pinchOut(canvas: Canvas) {
    r3f(canvas, 'pointerdown', [touch(0, 150, 400)]);
    r3f(canvas, 'pointerdown', [touch(1, 250, 400)]);
    await nextTask();
    r3f(canvas, 'pointermove', [touch(0, 100, 400), touch(1, 300, 400)]);
    await nextTask();
    r3f(canvas, 'pointerup', [touch(0, 100, 400), touch(1, 300, 400)]);
    r3f(canvas, 'pointerleave', [touch(0, 100, 400), touch(1, 300, 400)]);
    await nextTask();
  }
  async function drag(canvas: Canvas) {
    r3f(canvas, 'pointerdown', [touch(7, 100, 400)]);
    r3f(canvas, 'pointermove', [touch(7, 160, 400)]);
    r3f(canvas, 'pointerup', [touch(7, 160, 400)]);
    r3f(canvas, 'pointerleave', [touch(7, 160, 400)]);
    await nextTask();
  }

  test('without the adapter a pinch is under-applied and a finger stays stuck', async () => {
    const { canvas, controls, distance, holding } = rig(false);
    await pinchOut(canvas);
    controls.update();
    expect(distance()).toBeCloseTo(4 / 1.5, 6); // saw one finger move: 100 → 150 px apart, not 200
    expect(holding()).toBe(true);
  });

  test('a pinch zooms by the finger-distance ratio and the next one-finger drag rotates', async () => {
    const { canvas, camera, controls, distance, holding } = rig(true);
    await pinchOut(canvas);
    controls.update();
    expect(distance()).toBeCloseTo(2, 6);
    expect(holding()).toBe(false);
    const before = camera.position.clone();
    await drag(canvas);
    controls.update();
    expect(distance()).toBeCloseTo(2, 6);
    expect(camera.position.distanceTo(before)).toBeGreaterThan(0.01);
    expect(holding()).toBe(false);
  });

  test('after a pinch taken away by another responder, one finger rotates again', async () => {
    const { canvas, camera, controls, distance, holding } = rig(true);
    r3f(canvas, 'pointerdown', [touch(0, 150, 400), touch(1, 250, 400)]);
    await nextTask();
    r3f(canvas, 'lostpointercapture', [touch(0, 150, 400)]);
    expect(holding()).toBe(false);
    controls.update();
    const before = camera.position.clone();
    await drag(canvas);
    controls.update();
    expect(distance()).toBeCloseTo(4, 6); // a rotate, not a pinch against a stuck finger
    expect(camera.position.distanceTo(before)).toBeGreaterThan(0.01);
    expect(camera.position.y).toBeCloseTo(0, 6); // a horizontal drag keeps the camera level
  });
});

test('rotate and pan speeds scale with the pixel ratio (pseudo-canvas size is in device pixels)', () => {
  expect(controlSpeedScale()).toBe(2.625);
});

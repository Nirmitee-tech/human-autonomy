// React Native fixes for OrbitControls on R3F native's pseudo-canvas (Metro picks this over
// controls-platform.ts). Built from the Task 7 spike; the one place to adjust after device checks.
import { PixelRatio } from 'react-native';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/** An entry of an RN touch event's `changedTouches`. */
type RNTouch = { identifier: number; pageX: number; pageY: number; locationX: number; locationY: number };
/** The pointer-event fields OrbitControls and R3F read. */
type TouchPointer = { type: string; pointerId: number; pointerType: 'touch'; pageX: number; pageY: number; offsetX: number; offsetY: number };
/** What arrives at the canvas: R3F's RN touch events, or pointer events made here. */
type Arrival = { type: string; pointerId?: unknown; changedTouches?: unknown };

const POINTER_TYPES = ['pointerdown', 'pointermove', 'pointerup'] as const;
/** R3F native's names for "every finger is up" (PanResponder release) and "taken by another responder" (terminate). */
const GESTURE_ENDS = ['pointerleave', 'lostpointercapture'] as const;

/**
 * R3F native turns each RN touch event into one pointer event for the first changed touch only (RN's Fabric
 * events carry just that touch's fields). OrbitControls then misses the other fingers: a pinch is
 * under-applied or dead, and fingers lifting together leave a pointer stuck down, which breaks the next drag.
 *
 * - Each other changed touch gets its own pointer event once R3F has dispatched the RN event (at the end of
 *   the JS task, or sooner when the next RN event arrives). Consecutive dispatches with the same type and
 *   the same changed touches are one RN event; touches R3F dispatched itself are not sent again, so a
 *   platform that forwards every touch gets no duplicates.
 * - When the gesture ends (all fingers up, or taken away), pointers still down get a `pointercancel`.
 */
export function adaptControls(domElement: HTMLElement, _controls: OrbitControls): () => void {
  const down = new Set<number>(); // pointers OrbitControls holds
  /** The RN event being dispatched: touches R3F sent, and the latest of those it left out. */
  let batch: { key: string; sent: Set<number>; missing: Map<number, TouchPointer> } | null = null;
  let detached = false;

  const send = (pointer: Pick<TouchPointer, 'type' | 'pointerId'> & Partial<TouchPointer>) => {
    domElement.dispatchEvent(pointer as unknown as Event);
  };
  const flush = () => {
    const done = batch;
    batch = null;
    if (detached || !done) return;
    for (const [id, pointer] of done.missing) if (!done.sent.has(id)) send(pointer);
  };

  const onPointer = (event: Event) => {
    const { type, pointerId, changedTouches } = event as unknown as Arrival;
    if (typeof pointerId !== 'number') return;
    if (type === 'pointerdown') down.add(pointerId);
    if (type === 'pointerup') down.delete(pointerId);
    if (!Array.isArray(changedTouches)) return; // made here
    const touches = changedTouches as RNTouch[];
    const key = `${type} ${touches.map((t) => t.identifier).join(',')}`;
    if (batch?.key !== key) {
      flush();
      batch = { key, sent: new Set(), missing: new Map() };
      queueMicrotask(flush);
    }
    batch.sent.add(pointerId);
    for (const t of touches) {
      if (t.identifier === pointerId) continue;
      batch.missing.set(t.identifier, {
        type,
        pointerId: t.identifier,
        pointerType: 'touch',
        pageX: t.pageX,
        pageY: t.pageY,
        offsetX: t.locationX,
        offsetY: t.locationY,
      });
    }
  };

  const onGestureEnd = () => {
    flush();
    for (const pointerId of [...down]) send({ type: 'pointercancel', pointerId, pointerType: 'touch' });
    down.clear();
  };

  for (const type of POINTER_TYPES) domElement.addEventListener(type, onPointer);
  for (const type of GESTURE_ENDS) domElement.addEventListener(type, onGestureEnd);
  return () => {
    detached = true;
    for (const type of POINTER_TYPES) domElement.removeEventListener(type, onPointer);
    for (const type of GESTURE_ENDS) domElement.removeEventListener(type, onGestureEnd);
  };
}

/**
 * Multiplier for OrbitControls' rotate and pan speeds. R3F native's canvas reports its size in device pixels
 * while touches are in points, and OrbitControls divides by the size: without this, rotate and pan run
 * 1/pixel-ratio slow.
 */
export function controlSpeedScale(): number {
  return PixelRatio.get();
}

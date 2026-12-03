import type { Sex, SystemId } from '../core/types';
import type { PartVisual } from '../core/visuals';

/** Pointer travel (px) between press and release that still counts as a tap, not a drag. */
export const TAP_MOVE_TOLERANCE_PX = 6;

export type PartPressInfo = {
  /** World-space hit point, metres. */
  point: [number, number, number];
  /** Canvas pixels from the top-left corner. */
  screen: { x: number; y: number };
  sex: Sex;
  system: SystemId;
};

/** The nearest visible opaque part, else the nearest visible translucent (x-ray) part, else null. */
export function pickPart(hits: { partId: string; distance: number }[], visuals: Map<string, PartVisual>): string | null {
  let opaque: { partId: string; distance: number } | null = null;
  let translucent: { partId: string; distance: number } | null = null;
  for (const hit of hits) {
    const v = visuals.get(hit.partId);
    if (!v?.visible) continue;
    if (v.translucent) {
      if (!translucent || hit.distance < translucent.distance) translucent = hit;
    } else if (!opaque || hit.distance < opaque.distance) opaque = hit;
  }
  return (opaque ?? translucent)?.partId ?? null;
}

export function toPressInfo(
  e: { point: { x: number; y: number; z: number }; pointer: { x: number; y: number } },
  size: { width: number; height: number },
  sex: Sex,
  system: SystemId,
): PartPressInfo {
  return {
    point: [e.point.x, e.point.y, e.point.z],
    screen: { x: ((e.pointer.x + 1) / 2) * size.width, y: ((1 - e.pointer.y) / 2) * size.height },
    sex,
    system,
  };
}

import type { Catalog } from './catalog';
import type { SystemId } from './types';
import { SYSTEM_IDS } from './validate';

export interface ViewInputs {
  selectedIds?: string[];
  highlightedIds?: string[];
  hiddenIds?: string[];
  isolateIds?: string[];
  partColors?: Record<string, string>;
  xray?: boolean;
  /** The systems drawn, for skin's default opacity (the scene passes those with a model, see `layerOpacities`). */
  systems?: SystemId[];
  systemOpacity?: Partial<Record<SystemId, number>>;
  showGenitals?: boolean;
}

export interface PartVisual {
  /** False for a hidden part, which is neither drawn nor tappable; also when its layer's opacity is 0. */
  visible: boolean;
  emphasis: 'selected' | 'highlighted' | 'none';
  color: string | null;
  /** 0–1. Selected and highlighted parts are always drawn at 1. */
  opacity: number;
}

/** The opacity `xray` gives parts that are neither selected nor highlighted. */
export const XRAY_OPACITY = 0.15;
/** A part drawn below this opacity is see-through for taps (a solid part behind it wins); at or above it, solid. */
export const SEE_THROUGH_BELOW = 0.5;

/** The skin's default opacity when it is shown together with another system. */
export const SKIN_COMBINED_OPACITY = 0.3;

/**
 * Each layer's opacity, as the viewer draws it: 1, except skin shown with another system (0.3); `systemOpacity`
 * values win, clamped to [0, 1]. Non-numbers and unknown keys are ignored. Problems come back as dev-warning
 * messages. An `undefined` value (which the `Partial` type allows) is skipped silently, like a missing key. Public, so
 * an app's opacity controls can start from the opacity drawn.
 *
 * `shownSystems` are the systems that will be drawn: the scene passes those with a model for the sex shown, not
 * the requested list, so skin asked for with a system that has no model yet stays opaque over nothing.
 */
export function layerOpacities(
  shownSystems: SystemId[] | undefined,
  systemOpacity: Record<string, unknown> | undefined,
): { opacity: Record<SystemId, number>; warnings: string[] } {
  const opacity = Object.fromEntries(SYSTEM_IDS.map((id) => [id, 1])) as Record<SystemId, number>;
  if (shownSystems?.includes('skin') && shownSystems.some((s) => s !== 'skin')) opacity.skin = SKIN_COMBINED_OPACITY;
  const warnings: string[] = [];
  for (const [key, value] of Object.entries(systemOpacity ?? {})) {
    if (value === undefined) continue;
    if (!(SYSTEM_IDS as readonly string[]).includes(key)) {
      warnings.push(`systemOpacity.${key} is not a system; ignored.`);
    } else if (typeof value !== 'number' || Number.isNaN(value)) {
      warnings.push(`systemOpacity.${key} ${typeof value === 'string' ? JSON.stringify(value) : String(value)} is not a number; ignored.`);
    } else {
      const clamped = Math.min(1, Math.max(0, value));
      if (clamped !== value) warnings.push(`systemOpacity.${key} ${value} is outside 0–1; clamped to ${clamped}.`);
      opacity[key as SystemId] = clamped;
    }
  }
  return { opacity, warnings };
}

export function isSeeThrough(v: PartVisual): boolean {
  return v.opacity < SEE_THROUGH_BELOW;
}

export function resolveVisuals(
  catalog: Catalog,
  partIds: string[],
  v: ViewInputs,
): { visuals: Map<string, PartVisual>; unknownIds: string[] } {
  const unknown = new Set<string>();
  const expand = (ids: string[] | undefined): Set<string> => {
    const r = catalog.expandIds(ids ?? []);
    for (const u of r.unknownIds) unknown.add(u);
    return new Set(r.partIds);
  };
  const selected = expand(v.selectedIds);
  const highlighted = expand(v.highlightedIds);
  const hidden = expand(v.hiddenIds);
  const isolated = expand(v.isolateIds);
  // Decided from the known IDs: a stale ID alone must not hide the whole body. A known part without a
  // mesh (the coccyx) still isolates, leaving nothing visible.
  const isolating = isolated.size > 0;
  const colors = v.partColors ?? {};
  for (const key of Object.keys(colors)) if (!catalog.getPart(key)) unknown.add(key);

  const layer = layerOpacities(v.systems, v.systemOpacity).opacity;
  const visuals = new Map<string, PartVisual>();
  for (const id of partIds) {
    const emphasis = selected.has(id) ? 'selected' : highlighted.has(id) ? 'highlighted' : 'none';
    const known = catalog.getPart(id) as { path?: string[]; partOf?: string } | undefined;
    let color: string | null = colors[id] ?? (known?.partOf !== undefined ? colors[known.partOf] : undefined) ?? null;
    if (color === null) {
      const path = known?.path ?? [];
      for (let i = path.length - 1; i >= 0; i--) {
        const g = path[i];
        if (g !== undefined && colors[g] !== undefined) {
          color = colors[g]!;
          break;
        }
      }
    }
    const part = catalog.getPart(id) as { system?: SystemId; sensitive?: true } | undefined;
    const own = (part?.system !== undefined ? layer[part.system] : undefined) ?? 1;
    const opacity = emphasis !== 'none' ? 1 : Math.min(own, v.xray ? XRAY_OPACITY : 1);
    visuals.set(id, {
      // Sensitive parts win over isolate and every other prop. A part of a layer at opacity 0 is neither drawn nor
      // tapped (ruling R24); selected and highlighted ones are at 1.
      visible: (!isolating || isolated.has(id)) && !hidden.has(id) && !(part?.sensitive && v.showGenitals !== true) && opacity > 0,
      emphasis,
      color,
      opacity,
    });
  }
  return { visuals, unknownIds: [...unknown] };
}

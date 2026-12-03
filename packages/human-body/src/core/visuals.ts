import type { Catalog } from './catalog';

export interface ViewInputs {
  selectedIds?: string[];
  highlightedIds?: string[];
  hiddenIds?: string[];
  isolateIds?: string[];
  partColors?: Record<string, string>;
  xray?: boolean;
}

export interface PartVisual {
  visible: boolean;
  emphasis: 'selected' | 'highlighted' | 'none';
  color: string | null;
  translucent: boolean;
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

  const visuals = new Map<string, PartVisual>();
  for (const id of partIds) {
    const emphasis = selected.has(id) ? 'selected' : highlighted.has(id) ? 'highlighted' : 'none';
    let color: string | null = colors[id] ?? null;
    if (color === null) {
      const path = (catalog.getPart(id) as { path?: string[] } | undefined)?.path ?? [];
      for (let i = path.length - 1; i >= 0; i--) {
        const g = path[i];
        if (g !== undefined && colors[g] !== undefined) {
          color = colors[g]!;
          break;
        }
      }
    }
    visuals.set(id, {
      visible: (!isolating || isolated.has(id)) && !hidden.has(id),
      emphasis,
      color,
      translucent: !!v.xray && emphasis === 'none',
    });
  }
  return { visuals, unknownIds: [...unknown] };
}

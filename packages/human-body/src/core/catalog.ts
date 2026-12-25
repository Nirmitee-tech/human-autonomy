import { layers } from '../data/index';
import { kindInAgeGroup, partInAgeGroup } from './age-groups';
import { createSearchIndex } from './search';
import type { AgeGroup, BodyGroup, BodyPart, CatalogData, ModelInfo, Sex, SystemId } from './types';

export interface PartFilter {
  sex?: Sex;
  /** The parts in this group's body (or bodies): none for a group, sex and system with no model. */
  ageGroup?: AgeGroup;
  system?: SystemId;
  /** With `ageGroup`, what the part is at that age: a baby's kneecap is cartilage. */
  kind?: BodyPart['kind'];
  region?: string;
  side?: BodyPart['side'];
}

export interface Catalog {
  getPart(id: string): BodyPart | BodyGroup | undefined;
  listParts(filter?: PartFilter): BodyPart[];
  searchParts(query: string, limit?: number): BodyPart[];
  getChildren(id: string): (BodyPart | BodyGroup)[];
  getAncestors(id: string): BodyGroup[];
  getAvailableModels(): ModelInfo[];
  expandIds(ids: string[]): { partIds: string[]; unknownIds: string[] };
}

/** A deep copy of plain data (objects, arrays, primitives), frozen at every level. */
function frozenCopy<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  const copy = Array.isArray(value)
    ? value.map(frozenCopy)
    : Object.fromEntries(Object.entries(value).map(([key, v]) => [key, frozenCopy(v)]));
  return Object.freeze(copy) as T;
}

/**
 * A catalog over `data`: one layer's data, or several layers' merged. It keeps a frozen copy, so the parts,
 * groups and models it hands out cannot be changed by a host (writes throw in strict mode), and later changes
 * to `data` do not reach it. Layers must share one `version`, and a part or group id may appear in only one
 * layer; a model (sex + age group + system) listed by several layers is kept once, at its first listing.
 */
export function createCatalog(data: CatalogData | readonly CatalogData[]): Catalog {
  const layerData = (Array.isArray(data) ? data : [data]) as readonly CatalogData[];
  const version = layerData[0]?.version ?? 1;
  if (layerData.some((l) => l.version !== version)) throw new Error('catalog layers disagree on version');
  const parts = new Map<string, BodyPart>();
  const groups = new Map<string, BodyGroup>();
  const seen = new Set<string>();
  const claim = (id: string) => {
    if (seen.has(id)) throw new Error(`duplicate id ${id} across the catalog layers`);
    seen.add(id);
  };
  for (const layer of layerData) {
    for (const p of layer.parts) claim(p.id);
    for (const g of layer.groups) claim(g.id);
  }
  const models = new Map<string, ModelInfo>();
  for (const m of layerData.flatMap((l) => l.models)) {
    const key = `${m.sex}/${m.ageGroup}/${m.system}`;
    if (!models.has(key)) models.set(key, m);
  }
  const catalogData: CatalogData = frozenCopy({
    version,
    parts: layerData.flatMap((l) => l.parts),
    groups: layerData.flatMap((l) => l.groups),
    models: [...models.values()],
  });
  for (const p of catalogData.parts) parts.set(p.id, p);
  for (const g of catalogData.groups) groups.set(g.id, g);
  /** Whole bone → the pieces a child has it in. */
  const pieces = new Map<string, string[]>();
  for (const p of catalogData.parts) if (p.partOf !== undefined) pieces.set(p.partOf, [...(pieces.get(p.partOf) ?? []), p.id]);
  const index = createSearchIndex(catalogData.parts);

  const getPart = (id: string) => parts.get(id) ?? groups.get(id);

  const getChildren = (id: string) => {
    const g = groups.get(id);
    if (!g) return [];
    return g.childIds.flatMap((c) => {
      const n = getPart(c);
      return n ? [n] : [];
    });
  };

  const getAncestors = (id: string) => {
    const node = getPart(id);
    if (!node) return [];
    return node.path.flatMap((gid) => {
      const g = groups.get(gid);
      return g ? [g] : [];
    });
  };

  const collect = (id: string, out: string[], seen: Set<string>) => {
    if (seen.has(id)) return;
    seen.add(id);
    const g = groups.get(id);
    if (g) for (const c of g.childIds) collect(c, out, seen);
    else out.push(id);
  };

  return {
    getPart,
    getChildren,
    getAncestors,
    listParts(filter = {}) {
      const { sex, ageGroup, system, kind, region, side } = filter;
      // With an age group: the sexes that have a model of it, per system.
      const built = new Map<SystemId, Sex[]>();
      if (ageGroup !== undefined) for (const m of catalogData.models) if (m.ageGroup === ageGroup) built.set(m.system, [...(built.get(m.system) ?? []), m.sex]);
      return catalogData.parts.filter(
        (p) =>
          (sex === undefined || p.models[sex] !== undefined) &&
          (ageGroup === undefined ||
            (partInAgeGroup(p, ageGroup) && (built.get(p.system) ?? []).some((s) => (sex === undefined || s === sex) && p.models[s] !== undefined))) &&
          (system === undefined || p.system === system) &&
          (kind === undefined || (ageGroup === undefined ? p.kind : kindInAgeGroup(p, ageGroup)) === kind) &&
          (region === undefined || p.region === region) &&
          (side === undefined || p.side === side),
      );
    },
    searchParts: (query, limit = 20) => index.search(query, limit),
    getAvailableModels: () => [...catalogData.models],
    expandIds(ids) {
      const partIds: string[] = [];
      const unknownIds: string[] = [];
      const seen = new Set<string>();
      const seenUnknown = new Set<string>();
      for (const id of ids) {
        if (parts.has(id)) {
          for (const p of [id, ...(pieces.get(id) ?? [])]) {
            if (!seen.has(p)) {
              seen.add(p);
              partIds.push(p);
            }
          }
        } else if (groups.has(id)) {
          // dedupe parts across groups: collect into temp then merge
          const tmp: string[] = [];
          collect(id, tmp, new Set());
          for (const p of tmp) {
            if (!seen.has(p)) {
              seen.add(p);
              partIds.push(p);
            }
          }
        } else if (!seenUnknown.has(id)) {
          seenUnknown.add(id);
          unknownIds.push(id);
        }
      }
      return { partIds, unknownIds };
    },
  };
}

/** The catalog of the bundled data (used by the scene; the functions below are bound to it). */
export const catalog = createCatalog(layers);

export const getPart = catalog.getPart;
export const listParts = catalog.listParts;
export const searchParts = catalog.searchParts;
export const getChildren = catalog.getChildren;
export const getAncestors = catalog.getAncestors;
export const getAvailableModels = catalog.getAvailableModels;
export const expandIds = catalog.expandIds;

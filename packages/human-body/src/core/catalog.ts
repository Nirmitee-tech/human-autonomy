import data from '@nirmitee/human-body/data/skeleton.json';
import { createSearchIndex } from './search';
import type { BodyGroup, BodyPart, CatalogData, ModelInfo, Sex, SystemId } from './types';

export interface PartFilter {
  sex?: Sex;
  system?: SystemId;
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

export function createCatalog(catalogData: CatalogData): Catalog {
  const parts = new Map<string, BodyPart>();
  const groups = new Map<string, BodyGroup>();
  for (const p of catalogData.parts) parts.set(p.id, p);
  for (const g of catalogData.groups) groups.set(g.id, g);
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
      const { sex, system, kind, region, side } = filter;
      return catalogData.parts.filter(
        (p) =>
          (sex === undefined || p.models[sex] !== undefined) &&
          (system === undefined || p.system === system) &&
          (kind === undefined || p.kind === kind) &&
          (region === undefined || p.region === region) &&
          (side === undefined || p.side === side),
      );
    },
    searchParts: (query, limit = 20) => index.search(query, limit),
    getAvailableModels: () => catalogData.models.map((m) => ({ ...m })),
    expandIds(ids) {
      const partIds: string[] = [];
      const unknownIds: string[] = [];
      const seen = new Set<string>();
      const seenUnknown = new Set<string>();
      for (const id of ids) {
        if (parts.has(id)) {
          if (!seen.has(id)) {
            seen.add(id);
            partIds.push(id);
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
export const catalog = createCatalog(data as unknown as CatalogData);

export const getPart = catalog.getPart;
export const listParts = catalog.listParts;
export const searchParts = catalog.searchParts;
export const getChildren = catalog.getChildren;
export const getAncestors = catalog.getAncestors;
export const getAvailableModels = catalog.getAvailableModels;
export const expandIds = catalog.expandIds;

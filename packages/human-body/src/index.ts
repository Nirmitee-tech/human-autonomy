export type * from './core/types';
export type { Catalog, PartFilter } from './core/catalog';
export {
  createCatalog,
  getPart,
  listParts,
  searchParts,
  getChildren,
  getAncestors,
  getAvailableModels,
  expandIds,
} from './core/catalog';
export { Groups } from './core/groups';
export { attribution } from './core/attribution';
export { VERSION } from './version';
export { validateProps, HumanBodyError } from './core/validate';
export type { IssueCode } from './core/validate';
export { resolveVisuals } from './core/visuals';
export type { ViewInputs, PartVisual } from './core/visuals';
export { HumanBody } from './HumanBody';
export type { HumanBodyProps, HumanBodyHandle } from './props';
export type { PartPressInfo } from './scene/picking';
export { DEFAULT_ASSET_BASE, modelUrl } from './scene/assets';
export type { ModelUrls } from './scene/assets';

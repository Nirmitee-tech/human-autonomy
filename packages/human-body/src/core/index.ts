// The 3D-free entry, `@nirmitee/human-body/core`: the catalog, search, groups, attribution, prop validation
// and per-part visual state, with nothing that imports React or three.js. Loads in plain Node, Next.js
// Server Components and test runners. Keep every import here inside src/core (and type-only).
export type * from './types';
export type { Catalog, PartFilter } from './catalog';
export {
  createCatalog,
  getPart,
  listParts,
  searchParts,
  getChildren,
  getAncestors,
  getAvailableModels,
  expandIds,
} from './catalog';
export { Groups } from './groups';
export { attribution } from './attribution';
export { AGE_GROUPS, ageGroupOf, kindInAgeGroup, partInAgeGroup } from './age-groups';
export { validateProps, HumanBodyError, SYSTEM_IDS } from './validate';
export type { IssueCode } from './validate';
export { layerOpacities, resolveVisuals } from './visuals';
export type { ViewInputs, PartVisual } from './visuals';

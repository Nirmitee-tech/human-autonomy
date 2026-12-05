// The full entry: the data API (also available 3D-free as `@nirmitee/human-body/core`) and the viewer.
export * from './core';
export { VERSION } from './version';
export { HumanBody } from './HumanBody';
export type { HumanBodyProps, HumanBodyHandle } from './props';
export type { PartPressInfo } from './scene/picking';
export { DEFAULT_ASSET_BASE, modelUrl } from './scene/assets';
export type { ModelUrls } from './scene/assets';

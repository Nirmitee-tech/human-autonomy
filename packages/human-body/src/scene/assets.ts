import type { AgeGroup, ModelInfo, Sex, SystemId } from '../core/types';
import { VERSION } from '../version';

/** This package version's own files on jsDelivr. */
export const DEFAULT_ASSET_BASE = `https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/assets`;

/** Explicit model URLs by `${sex}/${ageGroup}/${system}`, e.g. a bundled local file on React Native. */
export type ModelUrls = Partial<Record<`${Sex}/${AgeGroup}/${SystemId}`, string>>;

export function modelUrl(m: ModelInfo, o: { assetBaseUrl?: string; modelUrls?: ModelUrls }): string {
  const explicit = o.modelUrls?.[`${m.sex}/${m.ageGroup}/${m.system}`];
  if (explicit !== undefined) return explicit;
  const base = (o.assetBaseUrl ?? DEFAULT_ASSET_BASE).replace(/\/+$/, '');
  return `${base}/${m.file}`;
}

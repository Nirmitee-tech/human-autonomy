import { describe, expect, test } from 'vitest';
import type { ModelInfo } from '../src/core/types';
import { DEFAULT_ASSET_BASE, modelUrl } from '../src/scene/assets';
import { VERSION } from '../src/version';

const male: ModelInfo = { sex: 'male', ageGroup: 'young', system: 'skeleton', file: 'male/young/skeleton.glb', representsAge: 30 };

describe('modelUrl', () => {
  test('modelUrl prefers explicit url, then base', () => {
    expect(modelUrl(male, { modelUrls: { 'male/young/skeleton': 'file:///x.glb' } })).toBe('file:///x.glb');
    expect(modelUrl(male, { assetBaseUrl: '/assets/' })).toBe('/assets/male/young/skeleton.glb');
    expect(modelUrl(male, {})).toBe(`https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/assets/male/young/skeleton.glb`);
  });
  test('default base is this version on jsDelivr', () =>
    expect(DEFAULT_ASSET_BASE).toBe(`https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/assets`));
  test('base with or without trailing slashes', () => {
    expect(modelUrl(male, { assetBaseUrl: 'https://x.test/a' })).toBe('https://x.test/a/male/young/skeleton.glb');
    expect(modelUrl(male, { assetBaseUrl: 'https://x.test/a//' })).toBe('https://x.test/a/male/young/skeleton.glb');
  });
  test('an explicit url for another model does not apply', () =>
    expect(modelUrl(male, { assetBaseUrl: '/a', modelUrls: { 'female/young/skeleton': '/f.glb' } })).toBe('/a/male/young/skeleton.glb'));
  test('explicit url wins over base', () =>
    expect(modelUrl(male, { assetBaseUrl: '/a', modelUrls: { 'male/young/skeleton': '/m.glb' } })).toBe('/m.glb'));
});

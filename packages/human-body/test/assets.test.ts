import { describe, expect, test } from 'vitest';
import type { ModelInfo } from '../src/core/types';
import { DEFAULT_ASSET_BASE, modelUrl } from '../src/scene/assets';
import { VERSION } from '../src/version';

const male: ModelInfo = { sex: 'male', system: 'skeleton', file: 'male/skeleton.glb', ages: [1, 100], representsAge: 30 };

describe('modelUrl', () => {
  test('modelUrl prefers explicit url, then base', () => {
    expect(modelUrl(male, { modelUrls: { 'male/skeleton': 'file:///x.glb' } })).toBe('file:///x.glb');
    expect(modelUrl(male, { assetBaseUrl: '/assets/' })).toBe('/assets/male/skeleton.glb');
    expect(modelUrl(male, {})).toBe(`https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/assets/male/skeleton.glb`);
  });
  test('default base is this version on jsDelivr', () =>
    expect(DEFAULT_ASSET_BASE).toBe(`https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/assets`));
  test('base with or without trailing slashes', () => {
    expect(modelUrl(male, { assetBaseUrl: 'https://x.test/a' })).toBe('https://x.test/a/male/skeleton.glb');
    expect(modelUrl(male, { assetBaseUrl: 'https://x.test/a//' })).toBe('https://x.test/a/male/skeleton.glb');
  });
  test('an explicit url for another model does not apply', () =>
    expect(modelUrl(male, { assetBaseUrl: '/a', modelUrls: { 'female/skeleton': '/f.glb' } })).toBe('/a/male/skeleton.glb'));
  test('explicit url wins over base', () =>
    expect(modelUrl(male, { assetBaseUrl: '/a', modelUrls: { 'male/skeleton': '/m.glb' } })).toBe('/m.glb'));
});

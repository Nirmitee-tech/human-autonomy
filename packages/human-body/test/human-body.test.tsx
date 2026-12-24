import { renderToString } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import * as pkg from '../src/index';

describe('web HumanBody', () => {
  test('renders a div with className and style around a canvas, also on the server', () => {
    const html = renderToString(<pkg.HumanBody sex="male" className="viewer" style={{ height: 300 }} />);
    expect(html).toMatch(/^<div class="viewer" style="position:relative;width:100%;height:300px">/);
    expect(html).toContain('<canvas');
  });
  test('the package exports the component and asset helpers', () => {
    expect(typeof pkg.HumanBody).toBe('function');
    expect(pkg.modelUrl(pkg.getAvailableModels()[0]!, { assetBaseUrl: '/a' })).toBe('/a/male/young/skeleton.glb');
    expect(pkg.DEFAULT_ASSET_BASE).toContain(`@nirmitee/human-body@${pkg.VERSION}/assets`);
  });
});

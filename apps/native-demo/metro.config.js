// Expo's default config detects the pnpm workspace: it watches the workspace packages (so a rebuilt
// @nirmitee/human-body reaches a running dev server) and resolves from the root node_modules.
// The app uses the package's built files (lib/module); Metro picks the `.native.js` files there
// (HumanBody.native.js, scene/controls-platform.native.js) by platform extension.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The skeleton model ships as a GLB asset inside the package.
config.resolver.assetExts.push('glb');

// One copy of three. R3F's native build is CommonJS, so Metro resolves its
// require('three') with the "require" condition (build/three.cjs) while ESM
// imports (the package, three/addons) get build/three.module.js: two copies of
// three in one bundle. Pin every bare 'three' request to the ESM build.
const threeModule = path.join(path.dirname(require.resolve('three')), 'three.module.js');
const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'three') return { type: 'sourceFile', filePath: threeModule };
  return (upstreamResolve ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;

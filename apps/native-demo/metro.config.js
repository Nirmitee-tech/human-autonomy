// Expo's default config detects the pnpm workspace: it watches the workspace packages (so edits to
// @nirmitee/human-body reach a running dev server) and resolves from the root node_modules.
// The package's "react-native" export condition points Metro at its TypeScript source (src/index.ts);
// Metro compiles it and picks the `.native` files there (HumanBody.native.tsx,
// scene/controls-platform.native.ts) by platform extension. The package README copies this config.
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

// Expo's default config detects the pnpm workspace (watches workspace packages,
// resolves from the root node_modules).
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const repoRoot = path.resolve(__dirname, '../..');

config.resolver.assetExts.push('glb');

// packages/human-body has no package.json yet, so Expo does not add it to
// watchFolders. The GLB bundles and serves without this (Metro reads assets from
// disk), but watching it lets a rebuilt GLB reach the running dev server.
const humanBody = path.join(repoRoot, 'packages/human-body');
if (!config.watchFolders.includes(humanBody)) config.watchFolders.push(humanBody);

// One copy of three. R3F's native build is CommonJS, so Metro resolves its
// require('three') with the "require" condition (build/three.cjs) while ESM
// imports (this app, three/addons) get build/three.module.js: two copies of
// three in one bundle. Pin every bare 'three' request to the ESM build.
const threeModule = path.join(path.dirname(require.resolve('three')), 'three.module.js');
const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'three') return { type: 'sourceFile', filePath: threeModule };
  return (upstreamResolve ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;

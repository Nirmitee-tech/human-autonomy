// What `npm pack` would publish (spec §7, §9.4): the web build, the TypeScript source Metro compiles, the
// catalog, the model and the attribution; no tests or caches; under 12 MB. Builds first, so it checks the
// real build output.
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';
import { beforeAll, describe, expect, test } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const quiet: ExecFileSyncOptionsWithStringEncoding = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

let files: string[] = [];
let unpackedSize = 0;

beforeAll(async () => {
  execFileSync('npm', ['run', 'build'], quiet);
  const [report] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], quiet));
  files = report.files.map((f: { path: string }) => f.path);
  unpackedSize = report.unpackedSize;
  await init;
}, 120_000);

describe('npm package', () => {
  test('ships the web build, the TypeScript source, the catalog, the model and the attribution', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'lib/module/index.js',
        'lib/module/HumanBody.native.js',
        'lib/module/data/skeleton.json',
        'lib/typescript/src/index.d.ts',
        'src/index.ts',
        'src/HumanBody.native.tsx',
        'src/data/skeleton.json',
        'assets/male/skeleton.glb',
        'ATTRIBUTION.md',
        'README.md',
        'package.json',
      ]),
    );
  });

  test('has no tests, caches or build leftovers, and stays under 12 MB unpacked', () => {
    const unwanted = /(^|\/)(test|__tests__|\.cache|\.vitest|node_modules|scripts)\/|\.test\.[cm]?[jt]sx?$|\.tmp$|\.tgz$/;
    expect(files.filter((f) => unwanted.test(f))).toEqual([]);
    expect(unpackedSize).toBeLessThan(12 * 1024 * 1024);
  });

  test('React Native gets the TypeScript source, every other bundler the ESM build', () => {
    expect(Object.entries(pkg.exports['.'])).toEqual([
      ['types', './lib/typescript/src/index.d.ts'],
      ['react-native', './src/index.ts'],
      ['default', './lib/module/index.js'],
    ]);
    expect(pkg['react-native']).toBe('./src/index.ts'); // Metro with package exports turned off
    expect(pkg.main).toBe('./lib/module/index.js');
    expect(pkg.sideEffects).toBe(false);
  });

  test('every export target is in the package', () => {
    const examples: Record<string, string> = { './data/*': 'skeleton.json', './assets/*': 'male/skeleton.glb' };
    const targets = (value: unknown): string[] =>
      typeof value === 'string' ? [value] : Object.values(value as Record<string, unknown>).flatMap(targets);
    const missing: string[] = [];
    for (const [subpath, value] of Object.entries(pkg.exports)) {
      for (const target of targets(value)) {
        const example = subpath.includes('*') ? examples[subpath] : '';
        if (example === undefined) missing.push(`${subpath}: no example file for the pattern`);
        else if (!files.includes(target.replace('*', example).replace(/^\.\//, ''))) missing.push(`${subpath}: ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test('relative imports in lib/module are fully specified and reach the web files (strict ESM bundlers)', () => {
    const js = files.filter((f) => f.startsWith('lib/module/') && f.endsWith('.js'));
    expect(js.length).toBeGreaterThan(10);
    const problems: string[] = [];
    for (const file of js) {
      const [imports] = parse(readFileSync(join(root, file), 'utf8'), file);
      for (const { n } of imports) {
        if (n === undefined || !n.startsWith('.')) continue;
        const target = posix.join(posix.dirname(file), n);
        if (!/\.(js|json)$/.test(n) || !files.includes(target) || target.includes('.native.')) problems.push(`${file}: '${n}'`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('peers: React, three and React Three Fiber; React DOM, React Native and the Expo modules optional', () => {
    expect(pkg.peerDependencies).toEqual({
      '@react-three/fiber': '^9.8',
      react: '>=19 <19.4',
      three: '>=0.187',
      'react-dom': '>=19 <19.4',
      'react-native': '>=0.78',
      'expo-gl': '>=11.0',
      'expo-asset': '>=8.4',
      'expo-file-system': '>=11.0',
    });
    const optional = ['react-dom', 'react-native', 'expo-gl', 'expo-asset', 'expo-file-system'];
    expect(Object.keys(pkg.peerDependenciesMeta).sort()).toEqual([...optional].sort());
    for (const name of optional) expect(pkg.peerDependenciesMeta[name]).toEqual({ optional: true });
  });
});

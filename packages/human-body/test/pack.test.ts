// What `npm pack` would publish (spec §7, §9.4): the web build, the TypeScript source Metro compiles, the
// catalog, the model and the attribution; no tests or caches; under 75 MB unpacked. Builds first, so it checks the
// real build output.
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';
import ts from 'typescript';
import { beforeAll, describe, expect, test } from 'vitest';
import { getAvailableModels } from '../src/core/index';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const quiet: ExecFileSyncOptionsWithStringEncoding = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

let files: string[] = [];
let sizes: Record<string, number> = {};
let unpackedSize = 0;

beforeAll(async () => {
  execFileSync('npm', ['run', 'build'], quiet);
  const [report] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], quiet));
  files = report.files.map((f: { path: string }) => f.path);
  sizes = Object.fromEntries(report.files.map((f: { path: string; size: number }) => [f.path, f.size]));
  unpackedSize = report.unpackedSize;
  await init;
}, 120_000);

/** Unpacked size of the whole package (the per-file limit stays 20 MB). About 11 MB a body, and six bodies: his and hers, as adult, kid and old. An app downloads only the one it shows. */
const UNPACKED_LIMIT = 75 * 1000 * 1000;

describe('npm package', () => {
  test('ships the web build, the TypeScript source, the catalog, the model and the attribution', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'lib/module/index.js',
        'lib/module/core/index.js',
        'lib/module/HumanBody.native.js',
        'lib/module/data/skeleton.js',
        'lib/module/data/skin.js',
        'lib/module/data/muscles.js',
        'lib/module/data/organs.js',
        'lib/module/data/arteries.js',
        'lib/module/data/veins.js',
        'lib/module/data/index.js',
        'lib/typescript/src/index.d.ts',
        'lib/typescript/src/core/index.d.ts',
        'src/index.ts',
        'src/core/index.ts',
        'src/HumanBody.native.tsx',
        'src/data/skeleton.ts',
        'src/data/skin.ts',
        'src/data/muscles.ts',
        'src/data/organs.ts',
        'src/data/arteries.ts',
        'src/data/veins.ts',
        'src/data/index.ts',
        // jsDelivr serves the models from the npm tarball (DEFAULT_ASSET_BASE).
        'assets/male/young/skeleton.glb',
        'assets/female/young/skeleton.glb',
        'assets/female/young/muscles.glb',
        'assets/female/young/skin.glb',
        'assets/female/young/organs.glb',
        'assets/female/young/arteries.glb',
        'assets/female/young/veins.glb',
        'assets/male/young/skin.glb',
        'assets/male/young/muscles.glb',
        'assets/male/young/organs.glb',
        'assets/male/young/arteries.glb',
        'assets/male/young/veins.glb',
        // Every model the catalog offers, the other age groups' too.
        ...getAvailableModels().map((m) => `assets/${m.file}`),
        'ATTRIBUTION.md',
        'README.md',
        'package.json',
      ]),
    );
  });

  test('has no tests, caches, build leftovers or JSON catalog; no file over 20 MB and under 75 MB unpacked', () => {
    // The catalog is a module (src/data/skeleton.ts): Node cannot import JSON without an import attribute.
    const unwanted = /(^|\/)(test|__tests__|\.cache|\.vitest|node_modules|scripts)\/|\.test\.[cm]?[jt]sx?$|\.tmp$|\.tgz$|skeleton\.json$/;
    expect(files.filter((f) => unwanted.test(f))).toEqual([]);
    // jsDelivr serves files up to 20 MB. Check both the individual files and the entire package.
    expect(Object.entries(sizes).filter(([, size]) => size >= 20 * 1000 * 1000)).toEqual([]);
    expect(unpackedSize).toBeLessThan(UNPACKED_LIMIT);
  });

  test('installs nothing else, and ships no source maps for the generated catalog', () => {
    expect(pkg.dependencies).toBeUndefined();
    const data = files.filter((f) => f.startsWith('lib/module/data/'));
    expect(data.filter((f) => f.endsWith('.map'))).toEqual([]);
    for (const f of data) expect(readFileSync(join(root, f), 'utf8').slice(-200)).not.toContain('sourceMappingURL');
    expect(files).toContain('lib/module/scene/LayerModel.js.map'); // the code keeps its own
  });

  test('React Native gets the TypeScript source, everything else the ESM build; the data API also 3D-free', () => {
    expect(Object.keys(pkg.exports)).toEqual(['.', './core', './assets/*', './package.json']);
    expect(Object.entries(pkg.exports['.'])).toEqual([
      ['types', './lib/typescript/src/index.d.ts'],
      ['react-native', './src/index.ts'],
      ['default', './lib/module/index.js'],
    ]);
    expect(Object.entries(pkg.exports['./core'])).toEqual([
      ['types', './lib/typescript/src/core/index.d.ts'],
      ['react-native', './src/core/index.ts'],
      ['default', './lib/module/core/index.js'],
    ]);
    expect(pkg['react-native']).toBe('./src/index.ts'); // Metro with package exports turned off
    expect(pkg.main).toBe('./lib/module/index.js');
    expect(pkg.sideEffects).toBe(false);
  });

  test('every export target is in the package', () => {
    const examples: Record<string, string> = { './assets/*': 'male/young/skeleton.glb' };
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
        if (!n.endsWith('.js') || !files.includes(target) || target.includes('.native.')) problems.push(`${file}: '${n}'`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('relative imports in lib/typescript are fully specified and reach the web .d.ts (node16/nodenext types)', () => {
    const declarations = files.filter((f) => f.startsWith('lib/typescript/') && f.endsWith('.d.ts'));
    expect(declarations.length).toBeGreaterThan(10);
    const problems: string[] = [];
    let relative = 0;
    for (const file of declarations) {
      // TypeScript's own pre-processor: es-module-lexer misses `export type … from`.
      for (const { fileName: n } of ts.preProcessFile(readFileSync(join(root, file), 'utf8'), true, true).importedFiles) {
        if (!n.startsWith('.')) continue;
        relative++;
        const target = posix.join(posix.dirname(file), n).replace(/\.js$/, '.d.ts');
        if (!n.endsWith('.js') || !files.includes(target) || target.includes('.native.')) problems.push(`${file}: '${n}'`);
      }
    }
    expect(relative).toBeGreaterThan(30);
    expect(problems).toEqual([]);
  });

  test('the ./core entry reaches no React, React Native or three.js code (source and build)', () => {
    /** The modules reachable from `entry` through relative imports, and every import that is not one. */
    const walk = (entry: string, importsOf: (file: string) => string[]) => {
      const reached = new Set<string>();
      const bare: string[] = [];
      const visit = (file: string) => {
        if (reached.has(file)) return;
        reached.add(file);
        for (const n of importsOf(file)) {
          if (n.startsWith('.')) visit(posix.join(posix.dirname(file), n));
          else bare.push(`${file}: '${n}'`);
        }
      };
      visit(entry);
      return { reached: [...reached].sort(), bare };
    };
    // Source (what Metro compiles): type-only imports count too.
    const src = walk('src/core/index.ts', (file) => {
      const imports = ts.preProcessFile(readFileSync(join(root, file), 'utf8'), true, true).importedFiles;
      return imports.map((i) => i.fileName + '.ts');
    });
    const lib = walk('lib/module/core/index.js', (file) =>
      parse(readFileSync(join(root, file), 'utf8'), file)[0].flatMap((i) => (i.n ? [i.n] : [])),
    );
    const modules = ['age-groups', 'attribution', 'catalog', 'groups', 'index', 'search', 'validate', 'visuals'];
    expect(src.bare).toEqual([]);
    const data = ['index', 'skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'];
    // The attribution string names this version (VERSION, a constant in src/version.ts), so the entry reaches that one file.
    expect(src.reached).toEqual([...modules, 'types'].map((m) => `src/core/${m}.ts`).concat(data.map((d) => `src/data/${d}.ts`), 'src/version.ts').sort());
    expect(lib.bare).toEqual([]);
    expect(lib.reached).toEqual(modules.map((m) => `lib/module/core/${m}.js`).concat(data.map((d) => `lib/module/data/${d}.js`), 'lib/module/version.js').sort());
  });

  test('plain Node (no bundler) loads both entries', () => {
    const script = [
      "const core = await import('@nirmitee/human-body/core');",
      "const full = await import('@nirmitee/human-body');",
      "console.log(JSON.stringify([core.getPart('FMA24474').name, full.getPart === core.getPart, typeof full.HumanBody]));",
    ].join('\n');
    // A package can import itself by name through its exports map.
    const out = execFileSync(process.execPath, ['--input-type=module', '--no-deprecation', '-e', script], quiet);
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual(['Right femur', true, 'function']);
  });

  test('peers: React, three and React Three Fiber; React DOM, React Native and the Expo modules optional', () => {
    expect(pkg.peerDependencies).toEqual({
      '@react-three/fiber': '^9.8',
      react: '>=19 <19.4',
      three: '>=0.187',
      'react-dom': '>=19 <19.4',
      'react-native': '>=0.79', // Metro resolves package exports (three/addons/...) by default from 0.79
      'expo-gl': '>=11.0',
      'expo-asset': '>=8.4',
      'expo-file-system': '>=11.0',
    });
    const optional = ['react-dom', 'react-native', 'expo-gl', 'expo-asset', 'expo-file-system'];
    expect(Object.keys(pkg.peerDependenciesMeta).sort()).toEqual([...optional].sort());
    for (const name of optional) expect(pkg.peerDependenciesMeta[name]).toEqual({ optional: true });
  });
});

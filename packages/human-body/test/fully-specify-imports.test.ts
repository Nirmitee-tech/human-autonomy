// The post-build step that makes lib/module strict-ESM safe: every relative import names its file.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fullySpecifyImports } from '../scripts/fully-specify-imports.mjs';

let dir = '';
const write = (file: string, text = '') => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const read = (file: string) => readFileSync(join(dir, file), 'utf8');

beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'fully-specify-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('adds .js, choosing the web file over its .native sibling', async () => {
  write('a.js');
  write('a.native.js');
  write('b.js');
  write('index.js', `export { A } from './a';\nimport b from "./b";\n`);
  await fullySpecifyImports(dir);
  expect(read('index.js')).toBe(`export { A } from './a.js';\nimport b from "./b.js";\n`);
});

test('resolves folders to index.js and handles every import form', async () => {
  for (const file of ['lib/index.js', 'side.js', 'all.js', 'lazy.js']) write(file);
  write('sub/x.js', `import '../side';\nexport * from '../all';\nconst l = () => import('../lazy');\nimport { y } from '../lib';\n`);
  await fullySpecifyImports(dir);
  expect(read('sub/x.js')).toBe(
    `import '../side.js';\nexport * from '../all.js';\nconst l = () => import('../lazy.js');\nimport { y } from '../lib/index.js';\n`,
  );
});

test('leaves specified, JSON, bare and package-subpath imports, comments and strings alone', async () => {
  write('c.js');
  write('data/x.json', '{}');
  const source = [
    `import c from './c.js';`,
    `import x from './data/x.json';`,
    `import React from 'react';`,
    `import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';`,
    `// export { c } from './c'`,
    `const s = "import './c'";`,
    '',
  ].join('\n');
  write('index.js', source);
  expect(await fullySpecifyImports(dir)).toEqual([]);
  expect(read('index.js')).toBe(source);
});

test('reports the files it changed, and a second run changes nothing', async () => {
  write('a.js');
  write('a.native.js', `import { b } from './b';\n`);
  write('b.js', `import { a } from './a';\n`);
  expect(await fullySpecifyImports(dir)).toEqual([
    { file: 'a.native.js', specifiers: ['./b'] },
    { file: 'b.js', specifiers: ['./a'] },
  ]);
  expect(read('a.native.js')).toBe(`import { b } from './b.js';\n`);
  expect(await fullySpecifyImports(dir)).toEqual([]);
});

test('fails on an import it cannot resolve, naming the file', async () => {
  write('index.js', `import m from './missing';\n`);
  await expect(fullySpecifyImports(dir)).rejects.toThrow(`index.js: cannot resolve './missing'`);
});

// Declaration files (lib/typescript): `.js` specifiers, which TypeScript maps to the `.d.ts` beside them, so
// `moduleResolution: node16/nodenext` consumers resolve every re-export. es-module-lexer skips TypeScript's
// type-only forms, so these go through TypeScript's own pre-processor.
test('declaration files: adds .js for the web .d.ts, folders to index.js, every TypeScript import form', async () => {
  for (const file of ['types.d.ts', 'a.d.ts', 'a.native.d.ts', 'lazy.d.ts', 'core/index.d.ts', 'c.d.ts']) write(file);
  write('x/y.d.ts');
  const source = [
    `export type * from './types';`,
    `export type { A } from './a';`,
    `export { a } from "./a";`,
    `import type { Y } from './x/y';`,
    `export * from './core';`,
    `import c from './c.js';`,
    `import type { ReactNode } from 'react';`,
    `export declare function f(): import("./lazy").T | import("react").JSX.Element;`,
    `//# sourceMappingURL=index.d.ts.map`,
    '',
  ].join('\n');
  write('index.d.ts', source);
  write('index.d.ts.map', `{"sources":["./a"]}`);
  expect(await fullySpecifyImports(dir)).toEqual([{ file: 'index.d.ts', specifiers: ['./types', './a', './a', './x/y', './core', './lazy'] }]);
  expect(read('index.d.ts')).toBe(
    [
      `export type * from './types.js';`,
      `export type { A } from './a.js';`,
      `export { a } from "./a.js";`,
      `import type { Y } from './x/y.js';`,
      `export * from './core/index.js';`,
      `import c from './c.js';`,
      `import type { ReactNode } from 'react';`,
      `export declare function f(): import("./lazy.js").T | import("react").JSX.Element;`,
      `//# sourceMappingURL=index.d.ts.map`,
      '',
    ].join('\n'),
  );
  expect(read('index.d.ts.map')).toBe(`{"sources":["./a"]}`);
  expect(await fullySpecifyImports(dir)).toEqual([]);
});

test('declaration files: fails on an import with no .d.ts, naming the file', async () => {
  write('m.js'); // a JavaScript file alone does not satisfy a declaration import
  write('index.d.ts', `export { m } from './m';\n`);
  await expect(fullySpecifyImports(dir)).rejects.toThrow(`index.d.ts: cannot resolve './m'`);
});

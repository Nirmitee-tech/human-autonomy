// Post-build step for lib/module (web bundlers, Node) and lib/typescript (types). bob leaves a relative import
// without an extension when a `.native` sibling exists, so Metro can pick the platform file. The package is
// `"type": "module"`, and strict ESM resolvers (Node, webpack 5, Rspack, TypeScript's node16/nodenext) reject
// such imports. React Native resolves the package to src/ (the "react-native" export condition), so lib/ only
// serves everything else: name the web file in every relative import (`./HumanBody` → `./HumanBody.js`,
// `./dir` → `./dir/index.js`). In declaration files `.js` is what TypeScript maps to the `.d.ts` beside it.
//
// Usage: node scripts/fully-specify-imports.mjs <dir>...
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';
import ts from 'typescript';

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
const isDirectory = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const posixPath = (root, file) => relative(root, file).split(sep).join('/');
const isDeclaration = (file) => file.endsWith('.d.ts');

/** The fully specified form of relative `specifier` in `file`, or null when it already is one. */
function specify(root, file, specifier) {
  const target = resolve(dirname(file), specifier);
  if (isDeclaration(file)) {
    if (/\.js$/.test(specifier) && isFile(target.replace(/\.js$/, '.d.ts'))) return null;
    if (isFile(`${target}.d.ts`)) return `${specifier}.js`;
    if (isDirectory(target) && isFile(join(target, 'index.d.ts'))) return `${specifier.replace(/\/$/, '')}/index.js`;
  } else {
    if (/\.(c|m)?js$|\.json$/.test(specifier) && isFile(target)) return null;
    if (isFile(`${target}.js`)) return `${specifier}.js`;
    if (isDirectory(target) && isFile(join(target, 'index.js'))) return `${specifier.replace(/\/$/, '')}/index.js`;
  }
  throw new Error(`${posixPath(root, file)}: cannot resolve '${specifier}'`);
}

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (entry.name.endsWith('.js') || isDeclaration(entry.name)) yield path;
  }
}

/** Every module specifier in `code` with the span of its text (quotes excluded), in source order. */
function specifiersOf(file, code) {
  if (isDeclaration(file)) {
    // es-module-lexer skips `export type … from` and friends; TypeScript's pre-processor finds every form,
    // including `import("…")` types. Its `pos` is the opening quote.
    return ts.preProcessFile(code, true, true).importedFiles.map(({ fileName, pos }) => {
      const start = /['"]/.test(code[pos]) ? pos + 1 : pos;
      const end = start + fileName.length;
      if (code.slice(start, end) !== fileName) throw new Error(`${file}: cannot locate the import '${fileName}'`);
      return { specifier: fileName, start, end };
    });
  }
  const [imports] = parse(code, file);
  return imports.flatMap(({ n: specifier, s, e }) => {
    if (specifier === undefined) return [];
    // Static imports span the bare specifier; dynamic ones the whole string literal, quotes included.
    const quoted = /['"]/.test(code[s]);
    return [{ specifier, start: quoted ? s + 1 : s, end: quoted ? e - 1 : e }];
  });
}

/**
 * Rewrites every relative import, export-from and dynamic import in the `.js` and `.d.ts` files under `dir`
 * to name its file. Returns what it changed; throws, naming the file, on an import it cannot resolve.
 */
export async function fullySpecifyImports(dir) {
  await init;
  const root = resolve(dir);
  const changes = [];
  for (const file of sourceFiles(root)) {
    let code = readFileSync(file, 'utf8');
    const edits = [];
    for (const { specifier, start, end } of specifiersOf(file, code)) {
      if (!/^\.\.?(\/|$)/.test(specifier)) continue; // bare and package imports stay
      const specified = specify(root, file, specifier);
      if (specified !== null) edits.push({ start, end, specifier, specified });
    }
    if (edits.length === 0) continue;
    for (const { start, end, specified } of [...edits].sort((a, b) => b.start - a.start)) {
      code = code.slice(0, start) + specified + code.slice(end);
    }
    writeFileSync(file, code);
    changes.push({ file: posixPath(root, file), specifiers: edits.map((edit) => edit.specifier) });
  }
  return changes;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error('usage: node scripts/fully-specify-imports.mjs <dir>...');
    process.exit(2);
  }
  for (const dir of dirs) {
    for (const { file, specifiers } of await fullySpecifyImports(dir)) {
      console.log(`fully specified ${specifiers.map((s) => `'${s}'`).join(', ')} in ${posixPath(process.cwd(), join(dir, file))}`);
    }
  }
}

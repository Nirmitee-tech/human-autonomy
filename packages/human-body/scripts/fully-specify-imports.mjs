// Post-build step for lib/module (web bundlers). bob leaves a relative import without an extension when a
// `.native` sibling exists, so Metro can pick the platform file. lib/module is `"type": "module"`, and strict
// ESM bundlers (webpack 5, Rspack) reject such imports. React Native resolves the package to src/ (the
// "react-native" export condition), so lib/module only serves the web: name the web file in every relative
// import (`./HumanBody` → `./HumanBody.js`, `./dir` → `./dir/index.js`).
//
// Usage: node scripts/fully-specify-imports.mjs <dir>
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
const isDirectory = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const posixPath = (root, file) => relative(root, file).split(sep).join('/');

/** The fully specified form of relative `specifier` in `file`, or null when it already is one. */
function specify(root, file, specifier) {
  const target = resolve(dirname(file), specifier);
  if (/\.(c|m)?js$|\.json$/.test(specifier) && isFile(target)) return null;
  if (isFile(`${target}.js`)) return `${specifier}.js`;
  if (isDirectory(target) && isFile(join(target, 'index.js'))) return `${specifier.replace(/\/$/, '')}/index.js`;
  throw new Error(`${posixPath(root, file)}: cannot resolve '${specifier}'`);
}

function* jsFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* jsFiles(path);
    else if (entry.name.endsWith('.js')) yield path;
  }
}

/**
 * Rewrites every relative import, export-from and dynamic import in the `.js` files under `dir` to name its
 * file. Returns what it changed; throws, naming the file, on an import it cannot resolve.
 */
export async function fullySpecifyImports(dir) {
  await init;
  const root = resolve(dir);
  const changes = [];
  for (const file of jsFiles(root)) {
    let code = readFileSync(file, 'utf8');
    const [imports] = parse(code, file);
    const edits = [];
    for (const { n: specifier, s, e } of imports) {
      if (specifier === undefined || !/^\.\.?(\/|$)/.test(specifier)) continue; // bare and package imports stay
      const specified = specify(root, file, specifier);
      if (specified === null) continue;
      // Static imports span the bare specifier; dynamic ones the whole string literal, quotes included.
      const quoted = /['"]/.test(code[s]);
      edits.push({ start: quoted ? s + 1 : s, end: quoted ? e - 1 : e, specifier, specified });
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
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node scripts/fully-specify-imports.mjs <dir>');
    process.exit(2);
  }
  for (const { file, specifiers } of await fullySpecifyImports(dir)) {
    console.log(`fully specified ${specifiers.map((s) => `'${s}'`).join(', ')} in ${file}`);
  }
}

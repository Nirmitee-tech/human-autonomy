// Post-build step for lib/module/data: removes the source maps of the generated part catalog. They are over a megabyte,
// more than the code and its maps together, and lead only from one copy of the data to another (src/data).
//
// Usage: node scripts/drop-data-maps.mjs <dir>
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir] = process.argv.slice(2);
if (!dir) {
  console.error('usage: node scripts/drop-data-maps.mjs <dir>');
  process.exit(2);
}
for (const name of readdirSync(dir)) {
  const path = join(dir, name);
  if (name.endsWith('.js.map')) rmSync(path);
  else if (name.endsWith('.js')) writeFileSync(path, readFileSync(path, 'utf8').replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n'));
}

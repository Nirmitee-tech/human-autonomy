// Copies the package's model files into public/assets so the demo can serve them.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../../../packages/human-body/assets', import.meta.url));
const dest = fileURLToPath(new URL('../public/assets', import.meta.url));
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`copied ${src} -> ${dest}`);

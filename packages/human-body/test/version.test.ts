import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { VERSION } from '../src/index';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
test('VERSION matches package.json', () => expect(VERSION).toBe(pkg.version));
test('the version is 0.2.0 (organs, lungs, arteries and veins)', () => expect(VERSION).toBe('0.2.0'));

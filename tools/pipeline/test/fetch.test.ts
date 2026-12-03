import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verifySha256 } from '../src/fetch.js';

async function writeTmp(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fetch-test-'));
  const p = join(dir, 'f.txt');
  await writeFile(p, content);
  return p;
}

const HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';

test('verifySha256 accepts matching file', async () => {
  const p = await writeTmp('hello');
  expect(await verifySha256(p, HELLO)).toBe(true);
});

test('verifySha256 rejects mismatching file', async () => {
  const p = await writeTmp('hello!');
  expect(await verifySha256(p, HELLO)).toBe(false);
});

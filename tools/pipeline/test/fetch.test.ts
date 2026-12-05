import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { download, ensureVerifiedFile, verifySha256 } from '../src/fetch.js';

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

describe('download / ensureVerifiedFile', () => {
  const body = Buffer.from('0123456789'.repeat(1000));
  const hash = createHash('sha256').update(body).digest('hex');
  let server: Server;
  let base: string;
  let mode = 'normal';

  beforeAll(async () => {
    server = createServer((req, res) => {
      const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
      const start = range ? Number(range[1]) : 0;
      if (mode === 'changed') {
        const other = Buffer.from('changed-upstream'.repeat(900));
        res.writeHead(200, { 'Content-Length': other.length });
        return void res.end(other);
      }
      if (range && start >= body.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${body.length}` });
        return void res.end();
      }
      if (range && mode === 'badoffset') {
        mode = 'normal';
        res.writeHead(206, { 'Content-Range': `bytes 0-${body.length - 1}/${body.length}`, 'Content-Length': body.length });
        return void res.end(body);
      }
      const chunk = body.subarray(start);
      if (range) res.writeHead(206, { 'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`, 'Content-Length': chunk.length });
      else res.writeHead(200, { 'Content-Length': chunk.length });
      if (mode === 'drop' && !range) {
        mode = 'normal';
        res.write(chunk.subarray(0, 3000));
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.end(chunk);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/f.bin`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => {
    mode = 'normal';
  });

  async function tmpFile(): Promise<string> {
    return join(await mkdtemp(join(tmpdir(), 'dl-test-')), 'f.bin');
  }

  test('resumes after a dropped connection and yields the correct bytes', async () => {
    const f = await tmpFile();
    mode = 'drop';
    await download(base, f);
    expect((await readFile(f)).equals(body)).toBe(true);
  });

  test('cached file with bad hash is replaced by a fresh full download', async () => {
    const f = await tmpFile();
    await writeFile(f, body.subarray(0, 5000)); // truncated cached file
    await ensureVerifiedFile('t', base, hash, f);
    expect((await readFile(f)).equals(body)).toBe(true);
  });

  test('changed longer upstream body is not appended to old bytes; mismatch deletes file', async () => {
    const f = await tmpFile();
    await writeFile(f, body.subarray(0, 5000));
    mode = 'changed';
    await expect(ensureVerifiedFile('t', base, hash, f)).rejects.toThrow(/sha256 mismatch/);
    await expect(stat(f)).rejects.toThrow();
  });

  test('206 with wrong start offset is not appended', async () => {
    const f = await tmpFile();
    await writeFile(`${f}.part`, body.subarray(0, 4000));
    mode = 'badoffset';
    await download(base, f);
    expect((await readFile(f)).equals(body)).toBe(true);
  });

  test('416 with .part already complete finalises it', async () => {
    const f = await tmpFile();
    await writeFile(`${f}.part`, body);
    await download(base, f);
    expect((await readFile(f)).equals(body)).toBe(true);
  });
});

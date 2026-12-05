import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parseObj, readHeader, readMeshHeaders } from '../src/obj.js';

const read = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('parseObj reads header and triangulates', () => {
  const m = parseObj(read('tiny.obj'));
  expect(m).toMatchObject({ fileId: 'FJ9999', conceptId: 'FMA24474', name: 'Right femur' });
  expect(Array.from(m.indices)).toEqual([0, 1, 2, 0, 2, 3]);
  expect(m.positions.length).toBe(12);
  expect(m.normals.length).toBe(12);
});
test('readHeader stops at first non-comment line', () => {
  expect(readHeader(read('tiny.obj'))).toEqual({ fileId: 'FJ9999', conceptId: 'FMA24474', name: 'Right femur' });
  expect(readHeader('# File ID : A\nv 1 2 3\n# Concept ID : X\n')).toEqual({ fileId: 'A', conceptId: '', name: '' });
});
test('parseObj rejects mismatched counts and bad indices', () => {
  expect(() => parseObj('v 0 0 0\nvn 0 0 1\nvn 0 0 1\n')).toThrow(/count/);
  expect(() => parseObj('v 0 0 0\nvn 0 0 1\nf 1//1 2//2 3//3\n')).toThrow(/range/);
});
test('readMeshHeaders reads only the header of every .obj in a directory, keyed by file ID', async () => {
  const headers = await readMeshHeaders(new URL('./fixtures/', import.meta.url).pathname);
  expect([...headers.entries()]).toEqual([['FJ9999', { fileId: 'FJ9999', conceptId: 'FMA24474', name: 'Right femur' }]]);
});

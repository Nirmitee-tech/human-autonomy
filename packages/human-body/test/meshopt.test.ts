// The model decoder against meshoptimizer's own encoder and (WebAssembly) decoder, on data of every shape the format
// has a mode for, and on every model the package ships.
import { readdirSync, readFileSync } from 'node:fs';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { beforeAll, describe, expect, test } from 'vitest';
import { meshoptDecoder } from '../src/scene/meshopt';

beforeAll(() => Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]));

/** Repeatable pseudo-random integers in [0, n). */
function random(seed: number) {
  let s = seed;
  return (n: number) => (s = (s * 16807) % 2147483647) % n;
}

type Mode = 'ATTRIBUTES' | 'TRIANGLES';
const decode = (count: number, size: number, source: Uint8Array, mode: Mode) => {
  const target = new Uint8Array(count * size);
  meshoptDecoder.decodeGltfBuffer(target, count, size, source, mode);
  return target;
};

describe('vertex data', () => {
  // Deltas that need 0, 2, 4 and 8 bits, and a mix; counts around the 16-vertex group and the 256-vertex block.
  const spreads: Record<string, number> = { constant: 1, tiny: 2, small: 7, wide: 256 };
  for (const [name, spread] of Object.entries(spreads)) {
    for (const count of [1, 15, 16, 17, 255, 256, 257, 1000]) {
      test(`${name} deltas, ${count} vertices`, () => {
        const next = random(count * 7 + spread);
        for (const size of [4, 8, 16, 64]) {
          const data = new Uint8Array(count * size);
          for (let i = 0; i < data.length; i++) data[i] = ((data[i - size] ?? 0) + next(spread)) & 255;
          expect(decode(count, size, MeshoptEncoder.encodeGltfBuffer(data, count, size, 'ATTRIBUTES'), 'ATTRIBUTES')).toEqual(data);
        }
      });
    }
  }
});

describe('triangles', () => {
  const sameAsOfficial = (indices: Uint16Array | Uint32Array) => {
    const size = indices.BYTES_PER_ELEMENT;
    const source = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(indices.buffer), indices.length, size, 'TRIANGLES');
    const official = new Uint8Array(indices.length * size);
    MeshoptDecoder.decodeGltfBuffer(official, indices.length, size, source, 'TRIANGLES');
    expect(decode(indices.length, size, source, 'TRIANGLES')).toEqual(official);
  };
  test('a regular grid, as strips of neighbours', () => {
    const w = 40;
    const grid: number[] = [];
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const v = y * (w + 1) + x;
      grid.push(v, v + 1, v + w + 1, v + 1, v + w + 2, v + w + 1);
    }
    sameAsOfficial(Uint16Array.from(grid));
    sameAsOfficial(Uint32Array.from(grid));
  });
  test('unrelated triangles, far apart', () => {
    const next = random(11);
    sameAsOfficial(Uint16Array.from({ length: 3000 }, () => next(65535)));
    sameAsOfficial(Uint32Array.from({ length: 3000 }, () => next(5_000_000)));
  });
});

test('damaged or unknown data throws rather than drawing noise', () => {
  const source = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(64 * 8).map((_, i) => i * 37), 64, 8, 'ATTRIBUTES');
  expect(() => decode(64, 8, source.subarray(0, source.length - 5), 'ATTRIBUTES')).toThrow(/damaged/);
  expect(() => decode(64, 8, Uint8Array.of(0x00, ...source.subarray(1)), 'ATTRIBUTES')).toThrow(/damaged/);
  expect(() => decode(3, 2, source, 'TRIANGLES')).toThrow(/damaged/);
  expect(() => decode(64, 8, source, 'INDICES' as Mode)).toThrow(/INDICES/);
  expect(() => meshoptDecoder.decodeGltfBuffer(new Uint8Array(512), 64, 8, source, 'ATTRIBUTES', 'OCTAHEDRAL')).toThrow(/OCTAHEDRAL/);
});

describe('the shipped models', () => {
  const root = new URL('../assets/', import.meta.url);
  const files = ['male', 'female'].flatMap((sex) => readdirSync(new URL(`${sex}/young`, root)).filter((f) => f.endsWith('.glb')).map((f) => `${sex}/young/${f}`));
  test('there are sixteen', () => expect(files).toHaveLength(16));
  test.each(files)('%s decodes byte for byte as with the official decoder', (file) => {
    const glb = readFileSync(new URL(file, root));
    const jsonLength = glb.readUInt32LE(12);
    const json = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength));
    const bin = glb.subarray(28 + jsonLength);
    expect(json.extensionsRequired).toContain('EXT_meshopt_compression');
    for (const { extensions } of json.bufferViews) {
      const { byteOffset = 0, byteLength, count, byteStride, mode, filter } = extensions.EXT_meshopt_compression;
      expect(filter).toBeUndefined();
      const source = new Uint8Array(bin.subarray(byteOffset, byteOffset + byteLength));
      const official = new Uint8Array(count * byteStride);
      MeshoptDecoder.decodeGltfBuffer(official, count, byteStride, source, mode);
      expect(Buffer.compare(decode(count, byteStride, source, mode), official)).toBe(0);
    }
  });
});

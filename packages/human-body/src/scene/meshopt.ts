// Decodes the models' compressed geometry (glTF's EXT_meshopt_compression, codec version 0) in plain JavaScript.
// meshoptimizer's own decoder is WebAssembly, which Hermes (React Native) does not have and which a strict
// Content-Security-Policy blocks on the web; this one runs anywhere, the same code on every platform. Only what the
// models use is here: vertex data and triangle lists, without filters.
//
// Written after the format's specification and meshoptimizer's reference decoder (MIT, Copyright (c) 2016-2026 Arseny
// Kapoulkine; reference decoder by Jasper St. Pierre), https://github.com/zeux/meshoptimizer.

const damaged = (what: string) => new Error(`damaged model file: ${what}`);

/** Vertices per block at most, and per group: each byte of a vertex is coded as its own stream of groups. */
const BLOCK_VERTICES = 256;
const BLOCK_BYTES = 8192;
const GROUP = 16;

/** Each byte of a vertex is stored as its zigzag difference from the same byte of the vertex before. */
function decodeVertices(target: Uint8Array, count: number, stride: number, source: Uint8Array): void {
  if (source[0] !== 0xa0) throw damaged('unknown vertex data');
  const tail = source.length - Math.max(stride, 32);
  const blockSize = Math.min((BLOCK_BYTES / stride) & ~(GROUP - 1), BLOCK_VERTICES);
  // The stream ends with the vertex the first difference is taken from.
  const last = source.slice(source.length - stride);
  let at = 1;
  for (let first = 0; first < count; first += blockSize) {
    const n = Math.min(count - first, blockSize);
    const groups = Math.ceil(n / GROUP);
    for (let byte = 0; byte < stride; byte++) {
      const header = at; // two bits per group: how its differences are packed
      at += (groups + 3) >> 2;
      let value = last[byte]!;
      let to = first * stride + byte;
      for (let g = 0; g < groups; g++) {
        const mode = (source[header + (g >> 2)]! >> ((g & 3) << 1)) & 3;
        const used = Math.min(n - g * GROUP, GROUP); // the last group is padded
        if (mode === 0) {
          for (let k = 0; k < used; k++, to += stride) target[to] = value;
        } else if (mode === 3) {
          for (let k = 0; k < used; k++, to += stride) {
            const d = source[at + k]!;
            target[to] = value = (value + ((d >> 1) ^ -(d & 1))) & 255;
          }
          at += GROUP;
        } else {
          // 2 or 4 bits each, high bits first; the largest value stands for a whole byte stored after the group.
          const bits = mode << 1;
          const escape = (1 << bits) - 1;
          let packed = at;
          let shift = 8;
          at += bits << 1;
          for (let k = 0; k < GROUP; k++) {
            shift -= bits;
            let d = (source[packed]! >> shift) & escape;
            if (shift === 0) {
              shift = 8;
              packed++;
            }
            if (d === escape) d = source[at++]!;
            if (k < used) {
              target[to] = value = (value + ((d >> 1) ^ -(d & 1))) & 255;
              to += stride;
            }
          }
        }
      }
      last[byte] = value;
    }
  }
  if (at !== tail) throw damaged('vertex data ends in the wrong place');
}

/** Triangles, coded against the edges and vertices used just before them (two small ring buffers). */
function decodeTriangles(target: Uint8Array, count: number, size: number, source: Uint8Array): void {
  if (source[0] !== 0xe1 || count % 3 !== 0) throw damaged('unknown triangle data');
  const out =
    size === 2 ? new Uint16Array(target.buffer, target.byteOffset, count) : new Uint32Array(target.buffer, target.byteOffset, count);
  const table = source.length - 16; // the stream ends with a table of 16 common codes
  const edges = new Uint32Array(32);
  const vertices = new Uint32Array(16);
  let edge = 0;
  let vertex = 0;
  let next = 0;
  let last = 0;
  let at = 1 + count / 3; // one code byte per triangle, then the data they refer to

  const pushVertex = (v: number) => {
    vertices[vertex] = v;
    vertex = (vertex + 1) & 15;
  };
  const pushEdge = (a: number, b: number) => {
    edges[edge] = a;
    edges[edge + 1] = b;
    edge = (edge + 2) & 31;
  };
  /** A vertex far from the recent ones: a variable-length zigzag difference from the last such vertex. */
  const far = () => {
    let v = 0;
    for (let shift = 0; ; shift += 7) {
      const b = source[at++]!;
      v |= (b & 127) << shift;
      if (!(b & 128)) break;
    }
    return (last = (last + ((v >>> 1) ^ -(v & 1))) >>> 0);
  };

  for (let i = 0; i < count; i += 3) {
    const code = source[1 + i / 3]!;
    const high = code >> 4;
    const low = code & 15;
    let a: number;
    let b: number;
    let c: number;
    if (high < 15) {
      // Shares an edge with a recent triangle.
      const e = (edge - 2 - (high << 1)) & 31;
      a = edges[e + 1]!;
      b = edges[e]!;
      if (low > 0 && low < 13) c = vertices[(vertex - 1 - low) & 15]!;
      else {
        if (low === 0) c = next++;
        else if (low === 13) c = last = (last - 1) >>> 0;
        else if (low === 14) c = last = (last + 1) >>> 0;
        else c = far();
        pushVertex(c);
      }
      pushEdge(b, c);
      pushEdge(c, a);
    } else {
      const spelled = low >= 14;
      const pair = spelled ? source[at++]! : source[table + low]!;
      if (spelled && pair === 0) next = 0;
      const z = pair >> 4;
      const w = pair & 15;
      a = low === 15 ? far() : next++;
      b = z === 0 ? next++ : spelled && z === 15 ? far() : vertices[(vertex - z) & 15]!;
      c = w === 0 ? next++ : spelled && w === 15 ? far() : vertices[(vertex - w) & 15]!;
      pushVertex(a);
      if (z === 0 || (spelled && z === 15)) pushVertex(b);
      if (w === 0 || (spelled && w === 15)) pushVertex(c);
      pushEdge(a, b);
      pushEdge(b, c);
      pushEdge(c, a);
    }
    out[i] = a;
    out[i + 1] = b;
    out[i + 2] = c;
  }
  if (at !== table) throw damaged('triangle data ends in the wrong place');
}

/** What GLTFLoader's `setMeshoptDecoder` asks for. */
export const meshoptDecoder = {
  supported: true,
  ready: Promise.resolve(),
  decodeGltfBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array, mode: string, filter = 'NONE'): void {
    if (filter !== 'NONE') throw new Error(`unsupported model file: ${filter} filter`);
    if (mode === 'ATTRIBUTES') decodeVertices(target, count, size, source);
    else if (mode === 'TRIANGLES') decodeTriangles(target, count, size, source);
    else throw new Error(`unsupported model file: ${mode} data`);
  },
};

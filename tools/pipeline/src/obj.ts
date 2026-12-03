export interface ObjMesh {
  fileId: string;
  conceptId: string;
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface ObjHeader {
  fileId: string;
  conceptId: string;
  name: string;
}

const HEADER_KEYS: Record<string, keyof ObjHeader> = {
  'file id': 'fileId',
  'concept id': 'conceptId',
  'english name': 'name',
};

function parseHeaderLine(line: string, h: ObjHeader): void {
  const m = /^#\s*([^:]+?)\s*:\s*(.*?)\s*$/.exec(line);
  if (!m) return;
  const key = HEADER_KEYS[m[1]!.toLowerCase()];
  if (key) h[key] = m[2]!;
}

/** Reads the leading `#` comment block; stops at the first non-`#` line. */
export function readHeader(text: string): ObjHeader {
  const h: ObjHeader = { fileId: '', conceptId: '', name: '' };
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('#')) break;
    parseHeaderLine(line, h);
  }
  return h;
}

export function parseObj(text: string): ObjMesh {
  const header = readHeader(text);
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const lines = text.split(/\r?\n/);
  const vertexIndex = (tok: string, lineNo: number): number => {
    const i = parseInt(tok.split('/')[0]!, 10);
    if (!Number.isInteger(i) || i < 1) throw new Error(`Line ${lineNo}: invalid face index "${tok}"`);
    return i - 1;
  };
  const faces: Array<[number[], number]> = [];
  lines.forEach((raw, n) => {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/).slice(1, 4).map(Number);
      pos.push(p[0]!, p[1]!, p[2]!);
    } else if (line.startsWith('vn ')) {
      const p = line.split(/\s+/).slice(1, 4).map(Number);
      nor.push(p[0]!, p[1]!, p[2]!);
    } else if (line.startsWith('f ')) {
      faces.push([line.split(/\s+/).slice(1).map((t) => vertexIndex(t, n + 1)), n + 1]);
    }
  });
  if (pos.length !== nor.length) {
    throw new Error(`Vertex count (${pos.length / 3}) differs from normal count (${nor.length / 3})`);
  }
  const count = pos.length / 3;
  for (const [vs, lineNo] of faces) {
    if (vs.length < 3) throw new Error(`Line ${lineNo}: face has fewer than 3 vertices`);
    for (const v of vs) {
      if (v >= count) throw new Error(`Line ${lineNo}: face index ${v + 1} out of range (1..${count})`);
    }
    for (let k = 1; k < vs.length - 1; k++) idx.push(vs[0]!, vs[k]!, vs[k + 1]!);
  }
  return {
    ...header,
    positions: new Float32Array(pos),
    normals: new Float32Array(nor),
    indices: new Uint32Array(idx),
  };
}

// Unpacks the packaged adult models into plain arrays, for tools/ages to measure and reshape (`pnpm pipeline:unpack`).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAYER_EXTRAS_KEY, layerIo, type LayerExtras, type SimplifiedPart } from './layer-glb.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** One layer's vertices (metres, Y-up), the part each belongs to, its triangles, and the part ids. */
export async function unpackLayer(bytes: Uint8Array): Promise<{ positions: Float32Array; normals: Float32Array; part: Uint32Array; indices: Uint32Array; ids: string[] }> {
  const doc = await (await layerIo()).readBinary(bytes);
  const node = doc.getRoot().listNodes().find((n) => n.getMesh());
  if (!node) throw new Error('the model has no mesh');
  const m = node.getWorldMatrix();
  const positions: number[] = [];
  const normals: number[] = [];
  const part: number[] = [];
  const indices: number[] = [];
  for (const prim of node.getMesh()!.listPrimitives()) {
    const p = prim.getAttribute('POSITION')!;
    const n = prim.getAttribute('NORMAL')!;
    const q = prim.getAttribute('_PART')!;
    const index = prim.getIndices()!;
    const base = part.length;
    const e = [0, 0, 0];
    for (let i = 0; i < p.getCount(); i++) {
      p.getElement(i, e);
      for (let r = 0; r < 3; r++) positions.push(m[r]! * e[0]! + m[4 + r]! * e[1]! + m[8 + r]! * e[2]! + m[12 + r]!);
      n.getElement(i, e); // the node only moves and scales evenly, so normals keep their direction
      const length = Math.hypot(e[0]!, e[1]!, e[2]!) || 1;
      for (let r = 0; r < 3; r++) normals.push(e[r]! / length);
      part.push(q.getScalar(i));
    }
    for (let i = 0; i < index.getCount(); i++) indices.push(base + index.getScalar(i));
  }
  const ids = [...(node.getExtras()[LAYER_EXTRAS_KEY] as unknown as LayerExtras).parts];
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), part: new Uint32Array(part), indices: new Uint32Array(indices), ids };
}

/** The same, one entry per part, in the model's order. */
export async function unpackParts(bytes: Uint8Array): Promise<SimplifiedPart[]> {
  const u = await unpackLayer(bytes);
  const parts = u.ids.map((id) => ({ id, positions: [] as number[], normals: [] as number[], indices: [] as number[] }));
  const local = new Uint32Array(u.part.length);
  for (let v = 0; v < u.part.length; v++) {
    const p = parts[u.part[v]!]!;
    local[v] = p.positions.length / 3;
    for (let a = 0; a < 3; a++) {
      p.positions.push(u.positions[v * 3 + a]!);
      p.normals.push(u.normals[v * 3 + a]!);
    }
  }
  for (const v of u.indices) parts[u.part[v]!]!.indices.push(local[v]!);
  return parts.map((p) => ({ id: p.id, positions: Float32Array.from(p.positions), normals: Float32Array.from(p.normals), indices: Uint32Array.from(p.indices) }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [group = 'young'] = process.argv.slice(2);
  const jobs = ['male', 'female'].flatMap((sex) => ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'].map((layer) => ({ sex, layer })));
  for (const { sex, layer } of jobs) {
    const u = await unpackLayer(await readFile(join(ROOT, 'packages/human-body/assets', sex, group, `${layer}.glb`)));
    const out = join(ROOT, 'tools/ages/.cache', group, sex);
    await mkdir(out, { recursive: true });
    await Promise.all([
      writeFile(join(out, `${layer}.pos`), u.positions),
      writeFile(join(out, `${layer}.part`), u.part),
      writeFile(join(out, `${layer}.idx`), u.indices),
      writeFile(join(out, `${layer}.json`), JSON.stringify(u.ids)),
    ]);
  }
  console.log(`unpacked ${jobs.length} ${group} models`);
}

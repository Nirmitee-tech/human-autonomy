import { NodeIO, type Node } from '@gltf-transform/core';
import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import { fetchSource } from '../src/fetch.js';
import { AIRWAY_PAIRS } from '../src/lungs/fit.js';
import { LOBE_NODES, lobeSide, readHubmapLung } from '../src/lungs/hubmap.js';

test('LOBE_NODES: the five lobes of the Global Constraints, each with its side', () => {
  expect(LOBE_NODES).toEqual({
    FMA7333: 'VH_M_lungs_R_upper_lobe',
    FMA7383: 'VH_M_lungs_R_middle_lobe',
    FMA7337: 'VH_M_lungs_R_lower_lobe',
    FMA7370: 'VH_M_lungs_L_upper_lobe',
    FMA7371: 'VH_M_lungs_L_lower_lobe',
  });
  expect(Object.keys(LOBE_NODES).map(lobeSide)).toEqual(['right', 'right', 'right', 'left', 'left']);
  expect(() => lobeSide('FMA7309')).toThrow(/not a lobe/);
});

// Needs the downloaded source (tools/pipeline/.cache/hubmap-lung-male); skipped without it.
const hasCache = existsSync(new URL('../.cache/hubmap-lung-male', import.meta.url));

const triangles = (n: Node) => (n.getMesh()?.listPrimitives() ?? []).reduce((t, p) => t + p.getIndices()!.getCount() / 3, 0);
function subtree(n: Node): Node[] {
  return [n, ...n.listChildren().flatMap(subtree)];
}

test.skipIf(!hasCache)('real data: readHubmapLung merges each lobe node\'s surfaces; the lung-level hila, which repeat them, are dropped (C15)', async () => {
  const path = await fetchSource('hubmap-lung-male');
  const lung = await readHubmapLung(path);
  const doc = await new NodeIO().read(path);
  const nodes = new Map(doc.getRoot().listNodes().map((n) => [n.getName(), n]));

  expect([...lung.lobes.keys()]).toEqual(Object.keys(LOBE_NODES));
  for (const [id, lobe] of lung.lobes) {
    const children = nodes.get(LOBE_NODES[id as keyof typeof LOBE_NODES])!.listChildren().map((c) => c.getName());
    expect(lobe.sourceIds).toEqual(children);
    expect(children.filter((c) => /^VH_M_hilum_(upper|middle|lower)_[RL]$/.test(c))).toHaveLength(1);
    const sourceTriangles = lobe.sourceIds.reduce((t, s) => t + triangles(nodes.get(s)!), 0);
    expect(lobe.mesh.indices.length / 3).toBe(sourceTriangles);
    expect(lobe.mesh.conceptId).toBe(id);
    expect(lobe.mesh.positions.length).toBe(lobe.mesh.normals.length);
  }

  // The lung-level hila are exactly their lobes' hilum pieces again: same triangle count, and dropped.
  const hila = { VH_M_hilum_R: ['VH_M_hilum_upper_R', 'VH_M_hilum_middle_R', 'VH_M_hilum_lower_R'], VH_M_hilum_L: ['VH_M_hilum_upper_L', 'VH_M_hilum_lower_L'] };
  for (const [hilum, pieces] of Object.entries(hila)) {
    expect(triangles(nodes.get(hilum)!)).toBe(pieces.reduce((t, p) => t + triangles(nodes.get(p)!), 0));
  }
  // Every other lung surface node (segments and lobe hilum pieces) is in exactly one lobe, and nothing else is.
  const surfaceNodes = subtree(nodes.get('VH_M_lungs')!).filter((n) => n.getMesh() && !(n.getName() in hila));
  const sourceIds = [...lung.lobes.values()].flatMap((l) => l.sourceIds);
  expect([...sourceIds].sort()).toEqual(surfaceNodes.map((n) => n.getName()).sort());
  const total = [...lung.lobes.values()].reduce((t, l) => t + l.mesh.indices.length / 3, 0);
  expect(total).toBe(surfaceNodes.reduce((t, n) => t + triangles(n), 0));

  // The lungs are about a quarter metre tall (metres, HuBMAP's own space).
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { mesh } of lung.lobes.values()) for (let i = 1; i < mesh.positions.length; i += 3) [minY, maxY] = [Math.min(minY, mesh.positions[i]!), Math.max(maxY, mesh.positions[i]!)];
  expect(maxY - minY).toBeGreaterThan(0.15);
  expect(maxY - minY).toBeLessThan(0.35);

  // The bronchi: every paired node exists, and no cartilage is read.
  for (const p of AIRWAY_PAIRS) expect(lung.bronchi.has(p.hubmap), p.hubmap).toBe(true);
  expect([...lung.bronchi.keys()].some((n) => /cartilage/.test(n))).toBe(false);
  for (const p of AIRWAY_PAIRS) expect(lung.bronchi.get(p.hubmap)!.indices.length / 3).toBe(triangles(nodes.get(p.hubmap)!));
}, 120_000);

import { expect, test } from 'vitest';
import { layCord } from '../src/drawn/cord.js';
import { CORD_SOURCE, readCord } from '../src/drawn/hubmap.js';
import { NERVES } from '../src/drawn/nerves.js';
import { VERTEBRAE } from '../src/drawn/spine.js';
import { fetchSource } from '../src/fetch.js';
import { vertexAt } from '../src/skin/vec.js';
import { checkDrawn, hasHers, hasHis, realBody } from './drawn-bodies.js';

const bodies = { male: hasHis, female: hasHers } as const;
const read = new Map<string, ReturnType<typeof realBody>>();
const body = (sex: 'male' | 'female') => read.get(sex) ?? read.set(sex, realBody(sex)).get(sex)!;

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
for (const sex of ['male', 'female'] as const) {
  test.skipIf(!bodies[sex])(`${sex}: the nerves run out of the bones and under the skin`, async () => checkDrawn(NERVES, await body(sex)), 120_000);

  // His arch is notched where the canal was first looked for at T12 and L1, which put the cord in those two bodies.
  test.skipIf(!bodies[sex])(`${sex}: the spinal cord lies in the vertebral canal, all the way down`, async () => {
    const { cord, space, guides } = await body(sex);
    expect([...guides.spine.canal.keys()]).toEqual(VERTEBRAE);
    for (const [name, { room }] of guides.spine.canal) expect(room, name).toBeGreaterThan(0.004);
    let [inBone, all] = [0, 0];
    const segments = layCord(await readCord(await fetchSource(CORD_SOURCE[sex]), sex), cord);
    // One below the other, from C1 down.
    const heights = [...segments].map(([s, { positions: P }]) => ({ s, y: P.reduce((sum, y, i) => (i % 3 === 1 ? sum + y : sum), 0) / (P.length / 3), top: P.reduce((top, y, i) => (i % 3 === 1 ? Math.max(top, y) : top), -1) }));
    for (const [i, { s, y, top }] of heights.entries()) {
      if (i === 0) continue;
      expect(y, s).toBeLessThan(heights[i - 1]!.y - 0.003);
      expect(top, s).toBeLessThan(heights[i - 1]!.top);
    }
    for (const m of segments.values()) {
      for (let v = 0; v < m.positions.length / 3; v += 5, all++) if (space.boneAt(vertexAt(m.positions, v)) !== undefined) inBone++;
    }
    expect(all).toBeGreaterThan(1500);
    expect(inBone / all).toBeLessThan(0.003);
  }, 120_000);
}

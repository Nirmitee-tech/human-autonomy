// The other age groups' bodies (src/ages): the maps' pieces on toy geometry, and the committed models.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { AgeGroup } from '../../../packages/human-body/src/core/types.js';
import { AGED, buildAgedLayer } from '../src/ages/build.js';
import { beyond, inset, piece, plane, volume } from '../src/ages/divide.js';
import { CARTILAGE_IN, FONTANELLE, GROWING, inPieces } from '../src/ages/growing.js';
import { armShare, readAgeMap, reshape, type AgeMap } from '../src/ages/map.js';
import { adultOnlyIds, isAdultOnly, isLeftOut } from '../src/ages/parts.js';
import { smoothNormals } from '../src/ages/shading.js';
import { outerSheet } from '../src/ages/sheet.js';
import { catalogPath, parseCatalogModule } from '../src/build.js';
import type { RadialMap } from '../src/female-map.js';
import type { LayerId, SimplifiedPart } from '../src/layer-glb.js';
import { unpackParts } from '../src/unpack.js';

const asset = (path: string) => new Uint8Array(readFileSync(new URL(`../../../packages/human-body/assets/${path}`, import.meta.url)));
const LAYERS: LayerId[] = ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'];
const parts = LAYERS.flatMap((l) => parseCatalogModule(readFileSync(catalogPath(l), 'utf8')).parts);

/** p → p + shift (the map's millimetres), with no bending: one centre, no weight. */
const by = (...shift: [number, number, number]): RadialMap => ({
  centre: [0, 0, 0], size: 1, centres: new Float64Array([1e3, 0, 0]), weights: new Float64Array([0, 0, 0, ...shift, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
});
/** An arm along −z (down) from the elbow at 1000 mm to the wrist at 800, on the side x > 100. */
const ARM: AgeMap = {
  body: by(0, 0, 0), arms: by(0, 10, 0), blend: [0.25, 0.75],
  reach: [{ elbow: [200, 0, 1000], wrist: [200, 0, 800], planes: [{ until: 1, normal: [1, 0, 0], off: 100 }, { until: 9, normal: [1, 0, 0], off: 150 }] }],
};
const at = (x: number, y: number, z: number) => ({ positions: new Float32Array([x, y, z]), normals: new Float32Array([0, 0, 1]) });

describe('what a child\'s body leaves out', () => {
  test('every part marked sensitive, and every other part of reproduction by name', () => {
    expect(parts.filter((p) => p.sensitive && !isAdultOnly(p.id)).map((p) => p.name)).toEqual([]);
    const named = /testi[cs]|epididym|deferen|seminal|prostat|penis|\bova|uter[iou]|vagin|mammary|genitalia|pubic hair/i;
    expect(parts.filter((p) => named.test(p.name) && !/^(ureter|.* ureter)$/i.test(p.name) && !isAdultOnly(p.id)).map((p) => p.name)).toEqual([]);
  });
  test('only parts that exist, and the catalog marks exactly those', () => {
    expect(parts.filter((p) => p.adultOnly).map((p) => p.id).sort()).toEqual(adultOnlyIds().sort());
  });
  test('at each age, by the catalog\'s marks, as the package\'s partInAgeGroup has it: the baby is without teeth as well', () => {
    const out = (group: AgeGroup) => parts.filter((p) => isLeftOut(p.id, group));
    expect(out('baby')).toEqual(parts.filter((p) => p.adultOnly || p.kind === 'tooth'));
    expect(out('kid')).toEqual(parts.filter((p) => p.adultOnly));
    expect([...out('young'), ...out('old')]).toEqual([]);
  });
});

describe('the map', () => {
  test('armShare: nothing on the body\'s side or by the elbow, all from the wrist on, half way between', () => {
    expect(armShare(ARM, 200, 0, 960)).toBe(0); // along 0.2
    expect(armShare(ARM, 200, 0, 900)).toBeCloseTo(0.5, 9);
    expect(armShare(ARM, 200, 0, 700)).toBe(1);
    expect(armShare(ARM, 50, 0, 900)).toBe(0);
    expect(armShare(ARM, 120, 0, 700)).toBe(0); // past the wrist the second plane parts them
  });
  test('reshape: a hand goes by the arms\' map, the thigh beside it by the body\'s, and the forearm between', () => {
    // The map's y is glTF's −z.
    expect(reshape(ARM, at(0.2, 0.7, 0), false).positions[2]).toBeCloseTo(-0.01, 6);
    expect(reshape(ARM, at(0.05, 0.7, 0), false).positions[2]).toBeCloseTo(0, 6);
    const middle = reshape(ARM, at(0.2, 0.9, 0), false);
    expect(middle.positions[2]).toBeCloseTo(-0.005, 6);
    // There the arm leans back by 10 mm · 1.5 / 100 mm on its way down, and its normals with it.
    const lean = 0.15;
    expect(middle.normals[1]! / middle.normals[2]!).toBeCloseTo(-lean, 2);
    expect(Math.hypot(...middle.normals)).toBeCloseTo(1, 6);
  });
  test('reshape: the skin\'s own map comes last, and only for the skin', () => {
    const map = { ...ARM, skin: by(5, 0, 0) };
    expect(reshape(map, at(0, 1, 0), true).positions[0]).toBeCloseTo(0.005, 6);
    expect(reshape(map, at(0, 1, 0), false).positions[0]).toBeCloseTo(0, 6);
  });
  test('readAgeMap: refuses another body\'s map', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'age-'));
    try {
      const head = { centres: 1, centre: [0, 0, 0], size: 1 };
      writeFileSync(join(dir, 'map.json'), JSON.stringify({ maps: [head], arms: { ...head, blend: ARM.blend, reach: ARM.reach }, skin: head, group: 'kid', sex: 'male' }));
      writeFileSync(join(dir, 'centres.f32'), Buffer.from(new Float32Array([1, 0, 0, 2, 0, 0, 3, 0, 0]).buffer));
      writeFileSync(join(dir, 'weights.f64'), Buffer.from(new Float64Array(45).buffer));
      const map = await readAgeMap(dir, 'kid', 'male');
      expect([map.body, map.arms, map.skin!].map((m) => m.centres[0])).toEqual([1, 2, 3]);
      expect(map.blend).toEqual([0.25, 0.75]);
      await expect(readAgeMap(dir, 'kid', 'female')).rejects.toThrow(/made for the male kid/);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

/** A cube of side 2h (metres) as two parts, split into its top half's triangles and the rest; `out` false turns it inside out. */
function cube(h: number, out = true): { positions: number[]; indices: number[] } {
  const positions = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? h : -h, i & 2 ? h : -h, i & 4 ? h : -h]);
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return { positions, indices: quads.flatMap(([a, b, c, d]) => (out ? [a!, b!, c!, a!, c!, d!] : [a!, c!, b!, a!, d!, c!])) };
}
const part = (id: string, ...meshes: { positions: number[]; indices: number[] }[]): SimplifiedPart => {
  const positions = meshes.flatMap((m) => m.positions);
  let base = 0;
  const indices = meshes.flatMap((m) => {
    const shifted = m.indices.map((i) => i + base);
    base += m.positions.length / 3;
    return shifted;
  });
  return { id, positions: new Float32Array(positions), normals: new Float32Array(positions.length), indices: new Uint32Array(indices) };
};

describe('cutting a bone', () => {
  const whole = part('whole', cube(0.01)); // 8 cm³
  const cm3 = (p: SimplifiedPart) => volume(p) * 1e6;
  /** Every edge between two places is walked once each way: nothing open, nothing facing the wrong way. */
  const closed = (p: SimplifiedPart) => {
    const place = (v: number) => [0, 1, 2].map((a) => Math.round(p.positions[v * 3 + a]! * 1e6)).join();
    const edges = new Map<string, number>();
    for (let i = 0; i < p.indices.length; i++) {
      const [a, b] = [place(p.indices[i]!), place(p.indices[i % 3 === 2 ? i - 2 : i + 1]!)];
      if (a !== b) edges.set(a < b ? `${a} ${b}` : `${b} ${a}`, (edges.get(a < b ? `${a} ${b}` : `${b} ${a}`) ?? 0) + (a < b ? 1 : -1));
    }
    return [...edges.values()].every((n) => n === 0);
  };
  test('a cut is closed with a flat cap facing out, and the two sides and what lies between make the whole', () => {
    const cut = plane([0.002, 0, 0], [1, 0.3, 0.1]);
    const sides = [[inset(cut, 0.001)], [beyond(cut, 0.001)], [inset(cut, -0.001), beyond(cut, -0.001)]].map((caps, i) => piece(`${i}`, whole, [{ caps }]));
    expect(sides.map(closed)).toEqual([true, true, true]);
    expect(sides.reduce((sum, p) => sum + cm3(p), 0)).toBeCloseTo(8, 4);
    const last = sides[0]!.normals.slice(-3);
    expect([0, 1, 2].map((a) => last[a]! + cut.normal[a]!)).toEqual([0, 0, 0].map((v) => expect.closeTo(v, 6)));
  });
  test('a hollow is left hollow', () => {
    const shell = part('shell', cube(0.01), cube(0.005, false)); // 8 − 1 cm³
    const half = piece('half', shell, [{ caps: [plane([0, 0, 0], [0, 1, 0])] }]);
    expect(cm3(half)).toBeCloseTo(3.5, 4);
    // The cap may pass over points in line on its border, so its edges need not pair up; a surface with no opening still faces nowhere.
    const facing = [0, 0, 0];
    for (let t = 0; t < half.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((r) => half.positions[half.indices[t + k]! * 3 + r]!)) as [number[], number[], number[]];
      for (let r = 0; r < 3; r++) facing[r]! += (b[(r + 1) % 3]! - a[(r + 1) % 3]!) * (c[(r + 2) % 3]! - a[(r + 2) % 3]!) - (b[(r + 2) % 3]! - a[(r + 2) % 3]!) * (c[(r + 1) % 3]! - a[(r + 1) % 3]!);
    }
    for (const x of facing) expect(x * 1e6).toBeCloseTo(0, 3);
  });
  test('two cells of one piece meet along their seam, with nothing between', () => {
    // All but a quarter: beside it, and behind it, parted along the diagonal.
    const [x, y] = [plane([0, 0, 0], [1, 0, 0]), plane([0, 0, 0], [0, 1, 0])];
    const diagonal = plane([0, 0, 0], [1, -1, 0]);
    const rest = piece('rest', whole, [{ caps: [beyond(x)], seams: [beyond(diagonal)] }, { caps: [beyond(y)], seams: [diagonal] }]);
    expect(closed(rest)).toBe(true);
    expect(cm3(rest)).toBeCloseTo(6, 4);
  });
  test('a plane that misses the bone leaves all of it, or nothing', () => {
    const past = plane([0.02, 0, 0], [1, 0, 0]);
    expect(piece('none', whole, [{ caps: [past] }]).indices).toHaveLength(0);
    expect(piece('all', whole, [{ caps: [beyond(past)] }]).indices).toHaveLength(36);
  });
});

describe('the bones a child has in pieces', () => {
  const skeleton = parseCatalogModule(readFileSync(catalogPath('skeleton'), 'utf8')).parts;
  const partOf = new Map(skeleton.map((p) => [p.id, p]));
  test.each([['male', 'baby'], ['male', 'kid'], ['female', 'baby'], ['female', 'kid']] as const)('%s %s: each bone\'s pieces make the whole, and none is a sliver', async (sex, group) => {
    const adult = await unpackParts(asset(`${sex}/young/skeleton.glb`));
    const child = new Map(inPieces(adult, sex, group).map((p) => [p.id, p]));
    for (const { whole, groups, pieces } of GROWING) {
      const bone = adult.find((p) => p.id === whole);
      if (!bone || !groups.includes(group)) continue;
      expect(child.has(whole), whole).toBe(false);
      const shares = pieces.map((p) => volume(child.get(p.id)!) / volume(bone));
      expect(shares.reduce((a, b) => a + b, 0), whole).toBeCloseTo(1, 1.5);
      expect(Math.min(...shares), whole).toBeGreaterThan(0.01);
    }
  });
  test('the older bodies\' bones are whole', async () => {
    const adult = await unpackParts(asset('male/young/skeleton.glb'));
    expect(inPieces(adult, 'male', 'old')).toEqual(adult);
  });
  test('a skeleton without a bone that must be cut is refused', async () => {
    const adult = await unpackParts(asset('male/young/skeleton.glb'));
    expect(() => inPieces(adult.filter((p) => p.id !== 'FMA16587'), 'male', 'kid')).toThrow(/male skeleton has no FMA16587/);
  });
  test('the catalog has every piece beside its bone, says which bodies have which, and that they were cut', () => {
    for (const { whole, groups, pieces } of GROWING) {
      const bone = partOf.get(whole)!;
      expect(bone.ageGroups, bone.name).toEqual((['baby', 'kid', 'young', 'old'] as const).filter((g) => !groups.includes(g)));
      for (const { id, name, kind } of pieces) {
        const p = partOf.get(id)!;
        expect(p, id).toMatchObject({ name, kind, partOf: whole, ageGroups: [...groups], path: bone.path, region: bone.region });
        expect(Object.entries(p.models).map(([sex, m]) => [sex, m!.method, m!.dataset])).toEqual(Object.entries(bone.models).map(([sex, m]) => [sex, 'divided', m!.dataset]));
      }
    }
    expect(partOf.get(FONTANELLE.id)).toMatchObject({ kind: 'membrane', ageGroups: ['baby'], models: { male: { method: 'drawn' }, female: { method: 'drawn' } } });
  });
  test('the bones still cartilage are bones that exist, and the catalog marks exactly those', () => {
    const marked = skeleton.filter((p) => p.cartilageIn);
    expect(marked.map((p) => [p.id, p.cartilageIn]).sort()).toEqual([...CARTILAGE_IN].map(([id, groups]) => [id, [...groups]]).sort());
    expect(marked.every((p) => p.kind === 'bone')).toBe(true);
    expect(marked.map((p) => p.name).filter((n) => !/patella|scaphoid|lunate|triquetral|pisiform|trapezi|trapezoid|navicular|cuneiform|sesamoid|xiphoid/i.test(n))).toEqual([]);
  });
});

describe('the skin', () => {
  test('outerSheet: drops a second sheet facing inwards, with its points, and leaves the head\'s', () => {
    const [body, head] = outerSheet([part('body', cube(0.3), cube(0.29, false)), part('head', cube(0.31, false))], 'head');
    expect(body!.indices).toHaveLength(36);
    expect(body!.positions).toHaveLength(24);
    expect(Math.min(...body!.positions.map(Math.abs))).toBeCloseTo(0.3, 6);
    expect(head!.indices).toHaveLength(36);
  });
  test('outerSheet: leaves a single sheet as it is', () => {
    const skin = [part('body', cube(0.3)), part('head', cube(0.1))];
    outerSheet(skin, 'head').forEach((p, i) => expect(p).toBe(skin[i]));
  });
  test('smoothNormals: shades anew where asked, over the seam between two parts, and nowhere else', () => {
    // A ridge along z whose two sides are two parts: the normal on it points straight up.
    const left = part('left', { positions: [0, 1, 0, 0, 1, 1, -1, 0, 0], indices: [0, 2, 1] });
    const right = part('right', { positions: [0, 1, 0, 0, 1, 1, 1, 0, 0], indices: [0, 1, 2] });
    right.normals.set([1, 0, 0, 1, 0, 0, 1, 0, 0]);
    smoothNormals([left, right], [[1, 1, 1], [1, 0, 0]]);
    const ridge = [...left.normals.slice(0, 3)];
    expect(ridge[0]).toBeCloseTo(0, 6);
    expect(Math.abs(ridge[1]!)).toBeCloseTo(1, 6);
    expect([...right.normals.slice(0, 3)]).toEqual(ridge);
    expect([...right.normals.slice(3, 6)]).toEqual([1, 0, 0]);
  });
});

describe.each(AGED.flatMap((aged) => (['male', 'female'] as const).map((sex) => ({ aged, sex, name: `${sex} ${aged.group}` }))))('the committed $name', ({ aged, sex }) => {
  test.each(LAYERS)('%s: the adult\'s parts, less those this age leaves out, in the same order, with the bones still in pieces as those', async (layer) => {
    const [adult, mine] = await Promise.all([unpackParts(asset(`${sex}/young/${layer}.glb`)), unpackParts(asset(`${sex}/${aged.group}/${layer}.glb`))]);
    const cut = new Map(layer === 'skeleton' ? GROWING.filter((g) => g.groups.includes(aged.group)).map((g) => [g.whole, g.pieces.map((p) => p.id)]) : []);
    const kept = adult.map((p) => p.id).filter((id) => !(isLeftOut(id, aged.group) || (aged.child && id.endsWith('~neutral'))));
    expect(mine.map((p) => p.id)).toEqual([...kept.flatMap((id) => cut.get(id) ?? [id]), ...(layer === 'skeleton' && aged.group === 'baby' ? [FONTANELLE.id] : [])]);
    expect(mine.every((p) => p.indices.length > 0 && p.positions.every(Number.isFinite))).toBe(true);
  });
  // The rest of the freshness check is build.test.ts's, which needs every source; these need only the maps.
  test.each(['skin', 'lymphatic'] as const)('%s: comes out of the map as committed', async (layer) => {
    const { glb, report } = await buildAgedLayer(aged, sex, layer, asset(`${sex}/young/${layer}.glb`), asset(`${sex}/young/skin.glb`), 5e6);
    expect(Buffer.from(glb).equals(asset(report.file))).toBe(true);
  }, 60_000);
  test('a file over its budget is refused', async () => {
    await expect(buildAgedLayer(aged, sex, 'lymphatic', asset(`${sex}/young/lymphatic.glb`), asset(`${sex}/young/skin.glb`), 1000)).rejects.toThrow(/over the 1000-byte budget/);
  }, 60_000);
});

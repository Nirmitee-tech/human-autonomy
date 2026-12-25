import { describe, expect, test } from 'vitest';
import { layers } from '../src/data/index';
import data from '../src/data/skeleton';
import {
  AGE_GROUPS,
  Groups,
  createCatalog,
  expandIds,
  getAncestors,
  getAvailableModels,
  getChildren,
  getPart,
  listParts,
  partInAgeGroup,
  searchParts,
  type BodyPart,
  type ModelInfo,
} from '../src/index';

describe('catalog', () => {
  test('getPart returns the right femur', () =>
    expect(getPart('FMA24474')).toMatchObject({ name: 'Right femur', side: 'right', region: 'Lower limb', kind: 'bone' }));
  test('getPart unknown is undefined', () => expect(getPart('nope')).toBeUndefined());
  test('getAncestors runs root first', () =>
    expect(getAncestors('FMA24474').map((g) => g.id)).toEqual(['FMA23881', 'FMA71222', 'FMA24169', 'FMA24174']));
  test('getAncestors of a group is root to parent; unknown is empty', () => {
    expect(getAncestors('FMA24169').map((g) => g.id)).toEqual(['FMA23881', 'FMA71222']);
    expect(getAncestors('FMA23881')).toEqual([]);
    expect(getAncestors('nope')).toEqual([]);
  });
  test('getChildren follows childIds; part/unknown give []', () => {
    const g = getPart('FMA7485') as { childIds: string[] };
    expect(getChildren('FMA7485').map((c) => c.id)).toEqual(g.childIds);
    expect(getChildren('FMA24474')).toEqual([]);
    expect(getChildren('nope')).toEqual([]);
  });
  test('expandIds turns a group into its parts and reports unknown ids', () => {
    const r = expandIds(['FMA7485', 'nope']);
    // The body of the sternum is in four segments, with cartilage between, in the baby.
    expect(r.partIds.filter((id) => !id.startsWith('own:')).sort()).toEqual(['FMA7486', 'FMA7487', 'FMA7488']);
    expect(r.partIds.filter((id) => id.startsWith('own:'))).toHaveLength(5);
    expect(r.unknownIds).toEqual(['nope']);
  });
  test('expandIds de-duplicates in first-occurrence order', () => {
    expect(expandIds(['FMA7487', 'FMA7485', 'FMA7487']).partIds[0]).toBe('FMA7487');
    expect(expandIds(['FMA7487', 'FMA7485', 'FMA7487']).partIds).toHaveLength(3 + 5);
  });
  test('expandIds takes a bone with the pieces a child has it in, but a piece alone', () => {
    const hip = ['FMA16586', 'FMA16590', 'FMA16593', 'FMA16596', 'own:growth-cartilage-of-right-hip-bone'];
    expect(expandIds(['FMA16586']).partIds).toEqual(hip);
    expect(expandIds(['FMA16593', 'FMA16586']).partIds).toEqual(['FMA16593', ...hip.filter((id) => id !== 'FMA16593')]);
    expect(expandIds(['FMA16593']).partIds).toEqual(['FMA16593']);
  });
  test('listParts filters by sex model', () => {
    // Male and female meshes of each layer's parts: the skeleton's 403 (390, 396: in the adult
    // 268 and 270 of 277, and what a child has in pieces), the skin's 23 (22, 20), the muscles'
    // 403 (all, all), the organs' 266 (257: 252 from BodyParts3D and HuBMAP's five lung lobes; 252), the arteries' 426
    // (424, 422), the veins' 219 (217, 213), the nervous layer's 405 (all, 404) and the lymphatic layer's 124 (all, all).
    expect(listParts({ sex: 'male' })).toHaveLength(390 + 22 + 403 + 257 + 424 + 217 + 405 + 124);
    expect(listParts({ sex: 'female' })).toHaveLength(396 + 20 + 403 + 252 + 422 + 213 + 404 + 124);
    expect(listParts()).toHaveLength(403 + 23 + 403 + 266 + 426 + 219 + 405 + 124);
    expect(listParts({ system: 'skin' })).toHaveLength(23);
    expect(listParts({ system: 'muscles' })).toHaveLength(403);
    expect(listParts({ system: 'organs' })).toHaveLength(266);
    expect(listParts({ system: 'arteries' })).toHaveLength(426);
    expect(listParts({ system: 'veins' })).toHaveLength(219);
    expect(listParts({ system: 'nervous' })).toHaveLength(405);
    expect(listParts({ system: 'nervous', kind: 'spinal-cord' })).toHaveLength(30);
    expect(listParts({ system: 'lymphatic' })).toHaveLength(124);
    expect(listParts({ system: 'lymphatic', kind: 'lymph-node' })).toHaveLength(80);
    expect(listParts({ system: 'muscles', kind: 'tendon' })).toHaveLength(5);
    expect(listParts({ side: 'left', kind: 'bone' }).every((p) => p.side === 'left' && p.kind === 'bone')).toBe(true);
  });
  test('coccyx is listed with a female model only', () =>
    expect(getPart('FMA20229')).toMatchObject({ models: { female: { dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh' } } }));
  test('the coccyx has no male model', () => {
    const coccyx = getPart('FMA20229');
    expect(coccyx).toHaveProperty('models'); // a part, not a group
    expect((coccyx as BodyPart).models.male).toBeUndefined();
  });
  test('the lungs are HuBMAP\'s five lobes, under the right and left lung (spec §9.4)', () => {
    const lobes = (group: string) => expandIds([group]).partIds.filter((id) => getPart(id)!.name.includes('lobe of'));
    expect(lobes(Groups.rightLung).sort()).toEqual(['FMA7333', 'FMA7337', 'FMA7383']);
    expect(lobes(Groups.leftLung).sort()).toEqual(['FMA7370', 'FMA7371']);
    expect(getPart('FMA7333')).toMatchObject({
      name: 'Upper lobe of right lung', system: 'organs', kind: 'organ', side: 'right', region: 'Thorax',
      models: { male: { dataset: 'HuBMAP VH_M Lung v1.4', method: 'registered-mesh', licence: 'CC BY 4.0' } },
    });
    expect((getPart('FMA7333') as BodyPart).models.male!.sourceIds).toContain('VH_M_right_apical_bronchopulmonary_segment');
    expect(listParts({ system: 'organs' }).filter((p) => p.models.male?.method === 'registered-mesh')).toHaveLength(5);
  });
  test('her own organs: the lobes of her lungs, and what only she has, from HuBMAP; the rest his, fitted', () => {
    const organs = listParts({ system: 'organs', sex: 'female' });
    const own = organs.filter((p) => p.models.female!.method === 'registered-mesh');
    expect(own.map((p) => p.name).sort()).toEqual([
      'Cervix of uterus', 'Left mammary gland', 'Left ovary', 'Left uterine tube', 'Lower lobe of left lung', 'Lower lobe of right lung',
      'Middle lobe of right lung', 'Right mammary gland', 'Right ovary', 'Right uterine tube', 'Upper lobe of left lung',
      'Upper lobe of right lung', 'Uterus', 'Vagina',
    ]);
    for (const p of own) expect(p.models.female).toMatchObject({ dataset: 'HuBMAP VH_F v1.10', licence: 'CC BY 4.0' });
    for (const p of organs.filter((p) => !own.includes(p))) expect(p.models.female).toMatchObject({ dataset: 'BodyParts3D 4.0', method: 'template-fit' });
    expect(own.filter((p) => p.sensitive).map((p) => p.name)).toEqual(['Vagina']);
    // None of his reproductive parts is hers, and hers have no male model.
    for (const p of listParts({ sex: 'female' })) expect(p.name).not.toMatch(/prostat|\btesti|penis|epididym|seminal|scrot|deferen/i);
    expect(getPart('FMA17558')).toMatchObject({ name: 'Uterus' });
    expect((getPart('FMA17558') as BodyPart).models.male).toBeUndefined();
  });
  test('a drawn nerve and a drawn lymph vessel say they are drawn, in both bodies; what is real there names its source', () => {
    const drawn = (id: string) => ({ dataset: 'Drawn for this package', method: 'drawn', licence: 'CC BY 4.0', sourceIds: [id] });
    const [ulnar] = searchParts('right ulnar nerve');
    expect(ulnar).toMatchObject({ name: 'Right ulnar nerve', system: 'nervous', kind: 'nerve', side: 'right', region: 'Upper limb' });
    expect(ulnar!.models).toEqual({ male: drawn('drawn:right-ulnar-nerve'), female: drawn('drawn:right-ulnar-nerve') });
    expect(searchParts('thoracic duct')[0]!.models).toEqual({ male: drawn('drawn:thoracic-duct'), female: drawn('drawn:thoracic-duct') });
    // Only these two layers, and the baby's soft spot, are drawn.
    const isDrawn = (p: BodyPart) => p.models.male?.method === 'drawn' || p.models.female?.method === 'drawn';
    expect(listParts().filter(isDrawn)).toHaveLength(342 + 122 + 1);
    expect(listParts({ system: 'skeleton' }).filter(isDrawn).map((p) => p.name)).toEqual(['Anterior fontanelle']);
    expect(new Set(listParts().filter(isDrawn).map((p) => p.system))).toEqual(new Set(['skeleton', 'nervous', 'lymphatic']));
    expect(searchParts('right optic nerve')[0]!.models).toMatchObject({ male: { dataset: 'BodyParts3D 4.0', method: 'source-mesh' }, female: { dataset: 'BodyParts3D 4.0', method: 'template-fit' } });
    expect(searchParts('T8 segment of spinal cord')[0]!.models).toMatchObject({ male: { dataset: 'HuBMAP VH_M Spinal Cord v1.1' }, female: { dataset: 'HuBMAP VH_F Spinal Cord v1.1' } });
    expect(searchParts('right palatine tonsil')[0]!.models).toMatchObject({ male: { dataset: 'HuBMAP VH_M Palatine Tonsil v1.2' }, female: { dataset: 'HuBMAP VH_F Palatine Tonsil v1.2' } });
  });
  test('getAvailableModels lists the eight layers of both bodies, at each age', () => {
    const systems = ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'] as const;
    expect(getAvailableModels()).toEqual(
      systems.flatMap((system) => [
        { sex: 'male', ageGroup: 'young', system, file: `male/young/${system}.glb`, representsAge: 30 },
        { sex: 'female', ageGroup: 'young', system, file: `female/young/${system}.glb`, representsAge: 59 },
        { sex: 'male', ageGroup: 'baby', system, file: `male/baby/${system}.glb`, representsAge: 1, reshapedFrom: 'young' },
        { sex: 'female', ageGroup: 'baby', system, file: `female/baby/${system}.glb`, representsAge: 1, reshapedFrom: 'young' },
        { sex: 'male', ageGroup: 'kid', system, file: `male/kid/${system}.glb`, representsAge: 8, reshapedFrom: 'young' },
        { sex: 'female', ageGroup: 'kid', system, file: `female/kid/${system}.glb`, representsAge: 8, reshapedFrom: 'young' },
        { sex: 'male', ageGroup: 'old', system, file: `male/old/${system}.glb`, representsAge: 75, reshapedFrom: 'young' },
        { sex: 'female', ageGroup: 'old', system, file: `female/old/${system}.glb`, representsAge: 75, reshapedFrom: 'young' },
      ]),
    );
  });
  test('listParts by age group: an old body has all an adult has, a child no sexual or reproductive parts, a baby no teeth either, both some bones in pieces; a group with no model has no parts', () => {
    const names = (f: Parameters<typeof listParts>[0]) => listParts(f).map((p) => p.name);
    for (const sex of ['male', 'female'] as const) {
      const grown = listParts({ sex, ageGroup: 'young' });
      expect(grown).toEqual(listParts({ sex }).filter((p) => !p.partOf && p.name !== 'Anterior fontanelle'));
      const kid = listParts({ sex, ageGroup: 'kid' });
      const baby = listParts({ sex, ageGroup: 'baby' });
      for (const [child, noTeeth] of [[kid, false], [baby, true]] as const) {
        // What has no pieces is the adult's; what has is there as its pieces, never as both.
        const cut = new Set(child.flatMap((p) => p.partOf ?? []));
        expect(child.filter((p) => !p.partOf && p.kind !== 'membrane')).toEqual(grown.filter((p) => !p.adultOnly && !cut.has(p.id) && !(noTeeth && p.kind === 'tooth')));
      }
      const bones = (ageGroup: 'baby' | 'kid' | 'young') => listParts({ sex, ageGroup, kind: 'bone' }).length;
      expect([bones('baby'), bones('kid'), bones('young')]).toEqual(sex === 'male' ? [243, 209, 203] : [247, 210, 204]);
      expect(listParts({ sex, ageGroup: 'baby', kind: 'cartilage' })).toHaveLength(66);
      expect(kid.some((p) => p.sensitive)).toBe(false);
      expect(listParts({ sex, ageGroup: 'old' })).toEqual(grown);
      expect(kid.filter((p) => p.kind === 'tooth')).toHaveLength(28);
      for (const { id } of AGE_GROUPS) expect(listParts({ sex, ageGroup: id })).toEqual(listParts({ sex }).filter((p) => partInAgeGroup(p, id)));
    }
    for (const ageGroup of ['baby', 'kid'] as const) {
      expect(names({ ageGroup, system: 'organs' })).toContain('Stomach');
      expect(names({ ageGroup }).filter((n) => /testi[cs]|penis|prostate|ovary|uterus|vagina|mammary|genitalia/i.test(n))).toEqual([]);
    }
    const adults = createCatalog(layers.map((l) => ({ ...l, models: l.models.filter((m) => m.ageGroup === 'young') })));
    expect(adults.listParts({ sex: 'male', ageGroup: 'baby' })).toEqual([]);
    // What only one sex has is still only that sex's: the coccyx is hers.
    expect(names({ ageGroup: 'kid', sex: 'male' })).not.toContain('Coccyx');
    expect(listParts({ ageGroup: 'kid', sex: 'female' }).map((p) => p.id)).toContain('FMA20229');
  });

  test('expandIds on the root skeleton group yields all 403 parts: 277 of the adult, and a child\'s pieces', () => {
    const r = expandIds([Groups.skeleton]);
    expect(r.partIds).toHaveLength(403);
    expect(new Set(r.partIds).size).toBe(403);
    expect(r.unknownIds).toEqual([]);
  });
  test('expandIds on a nested group (right hand) yields 8 + 5 + 14 = 27 parts', () => {
    const r = expandIds([Groups.rightHand]);
    expect(r.partIds).toHaveLength(27);
    expect(r.unknownIds).toEqual([]);
    expect(r.partIds.every((id) => !('childIds' in (getPart(id) as object)))).toBe(true);
  });
  test('a group followed by its own part has no duplicate and keeps first-occurrence order', () => {
    const group = expandIds(['FMA7485']).partIds;
    const r = expandIds(['FMA7485', group[1] as string, 'FMA24474', 'FMA7485']);
    expect(r.partIds).toEqual([...group, 'FMA24474']);
    const r2 = expandIds([group[2] as string, 'FMA7485']);
    expect(r2.partIds).toEqual([group[2], ...group.filter((id) => id !== group[2])]);
  });
  test('expandIds de-duplicates the full array and unknown ids', () => {
    const r = expandIds(['FMA7487', 'FMA7485', 'FMA7487', 'x', 'x']);
    expect(r.partIds).toEqual(['FMA7487', ...expandIds(['FMA7485']).partIds.filter((id) => id !== 'FMA7487')]);
    expect(r.unknownIds).toEqual(['x']);
  });

  // Test files are ES modules (strict mode), so writing to a frozen object throws.
  test('returned parts, groups and models are frozen: mutation throws and never leaks', () => {
    const femur = getPart('FMA24474') as BodyPart;
    const before = structuredClone(femur);
    expect(() => void (femur.name = 'Changed')).toThrow(TypeError);
    expect(() => femur.path.push('FMA1')).toThrow(TypeError);
    expect(() => void (femur.models.male!.sourceIds[0] = 'x')).toThrow(TypeError);
    expect(() => void (femur.synonyms![0] = 'x')).toThrow(TypeError);
    expect(() => void ((getPart('FMA7485') as { childIds: string[] }).childIds.length = 0)).toThrow(TypeError);
    const [model] = getAvailableModels();
    expect(() => void (model!.file = 'x')).toThrow(TypeError);
    expect(() => void (model!.file = 'x.glb')).toThrow(TypeError);
    expect(() => void (getAvailableModels().length = 0)).not.toThrow(); // a fresh array per call
    expect(getAvailableModels()).toHaveLength(8 * 2 * 4) /* layers, sexes, ages */;
    expect(getPart('FMA24474')).toEqual(before);
    expect(searchParts('right femur')[0]).toEqual(before);
    expect(listParts().find((p) => p.id === 'FMA24474')).toEqual(before);
  });
  test('createCatalog freezes its own copy and leaves the data it was given alone', () => {
    const own = structuredClone(data);
    const c = createCatalog(own);
    expect(Object.isFrozen(own.parts[0])).toBe(false);
    own.parts[0]!.name = 'Changed';
    expect(c.getPart(own.parts[0]!.id)!.name).not.toBe('Changed');
    expect(Object.isFrozen(c.getPart(own.parts[0]!.id))).toBe(true);
  });

  test('a part keeps its defaultColor through createCatalog; shipped parts have none', () => {
    const own = structuredClone(data);
    own.parts[0]!.defaultColor = '#7a2e22';
    expect(createCatalog(own).getPart(own.parts[0]!.id)).toMatchObject({ defaultColor: '#7a2e22' });
    expect(data.parts.some((p) => 'defaultColor' in p)).toBe(false);
  });

  describe('several layers', () => {
    const part = (id: string, system: BodyPart['system']): BodyPart => ({
      id, name: id, system, kind: 'bone', side: 'midline', region: 'Skull', path: [`G${system}`], models: {},
    });
    const layer = (system: BodyPart['system'], ids: string[]) => ({
      version: 1 as const,
      parts: ids.map((id) => part(id, system)),
      groups: [{ id: `G${system}`, name: system, system, path: [], childIds: ids }],
      models: [],
    });
    const a = layer('skeleton', ['FMA1', 'FMA2']);
    const b = layer('skin', ['FMA3']);

    test('createCatalog([a, b]) finds parts from both layers and filters by system', () => {
      const c = createCatalog([a, b]);
      expect(c.getPart('FMA1')).toBeDefined();
      expect(c.getPart('FMA3')).toBeDefined();
      expect(c.getPart('Gskin')).toBeDefined();
      expect(c.listParts({ system: 'skin' }).map((p) => p.id)).toEqual(['FMA3']);
      expect(c.listParts({ system: 'skeleton' }).map((p) => p.id)).toEqual(['FMA1', 'FMA2']);
      expect(c.listParts()).toHaveLength(3);
    });
    test('a duplicate id across layers throws', () => {
      expect(() => createCatalog([a, layer('skin', ['FMA2'])])).toThrow(/duplicate id FMA2/);
    });
    test('a duplicate group id across layers throws', () => {
      const clash = { ...b, groups: [...b.groups, { id: 'Gskeleton', name: 'skin', system: 'skin' as const, path: [], childIds: [] }] };
      expect(() => createCatalog([a, clash])).toThrow(/duplicate id Gskeleton/);
    });
    test('every layer must share version', () => {
      expect(() => createCatalog([a, { ...b, version: 2 as 1 }])).toThrow('catalog layers disagree on version');
    });
    test('models are de-duplicated by sex + system, in first-listed order', () => {
      const skeleton: ModelInfo = { sex: 'male', ageGroup: 'young', system: 'skeleton', file: 'male/young/skeleton.glb', representsAge: 30 };
      const skin: ModelInfo = { ...skeleton, system: 'skin', file: 'male/young/skin.glb' };
      const female: ModelInfo = { ...skeleton, sex: 'female', file: 'female/young/skeleton.glb' };
      const c = createCatalog([
        { ...a, models: [skeleton] },
        { ...b, models: [skin, { ...skeleton }, female] },
      ]);
      expect(c.getAvailableModels()).toEqual([skeleton, skin, female]);
    });
  });
});

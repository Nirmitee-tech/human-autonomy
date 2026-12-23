import { expect, test } from 'vitest';
import { Groups, attribution, expandIds, getPart, listParts } from '../src/index';
import { VERSION } from '../src/version';

test('every Groups constant is a group in the catalog', () =>
  Object.values(Groups).forEach((id) => expect(getPart(id)).toHaveProperty('childIds')));
test('attribution text says the models are adapted, names each source and licence, and links this version\'s ATTRIBUTION.md', () => {
  expect(attribution).toBe(
    'Anatomy models adapted from BodyParts3D (© The Database Center for Life Science, CC BY 4.0; its male parts also fitted to the female body) and, for the male lungs, ' +
      'the HuBMAP Human Reference Atlas, 3D Reference Organ for Lung, Male v1.4 (Kristen Browne and Heidi Schlehlein, CC BY 4.0); ' +
      'the female skeleton, skin, lungs, reproductive organs and mammary glands from the HuBMAP Human Reference Atlas, 3D Reference Organ Set for United, Female v1.10 ' +
      '(Kristen Browne and Heidi Schlehlein, CC BY 4.0), ' +
      'the Visible Human Female CT (also the source of the gluteal muscles, Courtesy of the U.S. National Library of Medicine; the Library does not endorse this ' +
      'package) and, as a build tool only, TotalSegmentator (Apache-2.0); ' +
      'the spinal cord and palatine tonsils of both bodies from the HuBMAP Human Reference Atlas, 3D Reference Organs for Spinal Cord, Male and Female v1.1, and for ' +
      'Palatine Tonsil, Male and Female v1.2 (Kristen Browne and Heidi Schlehlein, CC BY 4.0); ' +
      'most of the nerves and all the lymphatic vessels and lymph nodes drawn for this package (Nirmitee, CC BY 4.0), illustrative and not from a scan; ' +
      'definitions from Uberon (CC BY 3.0) and NCI Thesaurus OBO Edition (CC BY 4.0). ' +
      `Changes and licences: https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/ATTRIBUTION.md`,
  );
  expect(attribution).toMatch(/adapted/);
});
test('Groups.musculature is the root of the muscles layer and holds every muscle part', () => {
  expect(Groups.musculature).toBe('FMA32558');
  expect(getPart(Groups.musculature)).toMatchObject({ name: 'Musculature', system: 'muscles', path: [] });
  const { partIds, unknownIds } = expandIds([Groups.musculature]);
  expect(unknownIds).toEqual([]);
  expect(partIds.sort()).toEqual(listParts({ system: 'muscles' }).map((p) => p.id).sort());
  expect(partIds).toContain('FMA38928'); // Right rectus femoris
});
test('Groups.skin and Groups.hair are the two roots of the skin layer', () => {
  expect([Groups.skin, Groups.hair]).toEqual(['FMA7163', 'FMA53667']);
  for (const id of [Groups.skin, Groups.hair]) expect(getPart(id)).toMatchObject({ system: 'skin', path: [] });
});
test.each([
  ['organs', 'organs', 'FMA67498', 'Organ'],
  ['arteries', 'arteries', 'FMA45840', 'Arterial tree organ'],
  ['veins', 'veins', 'FMA14284', 'Venous tree organ'],
  ['nervousSystem', 'nervous', 'FMA7157', 'Nervous system'],
  ['lymphaticSystem', 'lymphatic', 'FMA7162', 'Lymphatic system'],
] as const)('Groups.%s is the root of the %s layer and holds every part of it', (key, system, id, name) => {
  expect(Groups[key]).toBe(id);
  expect(getPart(id)).toMatchObject({ name, system, path: [] });
  const { partIds, unknownIds } = expandIds([id]);
  expect(unknownIds).toEqual([]);
  expect(partIds.sort()).toEqual(listParts({ system }).map((p) => p.id).sort());
});

import { expect, test } from 'vitest';
import { Groups, attribution, getPart } from '../src/index';

test('every Groups constant is a group in the catalog', () =>
  Object.values(Groups).forEach((id) => expect(getPart(id)).toHaveProperty('childIds')));
test('attribution text', () =>
  expect(attribution).toBe('Anatomy: BodyParts3D, © The Database Center for Life Science, CC BY 4.0. Definitions: Uberon (CC BY 3.0) and NCI Thesaurus OBO Edition (CC BY 4.0).'));
test('Groups.skin and Groups.hair are the two roots of the skin layer', () => {
  expect([Groups.skin, Groups.hair]).toEqual(['FMA7163', 'FMA53667']);
  for (const id of [Groups.skin, Groups.hair]) expect(getPart(id)).toMatchObject({ system: 'skin', path: [] });
});

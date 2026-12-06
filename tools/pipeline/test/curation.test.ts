import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { CURATION_DIR, formatCuration, loadCuration, parseCuration, validateCuration, validateReal } from '../src/curation.js';
import type { FmaIndex } from '../src/fma.js';

const fixtures = new URL('./fixtures/', import.meta.url);
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));

/** A fixture is one CSV that differs from the valid set; the other file comes from `curation-valid-*`. */
function fixtureCsv(name: string, file: 'parts' | 'groups'): string {
  const own = new URL(`curation-${name}-${file}.csv`, fixtures);
  return readFileSync(existsSync(own) ? own : new URL(`curation-valid-${file}.csv`, fixtures), 'utf8');
}

const meshHeaders = new Map([
  ['FJ3365', { conceptId: 'FMA24474' }],
  ['FJ3259', { conceptId: 'FMA24475' }],
  ['FJ3211', { conceptId: 'FMA10446' }],
]);

const fma: FmaIndex = {
  FMA23881: { label: 'Skeletal system', isA: [] },
  FMA24174: { label: 'Skeleton of right free lower limb', isA: [] },
  FMA24175: { label: 'Skeleton of left free lower limb', isA: [] },
  FMA9140: { label: 'Thoracic vertebral column', isA: [] },
  FMA24474: { label: 'Right femur', isA: ['FMA9611'] },
  FMA24475: { label: 'Left femur', isA: ['FMA9611'] },
  FMA13509: { label: 'Intervertebral disk of twelfth thoracic vertebra', isA: ['FMA10455'] },
  FMA10446: { label: 'Intervertebral disk', isA: [] },
};

const validate = (name: string) =>
  validateCuration(parseCuration(fixtureCsv(name, 'parts'), fixtureCsv(name, 'groups')), { meshHeaders, fma });

test('passes a minimal valid curation', () => expect(validate('valid').errors).toEqual([]));
test('rejects duplicate IDs across parts and groups', () => expect(validate('dup-id').errors[0]).toMatch(/duplicate id FMA24474/));
test('rejects non-FMA IDs', () => expect(validate('bad-id').errors[0]).toMatch(/not an FMA id: femur/));
test('rejects unknown group and cycles', () => {
  expect(validate('unknown-group').errors[0]).toMatch(/unknown group FMA1/);
  expect(validate('cycle').errors[0]).toMatch(/cycle/);
});
test('rejects a mesh used twice or missing from the source', () => {
  expect(validate('mesh-twice').errors[0]).toMatch(/mesh FJ3365 used by FMA24474 and FMA24475/);
  expect(validate('mesh-missing').errors[0]).toMatch(/mesh FJ0000 not in source/);
});
test('rejects concept mismatch unless an override reason is given', () => {
  expect(validate('concept-mismatch').errors[0]).toMatch(/FJ3211 is FMA10446, row says FMA13509/);
  expect(validate('concept-override').errors).toEqual([]);
});
test('rejects IDs missing from FMA', () => expect(validate('not-in-fma').errors[0]).toMatch(/FMA999999 not in FMA/));

// Global constraints: male and female share FMA IDs; the only other IDs are namespaced `variant:` IDs for anatomical
// variants FMA has no concept for (the female's sixth lumbar vertebra and its disc), on rows marked variant.
const L6 = 'variant:sixth-lumbar-vertebra,Sixth lumbar vertebra,bone,midline,Vertebral column,FMA9140,,,';
const withRows = (...rows: string[]) => validateCuration(parseCuration(fixtureCsv('valid', 'parts') + rows.map((r) => `${r}\n`).join(''), fixtureCsv('valid', 'groups')), { meshHeaders, fma });

test('a variant: id passes only on a row marked variant true', () => {
  expect(withRows(`${L6},true`).errors).toEqual([]);
  expect(withRows(`${L6},`).errors).toEqual(['not an FMA id: variant:sixth-lumbar-vertebra (part id; a variant: id needs variant true)']);
  const parts = parseCuration(fixtureCsv('valid', 'parts') + `${L6},true\n`, fixtureCsv('valid', 'groups')).parts;
  expect(parts.at(-1)).toMatchObject({ id: 'variant:sixth-lumbar-vertebra', variant: true, standardBoneId: null, maleMeshIds: [] });
  expect(parts[0]).not.toHaveProperty('variant');
  expect(withRows(`${L6},true`).counts).toMatchObject({ partRows: 3, bonesRows: 3, variantRows: 1 });
});

test('any other non-FMA id still fails, variant or not; a variant has no standard bone', () => {
  expect(withRows('femur,Femur,bone,midline,Lower limb,FMA24174,,,,true').errors).toEqual(['not an FMA id: femur (part id)']);
  expect(withRows('variant:Sixth_L,Sixth lumbar vertebra,bone,midline,Vertebral column,FMA9140,,,,true').errors).toEqual(['not an FMA id: variant:Sixth_L (part id)']);
  // A variant id is never a group, group_id or standard bone.
  expect(withRows('FMA24476,Bone,bone,midline,Lower limb,variant:sixth-lumbar-vertebra,,,,').errors[0]).toBe('not an FMA id: variant:sixth-lumbar-vertebra (group_id of FMA24476)');
  expect(withRows('variant:sixth-lumbar-vertebra,Sixth lumbar vertebra,bone,midline,Vertebral column,FMA9140,FMA24474,,,true').errors).toEqual([
    'variant:sixth-lumbar-vertebra: a variant has no standard bone (standard_bone_id FMA24474)',
  ]);
  // The column holds true or nothing.
  expect(() => parseCuration(fixtureCsv('valid', 'parts') + `${L6},yes\n`, fixtureCsv('valid', 'groups'))).toThrow(
    'skeleton-parts.csv: variant of variant:sixth-lumbar-vertebra must be "true" or empty, got "yes"',
  );
});

test('reports FMA label mismatches as warnings, not errors', () => {
  const r = validate('valid');
  expect(r.warnings).toEqual([expect.stringMatching(/FMA23881 .*"Skeleton".*"Skeletal system"/)]);
});

test('counts rows, meshes and standard bones', () => {
  expect(validate('concept-override').counts).toMatchObject({
    partRows: 3, groups: 4, maleMeshes: 3, standardBones: 2, standardBonesWithMaleMesh: 2,
    bonesRows: 2, cartilageRows: 0, discRows: 1, toothRows: 0, idOverrides: 1,
  });
});

test('CSV round-trips quoted fields and empty columns', () => {
  const c = parseCuration(fixtureCsv('concept-override', 'parts'), fixtureCsv('valid', 'groups'));
  expect(c.parts[2]).toEqual({
    id: 'FMA13509', name: 'Intervertebral disk of twelfth thoracic vertebra', kind: 'disc', side: 'midline',
    region: 'Vertebral column', groupId: 'FMA9140', standardBoneId: null, maleMeshIds: ['FJ3211'],
    idOverrideReason: expect.stringContaining('(z 1061-1079 mm, between the T11 and L1 discs)'),
  });
  expect(c.groups[0]).toEqual({ id: 'FMA23881', name: 'Skeleton', parentId: null });
  const out = formatCuration(c);
  expect(out.parts).toBe(fixtureCsv('concept-override', 'parts'));
  expect(out.groups).toBe(fixtureCsv('valid', 'groups'));
});

test('committed curation files parse', () => {
  const c = loadCuration(CURATION_DIR);
  // 275 parts of the male curation and the female's two variants (the sixth lumbar vertebra and its disc).
  expect([c.parts.length, c.groups.length]).toEqual([277, 52]);
  expect(c.parts.filter((p) => p.variant).map((p) => [p.id, p.kind, p.region, p.groupId, p.maleMeshIds])).toEqual([
    ['variant:intervertebral-disk-of-sixth-lumbar-vertebra', 'disc', 'Vertebral column', 'FMA16203', []],
    ['variant:sixth-lumbar-vertebra', 'bone', 'Vertebral column', 'FMA16203', []],
  ]);
});

test.skipIf(!hasCache)('real curation matches the verified counts', async () => {
  const r = await validateReal();
  expect(r.errors).toEqual([]);
  expect(r.counts).toMatchObject({
    partRows: 277, groups: 52, maleMeshes: 270, standardBones: 206,
    standardBonesWithMaleMesh: 199, bonesRows: 211, cartilageRows: 14, discRows: 24, toothRows: 28,
    idOverrides: 1, variantRows: 2,
  });
}, 300_000);

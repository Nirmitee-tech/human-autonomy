import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import { partCentroid, regionAt } from '../src/body-region.js';
import { CURATION_DIR, loadCuration } from '../src/curation.js';
import { bp3dObjDir } from '../src/fetch.js';
import { loadFmaIndex } from '../src/fma.js';
import { generateFromSources } from '../src/generate.js';
import type { RuleContext } from '../src/layer-rules.js';
import { readMeshHeaders } from '../src/obj.js';
import { skinRules } from '../src/rules/skin.js';
import type { Segment, SkinLandmarks } from '../src/skin/landmarks.js';

// Synthetic landmarks (not a real body): a person 1.8 m tall facing +Z, left at +X, with only what regionAt reads.
const seg = (a: [number, number, number], b: [number, number, number]): Segment => ({ a, b });
const syntheticLandmarks: SkinLandmarks = {
  segments: {
    head: seg([0, 1.55, 0], [0, 1.8, 0]),
    neck: seg([0, 1.42, 0], [0, 1.5, 0]),
    trunk: seg([0, 0.85, -0.05], [0, 1.45, -0.05]),
    rightArm: seg([-0.2, 1.4, 0], [-0.25, 1.15, 0]),
    rightForearm: seg([-0.25, 1.15, 0], [-0.27, 0.9, 0]),
    rightHand: seg([-0.27, 0.9, 0], [-0.28, 0.75, 0]),
    leftArm: seg([0.2, 1.4, 0], [0.25, 1.15, 0]),
    leftForearm: seg([0.25, 1.15, 0], [0.27, 0.9, 0]),
    leftHand: seg([0.27, 0.9, 0], [0.28, 0.75, 0]),
    rightThigh: seg([-0.09, 0.9, 0], [-0.09, 0.5, 0]),
    rightLeg: seg([-0.09, 0.5, 0], [-0.09, 0.1, 0]),
    rightFoot: seg([-0.09, 0.1, 0], [-0.09, 0, 0.1]),
    leftThigh: seg([0.09, 0.9, 0], [0.09, 0.5, 0]),
    leftLeg: seg([0.09, 0.5, 0], [0.09, 0.1, 0]),
    leftFoot: seg([0.09, 0.1, 0], [0.09, 0, 0.1]),
  },
  cuts: {},
  chestAbdomenY: 1.2,
  abdomenPelvisY: 1.0,
  spineZ: () => -0.05,
  pubicSymphysis: [0, 0.9, 0.05],
};

test('regionAt (synthetic landmarks): limbs, head and neck by the nearest segment', () => {
  expect(regionAt([-0.27, 1.0, 0.03], syntheticLandmarks)).toBe('Upper limb'); // beside the right forearm
  expect(regionAt([0.1, 0.3, 0.02], syntheticLandmarks)).toBe('Lower limb'); // by the left leg
  expect(regionAt([0, 1.7, 0.05], syntheticLandmarks)).toBe('Head'); // by the skull
  expect(regionAt([0, 1.47, 0.02], syntheticLandmarks)).toBe('Neck');
});

test('regionAt (synthetic landmarks): trunk points above, between and below the two levels', () => {
  expect(regionAt([0, 1.3, 0.02], syntheticLandmarks)).toBe('Thorax');
  expect(regionAt([0, 1.1, 0.02], syntheticLandmarks)).toBe('Abdomen');
  expect(regionAt([0, 0.95, 0.02], syntheticLandmarks)).toBe('Pelvis');
  // The levels themselves belong to the region above.
  expect(regionAt([0, 1.2, 0.02], syntheticLandmarks)).toBe('Thorax');
  expect(regionAt([0, 1.0, 0.02], syntheticLandmarks)).toBe('Abdomen');
});

test('regionAt (synthetic landmarks): nothing below the neck is Neck, nothing below the jaw is Head', () => {
  // Behind the top of the chest, nearer the neck segment than the trunk's: the next segment down takes it.
  const lm: SkinLandmarks = { ...syntheticLandmarks, segments: { ...syntheticLandmarks.segments, trunk: seg([0, 0.85, -0.1], [0, 1.45, -0.1]) } };
  expect(regionAt([0, 1.38, 0.0], lm)).toBe('Thorax');
  // Below the head segment's lower end but nearest to it: not Head.
  expect(regionAt([0, 1.53, 0.0], syntheticLandmarks)).toBe('Neck');
});

// Ruling C9: in front of the pelvis the top of a thigh segment lies nearer than the trunk segment, which runs back along
// the spine. A point nearest a thigh but medial to that side's hip joint, and no lower than 0.10 m below the pubic
// symphysis, is Pelvis (the genitals, the lowest gut loops, the internal iliac branches).
test('regionAt (synthetic landmarks): nearest a thigh but medial to its hip joint, down to 0.10 m below the symphysis, is Pelvis', () => {
  const lm = syntheticLandmarks; // hips at x = ±0.09, y 0.9; symphysis y 0.9, so the rule reaches down to y 0.8
  const nearestKey = (p: [number, number, number]) => regionAt(p, { ...lm, pubicSymphysis: [0, 99, 0] }); // the rule off
  for (const p of [[-0.04, 0.85, 0.08], [0.04, 0.85, 0.08], [-0.02, 0.8, 0.06], [0.089, 0.82, 0.05]] as [number, number, number][]) {
    expect(nearestKey(p), `${p} without the rule`).toBe('Lower limb');
    expect(regionAt(p, lm), `${p}`).toBe('Pelvis');
  }
  // Lateral to the hip joint, or lower than 0.10 m below the symphysis: still the thigh's.
  expect(regionAt([-0.12, 0.85, 0.05], lm)).toBe('Lower limb');
  expect(regionAt([0.091, 0.85, 0.05], lm)).toBe('Lower limb');
  expect(regionAt([-0.04, 0.79, 0.05], lm)).toBe('Lower limb');
  expect(regionAt([0.05, 0.6, 0.0], lm)).toBe('Lower limb');
  // Only a thigh's nearness counts: by the leg, the foot or an arm nothing changes.
  expect(regionAt([0.05, 0.4, 0.0], lm)).toBe('Lower limb');
  expect(regionAt([-0.2, 0.85, 0.0], lm)).toBe('Upper limb');
  // The hip joint is the thigh segment's upper end, whichever end the segment lists first.
  const flipped: SkinLandmarks = {
    ...lm,
    segments: { ...lm.segments, rightThigh: seg([-0.09, 0.5, 0], [-0.09, 0.9, 0]), leftThigh: seg([0.09, 0.5, 0], [0.09, 0.9, 0]) },
  };
  expect(regionAt([-0.04, 0.85, 0.08], flipped)).toBe('Pelvis');
  expect(regionAt([0.091, 0.85, 0.05], flipped)).toBe('Lower limb');
});

test('regionAt never returns Back', () => {
  for (let y = 0; y <= 1.8; y += 0.1) for (const z of [-0.2, 0, 0.1]) expect(regionAt([0, y, z], syntheticLandmarks)).not.toBe('Back');
});

test('partCentroid is the mean of the meshes centroids', () => {
  const ctx = { centroid: (id: string) => (id === 'a' ? [0, 0, 0] : [2, 4, 6]) } as RuleContext;
  expect(partCentroid(['a', 'b'], ctx)).toEqual([1, 2, 3]);
  expect(() => partCentroid([], ctx)).toThrow(/no meshes/);
});

// Needs the downloaded sources (tools/pipeline/.cache); skipped without them.
const hasCache = ['../.cache/bp3d-isa-obj', '../.cache/fma-owl'].every((d) => existsSync(new URL(d, import.meta.url)));

test.skipIf(!hasCache)('real data: regionAt of the centroids of these concepts, by the skeleton landmarks', async () => {
  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  // generateFromSources builds the context; a skin rules wrapper hands it out.
  let ctx: RuleContext | undefined;
  await generateFromSources({
    objDir, meshHeaders, fma, skeleton: loadCuration(CURATION_DIR), curationDir: CURATION_DIR,
    rulesOverride: { skin: { ...skinRules, propose: (m, f, c) => ((ctx = c), skinRules.propose(m, f, c)) } },
  });
  const byLabel = (label: string) => [...meshHeaders.values()].filter((h) => h.name === label).map((h) => h.fileId);
  const expected: [string, string][] = [
    ['Urinary bladder', 'Pelvis'],
    ['Left kidney', 'Abdomen'],
    ['Wall of ventricle', 'Thorax'],
    // Ruling C9: in front of the pelvis, nearest a thigh segment but medial to the hip joint.
    ['Glans penis', 'Pelvis'],
    ['Right testis', 'Pelvis'],
    ['Left epididymis', 'Pelvis'],
    ['Appendix', 'Pelvis'],
    ['Right femoral artery', 'Lower limb'],
    ['Left great saphenous vein', 'Lower limb'],
    ['Left brachial artery', 'Upper limb'],
    ['Arch of aorta', 'Thorax'],
    ['Abdominal aorta', 'Abdomen'],
  ];
  const got = expected.map(([label]) => {
    const ids = byLabel(label);
    expect(ids.length, label).toBeGreaterThan(0);
    return [label, regionAt(partCentroid(ids, ctx!), ctx!.landmarks)];
  });
  expect(got).toEqual(expected);
}, 300_000);

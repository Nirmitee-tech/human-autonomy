import { expect, test } from 'vitest';
import type { Vec3 } from '../src/glb.js';
import type { ObjMesh } from '../src/obj.js';
import type { Plane, Segment, SkinLandmarks } from '../src/skin/landmarks.js';
import { classifySkin, GENITAL_SKIN_ID, NEUTRAL_REGION_ID, SKIN_REGIONS } from '../src/skin/regions.js';

test('SKIN_REGIONS lists the 19 FMA skin regions with their sides, body regions and groups', () => {
  expect(SKIN_REGIONS.map((r) => `${r.key} ${r.id} ${r.side} ${r.region} ${r.groupId}`)).toEqual([
    'head FMA12166 midline Head FMA7163',
    'neck FMA23021 midline Neck FMA7163',
    'chest FMA10461 midline Thorax FMA12167',
    'abdomen FMA22988 midline Abdomen FMA12167',
    'back FMA10462 midline Back FMA12167',
    'pelvis FMA22984 midline Pelvis FMA12167',
    'buttock FMA45285 midline Pelvis FMA12167',
    'rightArm FMA37722 right Upper limb FMA23103',
    'rightForearm FMA38266 right Upper limb FMA23103',
    'rightHand FMA38296 right Upper limb FMA23103',
    'leftArm FMA37723 left Upper limb FMA23104',
    'leftForearm FMA38267 left Upper limb FMA23104',
    'leftHand FMA38297 left Upper limb FMA23104',
    'rightThigh FMA37791 right Lower limb FMA23105',
    'rightLeg FMA37829 right Lower limb FMA23105',
    'rightFoot FMA37835 right Lower limb FMA23105',
    'leftThigh FMA37792 left Lower limb FMA23106',
    'leftLeg FMA37830 left Lower limb FMA23106',
    'leftFoot FMA37836 left Lower limb FMA23106',
  ]);
  expect(SKIN_REGIONS.find((r) => r.key === 'rightForearm')!.name).toBe('Skin of right forearm');
  expect(SKIN_REGIONS.find((r) => r.id === NEUTRAL_REGION_ID)!.name).toBe('Skin of pelvis');
  expect(GENITAL_SKIN_ID).toBe('FMA322817');
});

// ---------------------------------------------------------------- synthetic stick figure

const seg = (a: Vec3, b: Vec3): Segment => ({ a, b });
const plane = (point: Vec3, normal: Vec3): Plane => ({ point, normal });
/** Synthetic landmarks: an A-pose stick figure, right side at −x, facing +z, spine on z = 0; level cuts at the joints. */
const stick: SkinLandmarks = {
  segments: {
    head: seg([0, 1.55, 0], [0, 1.75, 0]),
    neck: seg([0, 1.45, 0], [0, 1.55, 0]),
    trunk: seg([0, 0.85, 0], [0, 1.45, 0]),
    rightArm: seg([-0.2, 1.42, 0], [-0.32, 1.15, 0]),
    rightForearm: seg([-0.32, 1.15, 0], [-0.42, 0.9, 0]),
    rightHand: seg([-0.42, 0.9, 0], [-0.46, 0.75, 0]),
    leftArm: seg([0.2, 1.42, 0], [0.32, 1.15, 0]),
    leftForearm: seg([0.32, 1.15, 0], [0.42, 0.9, 0]),
    leftHand: seg([0.42, 0.9, 0], [0.46, 0.75, 0]),
    rightThigh: seg([-0.1, 0.85, 0], [-0.12, 0.45, 0]),
    rightLeg: seg([-0.12, 0.45, 0], [-0.13, 0.08, 0]),
    rightFoot: seg([-0.13, 0.08, 0], [-0.13, 0.02, 0.2]),
    leftThigh: seg([0.1, 0.85, 0], [0.12, 0.45, 0]),
    leftLeg: seg([0.12, 0.45, 0], [0.13, 0.08, 0]),
    leftFoot: seg([0.13, 0.08, 0], [0.13, 0.02, 0.2]),
  },
  cuts: {
    head: [plane([0, 1.55, 0], [0, 1, 0])],
    neck: [plane([0, 1.45, 0], [0, 1, 0])],
    rightArm: [plane([-0.2, 1.42, 0], [-0.406, -0.914, 0])],
    leftArm: [plane([0.2, 1.42, 0], [0.406, -0.914, 0])],
    rightThigh: [plane([-0.1, 0.85, 0], [0, -1, 0])],
    leftThigh: [plane([0.1, 0.85, 0], [0, -1, 0])],
  },
  chestAbdomenY: 1.25,
  abdomenPelvisY: 1.0,
  spineZ: () => 0,
  pubicSymphysis: [0, 0.88, 0.08],
};
const RADIUS: Record<string, number> = { trunk: 0.13, head: 0.09, neck: 0.05, rightThigh: 0.07, leftThigh: 0.07 };

/**
 * Synthetic mesh: a tube of triangles (outward normals) around each landmark segment. `owner` names each triangle's
 * tube, with `:end` for the rings at either end.
 */
function stickFigure(lm: SkinLandmarks): { mesh: ObjMesh; owner: string[] } {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const owner: string[] = [];
  const SIDES = 12;
  const RINGS = 9;
  for (const [key, { a, b }] of Object.entries(lm.segments)) {
    const r = RADIUS[key] ?? 0.04;
    const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    const ax = d.map((v) => v / len) as Vec3;
    // Two unit vectors perpendicular to the axis.
    const ref: Vec3 = Math.abs(ax[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = cross(ax, ref);
    const ul = Math.hypot(...u);
    const e1 = u.map((v) => v / ul) as Vec3;
    const e2 = cross(ax, e1);
    const base = positions.length / 3;
    for (let i = 0; i < RINGS; i++) {
      const t = (i + 0.5) / RINGS; // rings stop short of the ends, so tubes do not meet
      for (let s = 0; s < SIDES; s++) {
        const th = (2 * Math.PI * s) / SIDES;
        const n = [0, 1, 2].map((k) => Math.cos(th) * e1[k]! + Math.sin(th) * e2[k]!);
        positions.push(...[0, 1, 2].map((k) => a[k]! + d[k]! * t + r * n[k]!));
        normals.push(...n);
      }
    }
    for (let i = 0; i < RINGS - 1; i++) {
      for (let s = 0; s < SIDES; s++) {
        const p = base + i * SIDES + s;
        const q = base + i * SIDES + ((s + 1) % SIDES);
        indices.push(p, q, p + SIDES, q, q + SIDES, p + SIDES);
        // The end rings meet the neighbouring tubes; only the middle rings must go to their own segment.
        const o = i === 0 || i === RINGS - 2 ? `${key}:end` : key;
        owner.push(o, o);
      }
    }
  }
  const mesh: ObjMesh = {
    fileId: 'SYN1',
    conceptId: 'SYN1',
    name: 'synthetic stick figure',
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
  return { mesh, owner };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function centroid(m: ObjMesh, t: number): Vec3 {
  const c: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) c[a] = c[a]! + m.positions[m.indices[t * 3 + k]! * 3 + a]! / 3;
  return c;
}

test('classifySkin (synthetic stick figure): every triangle gets a region, limbs by their segment, the trunk by side and level', () => {
  const { mesh, owner } = stickFigure(stick);
  const labels = classifySkin(mesh, stick);
  const keyOf = (t: number) => SKIN_REGIONS[labels[t]!]?.key;
  expect(labels).toHaveLength(mesh.indices.length / 3);
  for (let t = 0; t < labels.length; t++) expect(labels[t]).toBeLessThan(SKIN_REGIONS.length);

  // Points beside a limb segment go to that limb's region; the head and neck likewise.
  for (let t = 0; t < labels.length; t++) {
    if (owner[t] !== 'trunk' && !owner[t]!.endsWith(':end')) expect(keyOf(t), `triangle ${t} of ${owner[t]}`).toBe(owner[t]);
  }
  const rightForearm = owner.flatMap((o, t) => (o === 'rightForearm' ? [t] : []));
  expect(rightForearm.length).toBeGreaterThan(0);
  expect(rightForearm.every((t) => keyOf(t) === 'rightForearm')).toBe(true);

  // The trunk splits at the spine (z = 0) and the two levels.
  const trunkAt = (front: boolean, lo: number, hi: number) =>
    owner.flatMap((o, t) => {
      const [, y, z] = centroid(mesh, t);
      return o === 'trunk' && z > 0 === front && Math.abs(z) > 0.02 && y > lo && y < hi ? [keyOf(t)] : [];
    });
  for (const [front, lo, hi, key] of [
    [true, 0.85, 0.98, 'pelvis'],
    [true, 1.02, 1.23, 'abdomen'],
    [true, 1.27, 1.45, 'chest'],
    [false, 1.02, 1.45, 'back'],
    [false, 0.85, 0.98, 'buttock'],
  ] as const) {
    const got = trunkAt(front, lo, hi);
    expect(got.length, key).toBeGreaterThan(0);
    expect(new Set(got), key).toEqual(new Set([key]));
  }
});

test('classifySkin (synthetic): skin facing away from a limb it lies beside is not that limb (the chest wall by a hanging arm)', () => {
  // The arms hang straight down 6 cm outside the trunk's tube, closer to the trunk's side than the trunk's own axis.
  const hanging: SkinLandmarks = {
    ...stick,
    segments: {
      ...stick.segments,
      rightArm: seg([-0.19, 1.42, 0], [-0.19, 1.12, 0]),
      leftArm: seg([0.19, 1.42, 0], [0.19, 1.12, 0]),
    },
    cuts: { ...stick.cuts, rightArm: [plane([-0.19, 1.42, 0], [0, -1, 0])], leftArm: [plane([0.19, 1.42, 0], [0, -1, 0])] },
  };
  const { mesh, owner } = stickFigure(hanging);
  const labels = classifySkin(mesh, hanging);
  const keyOf = (t: number) => SKIN_REGIONS[labels[t]!]!.key;
  const beside = owner.flatMap((o, t) => {
    const [x, y] = centroid(mesh, t);
    return o === 'trunk' && Math.abs(x) > 0.1 && y > 1.15 && y < 1.4 ? [t] : [];
  });
  expect(beside.length).toBeGreaterThan(0);
  for (const t of beside) expect(keyOf(t), `trunk triangle ${t}`).toMatch(/^(chest|abdomen|back)$/);
  const arms = owner.flatMap((o, t) => (o === 'rightArm' || o === 'leftArm' ? [t] : []));
  for (const t of arms) expect(keyOf(t), `arm triangle ${t}`).toBe(owner[t]);
});

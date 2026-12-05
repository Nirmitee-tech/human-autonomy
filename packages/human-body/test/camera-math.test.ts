import { Box3, MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, test } from 'vitest';
import type { View } from '../src/core/types';
import {
  cameraPoseFor,
  clampToBox,
  fitDistance,
  lerpOrbit,
  orbitOffset,
  toOrbit,
  VIEW_DIRECTIONS,
  type CameraPose,
} from '../src/scene/camera-math';

// The male skeleton's world-space bounds (metres).
const box = new Box3(new Vector3(-0.324, 0, -0.127), new Vector3(0.324, 1.707, 0.127));
const views: View[] = ['front', 'back', 'left', 'right', 'top'];

function cornersInView(b: Box3, pose: CameraPose, fov: number, aspect: number): number {
  const camera = new PerspectiveCamera(fov, aspect, 0.01, 100);
  camera.position.set(...pose.position);
  camera.up.set(...pose.up);
  camera.lookAt(...pose.target);
  camera.updateMatrixWorld();
  let worst = 0;
  for (const x of [b.min.x, b.max.x])
    for (const y of [b.min.y, b.max.y])
      for (const z of [b.min.z, b.max.z]) {
        const p = new Vector3(x, y, z).project(camera);
        worst = Math.max(worst, Math.abs(p.x), Math.abs(p.y));
      }
  return worst;
}

describe('fitDistance', () => {
  test('fitDistance grows for narrow screens', () => expect(fitDistance(1, 50, 0.5)).toBeGreaterThan(fitDistance(1, 50, 1)));
  test('uses the smaller field of view with a 1.15 margin', () => {
    expect(fitDistance(1, 90, 1)).toBeCloseTo(1.15 / Math.sin(Math.PI / 4), 9);
    expect(fitDistance(1, 90, 4)).toBeCloseTo(1.15 / Math.sin(Math.PI / 4), 9); // vertical limits
    const hFov = 2 * Math.atan(Math.tan(MathUtils.degToRad(45)) * 0.5);
    expect(fitDistance(2, 90, 0.5, 1)).toBeCloseTo(2 / Math.sin(hFov / 2), 9);
  });
  test('non-finite or non-positive aspect is treated as 1', () => {
    for (const a of [0, -1, NaN, Infinity]) expect(fitDistance(1, 50, a)).toBe(fitDistance(1, 50, 1));
  });
});

describe('cameraPoseFor', () => {
  test('view directions', () =>
    expect(VIEW_DIRECTIONS).toEqual({ front: [0, 0, 1], back: [0, 0, -1], left: [1, 0, 0], right: [-1, 0, 0], top: [0, 1, 0] }));
  test('cameraPoseFor guards zero and NaN aspect', () => {
    for (const a of [0, NaN, -1]) expect(Number.isFinite(cameraPoseFor(box, 'front', 50, a).position[2])).toBe(true);
  });
  test('left view looks at the body’s left side from +X', () => expect(cameraPoseFor(box, 'left', 50, 1).position[0]).toBeGreaterThan(0));
  test('targets the box centre from the view direction', () => {
    const pose = cameraPoseFor(box, 'back', 40, 1.6);
    expect(pose.target[0]).toBeCloseTo(0, 9);
    expect(pose.target[1]).toBeCloseTo(0.8535, 9);
    expect(pose.target[2]).toBeCloseTo(0, 9);
    expect(pose.position[0]).toBeCloseTo(0, 9);
    expect(pose.position[1]).toBeCloseTo(0.8535, 9);
    expect(pose.position[2]).toBeLessThan(-1);
    expect(pose.up).toEqual([0, 1, 0]);
  });
  test('top looks down with screen-up towards the back', () => {
    const pose = cameraPoseFor(box, 'top', 40, 1);
    expect(pose.position[1]).toBeGreaterThan(box.max.y);
    expect(pose.up).toEqual([0, 0, -1]);
  });
  test.each(views)('%s keeps the whole box on screen, without wasting it, at any aspect', (view) => {
    for (const aspect of [0.46, 1, 1.6, 2.5]) {
      const worst = cornersInView(box, cameraPoseFor(box, view, 40, aspect), 40, aspect);
      expect(worst).toBeLessThanOrEqual(1);
      expect(worst).toBeGreaterThan(0.6);
    }
  });
  test('a direction vector works like a view', () => {
    const dir = new Vector3(1, 0.5, 1).normalize().toArray();
    const pose = cameraPoseFor(box, dir, 40, 1);
    expect(cornersInView(box, pose, 40, 1)).toBeLessThanOrEqual(1);
    const offset = new Vector3(...pose.position).sub(new Vector3(...pose.target)).normalize();
    expect(offset.distanceTo(new Vector3(...dir))).toBeLessThan(1e-9);
  });
  test('a zero-size box still gives a camera away from the target', () => {
    const point = new Box3(new Vector3(1, 1, 1), new Vector3(1, 1, 1));
    const pose = cameraPoseFor(point, 'front', 40, 1);
    expect(pose.position[2]).toBeGreaterThan(1);
  });
});

describe('orbit helpers', () => {
  test('toOrbit and orbitOffset round-trip', () => {
    const pose = cameraPoseFor(box, [0.3, 0.4, -0.8], 40, 1);
    const o = toOrbit(pose);
    const back = orbitOffset(o).map((v, i) => v + pose.target[i]!);
    back.forEach((v, i) => expect(v).toBeCloseTo(pose.position[i]!, 9));
  });
  test('straight above, theta follows the screen-up (top view: theta 0, like OrbitControls)', () => {
    const top = toOrbit(cameraPoseFor(box, 'top', 40, 1));
    expect(top.phi).toBe(0);
    expect(top.theta).toBeCloseTo(0, 12);
    const turned = toOrbit({ position: [0, 3, 0], target: [0, 0, 0], up: [-1, 0, 0] });
    expect(turned.theta).toBeCloseTo(Math.PI / 2, 12);
  });
  test('lerpOrbit goes the short way round and eases radius in log space', () => {
    const a = { radius: 1, phi: 1, theta: 3 };
    const b = { radius: 4, phi: 2, theta: -3 };
    const mid = lerpOrbit(a, b, 0.5);
    expect(mid.theta).toBeCloseTo(Math.PI, 9);
    expect(mid.phi).toBeCloseTo(1.5, 9);
    expect(mid.radius).toBeCloseTo(2, 9);
    expect(lerpOrbit(a, b, 1).radius).toBeCloseTo(4, 9);
  });
});

describe('clampToBox', () => {
  test('points inside are unchanged; outside are pulled to the grown box', () => {
    expect(clampToBox([0, 1, 0], box, 0.25)).toEqual([0, 1, 0]);
    const p = clampToBox([5, -3, 0.2], box, 0.25);
    expect(p[0]).toBeCloseTo(0.574, 9);
    expect(p[1]).toBeCloseTo(-0.25, 9);
    expect(p[2]).toBeCloseTo(0.2, 9);
  });
});

// Camera framing maths. Pure: no three.js objects, so it is easy to test.
import type { View } from '../core/types';

export type Vec3 = [number, number, number];
export type BoxLike = { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
/** `up` is the screen-up direction of the resulting view (world +Y unless looking straight down). */
export type CameraPose = { position: Vec3; target: Vec3; up: Vec3 };
/** OrbitControls' spherical coordinates around the target (Y-up): phi from +Y, theta from +Z towards +X. */
export type Orbit = { radius: number; phi: number; theta: number };

export const FIT_MARGIN = 1.15;

/** Direction from the target to the camera. The body faces +Z and its left side is at +X. */
export const VIEW_DIRECTIONS: Record<View, Vec3> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [1, 0, 0],
  right: [-1, 0, 0],
  top: [0, 1, 0],
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const noNegZero = (v: Vec3): Vec3 => [v[0] || 0, v[1] || 0, v[2] || 0];

function fieldsOfView(fovDeg: number, aspect: number) {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const v = (fovDeg * Math.PI) / 180;
  return { v, h: 2 * Math.atan(Math.tan(v / 2) * a) };
}

/** Distance at which a sphere of `radius` fits the narrower field of view, with a margin. */
export function fitDistance(radius: number, fovDeg: number, aspect: number, margin = FIT_MARGIN): number {
  const { v, h } = fieldsOfView(fovDeg, aspect);
  return (margin * radius) / Math.sin(Math.min(v, h) / 2);
}

/** World +Y projected onto the view plane; looking straight down (top) it is -Z, straight up +Z. */
export function screenUp(dir: Vec3): Vec3 {
  const [x, y, z] = dir;
  const u: Vec3 = [-y * x, 1 - y * y, -y * z];
  const len = Math.hypot(...u);
  if (len < 1e-9) return y > 0 ? [0, 0, -1] : [0, 0, 1];
  return noNegZero([u[0] / len, u[1] / len, u[2] / len]);
}

/**
 * Camera pose that fits `box` on screen, looking at its centre from `view` (a named view or a
 * direction from the target to the camera). Fits the box's extent along the view's screen axes,
 * so a tall body fills a portrait phone screen instead of a bounding sphere's worth of it.
 */
export function cameraPoseFor(box: BoxLike, view: View | Vec3, fovDeg: number, aspect: number): CameraPose {
  const raw = typeof view === 'string' ? (VIEW_DIRECTIONS[view] ?? VIEW_DIRECTIONS.front) : view;
  const len = Math.hypot(...raw);
  const d: Vec3 = Number.isFinite(len) && len > 0 ? [raw[0] / len, raw[1] / len, raw[2] / len] : VIEW_DIRECTIONS.front;
  const up = screenUp(d);
  const right: Vec3 = [up[1] * d[2] - up[2] * d[1], up[2] * d[0] - up[0] * d[2], up[0] * d[1] - up[1] * d[0]];
  const half: Vec3 = [(box.max.x - box.min.x) / 2, (box.max.y - box.min.y) / 2, (box.max.z - box.min.z) / 2];
  const centre: Vec3 = [(box.max.x + box.min.x) / 2, (box.max.y + box.min.y) / 2, (box.max.z + box.min.z) / 2];
  const extent = (axis: Vec3) => Math.abs(axis[0]) * half[0] + Math.abs(axis[1]) * half[1] + Math.abs(axis[2]) * half[2];
  const { v, h } = fieldsOfView(fovDeg, aspect);
  const fit = FIT_MARGIN * Math.max(extent(up) / Math.tan(v / 2), extent(right) / Math.tan(h / 2));
  const distance = Math.max(fit + extent(d), 1e-3);
  return {
    position: [centre[0] + d[0] * distance, centre[1] + d[1] * distance, centre[2] + d[2] * distance],
    target: centre,
    up,
  };
}

export function toOrbit(pose: CameraPose): Orbit {
  const x = pose.position[0] - pose.target[0];
  const y = pose.position[1] - pose.target[1];
  const z = pose.position[2] - pose.target[2];
  const radius = Math.hypot(x, y, z);
  if (radius === 0) return { radius: 0, phi: Math.PI / 2, theta: 0 };
  const phi = Math.acos(clamp(y / radius, -1, 1));
  // Straight above (below), theta is the side the screen-up points away from (towards).
  const atPole = Math.hypot(x, z) < 1e-12 * radius;
  const s = y > 0 ? -1 : 1;
  const theta = atPole ? Math.atan2(s * pose.up[0], s * pose.up[2]) : Math.atan2(x, z);
  return { radius, phi, theta };
}

export function orbitOffset(o: Orbit): Vec3 {
  const s = Math.sin(o.phi) * o.radius;
  return [s * Math.sin(o.theta), Math.cos(o.phi) * o.radius, s * Math.cos(o.theta)];
}

/** Shortest way round in theta; radius eased in log space so zooming feels even. */
export function lerpOrbit(a: Orbit, b: Orbit, t: number): Orbit {
  let dTheta = (b.theta - a.theta) % (2 * Math.PI);
  if (dTheta > Math.PI) dTheta -= 2 * Math.PI;
  else if (dTheta < -Math.PI) dTheta += 2 * Math.PI;
  const radius = a.radius > 0 && b.radius > 0 ? Math.exp(lerp(Math.log(a.radius), Math.log(b.radius), t)) : lerp(a.radius, b.radius, t);
  return { radius, phi: lerp(a.phi, b.phi, t), theta: a.theta + dTheta * t };
}

/** `p` pulled inside `box` grown by `grow` on every side. */
export function clampToBox(p: Vec3, box: BoxLike, grow: number): Vec3 {
  return [
    clamp(p[0], box.min.x - grow, box.max.x + grow),
    clamp(p[1], box.min.y - grow, box.max.y + grow),
    clamp(p[2], box.min.z - grow, box.max.z + grow),
  ];
}

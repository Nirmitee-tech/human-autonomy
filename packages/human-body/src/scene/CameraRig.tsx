import { useFrame, useStore, useThree } from '@react-three/fiber';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { Vector3, type Box3, type PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { View } from '../core/types';
import { cameraPoseFor, clampToBox, fitDistance, lerpOrbit, orbitOffset, toOrbit, type CameraPose, type Orbit, type Vec3 } from './camera-math';
import { useLatest } from './content';
import { adaptControls, controlSpeedScale } from './controls-platform';

export interface CameraRigHandle {
  /** Animates to fit `box`, keeping the current viewing direction. */
  focusBox(box: Box3): void;
  /** Animates to frame the whole body from `view`. */
  setView(view: View): void;
  /** Animates to frame the whole body from the initial view. */
  reset(): void;
}

const MIN_DISTANCE = 0.1; // m
const MAX_DISTANCE_FITS = 3; // × the distance that fits the whole body
const TARGET_SLACK = 0.25; // m the orbit target may leave the body's box
const ANIMATION_SECONDS = 0.6;
// Under frameloop="demand", delta is the time since the last drawn frame: on the frame a move starts it
// is the whole idle gap, so that frame adds nothing; later long frames (a background tab) count as at most this.
const MAX_STEP_SECONDS = 0.1;
const FALLBACK_FOV = 40;

type Tween = { from: { target: Vec3; orbit: Orbit }; to: { target: Vec3; orbit: Orbit }; elapsed: number };
/** A requested move; its end pose is worked out on the next frame. */
type Request = (controls: OrbitControls, body: Box3 | null) => CameraPose | null;

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const vec = (v: Vector3): Vec3 => [v.x, v.y, v.z];
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Moves controls and camera to an exact spot, dropping leftover damping momentum. */
function place(controls: OrbitControls, target: Vec3, position: Vec3) {
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update(); // with damping off, this applies and clears any leftover momentum
  controls.target.set(...target);
  controls.object.position.set(...position);
  controls.update();
  controls.enableDamping = damping;
}

/** Three's OrbitControls on the canvas: framing, limits, and animated camera moves. */
export function CameraRig({ ref, bounds, initialView }: { ref?: Ref<CameraRigHandle>; bounds: Box3 | null; initialView: View }) {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const size = useThree((s) => s.size);
  const store = useStore();
  // Read at call time, so swapping the store's invalidate never re-runs the effects below.
  const invalidate = () => store.getState().invalidate();
  const controlsRef = useRef<OrbitControls | null>(null);
  const target = useRef(new Vector3()); // outlives the controls (StrictMode remounts, camera swaps)
  const tween = useRef<Tween | null>(null);
  const request = useRef<Request | null>(null);
  const framed = useRef(false);
  const latest = useLatest({ bounds, initialView, size });

  const fov = () => ((camera as PerspectiveCamera).isPerspectiveCamera ? (camera as PerspectiveCamera).fov : FALLBACK_FOV);
  const aspect = () => latest.current.size.width / latest.current.size.height;

  useEffect(() => {
    const controls = new OrbitControls(camera, gl.domElement);
    controls.enableDamping = true;
    controls.minDistance = MIN_DISTANCE;
    const speed = controlSpeedScale();
    controls.rotateSpeed *= speed;
    controls.panSpeed *= speed;
    controls.target.copy(target.current);
    controls.update();
    const cancelTween = () => {
      tween.current = null; // the user took over
      request.current = null;
    };
    const requestFrame = () => store.getState().invalidate();
    controls.addEventListener('start', cancelTween);
    controls.addEventListener('change', requestFrame); // the user's drag, and damping coasting after release
    const unadapt = adaptControls(gl.domElement, controls);
    controlsRef.current = controls;
    return () => {
      unadapt();
      controls.removeEventListener('start', cancelTween);
      controls.removeEventListener('change', requestFrame);
      target.current.copy(controls.target);
      controls.dispose();
      controlsRef.current = null;
    };
  }, [camera, gl, store]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls || !bounds) return;
    store.getState().invalidate(); // first framing happens on the next frame
    const radius = bounds.getSize(new Vector3()).length() / 2;
    controls.maxDistance = MAX_DISTANCE_FITS * fitDistance(radius, fov(), size.width / size.height);
  }, [bounds, size.width, size.height, camera, gl, store]);

  /** Current camera as a pose (screen-up included, for straight-down views). */
  const currentPose = (controls: OrbitControls): CameraPose => ({
    position: vec(camera.position),
    target: vec(controls.target),
    up: vec(new Vector3(0, 1, 0).applyQuaternion(camera.quaternion)),
  });

  // Moves are worked out on the next frame, after any first framing, so a host may call these
  // from onReady (before the new bounds have reached this component).
  useImperativeHandle(ref, () => ({
    focusBox(box) {
      invalidate();
      request.current = (controls) => cameraPoseFor(box, vec(camera.position.clone().sub(controls.target)), fov(), aspect());
    },
    setView(view) {
      invalidate();
      request.current = (_, body) => body && cameraPoseFor(body, view, fov(), aspect());
    },
    reset() {
      invalidate();
      request.current = (_, body) => body && cameraPoseFor(body, latest.current.initialView, fov(), aspect());
    },
  }));

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;
    const body = latest.current.bounds;
    // Frame the body on the first frame it is there (again after it was gone, e.g. male → female → male).
    if (!body) framed.current = false;
    else if (!framed.current) {
      framed.current = true;
      tween.current = null;
      const pose = cameraPoseFor(body, latest.current.initialView, fov(), aspect());
      place(controls, pose.target, pose.position);
    }
    const ask = request.current;
    const step = ask ? 0 : Math.min(delta, MAX_STEP_SECONDS); // a new move starts from its first pose
    if (ask) {
      request.current = null;
      const to = ask(controls, body);
      const from = currentPose(controls);
      tween.current = to && { from: { target: from.target, orbit: toOrbit(from) }, to: { target: to.target, orbit: toOrbit(to) }, elapsed: 0 };
    }
    const t = tween.current;
    if (t) {
      t.elapsed += step;
      const k = Math.min(1, t.elapsed / ANIMATION_SECONDS);
      const e = easeInOutCubic(k);
      const at = lerp3(t.from.target, t.to.target, e);
      const offset = orbitOffset(lerpOrbit(t.from.orbit, t.to.orbit, e));
      place(controls, at, [at[0] + offset[0], at[1] + offset[1], at[2] + offset[2]]);
      if (k >= 1) tween.current = null;
    } else {
      controls.update();
    }
    // Keep the body reachable: the orbit target may not leave the body's box (plus slack).
    if (body) {
      const p = vec(controls.target);
      const c = clampToBox(p, body, TARGET_SLACK);
      if (c[0] !== p[0] || c[1] !== p[1] || c[2] !== p[2]) {
        const shift = new Vector3(c[0] - p[0], c[1] - p[1], c[2] - p[2]);
        controls.target.add(shift);
        camera.position.add(shift);
      }
    }
    // A tween or a pending request needs another frame; damping asks for its own through 'change'.
    if (tween.current || request.current) invalidate();
  });

  return null;
}

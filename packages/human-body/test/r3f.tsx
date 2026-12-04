// Helpers for scene tests on @react-three/test-renderer.
import { useStore, useThree, type RootState } from '@react-three/fiber';
import { act, create, type ReactThreeTest } from '@react-three/test-renderer';
import type { ReactNode } from 'react';
import type { Mesh, Vector3 } from 'three';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let state: RootState | null = null;
function Grab() {
  rootStore = useStore();
  state = useThree();
  return null;
}
let rootStore: ReturnType<typeof useStore> | null = null;
/** The last mounted scene's R3F store (to spy on `invalidate`). */
export const threeStore = () => rootStore!;

/** R3F state (camera, size, …) of the last mounted scene. */
export const three = () => state!;

// The test renderer's stand-in canvas has no document; OrbitControls needs one for key listeners.
const withDocument = (canvas: HTMLCanvasElement) =>
  void Object.assign(canvas, { ownerDocument: { addEventListener() {}, removeEventListener() {} } });

export const mount = (el: ReactNode) =>
  create(
    <>
      {el}
      <Grab />
    </>,
    { beforeReturn: withDocument },
  );

export const meshes = (r: ReactThreeTest.Renderer) => {
  const out: Mesh[] = [];
  r.scene.instance.traverse((o) => void ((o as Mesh).isMesh && out.push(o as Mesh)));
  return out;
};
export const mesh = (r: ReactThreeTest.Renderer, id: string) => r.scene.instance.getObjectByName(id) as Mesh;
/** The scene's event group (the one with onClick). */
export const eventTarget = (r: ReactThreeTest.Renderer) => r.scene.findAll((n) => typeof n.props.onClick === 'function')[0]!;

/** Normalised device coordinates of a world point in the current camera. */
export const onScreen = (p: Vector3) => {
  three().camera.updateMatrixWorld();
  return p.clone().project(three().camera);
};

/** Lets real async work (network, parsing) and React renders run until `cond` holds. */
export async function until(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
}

// Helpers for scene tests on @react-three/test-renderer.
import { useStore, useThree, type RootState } from '@react-three/fiber';
import { act, create, type ReactThreeTest } from '@react-three/test-renderer';
import type { ReactNode } from 'react';
import { WebGLRenderer, type Material, type Mesh, type Object3D, type Vector3 } from 'three';
import { vi } from 'vitest';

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

export const mount = (el: ReactNode, options: Parameters<typeof create>[1] = {}) =>
  create(
    <>
      {el}
      <Grab />
    </>,
    { beforeReturn: withDocument, ...options },
  );

/** A `gl.compile` call: the object compiled, whether its material was drawn (`visible`) during the call, the target scene. */
export interface CompileCall {
  object: Object3D;
  visible: boolean;
  target: Object3D | null | undefined;
}

/** Records every `gl.compile` call of `gl` into `calls` (the real compile still runs). */
export function recordCompiles(gl: WebGLRenderer, calls: CompileCall[] = []): CompileCall[] {
  const compile = gl.compile.bind(gl);
  vi.spyOn(gl, 'compile').mockImplementation((object, camera, target) => {
    calls.push({ object, visible: ((object as Mesh).material as Material | undefined)?.visible ?? true, target });
    return compile(object, camera, target);
  });
  return calls;
}

/** A `mount` option: the scene's renderer, with its `gl.compile` calls recorded into `calls` from the start. */
export const recordingGl = (calls: CompileCall[]) => ({
  gl: (defaults: ConstructorParameters<typeof WebGLRenderer>[0]) => {
    const gl = new WebGLRenderer(defaults);
    recordCompiles(gl, calls);
    return gl;
  },
});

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

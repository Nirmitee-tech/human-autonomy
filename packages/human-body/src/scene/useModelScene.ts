import { useLoader } from '@react-three/fiber';
import type { Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { meshoptDecoder } from './meshopt';

/** GLTFLoader calls only the three members ours has; its types ask for all of meshoptimizer's own decoder. */
const withDecoder = (loader: GLTFLoader) =>
  void loader.setMeshoptDecoder(meshoptDecoder as unknown as Parameters<GLTFLoader['setMeshoptDecoder']>[0]);

/** Loads a GLB (suspends while loading, throws on failure). Cached by URL; callers must not mutate the result. */
export function useModelScene(url: string): Object3D {
  return useLoader(GLTFLoader, url, withDecoder).scene;
}

/** Forgets a cached load (e.g. a failed one), so the next mount retries. */
export function releaseModel(url: string): void {
  useLoader.clear(GLTFLoader, url);
}

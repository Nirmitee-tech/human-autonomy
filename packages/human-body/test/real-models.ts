// Loads a shipped model file as the viewer does: three's GLTFLoader with the package's own decoder.
import { readFileSync } from 'node:fs';
import type { Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { meshoptDecoder } from '../src/scene/meshopt';

export async function loadLayerFile(file: string): Promise<Group> {
  const glb = readFileSync(new URL(`../assets/${file}`, import.meta.url));
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(meshoptDecoder as unknown as Parameters<GLTFLoader['setMeshoptDecoder']>[0]);
  return (await loader.parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, '')).scene;
}

// Platform tweaks for OrbitControls. Web: none — the browser delivers every pointer itself.
// React Native gets its own `controls-platform.native.ts` (picked by Metro).
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/** Attaches platform input fixes to the controls' element; returns the cleanup. */
export function adaptControls(_domElement: HTMLElement, _controls: OrbitControls): () => void {
  return () => {};
}

/** Multiplier for OrbitControls' rotate and pan speeds. */
export function controlSpeedScale(): number {
  return 1;
}

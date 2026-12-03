// Web entry: a <div> around R3F's <Canvas>. React Native uses HumanBody.native.tsx with the same Scene.
import { Canvas } from '@react-three/fiber';
import type { HumanBodyProps } from './props';
import { Scene } from './scene/Scene';

/** 40° vertical field of view; the scene frames the body from `initialView` once it loads. */
const CAMERA = { fov: 40, near: 0.01, far: 100, position: [0, 0.85, 4] as [number, number, number] };

export function HumanBody({ style, className, ...scene }: HumanBodyProps) {
  return (
    <div className={className} style={{ position: 'relative', width: '100%', height: '100%', ...style }}>
      <Canvas camera={CAMERA}>
        <Scene {...scene} />
      </Canvas>
    </div>
  );
}

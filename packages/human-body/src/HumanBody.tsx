// Web entry: a <div> around R3F's <Canvas>. React Native uses HumanBody.native.tsx with the same Scene.
import { Canvas } from '@react-three/fiber';
import type { HumanBodyProps } from './props';
import { CANVAS_CAMERA, Scene } from './scene/Scene';

export function HumanBody({ style, className, ...scene }: HumanBodyProps) {
  return (
    <div className={className} style={{ position: 'relative', width: '100%', height: '100%', ...style }}>
      <Canvas frameloop="demand" camera={CANVAS_CAMERA}>
        <Scene {...scene} />
      </Canvas>
    </div>
  );
}

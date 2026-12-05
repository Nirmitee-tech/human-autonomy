// React Native entry (Metro picks it over HumanBody.tsx): a <View> around R3F native's <Canvas> (expo-gl),
// with the same Scene, props and handle as the web.
import { Canvas } from '@react-three/fiber/native';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import type { HumanBodyProps } from './props';
import { CANVAS_CAMERA, Scene } from './scene/Scene';

/** Fills its parent unless `style` says otherwise, like the web entry. */
const FILL: ViewStyle = { width: '100%', height: '100%' };

/**
 * `className` is ignored. `onPartHover` never fires (no mouse) and is not passed on, so the scene does not
 * raycast on every touch move.
 */
export function HumanBody({ style, className: _className, onPartHover: _onPartHover, ...scene }: HumanBodyProps<StyleProp<ViewStyle>>) {
  return (
    <View style={[FILL, style]}>
      <Canvas frameloop="demand" camera={CANVAS_CAMERA}>
        <Scene {...scene} />
      </Canvas>
    </View>
  );
}

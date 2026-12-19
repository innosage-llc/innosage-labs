import { View } from 'react-native';
import { libraryCameraGlyphSize as size } from './RecorderGlyph.types';

/** Same 27dp camera outline as the Recorder vector master. Draw the four
 * strokes in the button's native view tree: a nested Compose host can leave
 * the icon slot empty on the first Android display frame. */
export function AddCameraGlyph({ color, surface }: { color: string; surface: string }) {
  const stroke = { position: 'absolute' as const, backgroundColor: color, borderRadius: 1 };
  return <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
    <View style={{ position: 'absolute', top: 4.4, width: 20.76, height: 18.2,
      borderColor: color, borderWidth: 1.73, borderRadius: 2.8 }} />
    <View style={{ position: 'absolute', left: 18.9, top: 9.45, width: 2, height: 8.1, backgroundColor: surface }} />
    <View style={{ ...stroke, left: 18.85, top: 7.45, width: 8.1, height: 1.73, transform: [{ rotate: '-27.6deg' }] }} />
    <View style={{ ...stroke, left: 18.85, top: 17.85, width: 8.1, height: 1.73, transform: [{ rotate: '27.6deg' }] }} />
    <View style={{ ...stroke, left: 25.27, top: 6.25, width: 1.73, height: 14.5 }} />
  </View>;
}

import { Platform, Pressable, Text } from 'react-native';
import { AddCameraGlyph } from './AddCameraGlyph';
import { useTheme } from './theme';

/** Center the whole native action in one layout pass. A content-sized SwiftUI
 * or Compose host reports its size after the first visible React Native frame. */
export function AddCameraButton({ onPress, disabled }: { onPress: () => void; disabled: boolean }) {
  const { mode, palette, spacing } = useTheme();
  const ios = Platform.OS === 'ios';
  const ink = ios ? palette.primary : palette.onSecondaryContainer;
  const surface = ios ? (mode === 'dark' ? '#4E4E4E' : '#CCCCCC') : palette.secondaryContainer;
  return <Pressable
    accessibilityRole="button" accessibilityLabel="Add camera" accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress}
    android_ripple={{ color: palette.onSecondaryContainer + '22' }}
    style={({ pressed }) => ({
      alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
      minHeight: ios ? 58 : 48, maxWidth: '100%', gap: spacing.sm,
      paddingHorizontal: spacing.xxl, paddingVertical: spacing.sm,
      borderRadius: 999, overflow: 'hidden',
      backgroundColor: surface,
      opacity: disabled ? 0.5 : ios && pressed ? 0.7 : 1,
    })}
  >
    <AddCameraGlyph color={ink} surface={surface} />
    <Text dynamicTypeRamp="body" style={{
      color: ink, fontSize: ios ? 17 : 14, fontWeight: '500', flexShrink: 1, textAlign: 'center',
    }}>Add camera</Text>
  </Pressable>;
}

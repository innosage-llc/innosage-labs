import { Host } from '@expo/ui/jetpack-compose';
import { View } from 'react-native';
import type { LibraryAudioIconProps } from './library-icons';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import { useTheme } from './theme';

export function LibraryAudioIcon({ highlighted }: LibraryAudioIconProps) {
  const { mode, palette, spacing } = useTheme();
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{
      width: 40,
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: spacing.sm,
      backgroundColor: highlighted ? palette.border : palette.surface,
    }}>
      <Host matchContents colorScheme={mode}>
        <ComposeRecorderGlyph name="audio_file" color={palette.accent} />
      </Host>
    </View>
  );
}

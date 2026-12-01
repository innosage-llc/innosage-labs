import { View } from 'react-native';
import { RecorderGlyph } from './RecorderGlyph';
import { useTheme } from './theme';

export type LibraryAudioIconProps = { highlighted: boolean };

export function LibraryAudioIcon({ highlighted }: LibraryAudioIconProps) {
  const { palette, spacing } = useTheme();
  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 40,
        height: 40,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: spacing.sm,
        borderCurve: 'continuous',
        backgroundColor: highlighted ? palette.border : palette.surface,
      }}
    >
      <RecorderGlyph name="audio_file" color={palette.accent} />
    </View>
  );
}

import { Pressable } from 'react-native';
import { RecorderGlyph } from './RecorderGlyph';
import type { PlayButtonProps } from './RecordingDetailControls';
import { useTheme } from './theme';

export function PlayButton({ playing, title, disabled, onPress }: PlayButtonProps) {
  const { palette } = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${title}`}
    disabled={disabled} onPress={onPress} style={({ pressed }) => ({
      width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
      backgroundColor: pressed ? palette.secondaryContainer : palette.surfaceContainerHighest,
    })}>
    <RecorderGlyph name={playing ? 'pause' : 'play_arrow'} color={disabled ? palette.secondary : palette.onSurface} />
  </Pressable>;
}

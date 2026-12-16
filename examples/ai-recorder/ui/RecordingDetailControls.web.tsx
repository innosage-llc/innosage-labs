import { Pressable, View } from 'react-native';
import { RecorderGlyph } from './RecorderGlyph';
import { recordingButtonSizing } from './recording-button-sizing';
import type { PlayButtonProps, RecordingSpeedProps, RecordingTabsProps } from './RecordingDetailControls';
import { useTheme } from './theme';

export function PlayButton({ playing, title, disabled, onPress }: PlayButtonProps) {
  const { palette } = useTheme();
  const { iconFace, target } = recordingButtonSizing;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${title}`}
    disabled={disabled} onPress={onPress} style={{
      width: target, height: target, borderRadius: target / 2, alignItems: 'center', justifyContent: 'center',
    }}>
    {({ pressed }) => (
      <View aria-hidden style={{
        width: iconFace, height: iconFace, borderRadius: iconFace / 2, alignItems: 'center', justifyContent: 'center',
        backgroundColor: pressed ? palette.secondaryContainer : palette.surfaceContainerHighest,
      }}>
        <RecorderGlyph name={playing ? 'pause' : 'play_arrow'} color={disabled ? palette.secondary : palette.onSurface} />
      </View>
    )}
  </Pressable>;
}

export function PlaybackSpeed(_props: RecordingSpeedProps) { return null; }
export function NativeRecordingTabs(_props: RecordingTabsProps) { return null; }
export function VideoFullscreenButton(_props: { onPress: () => void; disabled: boolean }) { return null; }

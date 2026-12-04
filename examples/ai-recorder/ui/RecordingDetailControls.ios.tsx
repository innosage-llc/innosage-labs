import { Button, Host, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled,
  frame,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { recordingButtonSizing } from './recording-button-sizing';
import type { PlayButtonProps } from './RecordingDetailControls';
import { useTheme } from './theme';

export function PlayButton({ playing, title, disabled: inactive, onPress }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  const { iconFace, target } = recordingButtonSizing;
  return <Host matchContents colorScheme={mode}>
    <Button onPress={onPress} modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel(`${playing ? 'Pause' : 'Play'} ${title}`)]}>
      <VStack modifiers={[frame({ width: target, height: target }), contentShape(shapes.rectangle())]}>
        <VStack modifiers={[
          frame({ width: iconFace, height: iconFace }),
          background(inactive ? palette.surfaceContainerHigh : palette.surfaceContainerHighest, shapes.circle()),
        ]}>
          <SwiftRecorderGlyph name={playing ? 'pause' : 'play_arrow'} color={inactive ? palette.onSurfaceVariant : palette.onSurface} />
        </VStack>
      </VStack>
    </Button>
  </Host>;
}

import { Button, Host, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  clipShape,
  contentShape,
  disabled,
  frame,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { PlayButtonProps } from './RecordingDetailControls';
import { useTheme } from './theme';

export function PlayButton({ playing, title, disabled: inactive, onPress }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  return <Host matchContents colorScheme={mode}>
    <Button onPress={onPress} modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel(`${playing ? 'Pause' : 'Play'} ${title}`)]}>
      <VStack modifiers={[frame({ width: 48, height: 48 }), background(inactive ? palette.surfaceContainerHigh : palette.surfaceContainerHighest), clipShape('circle'), contentShape(shapes.circle())]}>
        <SwiftRecorderGlyph name={playing ? 'pause' : 'play_arrow'} color={inactive ? palette.onSurfaceVariant : palette.onSurface} />
      </VStack>
    </Button>
  </Host>;
}

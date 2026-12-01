import { Button, Host, HStack, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, background, buttonStyle, clipShape, contentShape, disabled, font, foregroundStyle, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { DetailActionProps, PlayButtonProps } from './RecordingDetailControls';
import { useTheme } from './theme';

export function DetailAction({ label, recording, icon, disabled: inactive, onPress }: DetailActionProps) {
  const { mode, palette, spacing } = useTheme();
  const ink = inactive ? palette.onSurfaceVariant : palette.onSurface;
  return <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
    <Button onPress={onPress} modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel(`${label} for ${recording}`)]}>
      <HStack spacing={spacing.lg} modifiers={[frame({ maxWidth: Infinity, minHeight: 56 }), contentShape(shapes.rectangle())]}>
        <SwiftRecorderGlyph name={icon} color={ink} />
        <Text modifiers={[font({ textStyle: 'body' }), foregroundStyle(ink)]}>{label}</Text>
        <Spacer />
      </HStack>
    </Button>
  </Host>;
}

export function PlayButton({ playing, title, disabled: inactive, onPress }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  return <Host matchContents colorScheme={mode}>
    <Button onPress={onPress} modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel(`${playing ? 'Pause' : 'Play'} ${title}`)]}>
      <VStack modifiers={[frame({ width: 60, height: 60 }), background(inactive ? palette.surfaceContainerHigh : palette.primary), clipShape('circle'), contentShape(shapes.circle())]}>
        <SwiftRecorderGlyph name={playing ? 'pause' : 'play_arrow'} color={inactive ? palette.onSurfaceVariant : palette.onPrimary} />
      </VStack>
    </Button>
  </Host>;
}

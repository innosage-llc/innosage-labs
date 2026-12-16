import { Button, Host, HStack, Image, Menu, Picker, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled,
  font,
  frame,
  foregroundStyle,
  controlSize,
  menuIndicator,
  pickerStyle,
  tag,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { recordingButtonSizing } from './recording-button-sizing';
import type { PlayButtonProps, RecordingSpeedProps, RecordingTabsProps } from './RecordingDetailControls';
import { recordingSpeeds } from './recording-playback';
import { useTheme } from './theme';

export function PlayButton({ playing, title, disabled: inactive, onPress, overlay }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  const iconFace = overlay ? 56 : recordingButtonSizing.iconFace;
  const target = overlay ? 56 : recordingButtonSizing.target;
  return <Host style={{ width: target, height: target }} colorScheme={mode}>
    <Button onPress={onPress} modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel(`${playing ? 'Pause' : 'Play'} ${title}`)]}>
      <VStack modifiers={[frame({ width: target, height: target }), contentShape(shapes.rectangle())]}>
        <VStack modifiers={[
          frame({ width: iconFace, height: iconFace }),
          background(overlay ? '#000000BB' : inactive ? palette.surfaceContainerHigh : palette.surfaceContainerHighest, shapes.circle()),
        ]}>
          <SwiftRecorderGlyph name={playing ? 'pause' : 'play_arrow'} color={overlay ? '#FFFFFF' : inactive ? palette.onSurfaceVariant : palette.onSurface} />
        </VStack>
      </VStack>
    </Button>
  </Host>;
}

export function PlaybackSpeed({ value, onSelect, disabled: inactive }: RecordingSpeedProps) {
  const { mode, palette } = useTheme();
  return <Host matchContents colorScheme={mode}>
    <Menu label={<HStack modifiers={[frame({ minWidth: 48, minHeight: 44 }), contentShape(shapes.rectangle())]}>
      <HStack spacing={4} modifiers={[frame({ minWidth: 44, minHeight: 34 }),
        background(palette.surfaceContainerHighest, shapes.capsule()), foregroundStyle(palette.onSurface)]}>
        <Text modifiers={[font({ textStyle: 'subheadline', weight: 'medium' })]}>{value}×</Text>
        <Image systemName="chevron.down" modifiers={[font({ size: 12, weight: 'medium' })]} />
      </HStack>
    </HStack>}
      modifiers={[buttonStyle('plain'), menuIndicator('hidden'), accessibilityLabel(`Playback speed, ${value}×`), disabled(inactive)]}>
      <Picker selection={value} onSelectionChange={onSelect}>
        {recordingSpeeds.map(rate => <Text key={rate} modifiers={[tag(rate)]}>{rate}×</Text>)}
      </Picker>
    </Menu>
  </Host>;
}

export function NativeRecordingTabs({ pane, disabled: inactive, onSelect }: RecordingTabsProps) {
  const { mode, spacing } = useTheme();
  return <Host matchContents={{ vertical: true }} colorScheme={mode}
    style={{ marginHorizontal: spacing.lg, marginVertical: 6 }}>
    <Picker selection={pane} onSelectionChange={onSelect}
      modifiers={[pickerStyle('segmented'), controlSize('large'), frame({ minHeight: 52 }), disabled(inactive)]}>
      <Text modifiers={[tag('transcript')]}>Transcript</Text>
      <Text modifiers={[tag('summary')]}>Summary</Text>
      <Text modifiers={[tag('markers')]}>Markers</Text>
    </Picker>
  </Host>;
}

export function VideoFullscreenButton({ onPress, disabled: inactive }: { onPress: () => void; disabled: boolean }) {
  return <Host style={{ width: 44, height: 44 }}>
    <Button onPress={onPress}
      modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel('Fullscreen')]}>
      <HStack modifiers={[frame({ width: 44, height: 44 }), contentShape(shapes.rectangle())]}>
        <Image systemName="arrow.up.left.and.arrow.down.right" modifiers={[foregroundStyle('#FFFFFF')]} />
      </HStack>
    </Button>
  </Host>;
}

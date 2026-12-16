import { Host, Image } from '@expo/ui/swift-ui';
import { accessibilityHidden, foregroundStyle, frame, resizable, scaleEffect } from '@expo/ui/swift-ui/modifiers';
import { I18nManager } from 'react-native';
import { libraryGlyphSizes, libraryMetadataGlyphSize, type RecorderGlyphProps } from './RecorderGlyph.types';
import { useTheme } from './theme';

export function SwiftRecorderGlyph({ name, color, size }: RecorderGlyphProps) {
  const { palette } = useTheme();
  if (name === 'add') {
    return <Image systemName="plus" modifiers={[
      resizable(), frame({ width: size ?? 22, height: size ?? 22 }),
      foregroundStyle(color ?? palette.onSurfaceVariant), accessibilityHidden(true),
    ]} />;
  }
  const scale = name === 'recording_clock' || name === 'audio_note' ? libraryMetadataGlyphSize / 16 : 1;
  return (
    <Image assetName={`RecorderGlyph-${name}`} modifiers={[
      foregroundStyle(color ?? palette.onSurfaceVariant),
      accessibilityHidden(true),
      scaleEffect({ x: name === 'arrow_back' && I18nManager.isRTL ? -1 : scale, y: scale }),
    ]} />
  );
}

export function RecorderGlyph(props: RecorderGlyphProps) {
  const { mode } = useTheme();
  const size = props.size ?? libraryGlyphSizes[props.name] ?? 22;
  // Reserve a fixed slot in the React Native layout. A SwiftUI safe-area
  // adjustment inside a scrolling row can otherwise displace its drawing.
  return (
    <Host colorScheme={mode} alignment="center" ignoreSafeArea="all" style={{ width: size, height: size }}>
      <SwiftRecorderGlyph {...props} />
    </Host>
  );
}

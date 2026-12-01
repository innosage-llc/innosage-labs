import { Host, Image } from '@expo/ui/swift-ui';
import { accessibilityHidden, foregroundStyle, scaleEffect } from '@expo/ui/swift-ui/modifiers';
import { I18nManager } from 'react-native';
import type { RecorderGlyphProps } from './RecorderGlyph.types';
import { useTheme } from './theme';

export function SwiftRecorderGlyph({ name, color }: RecorderGlyphProps) {
  const { palette } = useTheme();
  return (
    <Image assetName={`RecorderGlyph-${name}`} modifiers={[
      foregroundStyle(color ?? palette.onSurfaceVariant),
      accessibilityHidden(true),
      scaleEffect({ x: name === 'arrow_back' && I18nManager.isRTL ? -1 : 1, y: 1 }),
    ]} />
  );
}

export function RecorderGlyph(props: RecorderGlyphProps) {
  const { mode } = useTheme();
  return <Host matchContents colorScheme={mode}><SwiftRecorderGlyph {...props} /></Host>;
}

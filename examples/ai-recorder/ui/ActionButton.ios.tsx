import { Host } from '@expo/ui';
import { Button as SwiftButton, HStack, Text as SwiftText } from '@expo/ui/swift-ui';
import {
  accessibilityLabel as a11yLabel,
  buttonStyle,
  disabled as disabledModifier,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  multilineTextAlignment,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';

type Props = { title: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string;
  variant?: 'primary' | 'tonal' | 'outlined' | 'text'; fullWidth?: boolean; icon?: RecorderGlyphName };

export function ActionButton({ title, onPress, disabled = false, accessibilityLabel, variant = 'tonal', fullWidth = true, icon }: Props) {
  const { mode, palette, spacing } = useTheme();
  const swiftStyle = variant === 'primary'
    ? (disabled ? 'bordered' : 'borderedProminent')
    : variant === 'text'
      ? 'borderless'
      : 'bordered';
  const contentColor = disabled
    ? palette.onSurfaceVariant
    : variant === 'primary'
      ? palette.onPrimary
      : palette.primary;
  return (
    <Host
      matchContents={{ vertical: true, horizontal: !fullWidth }}
      colorScheme={mode}
      seedColor={disabled ? palette.outline : palette.primary}
      style={{ width: fullWidth ? '100%' : undefined, alignSelf: fullWidth ? 'stretch' : 'flex-start', minHeight: 48 }}
    >
      <SwiftButton
        onPress={onPress}
        modifiers={[
          buttonStyle(swiftStyle),
          disabledModifier(disabled),
          ...(accessibilityLabel ? [a11yLabel(accessibilityLabel)] : []),
        ]}
      >
        <HStack
          spacing={spacing.sm}
          modifiers={[
            padding({ horizontal: spacing.md, vertical: spacing.xs }),
            frame({ maxWidth: fullWidth ? Infinity : undefined, minHeight: 44 }),
          ]}
        >
          {icon ? <SwiftRecorderGlyph name={icon} color={contentColor} /> : null}
          <SwiftText
            modifiers={[
              font({ textStyle: 'body', weight: variant === 'primary' ? 'semibold' : 'medium' }),
              foregroundStyle(contentColor),
              multilineTextAlignment('center'),
              fixedSize({ horizontal: false, vertical: true }),
            ]}
          >
            {title}
          </SwiftText>
        </HStack>
      </SwiftButton>
    </Host>
  );
}

import { Button as SwiftButton, Host, HStack, Text as SwiftText } from '@expo/ui/swift-ui';
import {
  accessibilityLabel as a11yLabel,
  background,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  multilineTextAlignment,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';

type Props = { title: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string;
  variant?: 'primary' | 'primaryContainer' | 'tonal' | 'outlined' | 'text'; fullWidth?: boolean; compactAlignment?: 'center'; icon?: RecorderGlyphName };

export function ActionButton({ title, onPress, disabled = false, accessibilityLabel, variant = 'tonal', fullWidth = true, compactAlignment, icon }: Props) {
  const { mode, palette, spacing } = useTheme();
  const filledContainer = variant === 'primaryContainer';
  const swiftStyle = filledContainer ? 'plain' : variant === 'primary'
    ? (disabled ? 'bordered' : 'borderedProminent')
    : variant === 'text'
      ? 'borderless'
      : 'bordered';
  const contentColor = disabled
    ? palette.onSurfaceVariant
    : variant === 'primary'
      ? palette.onPrimary
      : filledContainer ? palette.onPrimaryContainer : palette.primary;
  return (
    <Host
      // Pin the same point in SwiftUI and Yoga while an intrinsic size is outstanding.
      alignment={fullWidth ? undefined : compactAlignment}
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
            padding({ horizontal: filledContainer ? spacing.xxl : spacing.md, vertical: filledContainer ? spacing.sm : spacing.xs }),
            frame({ maxWidth: fullWidth ? Infinity : undefined, minHeight: filledContainer ? 48 : 44 }),
            ...(filledContainer ? [
              background(disabled ? palette.surfaceContainerHigh : palette.primaryContainer, shapes.capsule()),
              contentShape(shapes.capsule()),
            ] : []),
          ]}
        >
          {icon ? <SwiftRecorderGlyph name={icon} color={contentColor} size={filledContainer ? 16 : undefined} /> : null}
          <SwiftText
            modifiers={[
              font({ textStyle: filledContainer ? 'subheadline' : 'body', weight: variant === 'primary' ? 'semibold' : 'medium' }),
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

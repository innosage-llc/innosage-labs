import { Host } from '@expo/ui';
import { Button as SwiftButton, HStack, Text as SwiftText } from '@expo/ui/swift-ui';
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
import type { ActionButtonProps } from './ActionButton';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { recordingButtonSizing } from './recording-button-sizing';
import { useTheme } from './theme';

export function ActionButton({ title, onPress, disabled = false, accessibilityLabel, variant = 'tonal', fullWidth = true, compact = false, icon }: ActionButtonProps) {
  const { mode, palette, spacing } = useTheme();
  const { labelMinHeight, labelHorizontalPadding, target } = recordingButtonSizing;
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
  const compactFill = variant === 'primary' && !disabled ? palette.primary : palette.surfaceContainerHigh;
  return (
    <Host
      matchContents={{ vertical: true, horizontal: !fullWidth }}
      colorScheme={mode}
      seedColor={disabled ? palette.outline : palette.primary}
      style={{ width: fullWidth ? '100%' : undefined, alignSelf: fullWidth ? 'stretch' : 'flex-start',
        minHeight: compact ? target : 48, maxWidth: compact ? '100%' : undefined }}
    >
      <SwiftButton
        onPress={onPress}
        modifiers={[
          buttonStyle(compact ? 'plain' : swiftStyle),
          disabledModifier(disabled),
          ...(accessibilityLabel ? [a11yLabel(accessibilityLabel)] : []),
        ]}
      >
        <HStack
          spacing={spacing.sm}
          modifiers={[
            padding({ horizontal: compact ? labelHorizontalPadding : spacing.md, vertical: spacing.xs }),
            frame({ maxWidth: fullWidth ? Infinity : undefined, minHeight: labelMinHeight,
              minWidth: compact ? target : undefined }),
            ...(compact && variant !== 'text' ? [background(compactFill, shapes.capsule())] : []),
            ...(compact ? [contentShape(shapes.rectangle())] : []),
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

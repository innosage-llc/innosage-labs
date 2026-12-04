import { Host, Button as MaterialButton, FilledTonalButton, OutlinedButton, Row, TextButton, Text } from '@expo/ui/jetpack-compose';
import { defaultMinSize, fillMaxWidth, semantics } from '@expo/ui/jetpack-compose/modifiers';
import type { ColorValue } from 'react-native';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { recordingButtonSizing } from './recording-button-sizing';
import { useTheme } from './theme';

export type ActionButtonProps = {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  variant?: 'primary' | 'tonal' | 'outlined' | 'text';
  destructive?: boolean;
  fullWidth?: boolean;
  compact?: boolean;
  icon?: RecorderGlyphName;
};

/** Android-native Material 3 action with a consistent 48dp minimum target. */
export function ActionButton({ title, onPress, disabled = false, accessibilityLabel, variant = 'tonal', destructive = false, fullWidth = true, compact = false, icon }: ActionButtonProps) {
  const { palette, mode, spacing } = useTheme();
  const { androidTarget, labelMinHeight, labelHorizontalPadding } = recordingButtonSizing;
  const Component = variant === 'primary' ? MaterialButton
    : variant === 'outlined' ? OutlinedButton
      : variant === 'text' ? TextButton : FilledTonalButton;
  const contentInk = disabled
    ? palette.onSurfaceVariant
    : variant === 'primary'
      ? palette.onPrimary
      : variant === 'tonal'
        ? palette.onSecondaryContainer
        : destructive ? palette.danger : variant === 'outlined' ? palette.onSurface : palette.primary;
  const colors = variant === 'primary' ? {
    containerColor: palette.primary as ColorValue,
    contentColor: palette.onPrimary as ColorValue,
    disabledContainerColor: palette.surfaceContainerHigh as ColorValue,
    disabledContentColor: palette.onSurfaceVariant as ColorValue,
  } : variant === 'tonal' ? {
    containerColor: palette.secondaryContainer as ColorValue,
    contentColor: palette.onSecondaryContainer as ColorValue,
    disabledContainerColor: palette.surfaceContainerHigh as ColorValue,
    disabledContentColor: palette.onSurfaceVariant as ColorValue,
  } : variant === 'outlined' ? {
    contentColor: (destructive ? palette.danger : palette.onSurface) as ColorValue,
    disabledContentColor: palette.onSurfaceVariant as ColorValue,
  } : {
    contentColor: (destructive ? palette.danger : palette.primary) as ColorValue,
    disabledContentColor: palette.onSurfaceVariant as ColorValue,
  };

  return <Host matchContents={{ vertical: true, horizontal: !fullWidth }} colorScheme={mode}
    style={{ width: fullWidth ? '100%' : undefined, alignSelf: fullWidth ? 'stretch' : 'flex-start', minHeight: androidTarget,
      maxWidth: compact ? '100%' : undefined }}>
    <Component enabled={!disabled} onClick={onPress} colors={colors}
      contentPadding={compact ? { start: labelHorizontalPadding, end: labelHorizontalPadding, top: spacing.xs, bottom: spacing.xs } : undefined}
      modifiers={[defaultMinSize({ minHeight: compact ? labelMinHeight : androidTarget }), ...(fullWidth ? [fillMaxWidth()] : []), ...(accessibilityLabel ? [semantics({ contentDescription: accessibilityLabel })] : [])]}>
      {icon || compact ? (
        <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: spacing.sm }}
          modifiers={compact ? [defaultMinSize({ minHeight: labelMinHeight - 2 * spacing.xs })] : undefined}>
          {icon ? <ComposeRecorderGlyph name={icon} color={contentInk} /> : null}
          <Text>{title}</Text>
        </Row>
      ) : (
        <Text>{title}</Text>
      )}
    </Component>
  </Host>;
}

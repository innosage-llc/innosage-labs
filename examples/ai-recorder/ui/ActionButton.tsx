import { Host, Button as MaterialButton, FilledTonalButton, OutlinedButton, Row, TextButton, Text } from '@expo/ui/jetpack-compose';
import { defaultMinSize, fillMaxWidth, semantics } from '@expo/ui/jetpack-compose/modifiers';
import type { ColorValue } from 'react-native';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';

type Props = {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  variant?: 'primary' | 'primaryContainer' | 'tonal' | 'outlined' | 'text';
  destructive?: boolean;
  fullWidth?: boolean;
  icon?: RecorderGlyphName;
};

/** Android-native Material 3 action with a consistent 48dp minimum target. */
export function ActionButton({ title, onPress, disabled = false, accessibilityLabel, variant = 'tonal', destructive = false, fullWidth = true, icon }: Props) {
  const { palette, mode, spacing } = useTheme();
  const filledContainer = variant === 'primaryContainer';
  const filled = variant === 'primary' || filledContainer;
  const filledInk = filledContainer ? palette.onPrimaryContainer : palette.onPrimary;
  const Component = filled ? MaterialButton
    : variant === 'outlined' ? OutlinedButton
      : variant === 'text' ? TextButton : FilledTonalButton;
  const contentInk = disabled
    ? palette.onSurfaceVariant
    : filled
      ? filledInk
      : variant === 'tonal'
        ? palette.onSecondaryContainer
        : destructive ? palette.danger : variant === 'outlined' ? palette.onSurface : palette.primary;
  const colors = filled ? {
    containerColor: (filledContainer ? palette.primaryContainer : palette.primary) as ColorValue,
    contentColor: filledInk as ColorValue,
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

  const labelStyle = filledContainer ? { fontSize: 15, fontWeight: '500' as const } : undefined;
  return <Host matchContents={{ vertical: true, horizontal: !fullWidth }} colorScheme={mode}
    style={{ width: fullWidth ? '100%' : undefined, alignSelf: fullWidth ? 'stretch' : 'flex-start', minHeight: 48 }}>
    <Component enabled={!disabled} onClick={onPress} colors={colors}
      contentPadding={filledContainer ? { start: spacing.xxl, end: spacing.xxl, top: spacing.sm, bottom: spacing.sm } : undefined}
      modifiers={[...(filledContainer ? [] : [defaultMinSize({ minHeight: 48 })]), ...(fullWidth ? [fillMaxWidth()] : []), ...(accessibilityLabel ? [semantics({ contentDescription: accessibilityLabel })] : [])]}>
      {icon ? (
        <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: spacing.sm }}>
          <ComposeRecorderGlyph name={icon} color={contentInk} size={filledContainer ? 16 : undefined} />
          <Text style={labelStyle}>{title}</Text>
        </Row>
      ) : (
        <Text style={labelStyle}>{title}</Text>
      )}
    </Component>
  </Host>;
}

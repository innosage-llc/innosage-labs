import { Pressable, StyleSheet, Text } from 'react-native';
import { RecorderGlyph } from './RecorderGlyph';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';

type Props = {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  variant?: 'primary' | 'tonal' | 'outlined' | 'text';
  fullWidth?: boolean;
  icon?: RecorderGlyphName;
};

export function ActionButton({
  title,
  onPress,
  disabled = false,
  accessibilityLabel,
  variant = 'tonal',
  fullWidth = true,
  icon,
}: Props) {
  const { palette, spacing, typography } = useTheme();

  const backgroundColor =
    variant === 'primary'
      ? palette.primary
      : variant === 'tonal'
        ? palette.secondaryContainer
        : 'transparent';

  const pressedBackgroundColor =
    variant === 'primary'
      ? palette.primaryContainer
      : variant === 'tonal'
        ? palette.surfaceContainerHighest
        : palette.surfaceContainerHigh;

  const textColor =
    variant === 'primary'
      ? palette.onPrimary
      : variant === 'tonal'
        ? palette.onSecondaryContainer
        : palette.onSurface;

  const borderColor =
    variant === 'outlined' ? palette.outline : 'transparent';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={`carbon-action-button-${variant}`}
      style={({ pressed }) => [
        styles.base,
        {
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.sm,
          gap: spacing.sm,
          backgroundColor: pressed && !disabled ? pressedBackgroundColor : backgroundColor,
          borderColor,
          borderWidth: variant === 'outlined' ? 1 : 0,
          opacity: disabled ? 0.48 : 1,
        },
      ]}
    >
      {icon ? <RecorderGlyph name={icon} color={textColor} /> : null}
      <Text
        numberOfLines={2}
        style={[
          typography.body,
          styles.label,
          { color: textColor },
        ]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    maxWidth: '100%',
  },
  label: {
    fontWeight: '600',
    textAlign: 'center',
    flexShrink: 1,
  },
});

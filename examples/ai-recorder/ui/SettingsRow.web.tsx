import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { SettingsRowProps } from './SettingsRow';
import { useTheme } from './theme';

export function SettingsRow({ title, value, selected, disclosure, disabled, onPress }: SettingsRowProps) {
  const { palette, spacing, typography } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value ? `${title}, ${value}` : title}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
          gap: spacing.md,
          backgroundColor: pressed && !disabled ? palette.surfaceContainerHigh : 'transparent',
          opacity: disabled ? 0.48 : 1,
        },
      ]}
    >
      <View style={[styles.copy, { gap: spacing.xs }]}>
        <Text style={[typography.body, styles.title, { color: palette.onSurface }]}>
          {title}
        </Text>
        {value ? (
          <Text style={[typography.caption, { color: palette.onSurfaceVariant }]}>
            {value}
          </Text>
        ) : null}
      </View>
      {disclosure ? (
        <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            focusable="false"
            style={{ display: 'block', flexShrink: 0 }}
          >
            <path
              d="M9 6l6 6-6 6"
              stroke={palette.onSurfaceVariant}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 56,
    width: '100%',
  },
  copy: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontWeight: '600',
  },
});

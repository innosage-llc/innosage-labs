import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { CapturePhase } from './navigation';
import { useTheme } from './theme';

/** Same Record control/label and theme; disabled because native storage is absent.
 * This is the normal product home, not a separate smoke-test screen.
 */
export function RecordControl({ phase }: { phase: CapturePhase; onPress: () => void }) {
  const { palette, spacing, typography } = useTheme();
  const label = phase === 'recording' ? 'Stop & save' : 'Start recording';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: true }}
      disabled
      testID="carbon-record-control"
      style={[styles.button, { padding: spacing.md, gap: spacing.md }]}
    >
      <View
        style={[
          styles.circle,
          {
            backgroundColor: palette.surfaceContainer,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <Image
          accessible={false}
          source={require('../assets/microphone-web.svg')}
          style={{ width: 52, height: 52, tintColor: palette.onSurfaceVariant }}
        />
      </View>
      <Text style={[typography.heading, styles.label, { color: palette.onSurfaceVariant }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    maxWidth: '100%',
  },
  circle: {
    width: 120,
    height: 120,
    borderRadius: 60,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    textAlign: 'center',
  },
});

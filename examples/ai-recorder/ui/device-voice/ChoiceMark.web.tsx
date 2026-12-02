import { StyleSheet, View } from 'react-native';
import { useTheme } from '../theme';

export function ChoiceMark({ selected, enabled }: { selected: boolean; enabled: boolean }) {
  const { palette } = useTheme();
  return (
    <View
      pointerEvents="none"
      accessible={false}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.outer,
        {
          borderColor: selected ? palette.accent : palette.muted,
          opacity: enabled ? 1 : 0.48,
        },
      ]}
    >
      {selected ? <View style={[styles.inner, { backgroundColor: palette.accent }]} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  inner: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
});

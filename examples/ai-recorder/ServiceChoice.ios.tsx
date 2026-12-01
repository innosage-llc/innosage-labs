import { SettingsRow } from './ui/SettingsRow';
import { StyleSheet, View } from 'react-native';
import { services, type ServiceId } from './ServiceConfig';
import type { ServiceChoiceProps } from './ServiceChoice';
import { useTheme } from './ui/theme';

const serviceOrder: readonly ServiceId[] = ['production', 'staging', 'openai'];

export function ServiceChoice({ service, busy, onChange, canSelect }: ServiceChoiceProps) {
  const { palette } = useTheme();
  const options = serviceOrder.filter(id => canSelect(id) || service === id);

  return (
    <View style={[styles.group, { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant }]}>
      {options.map((id, index) => {
        const selectable = canSelect(id);
        const selected = service === id;
        return (
          <View key={id}>
            {index > 0 ? <View style={[styles.divider, { backgroundColor: palette.outlineVariant, marginLeft: 16 }]} /> : null}
            <SettingsRow title={services[id].label} selected={selected} disabled={busy || !selectable}
              onPress={() => onChange(id)} />
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  group: {
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
});

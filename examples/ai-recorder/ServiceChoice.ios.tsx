import { StyleSheet, View } from 'react-native';
import { Host, ListItem, Text as NativeText } from '@expo/ui';
import { services, type ServiceId } from './ServiceConfig';
import type { ServiceChoiceProps } from './ServiceChoice';
import { useTheme } from './ui/theme';

const serviceOrder: readonly ServiceId[] = ['production', 'staging', 'openai'];

export function ServiceChoice({ service, busy, onChange, canSelect }: ServiceChoiceProps) {
  const { mode, palette, spacing } = useTheme();
  const options = serviceOrder.filter(id => canSelect(id) || service === id);

  return (
    <View style={[styles.group, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      {options.map((id, index) => {
        const selectable = canSelect(id);
        const selected = service === id;
        return (
          <View key={id}>
            {index > 0 ? <View style={[styles.divider, { backgroundColor: palette.border, marginLeft: spacing.lg }]} /> : null}
            <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
              <ListItem
                onPress={!busy && selectable ? () => onChange(id) : undefined}
                colors={{
                  containerColor: palette.surface,
                  contentColor: selectable || selected ? palette.text : palette.muted,
                  supportingContentColor: palette.muted,
                }}
                supportingText={selected ? 'Selected' : undefined}
                trailing={selected ? <NativeText textStyle={{ color: palette.accent, fontWeight: '700' }}>✓</NativeText> : undefined}>
                <NativeText textStyle={{ fontWeight: selected ? '600' : '400' }}>{services[id].label}</NativeText>
              </ListItem>
            </Host>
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

import { StyleSheet, View } from 'react-native';
import { Host, ListItem, Text as NativeText } from '@expo/ui';
import { Text as SwiftText } from '@expo/ui/swift-ui';
import { accessibilityValue, disabled, frame } from '@expo/ui/swift-ui/modifiers';
import { services, type ServiceId } from './ServiceConfig';
import type { ServiceChoiceProps } from './ServiceChoice';
import { useTheme } from './ui/theme';

const serviceOrder: readonly ServiceId[] = ['production', 'staging', 'openai'];

export function ServiceChoice({ service, busy, onChange, canSelect }: ServiceChoiceProps) {
  const { mode, palette } = useTheme();
  const options = serviceOrder.filter(id => canSelect(id) || service === id);

  return (
    <View style={[styles.group, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      {options.map((id, index) => {
        const selectable = canSelect(id);
        const selected = service === id;
        return (
          <View key={id}>
            {index > 0 ? <View style={[styles.divider, { backgroundColor: palette.border, marginLeft: 0 }]} /> : null}
            <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
              <ListItem
                onPress={!busy && selectable ? () => onChange(id) : undefined}
                colors={{
                  containerColor: palette.surface,
                  contentColor: selectable || selected ? palette.text : palette.muted,
                  supportingContentColor: palette.muted,
                }}
                modifiers={[disabled(busy || !selectable), accessibilityValue(selected ? 'Selected' : 'Not selected')]}
                trailing={selected ? <NativeText textStyle={{ color: palette.accent, fontWeight: '700' }}>✓</NativeText> : undefined}>
                <SwiftText modifiers={[frame({ minHeight: 48, alignment: 'leading' })]}>{services[id].label}</SwiftText>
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
    paddingHorizontal: 16,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
});

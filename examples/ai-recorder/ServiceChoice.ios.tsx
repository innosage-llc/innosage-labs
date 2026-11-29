import { StyleSheet, View } from 'react-native';
import { Host, ListItem, Text as NativeText } from '@expo/ui';
import { gatewayAvailable } from './GatewayConnection';
import { supportsProUpload } from './NativeUpload';
import { services, type ServiceId } from './ServiceConfig';
import { settingsCapabilities } from './SettingsCapabilities';
import type { ServiceChoiceProps } from './ServiceChoice';
import { useTheme } from './ui/theme';

const serviceOrder: readonly ServiceId[] = ['production', 'staging', 'openai'];

function capabilitiesFor(id: ServiceId) {
  return settingsCapabilities(id, supportsProUpload, id !== 'openai' && gatewayAvailable(id));
}

function availabilitySummary(id: ServiceId, caps: ReturnType<typeof capabilitiesFor>) {
  if (id === 'openai') return 'Direct with OpenAI project key';
  if (caps.freeRoute) {
    return caps.canManageKey
      ? 'Build configured; guest provisioned on first submission · Optional Pro key'
      : 'Build configured; guest provisioned on first submission · Pro unavailable on device';
  }
  return caps.canManageKey
    ? 'Free unavailable in this build · Pro key required'
    : 'Free unavailable in this build · Pro unavailable on device';
}

export function ServiceChoice({ service, busy, onChange }: ServiceChoiceProps) {
  const { mode, palette, spacing } = useTheme();
  const options = serviceOrder.filter(id => capabilitiesFor(id).selectable || service === id);

  return (
    <View style={[styles.group, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      {options.map((id, index) => {
        const caps = capabilitiesFor(id);
        const selected = service === id;
        const summary = availabilitySummary(id, caps);
        return (
          <View key={id}>
            {index > 0 ? <View style={[styles.divider, { backgroundColor: palette.border, marginLeft: spacing.lg }]} /> : null}
            <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
              <ListItem
                onPress={!busy && caps.selectable ? () => onChange(id) : undefined}
                colors={{
                  containerColor: palette.surface,
                  contentColor: caps.selectable || selected ? palette.text : palette.muted,
                  supportingContentColor: palette.muted,
                }}
                supportingText={selected ? `Selected · ${summary}` : summary}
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

import { Pressable, Text, View } from 'react-native';
import { Host, RadioButton } from '@expo/ui/jetpack-compose';
import { services, type ServiceId } from './ServiceConfig';
import { useTheme } from './ui/theme';
export type ServiceChoiceProps = { service: ServiceId | undefined; canSelect: (id: ServiceId) => boolean; busy: boolean; onChange: (id: ServiceId) => void };
export function ServiceChoice({ service, busy, onChange, canSelect }: ServiceChoiceProps) {
  const { mode, palette, spacing, typography } = useTheme();
  return <>{(['production', 'staging', 'openai'] as const).filter(id => canSelect(id) || id === service).map(id => (
    <Pressable key={id} accessibilityRole="radio" accessibilityLabel={services[id].label}
      accessibilityState={{ checked: service === id, disabled: busy || !canSelect(id) }}
      disabled={busy || !canSelect(id)} onPress={() => onChange(id)}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, gap: spacing.lg,
        borderRadius: spacing.md,
        backgroundColor: pressed ? palette.surfaceContainerHigh : service === id ? palette.secondaryContainer : palette.background,
      })}>
      <Text style={[typography.body, { color: service === id ? palette.onSecondaryContainer : palette.onSurface, flex: 1, fontWeight: service === id ? '600' : '400' }]}>
        {services[id].label}
      </Text>
      <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <Host matchContents colorScheme={mode}>
          <RadioButton selected={service === id} enabled={!busy && canSelect(id)} colors={{ selectedColor: palette.primary, unselectedColor: palette.outline }} />
        </Host>
      </View>
    </Pressable>
  ))}</>;
}

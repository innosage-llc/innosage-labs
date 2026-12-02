import { Switch } from 'react-native';
import type { RecorderSwitchProps } from './RecorderSwitch';
import { useTheme } from './ui/theme';

export function RecorderSwitch({ value, enabled, label, onCheckedChange }: RecorderSwitchProps) {
  const { palette } = useTheme();
  return (
    <Switch
      accessibilityLabel={label}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: !enabled }}
      value={value}
      disabled={!enabled}
      onValueChange={onCheckedChange}
      trackColor={{ false: palette.surfaceContainerHigh, true: palette.primary }}
      thumbColor={value ? palette.onPrimary : palette.onSurfaceVariant}
    />
  );
}

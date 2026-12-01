import { Host, Switch } from '@expo/ui/jetpack-compose';
import { semantics } from '@expo/ui/jetpack-compose/modifiers';
import { useTheme } from './ui/theme';
export type RecorderSwitchProps = { value: boolean; enabled: boolean; label: string; onCheckedChange: (value: boolean) => void };
export function RecorderSwitch({ label, ...props }: RecorderSwitchProps) {
  const { mode, palette } = useTheme();
  return <Host matchContents colorScheme={mode}><Switch {...props}
    colors={{
      checkedTrackColor: palette.primary,
      checkedThumbColor: palette.onPrimary,
      uncheckedTrackColor: palette.surfaceContainerHigh,
      uncheckedBorderColor: palette.outline,
      uncheckedThumbColor: palette.onSurfaceVariant,
    }}
    modifiers={[semantics({ contentDescription: label })]} /></Host>;
}

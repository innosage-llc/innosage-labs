import { Host, RadioButton } from '@expo/ui/jetpack-compose';
import { useTheme } from '../theme';
export function ChoiceMark({ selected, enabled }: { selected: boolean; enabled: boolean }) {
  const { mode, palette } = useTheme();
  return <Host matchContents colorScheme={mode}><RadioButton selected={selected} enabled={enabled}
    colors={{ selectedColor: palette.accent, unselectedColor: palette.muted }} /></Host>;
}

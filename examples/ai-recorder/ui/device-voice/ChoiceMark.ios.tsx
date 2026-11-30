import { Host, Image } from '@expo/ui/swift-ui';
import { foregroundStyle } from '@expo/ui/swift-ui/modifiers';
import { useTheme } from '../theme';
export function ChoiceMark({ selected, enabled }: { selected: boolean; enabled: boolean }) {
  const { mode, palette } = useTheme();
  return <Host matchContents colorScheme={mode}><Image systemName={selected ? 'checkmark.circle.fill' : 'circle'}
    modifiers={[foregroundStyle(enabled && selected ? palette.accent : palette.muted)]} /></Host>;
}

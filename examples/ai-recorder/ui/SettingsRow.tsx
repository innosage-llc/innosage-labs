import { Host, Icon, ListItem, Text } from '@expo/ui';
import Chevron from '@expo/material-symbols/chevron_right.xml';
import { useTheme } from './theme';

export type SettingsRowProps = {
  title: string; value?: string; selected?: boolean; disclosure?: boolean;
  disabled: boolean; onPress: () => void;
};

export function SettingsRow({ title, value, disclosure, disabled, onPress }: SettingsRowProps) {
  const { mode, palette } = useTheme();
  return <Host matchContents={{ vertical: true }} colorScheme={mode}>
    <ListItem onPress={disabled ? undefined : onPress} supportingText={value}
      colors={{ containerColor: palette.background, contentColor: palette.onSurface, supportingContentColor: palette.onSurfaceVariant }}
      trailing={disclosure ? <Icon name={Chevron} size={24} color={palette.onSurfaceVariant} /> : undefined}>
      <Text textStyle={{ fontWeight: '600' }}>{title}</Text>
    </ListItem>
  </Host>;
}

import { View } from 'react-native';
import { Host, HorizontalFloatingToolbar, Text, TextButton } from '@expo/ui/jetpack-compose';
import { defaultMinSize, semantics } from '@expo/ui/jetpack-compose/modifiers';
import type { ReaderCommand } from './reader-controls';
import { useTheme } from './theme';

export function ReaderDock({ commands }: { commands: ReaderCommand[]; label?: string }) {
  const { mode, palette, spacing } = useTheme();
  return <View style={{ alignItems: 'center', paddingHorizontal: spacing.sm, paddingVertical: spacing.sm }}>
    <Host matchContents colorScheme={mode} seedColor={palette.primary}>
      <HorizontalFloatingToolbar colors={{ toolbarContainerColor: palette.surfaceContainer, toolbarContentColor: palette.onSurface }}>
        {commands.map(command => <TextButton key={command.label} enabled={!command.disabled} onClick={command.onPress}
          colors={{ contentColor: palette.onSurface }}
          modifiers={[defaultMinSize({ minHeight: 48 }), semantics({ contentDescription: command.accessibilityLabel ?? command.label })]}>
          <Text>{command.label}</Text>
        </TextButton>)}
      </HorizontalFloatingToolbar>
    </Host>
  </View>;
}

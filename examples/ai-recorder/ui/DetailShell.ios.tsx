import { View } from 'react-native';
import { Host } from '@expo/ui';
import { Button, HStack, NavigationStack, RNHostView, Text, Toolbar, ToolbarItem } from '@expo/ui/swift-ui';
import { accessibilityLabel, disabled, frame, navigationTitle, navigationBarTitleDisplayMode } from '@expo/ui/swift-ui/modifiers';
import type { DetailShellProps } from './DetailShell';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { useTheme } from './theme';

export function DetailShell({ title, onBack, backLabel, backDisabled = false, compactBack = false, children }: DetailShellProps) {
  const { palette, mode } = useTheme();
  return <Host style={{ flex: 1 }} colorScheme={mode} seedColor={palette.primary}>
    <NavigationStack>
      <Toolbar modifiers={[navigationTitle(title), navigationBarTitleDisplayMode('inline')]}>
        <RNHostView><View style={{ flex: 1, backgroundColor: palette.background }}>{children}</View></RNHostView>
        <Toolbar.Content><ToolbarItem placement="topBarLeading">
          <Button onPress={onBack}
            modifiers={[frame({ minWidth: 44, minHeight: 44 }), disabled(backDisabled), accessibilityLabel(backLabel)]}>
            <HStack spacing={4}>
              <SwiftRecorderGlyph name="arrow_back" color={backDisabled ? palette.onSurfaceVariant : palette.primary} />
              {compactBack ? null : <Text>{backLabel}</Text>}
            </HStack>
          </Button>
        </ToolbarItem></Toolbar.Content>
      </Toolbar>
    </NavigationStack>
  </Host>;
}

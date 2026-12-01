import { Host } from '@expo/ui';
import { Button, HStack, NavigationStack, Text, Toolbar, ToolbarItem, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, contentShape, controlSize, disabled, foregroundStyle, frame, navigationTitle, navigationBarTitleDisplayMode, shapes } from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { useTheme } from './theme';

/** Native toolbar for existing modal details; root tabs use RootShell's stack. */
export function AppHeader({ title, onBack, backLabel = 'Back', backDisabled = false }: {
  title: string; onBack?: () => void; backLabel?: string; backDisabled?: boolean;
}) {
  const { mode, palette, spacing } = useTheme();
  const backColor = backDisabled ? palette.onSurfaceVariant : palette.primary;
  return <Host style={{ height: 56, width: '100%' }} colorScheme={mode} seedColor={palette.primary}>
    <NavigationStack>
      <Toolbar modifiers={[navigationTitle(title), navigationBarTitleDisplayMode('inline')]}>
        <VStack>{null}</VStack>
        <Toolbar.Content>{onBack ? <ToolbarItem placement="topBarLeading">
          <Button onPress={onBack} modifiers={[controlSize('large'), disabled(backDisabled), accessibilityLabel(backLabel)]}>
            <HStack spacing={spacing.xs} modifiers={[frame({ minWidth: 44, minHeight: 44 }), contentShape(shapes.rectangle())]}>
              <SwiftRecorderGlyph name="arrow_back" color={backColor} />
              <Text modifiers={[foregroundStyle(backColor)]}>Back</Text>
            </HStack>
          </Button>
        </ToolbarItem> : null}</Toolbar.Content>
      </Toolbar>
    </NavigationStack>
  </Host>;
}

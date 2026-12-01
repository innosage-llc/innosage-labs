import { Text as NativeText, useWindowDimensions, View } from 'react-native';
import { Host } from '@expo/ui';
import { ActionButton } from './ActionButton';
import { Button, HStack, NavigationStack, Text, Toolbar, ToolbarItem, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, contentShape, controlSize, disabled, foregroundStyle, frame, navigationTitle, navigationBarTitleDisplayMode, shapes } from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { AppHeaderProps } from './AppChrome';
import { useTheme } from './theme';

/** Native toolbar for existing modal details; root tabs use RootShell's stack. */
export function AppHeader({
  title,
  onBack,
  backLabel = 'Back',
  backDisabled = false,
  leadingText,
  confirmAction,
}: AppHeaderProps) {
  const { mode, palette, spacing, typography } = useTheme();
  const { fontScale, width } = useWindowDimensions();
  const backColor = backDisabled ? palette.onSurfaceVariant : palette.primary;
  if (confirmAction && onBack) {
    const stacked = fontScale >= 1.35 || width < 350;
    const heading = <NativeText accessibilityRole="header" style={[typography.heading, {
      flexShrink: 1, textAlign: 'center', color: palette.onSurface, fontWeight: '600',
    }]}>{title}</NativeText>;
    return <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.xs, gap: spacing.xs }}>
      {stacked ? heading : null}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm }}>
        <ActionButton title={leadingText ?? 'Cancel'} accessibilityLabel={backLabel} variant="tonal"
          fullWidth={false} disabled={backDisabled} onPress={onBack} />
        {stacked ? null : heading}
        <ActionButton title={confirmAction.label} accessibilityLabel={confirmAction.accessibilityLabel}
          variant="primary" fullWidth={false} disabled={confirmAction.disabled} onPress={confirmAction.onPress} />
      </View>
    </View>;
  }
  return <Host style={{ height: 56, width: '100%' }} colorScheme={mode} seedColor={palette.primary}>
    <NavigationStack>
      <Toolbar modifiers={[navigationTitle(title), navigationBarTitleDisplayMode('inline')]}>
        <VStack>{null}</VStack>
        <Toolbar.Content>
          {onBack ? <ToolbarItem placement="topBarLeading">
            <Button onPress={onBack} modifiers={[controlSize('large'), disabled(backDisabled), accessibilityLabel(backLabel)]}>
              <HStack spacing={spacing.xs} modifiers={[frame({ minWidth: 44, minHeight: 44 }), contentShape(shapes.rectangle())]}>
                <SwiftRecorderGlyph name="arrow_back" color={backColor} />
                <Text modifiers={[foregroundStyle(backColor)]}>{leadingText ?? 'Back'}</Text>
              </HStack>
            </Button>
          </ToolbarItem> : null}
        </Toolbar.Content>
      </Toolbar>
    </NavigationStack>
  </Host>;
}

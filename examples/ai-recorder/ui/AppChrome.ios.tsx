import type { ComponentProps } from 'react';
import { Text as NativeText, useWindowDimensions, View } from 'react-native';
import { Host } from '@expo/ui';
import { ActionButton } from './ActionButton';
import { Button, HStack, Image, Menu, NavigationStack, Text, Toolbar, ToolbarItem, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, background, buttonStyle, contentShape, controlSize, disabled, foregroundStyle, frame, menuIndicator,
  navigationTitle, navigationBarTitleDisplayMode, shapes } from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { AppHeaderProps } from './AppChrome';
import { useTheme } from './theme';

const recordingActionSymbol = { send: 'paperplane', smaller: 'arrow.down.right.and.arrow.up.left', delete: 'trash' } as const;

function RecordingToolbar({ title, onBack, backLabel = 'Back', backDisabled, readerControls }: AppHeaderProps) {
  const { mode, palette, spacing, typography } = useTheme();
  const panel = mode === 'light' ? palette.onPrimaryContainer : palette.surfaceContainerHigh;
  const target = 44;
  const actions = readerControls?.more ?? [];
  const actionWidth = (Number(!!readerControls?.share) + Number(actions.length > 0)) * target;
  const label = (symbol: ComponentProps<typeof Image>['systemName'], inactive = false) => <HStack modifiers={[
    frame({ width: target, height: target }), contentShape(shapes.rectangle()),
  ]}><Image systemName={symbol} modifiers={[foregroundStyle(inactive ? palette.onSurfaceVariant : palette.onSurface)]} /></HStack>;
  return <View style={{ minHeight: 56, justifyContent: 'center', paddingVertical: spacing.xs,
    paddingHorizontal: Math.max(target, actionWidth) + spacing.xl }}>
    <NativeText accessibilityRole="header" numberOfLines={1} style={[typography.heading, {
      color: palette.onSurface, textAlign: 'center', fontSize: 17,
    }]}>{title}</NativeText>
    {onBack ? <View style={{ position: 'absolute', start: spacing.lg, top: 0, bottom: 0, justifyContent: 'center' }}>
      <Host style={{ width: target, height: target }} colorScheme={mode}>
        <Button onPress={onBack} modifiers={[buttonStyle('plain'), accessibilityLabel(backLabel), disabled(!!backDisabled)]}>
          <HStack modifiers={[background(panel, shapes.circle())]}>{label('chevron.backward', backDisabled)}</HStack>
        </Button>
      </Host>
    </View> : null}
    {actionWidth ? <View style={{ position: 'absolute', end: spacing.lg, top: 0, bottom: 0, justifyContent: 'center' }}>
      <Host style={{ width: actionWidth, height: target }} colorScheme={mode}>
        <HStack spacing={0} modifiers={[background(panel, shapes.capsule())]}>
          {readerControls?.share ? <Button onPress={readerControls.share.onPress}
            modifiers={[buttonStyle('plain'), accessibilityLabel(readerControls.share.label), disabled(!!readerControls.share.disabled)]}>
            {label('square.and.arrow.up', readerControls.share.disabled)}
          </Button> : null}
          {actions.length ? <Menu label={label('ellipsis')} modifiers={[
            buttonStyle('plain'), menuIndicator('hidden'), accessibilityLabel(readerControls?.menuLabel ?? 'More recording actions'),
          ]}>
            {actions.map(command => <Button key={command.label} label={command.label}
              systemImage={command.recordingAction && recordingActionSymbol[command.recordingAction]}
              role={command.recordingAction === 'delete' ? 'destructive' : undefined}
              onPress={command.onPress} modifiers={[disabled(!!command.disabled)]} />)}
          </Menu> : null}
        </HStack>
      </Host>
    </View> : null}
  </View>;
}

/** Native toolbar for existing modal details; root tabs use RootShell's stack. */
export function AppHeader(props: AppHeaderProps) {
  const { title, onBack, backLabel = 'Back', backDisabled = false, leadingText, confirmAction } = props;
  const { mode, palette, spacing, typography } = useTheme();
  const { fontScale, width } = useWindowDimensions();
  const backColor = backDisabled ? palette.onSurfaceVariant : palette.primary;
  if (props.compactRecording) return <RecordingToolbar {...props} />;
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

import { View } from 'react-native';
import { Host } from '@expo/ui';
import { Button, HStack, Menu, NavigationStack, RNHostView, Text, Toolbar, ToolbarItem } from '@expo/ui/swift-ui';
import { accessibilityLabel, background, containerBackground, contentShape, controlSize, disabled, frame, labelStyle, navigationTitle, navigationBarTitleDisplayMode, shapes } from '@expo/ui/swift-ui/modifiers';
import type { DetailShellProps } from './DetailShell';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { useTheme } from './theme';

const recordingToolbarIcon = labelStyle('iconOnly');

export function DetailShell({ title, onBack, backLabel, backDisabled = false, compactBack = false, compactRecording, readerControls, children }: DetailShellProps) {
  const { palette, mode } = useTheme();
  const target = [frame({ minWidth: 44, minHeight: 44 }), contentShape(shapes.rectangle())];
  const compactNativeBack = compactRecording && compactBack;
  const moreLabel = readerControls?.menuLabel ?? 'More transcript actions';
  return <Host style={{ flex: 1, backgroundColor: palette.background }} colorScheme={mode} seedColor={palette.primary}>
    <NavigationStack>
      <Toolbar modifiers={[
        background(palette.background), containerBackground(palette.background, 'navigation'),
        navigationTitle(title), navigationBarTitleDisplayMode('inline'),
      ]}>
        <RNHostView><View style={{ flex: 1, backgroundColor: palette.background }}>{children}</View></RNHostView>
        <Toolbar.Content>
          <ToolbarItem placement="topBarLeading">
            {compactNativeBack ? (
              <Button label={backLabel} systemImage="chevron.backward" onPress={onBack}
                modifiers={[recordingToolbarIcon, disabled(backDisabled)]} />
            ) : (
              <Button onPress={onBack}
                modifiers={[controlSize('large'), disabled(backDisabled), accessibilityLabel(backLabel)]}>
                <HStack spacing={4} modifiers={target}>
                  <SwiftRecorderGlyph name="arrow_back" color={backDisabled ? palette.onSurfaceVariant : palette.primary} />
                  {compactBack ? null : <Text>{backLabel}</Text>}
                </HStack>
              </Button>
            )}
          </ToolbarItem>
          {/* Expo layers toolbar items from the inside out, which reverses each placement on screen. */}
          {readerControls?.more.length ? <ToolbarItem placement="topBarTrailing">
            <Menu label={compactRecording ? moreLabel
              : <HStack modifiers={target}><SwiftRecorderGlyph name="more_horiz" color={palette.primary} /></HStack>}
              systemImage={compactRecording ? 'ellipsis' : undefined}
              modifiers={[...(compactRecording ? [recordingToolbarIcon] : []), accessibilityLabel(moreLabel)]}>
              {readerControls.more.map(command => <Button key={command.label} label={command.label}
                onPress={command.onPress} modifiers={[disabled(!!command.disabled)]} />)}
            </Menu>
          </ToolbarItem> : null}
          {readerControls?.share ? <ToolbarItem placement="topBarTrailing">
            <Button label={compactRecording ? readerControls.share.label : undefined}
              systemImage={compactRecording ? 'square.and.arrow.up' : undefined}
              onPress={readerControls.share.onPress} modifiers={[
              ...(compactRecording ? [recordingToolbarIcon] : []),
              disabled(!!readerControls.share.disabled), accessibilityLabel(readerControls.share.label),
            ]}>
              {compactRecording ? undefined : <HStack modifiers={target}><SwiftRecorderGlyph name="share" color={palette.primary} /></HStack>}
            </Button>
          </ToolbarItem> : null}
          {readerControls?.bottom.slice().reverse().map(command => <ToolbarItem key={command.label} placement="bottomBar">
            <Button label={command.label} onPress={command.onPress} modifiers={[
              disabled(!!command.disabled), accessibilityLabel(command.accessibilityLabel ?? command.label),
            ]} />
          </ToolbarItem>)}
        </Toolbar.Content>
      </Toolbar>
    </NavigationStack>
  </Host>;
}

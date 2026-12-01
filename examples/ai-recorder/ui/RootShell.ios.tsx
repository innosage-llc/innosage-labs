import { View, StatusBar } from 'react-native';
import { Host } from '@expo/ui';
import { Button, NavigationStack, RNHostView, TabView, Toolbar, ToolbarItem, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, contentShape, controlSize, background, disabled, frame, navigationTitle, navigationBarTitleDisplayMode, shapes } from '@expo/ui/swift-ui/modifiers';
import { destinations, type RootDestination } from './navigation';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { RootShellProps } from './RootShell';
import { useTheme } from './theme';
const icons = { record: 'mic.fill', library: 'folder', settings: 'gearshape' } as const;

// State remains in RecorderScreen above native tab mounts; the shell owns chrome only.
export function RootShell({ selected, onSelect, enabled, libraryImport, children }: RootShellProps) {
  const { palette, mode } = useTheme();
  return <View style={{ flex: 1, backgroundColor: palette.background }}>
    <StatusBar barStyle={mode === 'light' ? 'dark-content' : 'light-content'} />
    <Host style={{ flex: 1 }} colorScheme={mode} seedColor={palette.primary}>
      <TabView selection={selected} onSelectionChange={value => {
        if (enabled && destinations.some(item => item.id === value)) onSelect(value as RootDestination);
      }} modifiers={[disabled(!enabled)]}>
        {destinations.map(destination => {
          const modifiers = [background(palette.background), navigationTitle(destination.label), navigationBarTitleDisplayMode('inline')];
          const content = <RNHostView>
            <View style={{ flex: 1, backgroundColor: palette.background }}>{selected === destination.id ? children : null}</View>
          </RNHostView>;
          const action = destination.id === 'library' ? libraryImport : undefined;

          return <TabView.Tab key={destination.id} value={destination.id}
            label={destination.label} systemImage={icons[destination.id]}>
            <NavigationStack>
              {action ? <Toolbar modifiers={modifiers}>
                <VStack>{content}</VStack>
                <Toolbar.Content><ToolbarItem placement="topBarTrailing">
                  <Button onPress={action.onPress}
                    modifiers={[
                      controlSize('large'),
                      disabled(action.disabled),
                      accessibilityLabel(action.importing ? 'Importing audio' : 'Import audio'),
                    ]}>
                    <VStack modifiers={[frame({ minWidth: 44, minHeight: 44 }), contentShape(shapes.rectangle())]}>
                      <SwiftRecorderGlyph
                        name="download"
                        color={action.disabled ? palette.onSurfaceVariant : palette.primary}
                      />
                    </VStack>
                  </Button>
                </ToolbarItem></Toolbar.Content>
              </Toolbar> : <VStack modifiers={modifiers}>{content}</VStack>}
            </NavigationStack>
          </TabView.Tab>;
        })}
      </TabView>
    </Host>
  </View>;
}

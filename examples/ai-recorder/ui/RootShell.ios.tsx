import { requireNativeView } from 'expo';
import { Host } from '@expo/ui';
import { Button, HStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, background, buttonStyle, contentShape, disabled, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import { StatusBar, Text, View, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionButton } from './ActionButton';
import { LibraryTabBarHeightContext } from './library-view';
import { destinations, type RootDestination } from './navigation';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { RootShellProps } from './RootShell';
import { useTheme } from './theme';

// Reserve the tap target before SwiftUI measures the newly mounted Library button.
const importTarget = { width: 48, height: 48 } as const;
const icons = { record: 'mic', library: 'folder', settings: 'settings' } as const;
const tabs = destinations.map(destination => ({ ...destination, icon: icons[destination.id] }));
const TabBar = requireNativeView<ViewProps & {
  tabs: typeof tabs;
  selected: RootDestination;
  enabled: boolean;
  activeColor: string;
  onSelect: (event: NativeSyntheticEvent<{ id: RootDestination }>) => void;
}>('RecorderNavigation');

export function RootShell({ selected, onSelect, enabled, libraryImport, children }: RootShellProps) {
  const { palette, mode, spacing } = useTheme();
  const { bottom, left, right } = useSafeAreaInsets();
  const isLibrary = selected === 'library';
  const tabBarHeight = 56 + bottom;
  const title = destinations.find(item => item.id === selected)!.label;
  return <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: palette.background }}>
    <StatusBar barStyle={mode === 'light' ? 'dark-content' : 'light-content'} />
    <View style={{ minHeight: 64, flexDirection: 'row', paddingHorizontal: spacing.lg, alignItems: 'center', gap: spacing.sm }}>
      <Text accessibilityRole="header" style={{ flex: 1, fontSize: 28, lineHeight: 36, fontWeight: '400', color: palette.onSurface }}>{title}</Text>
      {isLibrary && libraryImport?.progressLabel ? <View>
        <ActionButton title={libraryImport.progressLabel} variant="text" fullWidth={false}
          disabled={libraryImport.disabled} onPress={libraryImport.onPress} />
      </View> : isLibrary && libraryImport ? <Host style={importTarget} colorScheme={mode}>
        <Button onPress={libraryImport.onPress} modifiers={[
          buttonStyle('plain'), disabled(libraryImport.disabled), accessibilityLabel('Import files'),
        ]}>
          <HStack modifiers={[
            frame({ width: 44, height: 44 }),
            background(libraryImport.disabled ? palette.surfaceContainerHigh : palette.primaryContainer, shapes.circle()),
            frame(importTarget), contentShape(shapes.rectangle()),
          ]}>
            <SwiftRecorderGlyph name="add" size={20}
              color={libraryImport.disabled ? palette.onSurfaceVariant : palette.onPrimaryContainer} />
          </HStack>
        </Button>
      </Host> : null}
    </View>
    <LibraryTabBarHeightContext value={isLibrary ? tabBarHeight : 0}>
      {children}
    </LibraryTabBarHeightContext>
    <TabBar tabs={tabs} selected={selected} enabled={enabled} activeColor={palette.primary}
      onSelect={event => { if (enabled) onSelect(event.nativeEvent.id); }}
      style={[{ height: tabBarHeight }, isLibrary && { position: 'absolute', bottom: 0, left, right }]} />
  </SafeAreaView>;
}

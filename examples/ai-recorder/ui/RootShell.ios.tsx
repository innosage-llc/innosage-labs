import { requireNativeView } from 'expo';
import { Host } from '@expo/ui';
import { Button, HStack, ProgressView, Text as SwiftText } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, contentShape, disabled, font, foregroundStyle, frame, padding, shapes } from '@expo/ui/swift-ui/modifiers';
import { StatusBar, Text, View, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LibraryTabBarHeightContext } from './library-view';
import { destinations, type RootDestination } from './navigation';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { RootShellProps } from './RootShell';
import { useTheme } from './theme';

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
  const importInk = libraryImport?.disabled ? palette.muted : palette.primary;
  return <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: palette.background }}>
    <StatusBar barStyle={mode === 'light' ? 'dark-content' : 'light-content'} />
    <View style={{ minHeight: 64, flexDirection: 'row', paddingHorizontal: spacing.lg, alignItems: 'center', gap: spacing.sm }}>
      <Text accessibilityRole="header" style={{ flex: 1, fontSize: 28, lineHeight: 36, fontWeight: '400', color: palette.onSurface }}>{title}</Text>
      {isLibrary && libraryImport ? <Host matchContents colorScheme={mode} seedColor={palette.primary}>
        <Button onPress={libraryImport.onPress} modifiers={[
          buttonStyle('bordered'), disabled(libraryImport.disabled),
          accessibilityLabel(libraryImport.importing ? 'Importing audio' : 'Import audio'),
        ]}>
          <HStack spacing={spacing.xs} modifiers={[padding({ horizontal: spacing.sm, vertical: spacing.xs }), frame({ minWidth: 44, minHeight: 44 }), contentShape(shapes.rectangle())]}>
            {libraryImport.importing
              ? <ProgressView />
              : <SwiftRecorderGlyph name="download" color={importInk} />}
            <SwiftText modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), foregroundStyle(importInk)]}>
              {libraryImport.importing ? 'Importing…' : 'Import'}
            </SwiftText>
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

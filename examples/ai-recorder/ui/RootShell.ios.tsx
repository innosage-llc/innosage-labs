import { requireNativeView } from 'expo';
import { Host } from '@expo/ui';
import { Button, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, contentShape, disabled, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import { StatusBar, Text, View, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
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
  const { bottom } = useSafeAreaInsets();
  const title = destinations.find(item => item.id === selected)!.label;
  return <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: palette.background }}>
    <StatusBar barStyle={mode === 'light' ? 'dark-content' : 'light-content'} />
    <View style={{ minHeight: 64, flexDirection: 'row', paddingHorizontal: spacing.lg, alignItems: 'center', gap: spacing.sm }}>
      <Text accessibilityRole="header" style={{ flex: 1, fontSize: 28, lineHeight: 36, fontWeight: '400', color: palette.onSurface }}>{title}</Text>
      {selected === 'library' && libraryImport ? <Host matchContents colorScheme={mode}>
        <Button onPress={libraryImport.onPress} modifiers={[
          buttonStyle('plain'), disabled(libraryImport.disabled),
          accessibilityLabel(libraryImport.importing ? 'Importing audio' : 'Import audio'),
        ]}>
          <VStack modifiers={[frame({ width: 48, height: 48 }), contentShape(shapes.rectangle())]}>
            <SwiftRecorderGlyph name="download" color={libraryImport.disabled ? palette.muted : palette.onSurface} />
          </VStack>
        </Button>
      </Host> : null}
    </View>
    {children}
    <TabBar tabs={tabs} selected={selected} enabled={enabled} activeColor={palette.primary}
      onSelect={event => { if (enabled) onSelect(event.nativeEvent.id); }} style={{ height: 56 + bottom }} />
  </SafeAreaView>;
}

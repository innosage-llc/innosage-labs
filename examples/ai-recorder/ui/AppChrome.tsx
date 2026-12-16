import type { LibraryImportAction, LibraryPickerAction } from '../libraryImport';
// Android baseline. These are installed Material 3 components, not a custom tab bar.
// The separate iOS candidate must supply its native adapter before enabling iOS.
import { StatusBar, StyleSheet, View } from 'react-native';
import { Fragment, useState } from 'react';
import MoreVert from '@expo/material-symbols/more_vert.xml';
import Send from '@expo/material-symbols/send.xml';
import Compress from '@expo/material-symbols/compress.xml';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DropdownMenu, DropdownMenuItem, HorizontalDivider, FilledIconButton, Host, Icon, IconButton, NavigationBar, NavigationBarItem, Text, TextButton, TopAppBar } from '@expo/ui/jetpack-compose';
import { defaultMinSize, fillMaxWidth, height, padding, semantics } from '@expo/ui/jetpack-compose/modifiers';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';
import { destinations, type RootDestination } from './navigation';
import type { ReaderControls } from './reader-controls';

const icons: Record<RootDestination, RecorderGlyphName> = {
  record: 'mic',
  library: 'folder',
  settings: 'settings',
};

export type AppHeaderProps = {
  title: string;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  compactBack?: boolean;
  quietTitle?: boolean;
  compactRecording?: boolean;
  leadingText?: string;
  confirmAction?: { label: string; accessibilityLabel?: string; onPress: () => void; disabled?: boolean };
  libraryImport?: LibraryImportAction;
  libraryPicker?: LibraryPickerAction;
  readerControls?: ReaderControls;
};

function ReaderMenu({ commands, label = 'More transcript actions', recording }: { commands: ReaderControls['more']; label?: string; recording?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { palette } = useTheme();
  return <DropdownMenu expanded={expanded} onDismissRequest={() => setExpanded(false)} color={palette.surfaceContainer}>
    <DropdownMenu.Trigger>
      <IconButton onClick={() => setExpanded(true)} modifiers={[
        defaultMinSize({ minWidth: 48, minHeight: 48 }), semantics({ contentDescription: label }),
      ]}>{recording ? <Icon source={MoreVert} tint={palette.onSurface} />
        : <ComposeRecorderGlyph name="more_horiz" color={palette.onSurface} />}</IconButton>
    </DropdownMenu.Trigger>
    <DropdownMenu.Items>
      {commands.map((command, index) => {
        const destructive = command.recordingAction === 'delete';
        const color = command.disabled ? palette.onSurfaceVariant : destructive ? palette.danger : palette.onSurface;
        return <Fragment key={command.label}>
          {index > 0 && destructive ? <HorizontalDivider color={palette.outlineVariant} /> : null}
          <DropdownMenuItem enabled={!command.disabled} onClick={() => { setExpanded(false); command.onPress(); }}>
            {command.recordingAction ? <DropdownMenuItem.LeadingIcon>
              {destructive ? <ComposeRecorderGlyph name="delete" color={color} /> :
                <Icon source={command.recordingAction === 'send' ? Send : Compress} tint={color} />}
            </DropdownMenuItem.LeadingIcon> : null}
            <DropdownMenuItem.Text><Text color={color}>{command.label}</Text></DropdownMenuItem.Text>
          </DropdownMenuItem>
        </Fragment>;
      })}
    </DropdownMenu.Items>
  </DropdownMenu>;
}

export function AppHeader({ title, onBack, backLabel = 'Back', backDisabled = false, quietTitle = false, compactRecording, libraryPicker, readerControls }: AppHeaderProps) {
  const { palette, mode, spacing } = useTheme();
  const isRoot = !onBack && ['Record', 'Library', 'Settings'].includes(title);
  return <>
    <StatusBar barStyle={mode === 'light' ? 'dark-content' : 'light-content'} />
    <Host matchContents={{ vertical: true }} colorScheme={mode} style={{ width: '100%' }}>
      <TopAppBar windowInsets={{}} modifiers={[fillMaxWidth()]} colors={{
        containerColor: palette.background, titleContentColor: quietTitle ? palette.onSurfaceVariant : palette.onSurface,
        navigationIconContentColor: palette.onSurface,
      }}>
        {onBack ? <TopAppBar.NavigationIcon>
          <IconButton
            onClick={onBack}
            enabled={!backDisabled}
            modifiers={[defaultMinSize({ minWidth: 48, minHeight: 48 }), semantics({ contentDescription: backLabel })]}
          >
            <ComposeRecorderGlyph name="arrow_back" color={backDisabled ? palette.onSurfaceVariant : palette.onSurface} />
          </IconButton>
        </TopAppBar.NavigationIcon> : null}
        <TopAppBar.Title>
          {compactRecording ? <Text maxLines={1} overflow="ellipsis" style={{ typography: 'titleMedium' }}>{title}</Text>
            : isRoot ? <Text style={{ typography: 'headlineMedium' }}>{title}</Text>
            : quietTitle ? <Text style={{ typography: 'bodyLarge' }}>{title}</Text> : <Text>{title}</Text>}
        </TopAppBar.Title>
        {libraryPicker || readerControls ? <TopAppBar.Actions>
          {libraryPicker?.progressLabel ? <TextButton enabled={!libraryPicker.disabled} onClick={libraryPicker.onPress}
            colors={{ contentColor: palette.primary, disabledContentColor: palette.onSurfaceVariant }}
            modifiers={[defaultMinSize({ minHeight: 48 }), padding(0, 0, spacing.md, 0)]}>
            <Text>{libraryPicker.progressLabel}</Text>
          </TextButton> : libraryPicker ? <FilledIconButton enabled={!libraryPicker.disabled} onClick={libraryPicker.onPress}
            colors={{ containerColor: palette.primaryContainer, contentColor: palette.onPrimaryContainer,
              disabledContainerColor: palette.surfaceContainerHigh, disabledContentColor: palette.onSurfaceVariant }}
            modifiers={[padding(0, 0, spacing.md, 0), semantics({ contentDescription: 'Import files' })]}>
            <ComposeRecorderGlyph name="add" size={18}
              color={libraryPicker.disabled ? palette.onSurfaceVariant : palette.onPrimaryContainer} />
          </FilledIconButton> : null}
          {readerControls?.share ? <IconButton enabled={!readerControls.share.disabled} onClick={readerControls.share.onPress}
            modifiers={[defaultMinSize({ minWidth: 48, minHeight: 48 }), semantics({ contentDescription: readerControls.share.label })]}>
            <ComposeRecorderGlyph name="share" color={palette.onSurface} />
          </IconButton> : null}
          {readerControls?.more.length ? <ReaderMenu commands={readerControls.more} label={readerControls.menuLabel} recording={compactRecording} /> : null}
        </TopAppBar.Actions> : null}
      </TopAppBar>
    </Host>
  </>;
}

export function RootNavigation({ selected, onSelect, enabled }: {
  selected: RootDestination; onSelect: (destination: RootDestination) => void; enabled: boolean;
}) {
  const { palette, mode } = useTheme();
  const { bottom: bottomInset } = useSafeAreaInsets();
  // NavigationBar consumes the bottom system inset within this height.
  const navigationBarHeight = 56 + bottomInset;
  return <>
    <View pointerEvents="none" style={{ height: StyleSheet.hairlineWidth, backgroundColor: palette.outlineVariant }} />
    <Host matchContents={{ vertical: true }} colorScheme={mode} style={{ width: '100%' }}>
      <NavigationBar
        containerColor={palette.surfaceContainerLow}
        contentColor={palette.onSurface}
        tonalElevation={0}
        modifiers={[fillMaxWidth(), height(navigationBarHeight)]}
      >
        {destinations.map(destination => <NavigationBarItem key={destination.id}
          selected={selected === destination.id} enabled={enabled}
          modifiers={[semantics({ contentDescription: destination.label })]}
          onClick={() => onSelect(destination.id)} colors={{
            selectedIconColor: palette.onSecondaryContainer,
            selectedIndicatorColor: palette.secondaryContainer, unselectedIconColor: palette.onSurfaceVariant,
          }}>
          <NavigationBarItem.Icon>
            <ComposeRecorderGlyph
              name={icons[destination.id]}
              color={selected === destination.id ? palette.onSecondaryContainer : palette.onSurfaceVariant}
            />
          </NavigationBarItem.Icon>
        </NavigationBarItem>)}
      </NavigationBar>
    </Host>
  </>;
}

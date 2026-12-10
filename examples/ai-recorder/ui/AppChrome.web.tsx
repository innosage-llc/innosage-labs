import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useEffect, useRef, useState } from 'react';
import { destinations, type RootDestination } from './navigation';
import { ActionButton } from './ActionButton';
import { recordingButtonSizing } from './recording-button-sizing';
import type { AppHeaderProps } from './AppChrome';
import { RecorderGlyph } from './RecorderGlyph';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';
import type { ReaderControls } from './reader-controls';
import { TranscriptShare } from './TranscriptShare.web';

const navIcons: Record<RootDestination, RecorderGlyphName> = {
  record: 'mic',
  library: 'folder',
  settings: 'settings',
};

export function ReaderHeaderActions({ share, readShareMarkdown, overflowShare, more, menuLabel = 'More transcript actions' }: ReaderControls) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const menu = disclosure.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  function closeMenu() {
    if (disclosure.current) disclosure.current.open = false;
    trigger.current?.focus();
  }
  return <div className="reader-header-actions">
    {share ? readShareMarkdown
      ? <TranscriptShare label={share.label} disabled={share.disabled} readMarkdown={readShareMarkdown} />
      : <button type="button" aria-label={share.label} title={share.label} disabled={share.disabled} onClick={share.onPress}>
        <RecorderGlyph name="share" />
      </button> : null}
    {more.length ? <details ref={disclosure} onToggle={event => setExpanded(event.currentTarget.open)}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
      onKeyUp={event => {
        if (event.key === 'Escape' && disclosure.current?.open) {
          event.preventDefault(); event.stopPropagation(); closeMenu();
        }
      }}>
      <summary ref={trigger} role="button" aria-expanded={expanded} aria-label={menuLabel} title={menuLabel}><RecorderGlyph name="more_horiz" /></summary>
      <div className="reader-menu">
        {more.map(command => <button key={command.label} type="button" disabled={command.disabled}
          onClick={() => { closeMenu(); command.onPress(); }}>{command.label}</button>)}
        {overflowShare ? <TranscriptShare {...overflowShare} inMenu /> : null}
      </div>
    </details> : null}
  </div>;
}

export function AppHeader({
  title,
  onBack,
  backLabel = 'Back',
  backDisabled = false,
  compactBack = false,
  quietTitle = false,
  compactRecording = false,
  libraryImport,
  readerControls,
}: AppHeaderProps) {
  const { palette, spacing, typography } = useTheme();

  return (
    <View
      testID="carbon-app-header"
      style={[
        styles.header,
        {
          backgroundColor: palette.background,
          borderBottomColor: palette.outlineVariant,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
          gap: spacing.sm,
        },
      ]}
    >
      <View testID={compactRecording ? 'compact-recording-header' : undefined} style={[styles.headerInner, compactBack && styles.compactHeader]}>
        {onBack && compactBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel={backLabel}
            accessibilityState={{ disabled: backDisabled }} disabled={backDisabled} onPress={onBack}
            style={({ pressed }) => [styles.backIcon, { backgroundColor: pressed ? palette.surfaceContainerHigh : 'transparent' }]}>
            <RecorderGlyph name="arrow_back" color={backDisabled ? palette.onSurfaceVariant : palette.onSurface} />
          </Pressable>
        ) : onBack ? (
          <View style={{ marginBottom: spacing.xs }}>
            <ActionButton
              title={backLabel}
              icon="arrow_back"
              onPress={onBack}
              disabled={backDisabled}
              fullWidth={false}
              variant="text"
            />
          </View>
        ) : null}
        <View style={[styles.titleRow, compactBack && { flex: 1 }, { gap: spacing.sm }]}>
          <Text
            accessibilityRole="header"
            numberOfLines={compactRecording ? 1 : undefined}
            style={[
              compactRecording ? typography.heading : quietTitle ? typography.body : typography.title,
              styles.title,
              { color: quietTitle ? palette.onSurfaceVariant : palette.onSurface },
            ]}
          >
            {title}
          </Text>
          {libraryImport ? (
            <ActionButton
              title={libraryImport.importing ? 'Cancel import' : 'Import audio'}
              accessibilityLabel={libraryImport.importing ? 'Cancel import' : 'Import audio'}
              icon="download"
              onPress={libraryImport.onPress}
              disabled={libraryImport.disabled}
              fullWidth={false}
              variant="outlined"
            />
          ) : null}
        </View>
        {readerControls ? <ReaderHeaderActions {...readerControls} /> : null}
      </View>
    </View>
  );
}

export function RootNavigation({
  selected,
  onSelect,
  enabled,
  orientation = 'bar',
}: {
  selected: RootDestination;
  onSelect: (value: RootDestination) => void;
  enabled: boolean;
  orientation?: 'bar' | 'rail';
}) {
  const { palette } = useTheme();
  return (
    <nav className={`carbon-nav carbon-nav--${orientation}`} aria-label="Primary navigation">
      {destinations.map(item => {
        const active = selected === item.id;
        return (
          <button key={item.id} type="button" className="carbon-nav-item"
            aria-current={active ? 'page' : undefined}
            disabled={!enabled}
            onClick={() => onSelect(item.id)}>
            <span className="carbon-nav-glyph" aria-hidden="true">
              <RecorderGlyph
                name={navIcons[item.id]}
                color={active ? palette.onSecondaryContainer : palette.onSurfaceVariant}
              />
            </span>
            <span className="carbon-nav-label">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

const styles = StyleSheet.create({
  header: {
    width: '100%',
    borderBottomWidth: 1,
    zIndex: 1,
  },
  headerInner: {
    width: '100%',
    maxWidth: 840,
    alignSelf: 'center',
  },
  compactHeader: {
    maxWidth: 680,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  backIcon: {
    minWidth: recordingButtonSizing.target,
    minHeight: recordingButtonSizing.target,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: recordingButtonSizing.target / 2,
  },
  titleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    minWidth: 0,
  },
  title: {
    flexShrink: 1,
    minWidth: 0,
  },
});

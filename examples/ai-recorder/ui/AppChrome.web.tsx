import { StyleSheet, Text, View } from 'react-native';
import { destinations, type RootDestination } from './navigation';
import { ActionButton } from './ActionButton';
import type { AppHeaderProps } from './AppChrome';
import { RecorderGlyph } from './RecorderGlyph';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';

const navIcons: Record<RootDestination, RecorderGlyphName> = {
  record: 'mic',
  library: 'folder',
  settings: 'settings',
};

export function AppHeader({
  title,
  onBack,
  backLabel = 'Back',
  backDisabled = false,
  quietTitle = false,
  libraryImport,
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
      <View style={styles.headerInner}>
        {onBack ? (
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
        <View style={[styles.titleRow, { gap: spacing.sm }]}>
          <Text
            accessibilityRole="header"
            style={[
              quietTitle ? typography.body : typography.title,
              styles.title,
              { color: quietTitle ? palette.onSurfaceVariant : palette.onSurface },
            ]}
          >
            {title}
          </Text>
          {libraryImport ? (
            <ActionButton
              title={libraryImport.importing ? 'Importing…' : 'Import audio'}
              icon="download"
              onPress={libraryImport.onPress}
              disabled={libraryImport.disabled}
              fullWidth={false}
              variant="outlined"
            />
          ) : null}
        </View>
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
  },
  headerInner: {
    width: '100%',
    maxWidth: 840,
    alignSelf: 'center',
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

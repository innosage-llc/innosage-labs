import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { AppHeader, RootNavigation } from './AppChrome.web';
import type { RootShellProps } from './RootShell';
import { useTheme } from './theme';

const DESKTOP_BREAKPOINT = 768;

const titles = {
  record: 'Record',
  library: 'Library',
  settings: 'Settings',
} as const;

export function RootShell({ selected, onSelect, enabled, libraryImport, children }: RootShellProps) {
  const { palette, spacing, typography } = useTheme();
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;

  if (isDesktop) {
    return (
      <View
        testID="carbon-shell-desktop"
        style={[styles.desktopRoot, { backgroundColor: palette.background }]}
      >
        <View
          testID="carbon-sidebar"
          style={[
            styles.sidebar,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderRightColor: palette.outlineVariant,
              padding: spacing.lg,
              gap: spacing.xl,
            },
          ]}
        >
          <View style={{ gap: spacing.lg }}>
            <View style={{ gap: spacing.xs }}>
              <Text style={[typography.heading, { color: palette.onSurface }]}>
                InnoSage Recorder
              </Text>
              <Text style={[typography.caption, { color: palette.onSurfaceVariant }]}>
                Web preview
              </Text>
            </View>
            <RootNavigation
              selected={selected}
              onSelect={onSelect}
              enabled={enabled}
              orientation="rail"
            />
          </View>
          <View
            style={[
              styles.sidebarFooter,
              { borderTopColor: palette.outlineVariant, paddingTop: spacing.md },
            ]}
          >
            <a className="carbon-about-link" href="./about/index.html">About Recorder</a>
          </View>
        </View>
        <View style={styles.mainColumn}>
          <AppHeader
            title={titles[selected]}
            libraryImport={selected === 'library' ? libraryImport : undefined}
          />
          <View style={styles.contentFrame}>{children}</View>
        </View>
      </View>
    );
  }

  return (
    <View
      testID="carbon-shell-mobile"
      style={[styles.mobileRoot, { backgroundColor: palette.background }]}
    >
      <View
        testID="carbon-identity-bar"
        style={[
          styles.identityBar,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderBottomColor: palette.outlineVariant,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.sm,
            gap: spacing.sm,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[typography.body, styles.identityName, { color: palette.onSurface }]}
        >
          InnoSage Recorder
        </Text>
        <a className="carbon-about-link" href="./about/index.html">About Recorder</a>
      </View>
      <AppHeader
        title={titles[selected]}
        libraryImport={selected === 'library' ? libraryImport : undefined}
      />
      <View style={styles.mobileContent}>{children}</View>
      <RootNavigation
        selected={selected}
        onSelect={onSelect}
        enabled={enabled}
        orientation="bar"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  desktopRoot: {
    flex: 1,
    flexDirection: 'row',
    width: '100%',
    minHeight: 0,
  },
  sidebar: {
    width: 240,
    flexShrink: 0,
    borderRightWidth: 1,
    justifyContent: 'space-between',
  },
  sidebarFooter: {
    borderTopWidth: 1,
  },
  mainColumn: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  contentFrame: {
    flex: 1,
    minHeight: 0,
    width: '100%',
    maxWidth: 840,
    alignSelf: 'center',
  },
  mobileRoot: {
    flex: 1,
    width: '100%',
    minHeight: 0,
  },
  identityBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
  },
  identityName: {
    fontWeight: '600',
    flexShrink: 1,
    minWidth: 0,
  },
  mobileContent: {
    flex: 1,
    minHeight: 0,
    width: '100%',
  },
});

import type { ReactNode } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppHeader } from './AppChrome';
import { useTheme } from './theme';
import { ReaderDock } from './ReaderDock';
import type { ReaderControls } from './reader-controls';

export type DetailShellProps = { title: string; onBack: () => void; backLabel: string; backDisabled?: boolean; compactBack?: boolean; quietTitle?: boolean; readerControls?: ReaderControls; children: ReactNode };
export function DetailShell({ children, readerControls, ...header }: DetailShellProps) {
  const { palette } = useTheme();
  return <SafeAreaView style={{ flex: 1, backgroundColor: palette.background }}>
    <AppHeader {...header} readerControls={readerControls} />
    {children}
    {readerControls?.bottom.length ? <ReaderDock commands={readerControls.bottom} label={readerControls.bottomLabel} /> : null}
  </SafeAreaView>;
}

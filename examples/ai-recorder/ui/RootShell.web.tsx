import { useEffect, useRef, type MouseEvent } from 'react';
import { useWindowDimensions } from 'react-native';
import type { LibraryImportAction } from '../libraryImport';
import { AppHeader, RootNavigation } from './AppChrome.web';
import { ActionButton } from './ActionButton';
import type { RootShellProps } from './RootShell';
import type { RootDestination } from './navigation';

const compactBreakpoint = 768;
const titles = { record: 'Record', library: 'Library', settings: 'Settings' } as const;

type Props = Omit<RootShellProps, 'libraryImport'> & {
  libraryImport?: LibraryImportAction;
  compactDetailBack?: { label: string; disabled: boolean; onPress(): void };
};

export function RootShell({ selected, onSelect, enabled, libraryImport, children, compactDetailBack }: Props) {
  const { width } = useWindowDimensions();
  const compact = width < compactBreakpoint;
  const activeImport = selected === 'library' && !compactDetailBack ? libraryImport : undefined;
  const menu = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  const previous = useRef(selected);
  const restoreMenu = useRef(true);

  useEffect(() => {
    if (!compact) drawer.current?.close();
  }, [compact]);
  useEffect(() => {
    if (previous.current !== selected) {
      previous.current = selected;
      main.current?.focus({ preventScroll: true });
    }
  }, [selected]);

  function openMenu() {
    if (!drawer.current || drawer.current.open) return;
    restoreMenu.current = true;
    drawer.current.showModal();
    drawerClose.current?.focus();
  }

  function closeMenu() { drawer.current?.close(); }
  function dismissOutside(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) closeMenu();
  }
  function choose(value: RootDestination) {
    restoreMenu.current = value === selected;
    closeMenu();
    onSelect(value);
  }
  const railContent = (chooseDestination: (value: RootDestination) => void) => <>
    <div className="recorder-navigation-group">
      <p className="recorder-navigation-label">Workspace</p>
      <RootNavigation selected={selected} onSelect={chooseDestination} enabled={enabled} orientation="rail" />
    </div>
    <div className="recorder-navigation-footer">
      <a className="carbon-about-link" href="./about/index.html">About Recorder</a>
      <span>This browser</span>
    </div>
  </>;
  return <div className="recorder-web-shell" data-testid={compact ? 'carbon-shell-mobile' : 'carbon-shell-desktop'}>
    <aside className="recorder-web-rail" data-testid="carbon-sidebar" aria-label="Recorder workspace">
      <div className="recorder-web-brand">
        <img src="./icons/recorder-pwa-any-192.png" width="32" height="32" alt="" />
        <span>Recorder</span>
      </div>
      {railContent(onSelect)}
    </aside>
    <div className="recorder-compact-bar" data-testid="carbon-identity-bar">
      <button className="recorder-icon-button" type="button" ref={menu} aria-label="Menu" aria-haspopup="dialog"
        aria-controls="recorder-workspace-menu" onClick={openMenu}>
        <span className="recorder-menu-glyph" aria-hidden="true"><i /><i /><i /></span>
      </button>
      {compactDetailBack ? <ActionButton title={compactDetailBack.label} icon="arrow_back" variant="text" fullWidth={false}
        onPress={compactDetailBack.onPress} disabled={compactDetailBack.disabled} />
        : selected === 'record' ? <span className="recorder-compact-title">Record</span>
        : selected === 'library' ? <span className="recorder-compact-title" aria-hidden="true">Library</span>
          : <h1 className="recorder-compact-title">{titles[selected]}</h1>}
      {activeImport ? <ActionButton title={activeImport.label} icon="download"
        variant="outlined" fullWidth={false} disabled={activeImport.disabled} onPress={activeImport.onPress} /> : null}
    </div>
    <dialog id="recorder-workspace-menu" className="recorder-web-drawer" ref={drawer}
      aria-label="Workspace menu" onClick={dismissOutside}
      onClose={() => { if (compact && restoreMenu.current) menu.current?.focus({ preventScroll: true }); }}>
      <div className="recorder-drawer-header">
        <div className="recorder-web-brand">
          <img src="./icons/recorder-pwa-any-192.png" width="32" height="32" alt="" />
          <span>Recorder</span>
        </div>
        <button className="recorder-icon-button" ref={drawerClose} type="button" aria-label="Close menu" onClick={closeMenu}>
          <span className="recorder-close-glyph" aria-hidden="true" />
        </button>
      </div>
      {railContent(choose)}
    </dialog>
    <main ref={main} tabIndex={-1} className="recorder-web-main" aria-label={titles[selected]}>
      {selected === 'library' ? children : selected === 'record'
        ? <div className="recorder-existing-content recorder-record">{children}</div> : <>
        <div className="recorder-wide-root-header"><AppHeader title={titles[selected]} /></div>
        <div className="recorder-existing-content">{children}</div>
      </>}
    </main>
  </div>;
}

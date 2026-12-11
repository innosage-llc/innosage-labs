import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { ActionButton } from './ActionButton';
import { ReaderHeaderActions } from './AppChrome.web';
import type { WebRecordingPresentation, RecordingPane } from './recording-workspace';

export function WebRecordingDetailShell({
  title, onBack, backLabel, backDisabled, workspaceHeader, children, readerControls,
}: Parameters<WebRecordingPresentation['renderDetail']>[0]) {
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const mainView = !!workspaceHeader;
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [title, mainView]);

  return <div className="recorder-detail-shell" data-testid="recorder-web-detail" aria-labelledby={headingId}>
    <div className="recorder-detail-scroll-header">
      <div className={'recorder-detail-back' + (!mainView ? ' recorder-detail-subview-back' : '')}>
        <ActionButton title={backLabel} icon="arrow_back" onPress={onBack} disabled={backDisabled} variant="text" fullWidth={false} />
      </div>
      <div className="recorder-detail-heading">
        {mainView ? <p className="recorder-detail-context">Recording</p> : null}
        {readerControls ? <div className="recorder-detail-tools"><ReaderHeaderActions {...readerControls} /></div> : null}
        {mainView ? <button type="button" className="recorder-icon-button recorder-detail-dismiss"
          disabled={backDisabled} aria-label={backLabel} onClick={onBack}>
          <span className="recorder-close-glyph" aria-hidden="true" />
        </button> : null}
        <h2 id={headingId} ref={heading} tabIndex={-1} className="recorder-detail-title" title={title}>{title}</h2>
        {workspaceHeader ? <p className="recorder-detail-meta">{workspaceHeader.metadata}</p> : null}
      </div>
      {workspaceHeader ? <>
        {workspaceHeader.player}
        <div className="recorder-detail-share">
          <ActionButton title={workspaceHeader.share.label} icon={workspaceHeader.share.icon ?? "share"}
            disabled={workspaceHeader.share.disabled} onPress={workspaceHeader.share.onPress} variant="outlined" fullWidth={false} />
        </div>
      </> : null}
    </div>
    <div className="recorder-detail-body">{children}</div>
  </div>;
}

export function WebRecordingTabs({ pane, summary, disabled, onSelect }: Parameters<WebRecordingPresentation['renderTabs']>[0]) {
  const tabs: { key: RecordingPane; label: string }[] = [{ key: 'transcript', label: 'Transcript' }];
  if (summary) tabs.push({ key: 'summary', label: 'Summary' });
  const focus = useRef(new Map<RecordingPane, HTMLButtonElement>());
  function handleKeys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next === -1 || disabled) return;
    event.preventDefault();
    onSelect(tabs[next].key);
    focus.current.get(tabs[next].key)?.focus();
  }
  return <div role="tablist" aria-label="Recording documents" className="recorder-detail-tabs">
    {tabs.map(({ key, label }, i) => <button key={key} type="button" role="tab" id={'recorder-tab-' + key}
      aria-controls="recorder-document-panel" aria-selected={pane === key} tabIndex={pane === key ? 0 : -1}
      disabled={disabled} onClick={() => onSelect(key)} onKeyDown={event => handleKeys(event, i)}
      ref={node => { if (node) focus.current.set(key, node); else focus.current.delete(key); }}>
      {label}
    </button>)}
  </div>;
}

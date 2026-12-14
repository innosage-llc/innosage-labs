import { useImperativeHandle, useMemo, useRef, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, FlatList } from 'react-native';
import type { AppHeaderProps } from './AppChrome';
import { ActionButton } from './ActionButton';
import { LibraryRecordingIcon } from './library-icons';
import type { CapturePhase } from './navigation';
import { RecorderGlyph } from './RecorderGlyph';
import { recordingDayLabel, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';
import { webLibraryItems, webLibraryMetadata, type WebLibraryItem } from './web-library-model';

export type WebLibraryHandle = { locateRecording(uri: string): boolean; focusRecording(uri: string): boolean; focusList(): void };
type Props = {
  ref: Ref<WebLibraryHandle>;
  recordings: readonly RecordingSummary[];
  status: 'loading' | 'ready' | 'error';
  phase: CapturePhase;
  highlightedUri?: string;
  selectedUri?: string;
  rowChangesBlocked: boolean;
  importAction?: AppHeaderProps['libraryImport'];
  onImportVideo(): void;
  onOpenRecording(uri: string): void;
  onRecord(): void;
  recordEnabled: boolean;
  onRetry(): void;
  detail?: ReactNode;
  notice?: ReactNode;
};

export function WebLibraryWorkspace({
  ref, recordings, status, phase, highlightedUri, selectedUri, rowChangesBlocked, importAction,
  onImportVideo, onOpenRecording, onRecord, recordEnabled, onRetry, detail, notice,
}: Props) {
  const { palette } = useTheme();
  const items = useMemo(() => webLibraryItems(recordings), [recordings]);
  const today = new Date();
  const list = useRef<FlatList<WebLibraryItem>>(null);
  const pane = useRef<HTMLElement>(null);
  const visibleUris = useRef(new Set<string>());
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: { item: WebLibraryItem }[] }) => {
    visibleUris.current = new Set(viewableItems.flatMap(({ item }) => item.kind === 'recording' ? [item.recording.uri] : []));
  }).current;
  const disabled = phase !== 'idle';
  const empty = status === 'ready' && items.length === 0;
  function scrollTo(uri: string) {
    const index = items.findIndex(item => item.kind === 'recording' && item.recording.uri === uri);
    if (index >= 0 && list.current) list.current.scrollToIndex({ index, animated: false, viewPosition: 0 });
  }
  useImperativeHandle(ref, () => ({
    locateRecording(uri) {
      if (visibleUris.current.has(uri)) return true;
      scrollTo(uri);
      return false;
    },
    focusList() { pane.current?.focus({ preventScroll: true }); },
    focusRecording(uri) {
      const row = rows.current.get(uri);
      if (row) {
        row.focus({ preventScroll: true });
        return document.activeElement === row;
      }
      scrollTo(uri);
      pane.current?.focus({ preventScroll: true });
      return false;
    },
  }));
  const importButton = importAction ? <ActionButton
    title={importAction.label}
    icon="download" onPress={importAction.onPress} disabled={importAction.disabled} fullWidth={false} variant="outlined"
  /> : null;
  const videoImport = <ActionButton title="Import video" variant="outlined" fullWidth={false}
    onPress={onImportVideo} disabled={disabled || rowChangesBlocked || !!importAction?.disabled} />;
  return <div data-testid="web-library-workspace" className={'recorder-library' + (detail ? ' recorder-library--detail' : '')}>
    <section ref={pane} tabIndex={-1} className="recorder-library-list" aria-labelledby="recorder-library-title">
      <header className="recorder-library-header" data-imports={!empty}>
        <h1 id="recorder-library-title">Library</h1>
        {!empty && <div className="recorder-library-imports"><div className="recorder-wide-root-header">{importButton}</div>{videoImport}</div>}
      </header>
      {notice ? <div className="recorder-library-notice">{notice}</div> : null}
      {status === 'loading' ? <div role="status" className="recorder-library-empty">
        <ActivityIndicator color={palette.primary} />
        <p>Opening this browser’s Library…</p>
      </div> : status === 'error' && !items.length ? <div role="status" className="recorder-library-empty">
        <h2>Could not open Library</h2>
        <p>Check this browser’s storage and try again.</p>
        <ActionButton title="Try again" onPress={onRetry} fullWidth={false} />
      </div> : empty ? <div className="recorder-library-empty-frame">
        <div className="recorder-library-empty">
          <span className="recorder-library-empty-icon" aria-hidden="true"><RecorderGlyph name="audio_file" /></span>
          <h2>No recordings yet</h2>
          <p>Record or import audio and video to keep in this browser.<br />You can make a smaller copy of a saved video.</p>
          <div className="recorder-library-empty-actions">
            <ActionButton title="Record audio" icon="mic" onPress={onRecord} disabled={!recordEnabled} variant="primary" fullWidth={false} />
            {importButton}
            {videoImport}
          </div>
        </div>
      </div> : <FlatList testID="web-library-scroll" style={{ flex: 1, minHeight: 0 }} ref={list} data={items}
        keyExtractor={item => item.key} extraData={selectedUri}
        contentContainerStyle={{ paddingBottom: 24 }}
        onViewableItemsChanged={onViewableItemsChanged}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
        }}
        renderItem={({ item }) => {
          if (item.kind === 'day') return <div className={'recorder-library-day' + (item.first ? ' recorder-library-day--first' : '')}>
            <h2>{recordingDayLabel(item.date, today)}</h2>
            {item.first ? <><span aria-hidden="true">Recorded / imported</span><span aria-hidden="true">Duration</span></> : null}
          </div>;
          const { uri, label } = item.recording;
          const { title, time, duration, imported } = webLibraryMetadata(item.recording);
          const origin = item.recording.smallerVideo ? 'Smaller copy' : imported ? 'Imported' : undefined;
          const selected = selectedUri === uri;
          const isBlocked = !selected && rowChangesBlocked;
          return <button type="button" ref={node => {
            if (node) rows.current.set(uri, node); else rows.current.delete(uri);
          }} className="recorder-library-row" data-testid="recorder-library-row"
            data-highlighted={highlightedUri === uri || undefined}
            aria-current={selected ? 'true' : undefined}
            aria-disabled={isBlocked || undefined} disabled={disabled}
            aria-label={[label, time && 'Recorded at ' + time, origin, duration && 'Duration ' + duration].filter(Boolean).join(', ')}
            onClick={() => { if (!isBlocked) onOpenRecording(uri); }}>
            <span className="recorder-library-recording" aria-hidden="true">
              <LibraryRecordingIcon video={!!item.recording.videoKind} /><span title={title}>{title}</span>
            </span>
            <span className="recorder-library-meta" aria-hidden="true">
              {time ? <><RecorderGlyph name="recording_clock" />{time}</> : origin}
            </span>
            <span className="recorder-library-meta" aria-hidden="true">
              {duration ? <><RecorderGlyph name="audio_note" />{duration}</> : null}
            </span>
          </button>;
        }}
      />}
    </section>
    {detail ? <section className="recorder-library-detail" aria-label="Recording detail">{detail}</section> : null}
  </div>;
}

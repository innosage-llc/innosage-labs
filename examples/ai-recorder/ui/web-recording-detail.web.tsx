import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { VideoSources } from '../meetingLibrary.web';
import { ActionButton } from './ActionButton';
import { ReaderHeaderActions } from './AppChrome.web';
import type { WebRecordingPresentation, RecordingPane } from './recording-workspace';

export function WebRecordingDetailShell({
  title, onBack, backLabel, backDisabled, workspaceHeader, children, readerControls, videoActions,
}: Parameters<WebRecordingPresentation['renderDetail']>[0] & { videoActions?: ReactNode }) {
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
          {videoActions}
        </div>
      </> : null}
    </div>
    <div className="recorder-detail-body">{children}</div>
  </div>;
}

export function WebRecordingTabs({ pane, summary, markers, disabled, onSelect }: Parameters<WebRecordingPresentation['renderTabs']>[0]) {
  const tabs: { key: RecordingPane; label: string }[] = [{ key: 'transcript', label: 'Transcript' }];
  if (summary) tabs.push({ key: 'summary', label: 'Summary' });
  if (markers) tabs.push({ key: 'markers', label: 'Markers' });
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

// Both captured videos include the mix for download. Only the Library audio
// element plays sound and owns the timeline, including transcript jumps.
function VideoFrame({ audio, source, label }: { audio: HTMLAudioElement; source: Blob; label: string }) {
  const frame = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const video = frame.current;
    if (!video || failed) return;
    if (!(source instanceof Blob) || !source.size) { setFailed(true); return; }
    let active = true;
    const url = URL.createObjectURL(source);
    const fail = () => { if (active) setFailed(true); };
    function sync() {
      if (!video || video.error || video.readyState < video.HAVE_METADATA) return;
      const playing = !audio.paused && !audio.ended && !audio.seeking && !audio.error &&
        audio.readyState >= audio.HAVE_FUTURE_DATA;
      if (!playing) video.pause();
      const time = Number.isFinite(video.duration) ? Math.min(audio.currentTime, video.duration) : audio.currentTime;
      // Keep small decode jitter from causing an endless series of seeks.
      if (Math.abs(video.currentTime - time) > (playing ? 0.12 : 0.01)) {
        try { video.currentTime = time; } catch { fail(); return; }
      }
      video.playbackRate = audio.playbackRate;
      if (playing && video.paused && time < video.duration) {
        void video.play().catch(error => { if (error.name !== 'AbortError') fail(); });
      }
    }
    const events = ['playing', 'pause', 'waiting', 'seeking', 'seeked', 'timeupdate', 'ended', 'ratechange', 'error'];
    events.forEach(event => audio.addEventListener(event, sync));
    video.muted = true;
    video.onvolumechange = () => { if (!video.muted) video.muted = true; };
    video.onloadedmetadata = () => video.videoWidth ? sync() : fail();
    video.onerror = fail;
    video.src = url;
    return () => {
      active = false;
      events.forEach(event => audio.removeEventListener(event, sync));
      video.onerror = video.onloadedmetadata = video.onvolumechange = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [audio, source, failed]);
  return failed ? <div role="status" className="recorder-video-error">
    {label} video unavailable. You can still play the audio or download the recording.
    <ActionButton title="Retry video" variant="outlined" fullWidth={false} onPress={() => setFailed(false)} />
  </div> : <video ref={frame} aria-label={label + ' video'} muted playsInline disablePictureInPicture disableRemotePlayback />;
}

export function WebVideoPreview({ audio, sources }: { audio: HTMLAudioElement; sources: VideoSources }) {
  const [screen, setScreen] = useState(false);
  const source = screen && sources.screen ? sources.screen : sources.camera;
  return <div className="recorder-video">
    {sources.screen && <div role="group" aria-label="Video source" className="recorder-video-source">
      <button type="button" aria-pressed={!screen} onClick={() => setScreen(false)}>Camera</button>
      <button type="button" aria-pressed={screen} onClick={() => setScreen(true)}>Screen</button>
    </div>}
    <VideoFrame key={screen ? 'screen' : 'camera'} audio={audio} source={source} label={screen ? 'Screen' : 'Camera'} />
  </div>;
}

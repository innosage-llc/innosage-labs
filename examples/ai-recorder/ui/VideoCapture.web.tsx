import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { videoSupported } from '../videoEncoding.web';
import { downloadVideos } from '../videoDownload.web';
import type { VideoSession } from '../videoSession.web';
import { RecordingTransport } from './RecordingTransport';
import { formatRecordingTime } from './recording-display';
import { useTheme } from './theme';

const paths = {
  screen: 'M4 4h16q2 0 2 2v11H2V6q0-2 2-2M12 17v4m-4 0h8',
  camera: 'M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M16 10l6-4v12l-6-4',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v4m-3 0h6',
  audio: 'M2 10v4M7 6v12M12 2v20M17 7v10M22 10v4',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v1',
  close: 'M6 6l12 12M6 18 18 6', change: 'M4 4v6h6M4 10a8 8 0 1 1 1 7',
  download: 'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  check: 'M3 12l6 6L21 6', warning: 'M12 4v10m0 5v1',
};
type Icon = keyof typeof paths;
function Glyph({ icon, off }: { icon: Icon; off?: boolean }) {
  return <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.85"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[icon]} />{off && <path d="M2 2l20 20" />}
  </svg>;
}

type Props = { session: VideoSession; changeMode: (video: boolean) => void };
export function ModeBar({ session: s, changeMode, video }: Props & { video: boolean }) {
  if (s.publisher) return null;
  const preview = video && s.stage === 'preview';
  return <div className="capture-bar">
    {!s.mobile && <div className="capture-modes" role="group" aria-label="Recording mode">
      <button aria-pressed={!video} onClick={() => changeMode(false)}><Glyph icon="audio" />Meeting audio</button>
      <button aria-pressed={video} onClick={() => changeMode(true)}><Glyph icon="camera" />Screen + camera</button>
    </div>}
    {preview ? <button className="capture-link" onClick={() => s.reset()}><Glyph icon="close" />Close preview</button>
      : <span className="capture-local"><Glyph icon="lock" />Saved in this browser</span>}
  </div>;
}

function Row({ icon, title, detail, children }: { icon: Icon; title: string; detail: string; children?: ReactNode }) {
  return <div className="capture-row">
    <span className="capture-icon"><Glyph icon={icon} /></span>
    <div><strong>{title}</strong><p>{detail}</p></div>{children}
  </div>;
}

function AudioToggle({ s }: { s: VideoSession }) {
  return <button className="capture-switch" role="switch" aria-label="Share system audio"
    aria-checked={s.systemAudio} disabled={s.busy} onClick={() => s.toggleAudio()}>
    {s.systemAudio ? 'On' : 'Off'}<span />
  </button>;
}

function Setup({ s }: { s: VideoSession }) {
  const supported = videoSupported(s.mobile);
  return <div className="capture-setup">
    <h1>{s.mobile ? 'Record with your camera' : 'Record your screen and camera'}</h1>
    <p>{s.mobile ? 'The microphone starts on. Turn the camera on when you’re ready.'
      : 'You’ll see both views and choose your devices before recording starts.'}</p>
    <div className="capture-card">
      {!s.mobile && <Row icon="screen" title="Screen" detail="Choose a screen, window or tab in your browser." />}
      <Row icon="camera" title="Camera and microphone" detail={s.mobile
        ? 'Allow microphone access. The camera stays off until you turn it on.'
        : 'Allow access to preview your camera and check your mic.'} />
      {!s.mobile && <Row icon="audio" title="Share system audio" detail={s.systemAudio
        ? 'Include app sounds and notifications. Enable audio in the browser prompt.' : 'Only your microphone will record sound.'}>
        <AudioToggle s={s} />
      </Row>}
    </div>
    {supported ? <div className="capture-actions">
      <button className="primary" disabled={s.busy} onClick={() => void s.choose()}>
        <Glyph icon={s.mobile ? 'camera' : 'screen'} />{s.busy ? 'Opening preview…' : s.mobile ? 'Preview camera' : 'Choose screen'}
      </button>
      <span><Glyph icon="lock" />Nothing records until you select Start recording.</span>
    </div> : <p role="alert">Video capture is unavailable here. Use a supported browser on a secure connection.</p>}
  </div>;
}

function Preview({ track, label, children }: { track?: MediaStreamTrack; label: string; children: ReactNode }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video || !track) return;
    video.srcObject = new MediaStream([track]);
    return () => { video.srcObject = null; };
  }, [track]);
  return <div className="capture-image">{track
    ? <video ref={ref} aria-label={label} autoPlay muted playsInline /> : <div role="status">{children}</div>}</div>;
}

function Level({ track }: { track?: MediaStreamTrack }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!track || !ctx) return;
    const context = new AudioContext();
    const input = context.createMediaStreamSource(new MediaStream([track]));
    const meter = context.createAnalyser();
    meter.fftSize = 256;
    input.connect(meter);
    const samples = new Uint8Array(meter.frequencyBinCount);
    const timer = setInterval(() => {
      meter.getByteTimeDomainData(samples);
      ctx.clearRect(0, 0, 60, 20);
      ctx.fillStyle = getComputedStyle(ctx.canvas).color;
      for (let x = 0; x < 60; x += 4) {
        const h = Math.min(20, Math.abs(samples[x * 2] - 128) + 2);
        ctx.fillRect(x, 10 - h / 2, 2, h);
      }
    }, 100);
    return () => { clearInterval(timer); input.disconnect(); void context.close(); };
  }, [track]);
  return track && <canvas width={60} height={20} aria-hidden="true" ref={ref} />;
}

function Device({ s, kind }: { s: VideoSession; kind: 'mic' | 'camera' }) {
  const track = s[kind];
  const label = kind === 'mic' ? 'Microphone' : 'Camera';
  const devices = s.devices.filter(d => d.deviceId && d.kind === (kind === 'mic' ? 'audioinput' : 'videoinput'));
  const id = track?.getSettings().deviceId ?? '';
  const listed = devices.some(d => d.deviceId === id);
  return <label className="capture-device">
    <span>{label}{kind === 'mic' && <Level track={track} />}</span>
    <span><Glyph icon={kind} />
      <select aria-label={label} disabled={s.busy || !devices.length} value={id}
        onChange={e => void s.input(kind, e.target.value)}>
        {!listed && <option value={id} disabled>{track ? track.label || 'Browser default' : 'Select a device'}</option>}
        {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || label + ' ' + (i + 1)}</option>)}
      </select>
    </span>
  </label>;
}

function Clock({ s }: { s: VideoSession }) {
  const [, update] = useState(0);
  useEffect(() => {
    if (s.stage !== 'live') return;
    const timer = setInterval(() => update(n => n + 1), 250);
    return () => clearInterval(timer);
  }, [s.stage]);
  return <span className={'capture-clock' + (s.stage === 'live' ? ' running' : '')}>
    {s.stage === 'live' ? 'REC' : 'Paused'} {formatRecordingTime(s.elapsed / 1000).padStart(5, '0')}
  </span>;
}

function InputAction({ s, kind }: { s: VideoSession; kind: 'mic' | 'camera' }) {
  const camera = kind === 'camera';
  const on = !!s[kind];
  const text = camera
    ? s.active ? on ? 'Pause camera' : 'Resume camera' : on ? 'Turn camera off' : 'Open camera'
    : on ? 'Mute mic' : 'Unmute mic';
  return <button className="capture-input" aria-label={text} disabled={!s.canToggle(kind)} onClick={() => void s.input(kind)}>
    {s.mobile && <Glyph icon={kind} off={!on} />}{text}
    {s.mobile && <small>{camera ? 'Camera' : 'Mic'} {camera && s.openingCamera ? 'opening' : on ? 'on' : 'off'}</small>}
  </button>;
}

function Transport({ s }: { s: VideoSession }) {
  return <div className="capture-transport">
    <RecordingTransport videoSurface={s.mobile ? 'camera' : 'workspace'} phase={s.active ? 'recording' : 'idle'} unavailable={!s.active && !s.ready}
      onPress={() => s.active ? void s.stop() : s.start()} />
    <strong aria-hidden="true">{s.active ? 'Stop & save' : 'Start recording'}</strong>
  </div>;
}

function Camera({ s }: { s: VideoSession }) {
  const stopped = s.stage === 'lost';
  if (s.openingCamera) return <Preview label="Camera preview">
    <Glyph icon="camera" />
    <strong>Opening camera…</strong>
    <span>{s.active
      ? (s.mic ? 'Your mic is still recording. ' : 'Your mic is muted. ') + 'Video resumes when the camera opens.'
      : 'Waiting for the camera.'}</span>
  </Preview>;
  return <Preview track={s.camera} label="Camera preview">
    <Glyph icon="camera" off />
    <strong>{s.releasing ? 'Stopping camera…' : stopped || (!s.active && s.mobile) ? 'Camera off' : !s.active ? 'Camera unavailable' : 'Camera paused'}</strong>
    <span>{s.releasing ? 'Recording is paused.' : stopped ? 'Resume when ready.'
      : !s.active && s.mobile ? (s.mic ? 'Record with sound and a black picture, or turn on the camera.'
        : 'Turn on the camera or mic to record.')
      : !s.active ? 'Choose a camera.' : s.mobile
      ? (s.mic ? 'Your mic is still recording. ' : 'Your mic is muted. ') + 'This part of the video will be black.'
      : 'The camera track is black.'}</span>
  </Preview>;
}

function Phone({ s }: { s: VideoSession }) {
  return <div className="capture-phone">
    <h1>Camera</h1><Camera s={s} />
    {s.active ? <Clock s={s} /> : <div className="capture-phone-setup">
      <span>Camera preview · Not recording</span>
      <Device s={s} kind="camera" /><Device s={s} kind="mic" />
    </div>}
    <div className="capture-controls">
      <InputAction kind="camera" s={s} />
      <Transport s={s} /><InputAction kind="mic" s={s} />
    </div>
  </div>;
}

function DualPreview({ s }: { s: VideoSession }) {
  const lost = s.stage === 'lost';
  const live = s.stage === 'live';
  const audio = s.sound ? s.mic ? 'Microphone and system audio.' : 'Only system audio is being recorded.'
    : s.mic ? 'Microphone only.' : 'No sound is being recorded.';
  return <>
    <div className="capture-pictures">
      <section>
        <h2><Glyph icon="screen" />Screen<small>{lost ? 'Sharing ended' : live ? 'Recording' : 'Preview'}</small></h2>
        <Preview track={s.screen} label="Screen preview">
          <Glyph icon="screen" /><strong>Screen sharing ended</strong>
          <span>{s.releasing ? 'Recording is paused.' : 'Recording is paused. Both pictures and all sound are off.'}</span>
        </Preview>
        <div className="capture-line">
          <Glyph icon="screen" /><div>
            <strong>{!s.active ? 'Share system audio' : lost ? 'System audio paused' : s.sound ? 'System audio on' : 'System audio off'}</strong>
            {live && <Level track={s.sound} />}
            <p>{!s.active ? s.systemAudio ? 'Includes sounds from other apps and notifications.' : 'Only your microphone will record sound.'
              : lost ? 'Share again to continue this recording.' : s.sound ? s.mic ? 'Sound from the shared screen is recording.'
              : 'Your mic is muted. Shared sound is still recording.' : audio}</p>
          </div>
          {!s.active ? <AudioToggle s={s} /> : lost
            ? <button disabled={s.busy} onClick={() => void s.choose()}>Share screen again</button>
            : <button onClick={() => s.interrupt()}><Glyph icon="close" />Stop sharing</button>}
        </div>
      </section>
      <section>
        <h2><Glyph icon="camera" />Camera<small>{s.openingCamera ? 'Opening' : s.active && !s.camera ? 'Paused' : live ? 'Recording' : 'Preview'}</small></h2>
        <Camera s={s} />
        {s.active ? <>
          <div className="capture-line">
            <Glyph icon="camera" /><div><strong>{s.releasing ? 'Stopping camera…' : s.openingCamera ? 'Opening camera…' : s.camera ? 'Camera on' : lost ? 'Camera off' : 'Camera paused'}</strong>
              <p>{lost ? 'Paused' : s.openingCamera ? 'Starting' : s.camera ? 'Recording' : 'Black video'}</p></div>
            {!lost && <InputAction s={s} kind="camera" />}
          </div>
          <div className="capture-line">
            <Glyph icon="mic" /><div><strong>{s.mic ? 'Microphone' : lost ? 'Mic off' : 'Mic muted'}</strong>
              <p>{lost ? 'Paused' : s.mic ? <Level track={s.mic} /> : 'No mic audio'}</p></div>
            {!lost && <InputAction s={s} kind="mic" />}
          </div>
        </> : <>
          <Device s={s} kind="camera" /><Device s={s} kind="mic" />
          <button className="capture-link capture-change" disabled={s.busy} onClick={() => void s.choose()}>
            <Glyph icon="change" />Change shared screen
          </button>
        </>}
      </section>
    </div>
    <div className="capture-controls">
      <div role="status"><strong>{!s.active ? 'Preview' : lost ? 'Recording paused' : s.camera ? 'Screen and camera' : 'Screen still recording'}</strong>
        <p>{!s.active ? 'Check both views before you start.' : lost ? 'Keep this take or share your screen again.' : audio}</p>
      </div>
      <Transport s={s} />
      <span className="capture-local"><Glyph icon={s.active ? 'screen' : 'lock'} />{s.active ? 'Keep this tab open' : 'Saved in this browser'}</span>
    </div>
  </>;
}
function ShareDecision({ s }: { s: VideoSession }) {
  const missing = s.stage === 'silent';
  return <div className="capture-result">
    {s.active && <Clock s={s} />}
    <h1>{missing ? 'System audio wasn’t shared' : 'Screen ready to resume'}</h1>
    <p>{missing ? 'Your browser shared the picture without sound. Try a different screen or tab, or continue without system audio.'
      : 'Recording is still paused. Your camera stays black and your mic stays muted until you turn them on.'}</p>
    <div className="capture-card">
      <Row icon="screen" title="Screen" detail="Connected" />
      <Row icon="camera" title="Camera and mic" detail={s.active ? 'Paused' : 'Ready'} />
      <Row icon="audio" title="System audio" detail={missing ? 'Not shared' : s.sound ? 'Ready' : 'Off'} />
    </div>
    <div className="capture-actions">
      {missing ? <>
        <button disabled={s.busy} onClick={() => void s.choose()}>Try sharing again</button>
        <button disabled={s.busy} onClick={() => s.toggleAudio()}>Continue without system audio</button>
      </> : <button className="primary" disabled={s.busy} onClick={() => void s.resume()}>Resume screen</button>}
      {s.active ? <button onClick={() => void s.stop()}>Stop &amp; save</button>
        : <button className="capture-link" onClick={() => s.reset()}>Back to setup</button>}
    </div>
  </div>;
}

function Result({ s }: { s: VideoSession }) {
  const [download, setDownload] = useState<'idle' | 'working' | 'failed' | 'started'>('idle');
  const saved = s.stage === 'saved';
  const broken = s.stage === 'incomplete';
  const take = s.take;
  function backup() {
    if (!take) return;
    setDownload('working');
    void downloadVideos(s.name, take.videos, broken ? take.audio : undefined)
      .then(started => setDownload(started ? 'started' : 'idle'), () => setDownload('failed'));
  }
  const status = saved ? 'Saved' : 'Pending';
  return <div className="capture-result">
    <span className={'capture-icon ' + (saved ? 'success' : 'failure')}><Glyph icon={saved ? 'check' : 'warning'} /></span>
    <h1>{saved ? 'Recording saved' : broken ? 'Recording interrupted' : s.error}</h1>
    <p>{saved ? s.mobile ? 'Your video is saved in this browser.' : 'Screen and camera are saved together in this browser.'
      : broken ? 'The browser stopped encoding. Any available files may be incomplete.'
      : 'Keep this tab open. Free up space and try again, or download a backup.'}</p>
    {!broken && <div className="capture-card">
      {!s.mobile && <Row icon="screen" title="Screen" detail="Shared display"><span>{status}</span></Row>}
      <Row icon="camera" title="Camera" detail={s.mobile ? 'Camera video' : 'Separate video track'}><span>{status}</span></Row>
    </div>}
    <div className="capture-actions">
      {saved ? <button className="primary" onClick={() => s.reset()}><Glyph icon="camera" />New recording</button>
        : !broken && <button className="primary" onClick={() => void s.save()}>Retry save</button>}
      {take && <button disabled={download === 'working'} onClick={backup}><Glyph icon="download" />
        {download === 'working' ? 'Preparing…' : !saved ? 'Download backup' : s.mobile ? 'Download video' : 'Download both'}
      </button>}
      {!saved && (download === 'started' || broken) && <button onClick={() => s.acknowledgeBackup()}>
        {broken ? 'Discard incomplete take' : 'I saved my copy'}
      </button>}
    </div>
    {download === 'failed' && <p role="alert">Could not download. Check free space and try again.</p>}
    {!saved && download === 'started' && <p role="status">Check that your backup finished before leaving this page.</p>}
  </div>;
}

export function VideoCapture({ session: s, changeMode }: Props) {
  const { palette } = useTheme();
  const root = useRef<HTMLDivElement>(null);
  const result = ['saved', 'failed', 'incomplete'].includes(s.stage);
  const decision = s.stage === 'ready' || s.stage === 'silent';
  const preview = s.stage === 'preview';
  useEffect(() => {
    if (!preview) return;
    const update = () => { void s.listDevices(); };
    navigator.mediaDevices.addEventListener('devicechange', update);
    return () => navigator.mediaDevices.removeEventListener('devicechange', update);
  }, [s, preview]);
  useEffect(() => {
    const heading = root.current?.querySelector('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    root.current?.scrollTo(0, 0);
    const title = document.title;
    document.title = (heading.textContent || 'Record') + ' · InnoSage Recorder';
    return () => { document.title = title; };
  }, [s.stage]);
  return <div className={'capture-view ' + (s.stage === 'live' ? 'is-live' : '')}
    ref={root} style={{ '--success': palette.success, '--live': palette.onLiveContainer,
      '--live-bg': palette.liveContainer, '--error': palette.error } as CSSProperties}>
    <div className="capture-inner">
      {(s.stage === 'setup' || preview) && <ModeBar session={s} changeMode={changeMode} video />}
      {s.error && !result && <p role="alert">{s.error}</p>}
      {s.stage === 'setup' ? <Setup s={s} />
        : s.stage === 'saving' ? <h1 className="capture-result" role="status">Saving recording…</h1>
        : result ? <Result s={s} />
        : decision ? <ShareDecision s={s} />
        : s.mobile ? <Phone s={s} /> : <>
          {preview ? <h1 className="capture-visually-hidden">Preview screen and camera</h1>
            : <div className="capture-bar">
              <h1><Glyph icon="camera" />Screen + camera</h1><Clock s={s} />
            </div>}
          <DualPreview s={s} />
        </>}
    </div>
  </div>;
}

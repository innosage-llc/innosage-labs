import { useEffect, useId, useRef, useState } from 'react';
import { createSmallerVideo, SmallerVideoError, type VideoProfile } from '../smallerVideo.web';
import { saveVideoItem } from '../meetingLibrary.web';
import { ActionButton } from './ActionButton';

export function videoSize(bytes: number) {
  return bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : Math.ceil(bytes / 1000) + ' KB';
}

export function VideoPreview({ file, player }: { file: Blob; player: React.RefObject<HTMLVideoElement | null> }) {
  useEffect(() => {
    const video = player.current!;
    const url = URL.createObjectURL(file);
    video.src = url;
    return () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [file, player]);
  return <video ref={player} aria-label="Video preview" controls playsInline preload="metadata" />;
}

export function SmallerVideo({ source, sourceUri, title, duration, cameraOnly, disabled, pause, onBusy, onSaved }: {
  source: Blob; sourceUri: string; title: string; duration?: number; cameraOnly?: boolean; disabled?: boolean; pause(): void;
  onBusy(value: boolean): void; onSaved(uri: string): Promise<void>;
}) {
  const [profile, setProfile] = useState<VideoProfile>('balanced');
  const [percent, setPercent] = useState<number>();
  const [error, setError] = useState('');
  const job = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => () => {
    job.current?.abort();
    job.current = null;
  }, [source]);
  async function generate() {
    if (job.current || disabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    job.current = controller;
    onBusy(true);
    setError('');
    setPercent(0);
    let saving = false;
    try {
      const file = await createSmallerVideo(source, signal, fraction => {
        if (!signal.aborted) setPercent(Math.floor(fraction * 100));
      }, profile);
      signal.throwIfAborted();
      saving = true;
      setPercent(100);
      const label = title.replace(/\.[^.]+$/, '') + '-smaller.mp4';
      const uri = await saveVideoItem(label, file, duration ? Math.round(duration * 1000) : undefined, signal, source.size, sourceUri);
      dialog.current?.close();
      await onSaved(uri);
    } catch (e) {
      if (!signal.aborted) setError(e instanceof SmallerVideoError || (saving && e instanceof Error) ? e.message :
        'Could not convert this file. Try an MP4 with H.264 video and AAC audio in desktop Chrome.');
    } finally {
      if (job.current === controller) {
        job.current = null;
        setPercent(undefined);
        onBusy(false);
      }
    }
  }
  return <>
    <ActionButton title="Smaller video" variant="outlined" fullWidth={false} disabled={disabled}
      onPress={() => { pause(); setError(''); dialog.current?.showModal(); }} />
    <dialog ref={dialog} className="recorder-smaller-dialog" aria-labelledby={heading}
      onCancel={event => { if (job.current) { event.preventDefault(); job.current.abort(); } }}>
      <div className="recorder-smaller-video">
        <h2 id={heading}>Create a smaller video</h2>
        <span>{cameraOnly ? 'Camera only' : 'Original'} · {videoSize(source.size)}</span>
        <span>The new MP4 will appear as a separate recording in your Library. The original stays unchanged.</span>
        {percent !== undefined ? <>
          <progress aria-label="Video conversion" value={percent} max={100} />
          <span role="status">{percent === 100 ? 'Saving to Library…' : 'Creating smaller video · ' + percent + '%'}</span>
          <span>Keep this tab open. Processing stays on this device.</span>
          <ActionButton title="Cancel conversion" variant="outlined" disabled={percent === 100} onPress={() => job.current?.abort()} />
        </> : <>
          <label className="recorder-video-profile">Video quality
            <select value={profile} disabled={disabled} onChange={e => {
              setProfile(e.currentTarget.value as VideoProfile);
              setError('');
            }}>
              <option value="detail">Higher detail</option>
              <option value="balanced">Balanced</option>
              <option value="small">Smaller file</option>
            </select>
          </label>
          <span>{profile === 'small' ? 'Reduces fine detail to save more space.' :
            profile === 'detail' ? 'Preserves more detail in a larger file.' : 'Keeps the full duration and resolution.'}
            {' '}Processed on this device.</span>
          {error && <div role="alert">{error}</div>}
          <ActionButton title="Create smaller video" variant="primary" disabled={disabled} onPress={() => { void generate(); }} />
          <ActionButton title="Cancel" variant="text" onPress={() => dialog.current?.close()} />
        </>}
      </div>
    </dialog>
  </>;
}

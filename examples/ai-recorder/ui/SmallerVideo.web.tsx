import { useEffect, useRef, useState } from 'react';
import { createSmallerVideo, SmallerVideoError, type VideoProfile } from '../smallerVideo.web';
import { downloadSelection } from '../videoDownload.web';
import { ActionButton } from './ActionButton';
import type { SmallerVideoProps } from './SmallerVideo';

function size(bytes: number) {
  return bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : Math.ceil(bytes / 1000) + ' KB';
}

function Preview({ file }: { file: Blob }) {
  const player = useRef<HTMLVideoElement>(null);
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
  }, [file]);
  return <video ref={player} aria-label="Video preview" controls playsInline preload="metadata" />;
}

export function SmallerVideo({ source, result, disabled, onChange, onBusy, filename }: SmallerVideoProps) {
  const [profile, setProfile] = useState<VideoProfile>('balanced');
  const [percent, setPercent] = useState<number>();
  const [error, setError] = useState('');
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => {
    job.current?.abort();
    job.current = null;
  }, [source]);
  async function generate() {
    if (job.current || disabled) return;
    const controller = new AbortController();
    job.current = controller;
    onBusy?.(true);
    setError('');
    setPercent(0);
    try {
      const file = await createSmallerVideo(source, controller.signal, fraction => {
        if (!controller.signal.aborted) setPercent(Math.floor(fraction * 100));
      }, profile);
      if (!controller.signal.aborted) onChange(file);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof SmallerVideoError ? e.message :
        'Could not convert this file. Try an MP4 with H.264 video and AAC audio in desktop Chrome.');
    } finally {
      if (job.current === controller) {
        job.current = null;
        setPercent(undefined);
        onBusy?.(false);
      }
    }
  }
  return <div className="recorder-smaller-video">
    <div role="status">{result
      ? size(source.size) + ' → ' + size(result.size) + ' · ' + Math.round((1 - result.size / source.size) * 100) + '% smaller'
      : (filename ? 'Original saved in this browser · ' : 'Original · ') + size(source.size)}</div>
    {(filename || result) && <Preview file={result ?? source} />}
    {result ? <>
      <span>{filename ? 'Download this copy before leaving. The original stays in your Library.' :
        'Check the picture and sound before sharing.'}</span>
      {filename ? <ActionButton title="Download smaller MP4" variant="primary" icon="download" onPress={() => {
        const name = filename.replace(/\.[^.]+$/, '') + '-smaller.mp4';
        void downloadSelection(name, [[name, result]]).catch(() => setError('Download failed. Please try again.'));
      }} /> : null}
      <ActionButton title={filename ? 'Back to original' : 'Use original video'} variant="outlined"
        disabled={disabled} onPress={() => { setError(''); onChange(); }} />
    </> : percent !== undefined ? <>
      <progress aria-label="Video conversion" value={percent} max={100} />
      <span role="status">Creating smaller video · {percent}%</span>
      <span>Keep this tab open. Processing stays on this device.</span>
      <ActionButton title="Cancel conversion" variant="outlined" onPress={() => job.current?.abort()} />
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
      <ActionButton title="Create smaller video" variant={filename ? 'primary' : 'tonal'} disabled={disabled}
        onPress={() => { void generate(); }} />
    </>}
    {error && <div role="alert">{error}</div>}
  </div>;
}

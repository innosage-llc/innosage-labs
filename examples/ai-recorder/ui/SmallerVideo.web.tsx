import { useEffect, useRef, useState } from 'react';
import { createSmallerVideo, SmallerVideoError } from '../smallerVideo.web';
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
      });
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
    {filename && <strong>{filename}</strong>}
    <div role="status">{result
      ? size(source.size) + ' → ' + size(result.size) + ' · ' + Math.round((1 - result.size / source.size) * 100) + '% smaller'
      : 'Original · ' + size(source.size)}</div>
    {(filename || result) && <Preview file={result ?? source} />}
    {result ? <>
      <span>Check the picture and sound before sharing.</span>
      {filename ? <ActionButton title="Download smaller MP4" variant="primary" icon="download" onPress={() => {
        const name = filename.replace(/\.[^.]+$/, '') + '-smaller.mp4';
        void downloadSelection(name, [[name, result]]).catch(() => setError('Download failed. Please try again.'));
      }} /> : <ActionButton title="Use original video" variant="outlined" disabled={disabled} onPress={() => onChange()} />}
    </> : percent !== undefined ? <>
      <progress aria-label="Video conversion" value={percent} max={100} />
      <span role="status">Creating smaller video · {percent}%</span>
      <span>Keep this tab open. Processing stays on this device.</span>
      <ActionButton title="Cancel conversion" variant="outlined" onPress={() => job.current?.abort()} />
    </> : <>
      <span>Keep the full recording and resolution. Picture and sound quality may change slightly.</span>
      {filename && <span>Processed on this device. Closing this window clears the preview and copy.</span>}
      <ActionButton title="Create smaller video" variant={filename ? 'primary' : 'tonal'} disabled={disabled}
        onPress={() => { void generate(); }} />
    </>}
    {error && <div role="alert">{error}</div>}
  </div>;
}

// A file handle stays local to this dialog. Import audio remains the separate
// persistent Library path for speech, including on devices with limited storage.
export function ImportVideo({ disabled }: { disabled: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File>();
  const [result, setResult] = useState<Blob>();
  function pick() {
    if (disabled || !dialog.current) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm';
    input.onchange = () => {
      const selected = input.files?.[0];
      if (!selected || !dialog.current) return;
      setFile(selected);
      dialog.current.showModal();
    };
    input.click();
  }
  return <>
    <ActionButton title="Import video" variant="outlined" disabled={disabled} fullWidth={false} onPress={pick} />
    <dialog className="recorder-video-dialog" ref={dialog} aria-label="Smaller video"
      onClose={() => { setFile(undefined); setResult(undefined); }}>
      <header>
        <h2>Smaller video</h2>
        <ActionButton title="Close" variant="text" fullWidth={false} onPress={() => dialog.current?.close()} />
      </header>
      {file && <SmallerVideo source={file} filename={file.name} result={result} onChange={setResult} />}
    </dialog>
  </>;
}

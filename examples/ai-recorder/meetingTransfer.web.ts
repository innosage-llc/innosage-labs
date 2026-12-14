import { recorderDatabase, transaction } from './browserDatabase.web';
import { canUseSavedAudio, fileNameFromURI, readMeetingEntry } from './meetingLibrary.web';
import { openRecordingFile } from './recorderFiles.web';
import { downloadSelection } from './videoDownload.web';
import type { Asset, Source } from './meetingPackage';

export async function openMedia(source: Source) {
  const uri = source.uri!;
  const recording = await openRecordingFile(uri);
  const entry = await readMeetingEntry(uri, { playback: true });
  const { name, content, videos } = entry;
  const assets: Asset[] = [];
  for (const kind of ['screen', 'camera'] as const) {
    const blob = videos?.[kind];
    if (!blob?.size) continue;
    assets.push({ kind, blob, name: kind + (blob.type.startsWith('video/mp4') ? '.mp4' : blob.type === 'video/quicktime' ? '.mov' : '.webm'),
      label: (kind === 'screen' ? 'Screen' : 'Camera') + ' · includes audio', bytes: blob.size });
  }
  if (canUseSavedAudio(entry)) assets.push({ kind: 'audio', name: 'audio.' + name.split('.').pop(), label: 'Audio',
    blob: content, bytes: content.size });
  if (!assets.length) throw Error();
  return { recording, owner: name, assets };
}

async function checkOwner(name: string) {
  if (await transaction('files', 'readonly', store => store.getKey(name)) !== name) throw Error('Recording removed');
}

export function watchMeeting(source: Source, invalidate: () => void) {
  const name = fileNameFromURI(source.uri!);
  let active = true;
  const check = () => { void checkOwner(name).catch(() => { if (active) invalidate(); }); };
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel('recorder-local-deletions');
    channel.onmessage = event => { if (event.data === name) check(); };
  } catch { /* Older browsers recheck on focus and every handoff. */ }
  window.addEventListener('focus', check);
  check();
  return () => { active = false; channel?.close(); window.removeEventListener('focus', check); };
}

export function copyGuide(text: string) { return navigator.clipboard.writeText(text); }

export async function frame(asset: Asset, seconds: number) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(asset.blob!);
  video.muted = true;
  video.playsInline = true;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(Error()), 12000);
      video.onerror = () => reject(Error());
      video.onloadeddata = () => {
        if (!seconds) resolve();
        else video.currentTime = seconds;
      };
      video.onseeked = () => Math.abs(video.currentTime - seconds) < 0.25 ? resolve() : reject(Error());
      video.src = url;
      video.load();
    });
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  } finally {
    clearTimeout(timeout);
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

// Start the handoff inside the readonly transaction. An overlapping deletion
// either committed before getKey or must wait until this synchronous callback returns.
// The system chooser can then stay open without holding a database lock.
async function withOwner(name: string, start: () => void | Promise<void>) {
  const db = await recorderDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readonly');
    const read = tx.objectStore('files').getKey(name);
    tx.onabort = () => reject(tx.error ?? Error('Recording unavailable'));
    read.onsuccess = () => {
      if (read.result !== name) return reject(Error('Recording removed'));
      try { resolve(start()); } catch (error) { reject(error); }
    };
  });
}

export async function deliver(owner: string, assets: Asset[], save: boolean) {
  await checkOwner(owner);
  const files = assets.map(a => {
    const type = a.blob?.type.split(';')[0] || (a.jpeg ? 'image/jpeg' : a.kind === 'srt' ? 'application/x-subrip' : 'text/plain');
    const bytes = a.blob ?? (a.jpeg ? Uint8Array.from(atob(a.jpeg), c => c.charCodeAt(0)) : a.text!);
    return new File([bytes], a.name, { type });
  });
  if (save) return downloadSelection('meeting', files.map(file => [file.name, file]), start => withOwner(owner, start));
  if (!navigator.canShare?.({ files })) throw Error();
  await withOwner(owner, () => navigator.share({ files }));
}

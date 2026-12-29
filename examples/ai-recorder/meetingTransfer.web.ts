import { canUseSavedAudio, fileNameFromURI } from './meetingLibrary.web';
import { openRecordingSource } from './recorderFiles.web';
import { downloadSelection } from './videoDownload.web';
import type { Asset, Source } from './meetingPackage';

export async function openMedia(source: Source) {
  const uri = source.uri!;
  const scope = source.web;
  if (!scope || !uri || fileNameFromURI(uri) !== scope.id) throw new Error('Unknown session.');
  await scope.handoff(() => {});
  // The first take shares its ID with the Library owner. Its playback
  // derivative can contain every session, including unselected speech.
  const { recording, entry } = await openRecordingSource(uri, scope.owner);
  if (entry.name !== scope.id || entry.parent !== (scope.id === scope.owner ? undefined : scope.owner)) {
    throw new Error('Session changed.');
  }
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
  return { recording, owner: scope.owner, assets };
}

// Check the owner and selected logical ID together, including sources kept
// under a scoped key. The player also checks on focus and before all releases.
export function watchMeeting(source: Source, invalidate: () => void) {
  const scope = source.web;
  if (!scope) { invalidate(); return () => {}; }
  let active = true;
  const check = () => {
    void scope.handoff(() => {}).catch(() => { if (active) invalidate(); });
  };
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel('recorder-local-deletions');
    channel.onmessage = event => { if (event.data === scope.owner || event.data === scope.id) check(); };
  } catch { /* Recheck before delivery even with no notifications. */ }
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

export async function deliver(owner: string, assets: Asset[], save: boolean, scope?: Source['web']) {
  if (!scope || scope.owner !== owner) throw new Error('Unknown session.');
  await scope.handoff(() => {});
  const files = assets.map(a => {
    const type = a.blob?.type.split(';')[0] || (a.jpeg ? 'image/jpeg' : a.kind === 'srt' ? 'application/x-subrip' : 'text/plain');
    const bytes = a.blob ?? (a.jpeg ? Uint8Array.from(atob(a.jpeg), c => c.charCodeAt(0)) : a.text!);
    return new File([bytes], a.name, { type });
  });
  if (save) return downloadSelection('meeting', files.map(file => [file.name, file]), scope.handoff);
  if (!navigator.canShare?.({ files })) throw Error();
  await scope.handoff(() => navigator.share({ files }));
}

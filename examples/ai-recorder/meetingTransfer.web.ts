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

// loadeddata/seeked can fire before the browser paints the requested
// picture. Decode the source sample on its own clock, as in the joiner.
// A paused camera may genuinely be black. Never search for a brighter frame.
export async function frame(asset: Asset, seconds: number) {
  if (!asset.blob || !Number.isFinite(seconds) || seconds < 0) throw new Error('Invalid frame.');
  if (typeof VideoDecoder === 'undefined') return browserFrame(asset, seconds);
  const { Input, BlobSource, ALL_FORMATS, VideoSampleSink, VideoSample } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(asset.blob), formats: ALL_FORMATS });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  async function decode() {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('No video track.');
    if (!await track.canDecode()) return browserFrame(asset, seconds);
    const first = await track.getFirstTimestamp();
    const sample = await new VideoSampleSink(track).getSample(first + seconds);
    if (!sample) throw new Error('No picture at this time.');
    let picture = sample;
    try {
      const { format, visibleRect, rotation, flip, displayWidth, displayHeight } = sample;
      const color = await track.getColorSpace();
      // Untagged SD sources get different automatic YUV matrices and
      // primaries in different browsers. Use BT.601 for those planes and
      // respect all declared color metadata, including full range.
      if (!color.matrix && visibleRect.height <= 576 && (format === 'NV12' || format === 'I420')) {
        const bytes = new Uint8Array(sample.allocationSize());
        const layout = await sample.copyTo(bytes);
        picture = new VideoSample(bytes, {
          format, layout, rotation, flip, displayWidth, displayHeight, timestamp: sample.timestamp,
          codedWidth: visibleRect.width, codedHeight: visibleRect.height,
          colorSpace: { matrix: 'smpte170m', primaries: color.primaries ?? 'bt709',
            transfer: color.transfer ?? 'iec61966-2-1', fullRange: color.fullRange ?? sample.colorSpace.fullRange ?? false },
        });
      }
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1920 / Math.max(displayWidth, displayHeight));
      canvas.width = Math.round(displayWidth * scale);
      canvas.height = Math.round(displayHeight * scale);
      picture.draw(canvas.getContext('2d')!, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    } finally {
      if (picture !== sample) picture.close();
      sample.close();
    }
  }
  try {
    return await Promise.race([decode(), new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Frame decoding timed out.')), 12000);
    })]);
  } finally {
    clearTimeout(timeout);
    input.dispose();
  }
}

// Preserve native playback support for older browsers and imports whose
// codecs are available to HTML video only.
async function browserFrame(asset: Asset, seconds: number) {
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

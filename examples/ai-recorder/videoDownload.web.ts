import { Zip, ZipPassThrough } from 'fflate';
import type { VideoSources } from './meetingLibrary.web';

// One download gesture also works when browsers block multiple downloads.
// Media is already compressed. Stream it in chunks to avoid a full arrayBuffer.
async function archive(files: [string, Blob][]) {
  const chunks: Blob[] = [];
  let failure: Error | undefined;
  const zip = new Zip((error, data) => {
    if (error) failure = error;
    else chunks.push(new Blob([data as Uint8Array<ArrayBuffer>]));
  });
  for (const [name, blob] of files) {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    const reader = blob.stream().getReader();
    try {
      while (!failure) {
        const chunk = await reader.read();
        if (chunk.done) break;
        entry.push(chunk.value);
      }
      entry.push(new Uint8Array(), true);
    } finally { reader.releaseLock(); }
    if (failure) throw failure;
  }
  zip.end();
  if (failure) throw failure;
  return new Blob(chunks, { type: 'application/zip' });
}

export async function downloadVideos(name: string, videos: VideoSources, backupAudio?: Blob) {
  const base = name.replace(/\.[^.]+$/, '');
  const files: [string, Blob][] = [];
  for (const [source, blob] of Object.entries(videos)) {
    if (blob?.size) files.push([base + '-' + source + (blob.type.startsWith('video/mp4') ? '.mp4' : '.webm'), blob]);
  }
  if (backupAudio?.size) files.push([name, backupAudio]);
  if (!files.length) throw new Error('No playable data.');
  const [filename, blob] = files.length === 1 ? files[0] : [base + '.zip', await archive(files)];
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}

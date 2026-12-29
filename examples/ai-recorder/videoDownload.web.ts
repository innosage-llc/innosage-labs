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

export async function downloadVideos(name: string, videos: VideoSources, backupAudio?: Blob,
  start?: (download: () => void) => Promise<void>) {
  const base = name.replace(/\.[^.]+$/, '');
  const files: [string, Blob][] = [];
  for (const [source, blob] of Object.entries(videos)) {
    if (blob?.size) files.push([base + '-' + source + (blob.type.startsWith('video/mp4') ? '.mp4' : '.webm'), blob]);
  }
  if (backupAudio?.size) files.push([name, backupAudio]);
  return downloadSelection(base, files, start);
}

export async function downloadSelection(base: string, files: [string, Blob][], start?: (download: () => void) => Promise<void>) {
  if (!files.length) throw new Error('No playable data.');
  if (files.length === 1) {
    if (start) await start(() => downloadFile(...files[0]));
    else downloadFile(...files[0]);
    return true;
  }
  // fflate writes ZIP32. Include local headers, data descriptors, central
  // directory, UTF-8 file names and the end record in the bound.
  const utf8 = new TextEncoder();
  const bytes = files.reduce((sum, [filename, blob]) =>
    sum + blob.size + 30 + 16 + 46 + 2 * utf8.encode(filename).length, 22);
  if (bytes >= 0xffffffff) return downloadSeparately(files, start);
  const zip = await archive(files);
  if (start) await start(() => downloadFile(base + '.zip', zip));
  else downloadFile(base + '.zip', zip);
  return true;
}

// Each large file needs its own gesture. Closing early must not enable the
// acknowledgement that releases an unsaved copy.
function downloadSeparately(files: [string, Blob][], start?: (download: () => void) => Promise<void>) {
  return new Promise<boolean>((resolve, reject) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'capture-downloads';
    dialog.setAttribute('aria-label', 'Download files separately');
    const message = document.createElement('p');
    message.textContent = 'This recording is too large for one ZIP. Download each file and check it before leaving.';
    dialog.appendChild(message);
    const started = new Set<string>();
    for (const [filename, blob] of files) {
      const button = document.createElement('button');
      button.textContent = 'Download ' + filename;
      button.onclick = async () => {
        try {
          const download = () => { if (dialog.open) downloadFile(filename, blob); };
          if (start) await start(download);
          else download();
          if (!dialog.open) return;
          started.add(filename);
          if (started.size === files.length) close.textContent = 'Done';
        } catch (error) { reject(error); dialog.close(); }
      };
      dialog.appendChild(button);
    }
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = () => dialog.close();
    dialog.appendChild(close);
    dialog.onclose = () => { dialog.remove(); resolve(started.size === files.length); };
    document.body.appendChild(dialog);
    try { dialog.showModal(); }
    catch (error) { dialog.remove(); reject(error); }
  });
}

function downloadFile(filename: string, blob: Blob) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}

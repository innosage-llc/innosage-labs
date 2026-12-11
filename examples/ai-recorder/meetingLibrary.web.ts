import { recorderDatabase, transaction } from './browserDatabase.web';
import { defaultM4AFilename } from './audioShareFilename';
import type { RecordingSummary } from './ui/recording-display';

type AudioEntry = { name: string; content: Blob; durationMillis?: number; subtitleOffsetMs?: number; subtitleVideoDurationMs?: number; label?: string; recordedAt?: number | null };
export const recordingPrefix = 'recorder-local:/recordings/';
// The original release uses timestamp and UUID names. Imported display names never become keys.
const audioName = /^(?:Recording|Import)-\d+-[a-zA-Z0-9-]+\.(?:m4a|webm|ogg)(?=\.|$)/;
export function recordingName(value: string) { return audioName.exec(value)?.[0]; }
export function fileNameFromURI(uri: string) {
  const name = uri.slice(recordingPrefix.length);
  if (!uri.startsWith(recordingPrefix) || recordingName(name) !== name) throw new Error('Unknown recording.');
  return name;
}
export function meetingFilename(blob: Blob, createdAt: number) {
  const extension = blob.type.startsWith('audio/mp4') ? 'm4a' : blob.type.startsWith('audio/ogg') ? 'ogg' : 'webm';
  return 'Recording-' + createdAt + '-' + crypto.randomUUID() + '.' + extension;
}
export async function saveMeeting(name: string, content: Blob, durationMillis: number, recordedAt: number) {
  if (!content.size) throw new Error('The browser returned empty audio.');
  const entry: AudioEntry = { name, content, durationMillis, recordedAt, label: defaultM4AFilename(name) };
  await transaction('files', 'readwrite', files => files.add(entry, name));
  return recordingPrefix + name;
}

export async function listMeetings(): Promise<RecordingSummary[]> {
  const entries: Array<AudioEntry | {name:string; content:string}> = await transaction('files', 'readonly', files => files.getAll());
  return entries.filter((row): row is AudioEntry => row.content instanceof Blob && recordingName(row.name) === row.name)
    .map(entry => {
      const { name, label, durationMillis } = entry;
      const storageTime = Number(name.split('-')[1]);
      const recordedAt = entry.recordedAt ?? undefined;
      return { uri: recordingPrefix + name,
        label: label || new Date(storageTime).toLocaleString(),
        createdAt: storageTime, recordedAt,
        durationSeconds: durationMillis === undefined ? undefined : durationMillis / 1000 };
    }).sort((a, b) => b.createdAt - a.createdAt);
}
export async function readMeetingEntry(uri: string): Promise<AudioEntry> {
  const name = fileNameFromURI(uri);
  const entry = await transaction('files', 'readonly', files => files.get(name));
  if (!(entry?.content instanceof Blob) || !entry.content.size) throw new Error('This recording is unavailable in this browser.');
  return entry;
}
export async function readMeetingAudio(uri: string) { return (await readMeetingEntry(uri)).content; }

export async function importMeeting(file: globalThis.File, signal?: AbortSignal) {
  const sourceName = file.name;
  let subtitleOffsetMs: number | undefined;
  let subtitleVideoDurationMs: number | undefined;
  if (/\.(mov|mp4)$/i.test(sourceName)) {
    const { extractSubtitleAudio, subtitleBlobMedia } = await import('./subtitleVideo');
    const { subtitleMediaMessage } = await import('./subtitleMediaErrors');
    try {
      const audio = await extractSubtitleAudio(subtitleBlobMedia(file), signal);
      subtitleOffsetMs = audio.offsetMs;
      subtitleVideoDurationMs = audio.durationMs;
      file = new File([audio.buffer], sourceName.replace(/\.[^.]+$/, '.m4a'), { type: 'audio/mp4' });
    } catch (error) { throw new Error(subtitleMediaMessage(error)); }
  }
  if (!/\.m4a$/i.test(file.name) || !file.size) throw new Error('Choose a non-empty M4A audio file.');
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (String.fromCharCode(...header.slice(4, 8)) !== 'ftyp') throw new Error('Choose a playable M4A audio file.');
  const { Input, BlobSource, MP4 } = await import('mediabunny');
  const input = new Input({ formats: [MP4], source: new BlobSource(file) });
  try {
    if ((await input.getVideoTracks()).length || !(await input.getPrimaryAudioTrack())) {
      throw new Error('Choose an audio-only M4A file. This file contains video or has no audio track.');
    }
  } finally { input.dispose(); }
  const url = URL.createObjectURL(file);
  const player = new Audio();
  try {
    const duration = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('Could not read this audio. Try another M4A file.')); }, 12000);
      function cleanup() { clearTimeout(timer); player.onloadeddata = null; player.onerror = null; }
      player.onloadeddata = () => {
        const seconds = player.duration;
        cleanup();
        if (Number.isFinite(seconds) && seconds > 0) resolve(Math.round(seconds * 1000));
        else reject(new Error('This M4A has no playable audio.'));
      };
      player.onerror = () => { cleanup(); reject(new Error('This M4A has no playable audio.')); };
      player.preload = 'auto';
      player.src = url;
    });
    signal?.throwIfAborted();
    const name = 'Import-' + Date.now() + '-' + crypto.randomUUID() + '.m4a';
    const entry: AudioEntry = {
      name, content: file.slice(0, file.size, 'audio/mp4'), durationMillis: duration, label: sourceName,
      subtitleOffsetMs, subtitleVideoDurationMs, recordedAt: null,
    };
    await transaction('files', 'readwrite', files => files.add(entry, name));
    return recordingPrefix + name;
  } finally {
    player.removeAttribute('src'); player.load(); URL.revokeObjectURL(url);
  }
}

export async function copyMeetingForTranscription(uri: string, plainRevision?: string) {
  const source = await readMeetingEntry(uri);
  const name = 'Recording-' + Date.now() + '-' + crypto.randomUUID() + source.name.slice(source.name.lastIndexOf('.'));
  await transaction('files', 'readwrite', files => {
    const added = files.add({
      ...source, name, recordedAt: source.recordedAt ?? null,
      label: source.label || new Date(Number(source.name.split('-')[1])).toLocaleString(),
    }, name);
    if (plainRevision !== undefined) {
      const revision = name + '.revision.txt';
      files.add({ name: revision, content: plainRevision }, revision);
      for (const suffix of ['.original.txt', '.speakers.json']) {
        const request = files.get(source.name + suffix);
        request.onsuccess = () => {
          if (!request.result) return;
          const copiedName = name + suffix;
          files.add({ name: copiedName, content: request.result.content }, copiedName);
        };
      }
    }
    return added;
  });
  return recordingPrefix + name;
}
export async function deleteMeeting(uri: string) {
  const name = fileNameFromURI(uri);
  const db = await recorderDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['files', 'settings'], 'readwrite');
    const files = tx.objectStore('files');
    files.delete(name);
    files.delete(IDBKeyRange.bound(name + '.', name + '.\uffff'));
    const settings = tx.objectStore('settings');
    settings.delete('value:transcription.' + name);
    const sessionPrefix = 'value:pro.session.' + name + '.';
    settings.delete(IDBKeyRange.bound(sessionPrefix, sessionPrefix + '\uffff'));
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Could not delete the recording.'));
  });
}

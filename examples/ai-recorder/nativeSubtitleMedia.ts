import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { getDocumentAsync } from 'expo-document-picker';
import { randomUUID } from 'expo-crypto';
import { requireNativeModule } from 'expo';
import type { ImportSelection, ExtractedAudio } from './libraryImport';
import { extractSubtitleAudio, type AudioStage, type SubtitleMedia } from './subtitleVideo';
import { renderNativeEdit } from './nativeEditedAudio';
import { interviewAudioFilename } from './ui/interviewLibraryModel';

const offsetFile = (audio: File) => new File(audio.parentDirectory, audio.name + '.subtitle-offset-ms');

export async function copySubtitleOffset(source: File, destination: File) {
  const from = offsetFile(source);
  if (!from.exists) return;
  const to = offsetFile(destination);
  try {
    await from.copy(to);
    return to;
  } catch (error) {
    if (to.exists) to.delete();
    throw error;
  }
}

function nativeMedia(file: File): SubtitleMedia {
  return {
    size: file.exists ? file.size : 0,
    read: async (start, end) => {
      const handle = file.open(FileMode.ReadOnly);
      try {
        handle.offset = start;
        return await handle.readBytes(end - start);
      } finally { handle.close(); }
    },
  };
}

// The native probe accepts cache files only. Keep a private, seekable stage
// through verification and commit; a failed or cancelled operation publishes nothing.
const activeStages = new Set<string>();
function recoverStages() {
  const directory = new Directory(Paths.cache, 'recorder-audio-stage');
  directory.create({ idempotent: true });
  for (const entry of directory.list()) {
    if (entry instanceof File && /^[a-f0-9-]{36}\.pending\.m4a$/i.test(entry.name) && !activeStages.has(entry.uri)) {
      try { entry.delete(); } catch { /* Only stale private stages are candidates. */ }
    }
  }
  return directory;
}
async function withNativeStage<T>(run: (stage: AudioStage, source: File) => Promise<T>): Promise<T> {
  const directory = recoverStages();
  const file = new File(directory, randomUUID() + '.pending.m4a');
  file.create();
  activeStages.add(file.uri);
  let handle: ReturnType<File['open']> | undefined;
  try {
    handle = file.open(FileMode.ReadWrite);
    return await run({
      async write(position, data) {
        handle!.offset = position;
        // Send only the populated portion of the final chunk over the bridge.
        await handle!.writeBytes(data.byteLength === data.buffer.byteLength ? data : data.slice());
        if (handle!.offset !== position + data.byteLength) throw new Error('Incomplete audio write.');
      },
      async finish(size) {
        handle!.close();
        handle = undefined;
        if (!size || file.size !== size) throw new Error('Incomplete audio.');
      },
    }, file);
  } finally {
    try { handle?.close(); } catch { /* Do not obscure the original error. */ }
    activeStages.delete(file.uri);
    try { if (file.exists) file.delete(); } catch { /* Reclaim on the next attempt. */ }
  }
}

/** Only the last rename publishes the audio. Never move the user's source or the picker object. */
async function commitAudio(directory: Directory, name: string, label: string, source: File,
  video: ExtractedAudio | undefined, signal?: AbortSignal) {
  directory.create({ idempotent: true });
  const audio = new File(directory, name);
  const importing = name.startsWith('Import-');
  const pendingName = name + (importing ? '.import.pending' : '.pending');
  const pending = new File(directory, pendingName);
  const title = new File(directory, name + '.name');
  const offset = offsetFile(audio);
  if (audio.exists || pending.exists || title.exists || offset.exists) throw new Error('Recording ID in use.');
  try {
    await source.copy(pending);
    if (!pending.size || pending.size !== source.size) {
      throw new Error('Incomplete audio copy.');
    }
    signal?.throwIfAborted();
    if (video) await offset.write(JSON.stringify({ offsetMs: video.offsetMs, durationMs: video.durationMs }));
    await title.write(label);
    signal?.throwIfAborted();
    await pending.move(audio);
  } catch (error) {
    // A native move may have committed before its result reached JS. Keep
    // its sidecars and acknowledge an import so the user will not retry it.
    if (audio.exists) {
      if (importing) return;
      throw error;
    }
    for (const file of [title, offset, new File(directory, pendingName)]) {
      try { if (file.exists) file.delete(); } catch { /* Continue rolling back the other files. */ }
    }
    throw error;
  }
}

const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const importPending = new RegExp('^(Import-[0-9]+-' + uuid + '\\.m4a)\\.import\\.pending$', 'i');
const pickerMedia = new RegExp('^' + uuid + '\\.(m4a|mov|mp4)$', 'i');
let picking = false;

function recoverPending(directory: Directory) {
  if (!directory.exists) return;
  for (const entry of directory.list()) {
    if (!(entry instanceof File)) continue;
    const name = importPending.exec(entry.name)?.[1];
    if (!name || new File(directory, name).exists) continue;
    for (const suffix of ['.name', '.subtitle-offset-ms']) {
      const sidecar = new File(directory, name + suffix);
      if (sidecar.exists) sidecar.delete();
    }
    entry.delete();
  }
}

// Expo copies to Cache/DocumentPicker/<UUID>.<extension> before returning a
// URI. Record the pre-existing names FIRST, so even a killed/failed picker
// copy can be distinguished from older cache data. This is Recorder's only
// picker, single-select and serialized through disposal.
function pickerCopies() {
  const cache = new Directory(Paths.cache, 'DocumentPicker');
  return cache.exists ? cache.list().filter((f): f is File => f instanceof File && pickerMedia.test(f.name)) : [];
}

function recoverPicker(marker: File) {
  if (!marker.exists) return;
  let before: unknown;
  try { before = JSON.parse(marker.textSync()); } catch { return; }
  if (!Array.isArray(before) || !before.every(name => typeof name === 'string' && pickerMedia.test(name))) return;
  const added = pickerCopies().filter(file => !before.includes(file.name));
  if (added.length === 1) added[0].delete(); // ambiguous sets are not ours to remove
  marker.delete();
}

export async function pickNativeImport(directory: Directory, offersVideo = false): Promise<(ImportSelection & { cacheName: string }) | undefined> {
  if (directory.uri !== new Directory(Paths.document, 'recordings').uri || picking) throw new Error('Import unavailable.');
  const marker = new File(Paths.document, 'recorder-import-picker-v1.json');
  picking = true;
  let released = false;
  const release = (interrupted = false) => {
    if (released) return;
    released = true;
    try {
      if (interrupted) recoverPicker(marker);
      else if (marker.exists) marker.delete();
    }
    finally { picking = false; }
  };
  try {
    recoverStages();
    recoverPending(directory);
    recoverPicker(marker);
    await marker.write(JSON.stringify(pickerCopies().map(file => file.name)));
    const selection = await getDocumentAsync({
      type: offersVideo ? ['audio/mp4', 'audio/x-m4a', 'video/mp4'] : '*/*',
      copyToCacheDirectory: true,
    });
    if (!selection.canceled) return selectedImport(directory, selection.assets[0], release);
  } catch (error) {
    release(true);
    throw error;
  }
  release();
}

function selectedImport(directory: Directory, asset: { name: string; uri: string }, release: (retry?: boolean) => void): ImportSelection & { cacheName: string } {
  const cached = new File(asset.uri);
  let extracted: File | undefined;
  return {
    name: asset.name, cacheName: cached.name,
    get media() { return nativeMedia(cached); },
    withAudioStage: run => withNativeStage((stage, source) => {
      extracted = source;
      return run(stage, signal => renderNativeEdit(nativeMedia(cached), cached.uri, source.uri, stage, signal));
    }),
    async probe(_video, signal) {
      signal.throwIfAborted();
      const probe = requireNativeModule<{ decodedSamples(uri: string): Promise<number> }>('RecorderMediaProbe');
      return { decoded: (await probe.decodedSamples((extracted ?? cached).uri)) > 0 };
    },
    commit: (id, video, _duration, signal) => commitAudio(directory, id, asset.name, extracted ?? cached, video, signal),
    dispose() {
      try {
        if (cached.uri === new File(new Directory(Paths.cache, 'DocumentPicker'), cached.name).uri && cached.exists) cached.delete();
      } catch (error) {
        release(true);
        throw error;
      }
      release();
    },
  };
}

// Only the final move publishes a camera derivative. A terminated process can
// leave the preceding three writes behind. A concurrent writer is not stale.
const preparing = new Set<string>();
export async function extractInterviewAudio(file: File, label: string, directory: Directory, name: string, signal: AbortSignal) {
  if (!file.exists || file.name !== label || name !== interviewAudioFilename(label) ||
      directory.uri !== new Directory(Paths.document, 'recorder-interview-audio').uri) {
    throw new Error('This local video is not available.');
  }
  const audio = new File(directory, name);
  const deleting = new File(directory, name + '.delete-pending');
  if (preparing.has(audio.uri)) throw new Error('Audio preparation is already in progress.');
  preparing.add(audio.uri);
  try {
    signal.throwIfAborted();
    if (deleting.exists) throw new Error('Finish deleting this recording first.');
    if (audio.exists) return;
    await withNativeStage(async (stage, source) => {
      const video = await extractSubtitleAudio(nativeMedia(file), stage, signal, 'camera');
      signal.throwIfAborted();
      if (deleting.exists || !file.exists) throw new Error('This local video is not available.');
      if (audio.exists) return;
      // Exact ID, private camera directory, no published file. Never sweep the
      // directory, touch transcription state, or reuse this path for imports.
      for (const suffix of ['.pending', '.subtitle-offset-ms', '.name']) {
        const stale = new File(directory, name + suffix);
        if (stale.exists) stale.delete();
      }
      await commitAudio(directory, name, label, source, video, signal);
    });
  } finally {
    preparing.delete(audio.uri);
  }
}

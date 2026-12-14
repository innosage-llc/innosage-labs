import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { getDocumentAsync } from 'expo-document-picker';
import { randomUUID } from 'expo-crypto';
import { requireNativeModule } from 'expo';
import type { ImportSelection, ExtractedAudio } from './libraryImport';
import { extractSubtitleAudio, type SubtitleMedia } from './subtitleVideo';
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

/** Only the last rename publishes the audio. Never move the user's source or the picker object. */
async function commitAudio(directory: Directory, name: string, label: string, source: File | Uint8Array,
  video: ExtractedAudio | undefined, signal?: AbortSignal) {
  directory.create({ idempotent: true });
  const audio = new File(directory, name);
  const pending = new File(directory, name + '.pending');
  const title = new File(directory, name + '.name');
  const offset = offsetFile(audio);
  if (audio.exists || pending.exists || title.exists || offset.exists) throw new Error('Recording ID in use.');
  try {
    if (source instanceof File) await source.copy(pending);
    else await pending.write(source);
    if (!pending.size || pending.size !== (source instanceof File ? source.size : source.byteLength)) {
      throw new Error('Incomplete audio copy.');
    }
    signal?.throwIfAborted();
    if (video) await offset.write(JSON.stringify({ offsetMs: video.offsetMs, durationMs: video.durationMs }));
    await title.write(label);
    signal?.throwIfAborted();
    await pending.move(audio);
  } catch (error) {
    // A native move may have committed before its result reached JS. Never
    // remove the timing or label belonging to a published recording.
    if (audio.exists) throw error;
    for (const file of [new File(directory, name + '.pending'), title, offset]) {
      try { if (file.exists) file.delete(); } catch { /* Continue rolling back the other files. */ }
    }
    throw error;
  }
}

export async function pickNativeImport(directory: Directory): Promise<ImportSelection | undefined> {
  const selection = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (selection.canceled) return;
  const asset = selection.assets[0];
  const cached = new File(asset.uri);
  let extracted: File | undefined;
  return {
    name: asset.name,
    get media() { return nativeMedia(cached); },
    async probe(video, signal) {
      if (video) {
        extracted = new File(Paths.cache, randomUUID() + '.m4a');
        await extracted.write(new Uint8Array(video.buffer));
      }
      signal.throwIfAborted();
      const probe = requireNativeModule<{ decodedSamples(uri: string): Promise<number> }>('RecorderMediaProbe');
      return { decoded: (await probe.decodedSamples((extracted ?? cached).uri)) > 0 };
    },
    commit: (id, video, _duration, signal) => commitAudio(directory, id, asset.name, extracted ?? cached, video, signal),
    dispose() {
      try { if (extracted?.exists) extracted.delete(); } finally { if (cached.exists) cached.delete(); }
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
    const video = await extractSubtitleAudio(nativeMedia(file), signal, 'camera');
    signal.throwIfAborted();
    if (deleting.exists || !file.exists) throw new Error('This local video is not available.');
    if (audio.exists) return;
    // Exact ID, private camera directory, no published file. Never sweep the
    // directory, touch transcription state, or reuse this path for imports.
    for (const suffix of ['.pending', '.subtitle-offset-ms', '.name']) {
      const stale = new File(directory, name + suffix);
      if (stale.exists) stale.delete();
    }
    await commitAudio(directory, name, label, new Uint8Array(video.buffer), video, signal);
  } finally {
    preparing.delete(audio.uri);
  }
}

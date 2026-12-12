import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { getDocumentAsync } from 'expo-document-picker';
import { randomUUID } from 'expo-crypto';
import { requireNativeModule } from 'expo';
import type { ImportSelection, ExtractedAudio } from './libraryImport';
import { extractSubtitleAudio, type SubtitleMedia } from './subtitleVideo';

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

// Interview clips already belong to Recorder. Read them in place and keep their stable derivative ID.
export async function extractInterviewAudio(file: File, label: string, directory: Directory, name: string, signal: AbortSignal) {
  const video = await extractSubtitleAudio(nativeMedia(file), signal, 'camera');
  await commitAudio(directory, name, label, new Uint8Array(video.buffer), video, signal);
}

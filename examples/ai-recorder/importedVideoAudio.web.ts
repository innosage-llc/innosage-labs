import { transaction } from './browserDatabase.web';
import { renderEditedAudio, unsupportedCodec } from './editedAudio.web';
import { canTranscribeVideoAudio, canUseSavedAudio, importedAudioKey,
  probeAudio, readMeetingEntry, recordingPrefix, verifiedImportedAudio } from './meetingLibrary.web';
import { withBrowserAudioStage } from './subtitleAudioStage.web';
import { subtitleMediaMessage } from './subtitleMediaErrors';
import { AudioStorageError, extractSubtitleAudio, subtitleBlobMedia, type AudioStage } from './subtitleVideo';

const storageError = 'Could not save the extracted audio. Check available browser storage and try again.';
const invalidAudio = 'Could not read the audio in this video. The original video is still available.';
const missingVideo = 'The original video is no longer available. Import it again before transcribing.';
export const boundAudioMessage = 'Check or cancel this existing transcription before preparing audio. Your original video was not changed.';
const unsupportedWebM = 'Choose a WebM with one Opus audio track.';

// WebM camera recordings typically use Opus. Keep the packets in an audio-only
// MP4, as for Recorder's existing standalone WebM uploads.
async function extractWebM(video: Blob, stage: AudioStage, signal: AbortSignal) {
  const { Input, BlobSource, WEBM, Output, Mp4OutputFormat, StreamTarget, Conversion } = await import('mediabunny');
  const input = new Input({ formats: [WEBM], source: new BlobSource(video) });
  try {
    const tracks = await input.getAudioTracks();
    if (!tracks.length) throw new Error('This video has no audio track.');
    if (tracks.length !== 1 || await tracks[0].getCodec() !== 'opus') throw new Error(unsupportedWebM);
    const start = await tracks[0].getFirstTimestamp();
    let length = 0;
    const target = new StreamTarget(new WritableStream({
      async write({ position, data }) {
        signal.throwIfAborted();
        try { await stage.write(position, data); }
        catch { throw new AudioStorageError(storageError); }
        length = Math.max(length, position + data.byteLength);
      },
    }), { chunked: true, chunkSize: 512 * 1024 });
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
    const conversion = await Conversion.init({
      input, output, tracks: 'primary', video: { discard: true }, audio: { codec: 'opus' }, tags: {},
    });
    if (!conversion.isValid) throw new Error(invalidAudio);
    signal.throwIfAborted();
    const cancel = () => { void conversion.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try { await conversion.execute(); }
    finally { signal.removeEventListener('abort', cancel); }
    signal.throwIfAborted();
    try { await stage.finish(length); }
    catch { throw new AudioStorageError(storageError); }
    return { offsetMs: Math.round(start * 1000), durationMs: Math.round(await input.computeDuration() * 1000) };
  } finally { input.dispose(); }
}

async function verifyAudio(file: Blob, signal: AbortSignal) {
  const valid = await canTranscribeVideoAudio(file, signal).catch(() => false);
  signal.throwIfAborted();
  if (!valid) throw new Error(invalidAudio);
}

async function deriveImportedAudio(camera: Blob, signal: AbortSignal) {
  const webm = camera.type === 'video/webm';
  let content: Blob | undefined;
  const timing = await (async () => {
    try {
      const rendered = webm ? undefined : await renderEditedAudio(camera, signal);
      if (rendered) {
        content = rendered.audio;
        return { offsetMs: rendered.offsetMs, durationMs: rendered.durationMs };
      }
      return await withBrowserAudioStage(blob => { content = blob; }, stage =>
        webm ? extractWebM(camera, stage, signal)
          : extractSubtitleAudio(subtitleBlobMedia(camera), stage, signal), signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof AudioStorageError || (error instanceof DOMException && error.name === 'QuotaExceededError')) {
        throw new Error(storageError);
      }
      if (error instanceof Error && (webm ? error.message === unsupportedWebM : error.message === unsupportedCodec)) throw error;
      throw new Error(subtitleMediaMessage(error));
    }
  })();
  signal.throwIfAborted();
  if (!content?.size) throw new Error(invalidAudio);
  await verifyAudio(content, signal);
  const evidence = await probeAudio(content, signal);
  signal.throwIfAborted();
  if (!evidence.decoded || !evidence.durationMillis) throw new Error(invalidAudio);
  return { content, audioDurationMillis: evidence.durationMillis,
    subtitleOffsetMs: timing.offsetMs, subtitleVideoDurationMs: timing.durationMs };
}

// Called inside the existing submission lock. A video is only ever a local
// input. The Library key and all documents under it survive audio preparation.
export async function prepareImportedAudio(uri: string, signal: AbortSignal, resumeBoundAudio = false) {
  const entry = await readMeetingEntry(uri, { playback: true });
  const camera = entry.videos?.camera;
  if (!camera?.size || !entry.name.startsWith('Import-')) throw new Error(missingVideo);
  // Old MP4/MOV derivatives could contain AAC outside a declared edit.
  if (canUseSavedAudio(entry)) {
    await verifyAudio(entry.content, signal);
    return entry;
  }
  // A reserved upload is bound to its earlier audio. Never change those
  // bytes or send unverified audio under that existing operation ID.
  if (resumeBoundAudio) throw new Error(boundAudioMessage);
  const audio = await deriveImportedAudio(camera, signal);
  // A WebKit row replacement can invalidate an IndexedDB-backed video
  // even when put() receives the same Blob. Never put the original again.
  // The owner check, companion write and Library deletion serialize on files.
  const name = importedAudioKey(entry.name);
  const owner = await transaction('files', 'readwrite', files => {
    const current = files.getKey(entry.name);
    current.onsuccess = () => {
      // Library IDs are never reused; only verify the immutable owner's key.
      if (current.result !== entry.name) return;
      const previous = files.get(name);
      previous.onsuccess = () => {
        if (verifiedImportedAudio(entry, previous.result)) return;
        try {
          files.put({ ...audio, name, audioEditPolicy: camera.type === 'video/webm' ? undefined : 1,
            subtitleVideoDurationMs: audio.subtitleVideoDurationMs ?? entry.durationMillis }, name);
        } catch { files.transaction.abort(); }
      };
    };
    return current;
  }, signal).catch(() => {
    signal.throwIfAborted();
    throw new Error(storageError);
  });
  if (owner !== entry.name) throw new Error(missingVideo);
  const current = await readMeetingEntry(uri);
  if (!current.videos?.camera?.size) throw new Error(missingVideo);
  if (!canUseSavedAudio(current)) throw new Error(invalidAudio);
  return current;
}

// Explicit fallback when the old audio belongs to a live operation that we
// cannot replace. One derived audio-only row; never copy the old operation,
// transcript, or unverified audio. Reopening or repeating is idempotent.
export async function makeVerifiedAudioRecoveryCopy(uri: string, signal: AbortSignal) {
  const entry = await readMeetingEntry(uri, { playback: true });
  const camera = entry.videos?.camera;
  const original = /^Import-(\d+-[a-zA-Z0-9-]+)\.m4a$/.exec(entry.name);
  if (!camera?.size || !original) throw new Error(missingVideo);
  const name = 'Recording-' + original[1] + '-verified-audio.m4a';
  const label = (entry.label || 'Video').replace(/\.[^.]+$/, '') + ' (verified audio).m4a';
  const validCopy = (row: typeof entry | undefined) => row?.audioRecoveryFor === entry.name
    && row.content instanceof Blob && !!row.content.size && !row.videos;
  async function lookup() {
    return transaction<typeof entry | undefined>('files', 'readonly', files => files.get(name), signal);
  }
  const existing = await lookup();
  if (existing) {
    if (!validCopy(existing)) throw new Error(storageError);
    return { uri: recordingPrefix + name, label };
  }
  const audio = await deriveImportedAudio(camera, signal);
  await transaction('files', 'readwrite', files => {
    const live = files.get(entry.name);
    live.onsuccess = () => {
      if (!live.result?.videos?.camera?.size) return files.transaction.abort();
      const copy = files.get(name);
      copy.onsuccess = () => {
        try {
          if (!copy.result) files.add({ ...audio, name, label, durationMillis: audio.audioDurationMillis,
            subtitleVideoDurationMs: audio.subtitleVideoDurationMs ?? entry.durationMillis,
            recordedAt: null, audioRecoveryFor: entry.name }, name);
          else if (!validCopy(copy.result)) files.transaction.abort();
        } catch { files.transaction.abort(); }
      };
    };
    return live;
  }, signal).catch(() => {
    signal.throwIfAborted();
    throw new Error(storageError);
  });
  return { uri: recordingPrefix + name, label };
}

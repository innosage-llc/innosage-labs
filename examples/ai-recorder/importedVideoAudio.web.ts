import { transaction } from './browserDatabase.web';
import { canTranscribeVideoAudio, probeAudio, readMeetingEntry } from './meetingLibrary.web';
import { withBrowserAudioStage } from './subtitleAudioStage.web';
import { subtitleMediaMessage } from './subtitleMediaErrors';
import { AudioStorageError, extractSubtitleAudio, subtitleBlobMedia, type AudioStage } from './subtitleVideo';

const storageError = 'Could not save the extracted audio. Check available browser storage and try again.';
const invalidAudio = 'Could not read the audio in this video. The original video is still available.';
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

// Called inside the existing submission lock. A video is only ever a local
// input. The Library key and all documents under it survive audio preparation.
export async function prepareImportedAudio(uri: string, signal: AbortSignal) {
  const entry = await readMeetingEntry(uri, { playback: true });
  const camera = entry.videos?.camera;
  if (!camera || !entry.name.startsWith('Import-')) throw new Error(invalidAudio);
  const verify = async (file: Blob) => {
    const valid = await canTranscribeVideoAudio(file, signal).catch(() => false);
    signal.throwIfAborted();
    if (!valid) throw new Error(invalidAudio);
  };
  if (entry.content.size) {
    await verify(entry.content);
    return entry;
  }
  let content: Blob | undefined;
  const webm = camera.type === 'video/webm';
  const timing = await withBrowserAudioStage(blob => { content = blob; }, async stage => {
    try {
      return await (webm ? extractWebM(camera, stage, signal)
        : extractSubtitleAudio(subtitleBlobMedia(camera), stage, signal));
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof AudioStorageError) throw new Error(storageError);
      if (webm && error instanceof Error && error.message === unsupportedWebM) throw error;
      throw new Error(subtitleMediaMessage(error));
    }
  }, signal);
  signal.throwIfAborted();
  if (!content?.size) throw new Error(invalidAudio);
  await verify(content);
  const evidence = await probeAudio(content, signal);
  signal.throwIfAborted();
  if (!evidence.decoded || !evidence.durationMillis) throw new Error(invalidAudio);
  const audio = content;
  // Re-read and publish in one transaction. Closing another tab, deleting
  // the item or a quota failure must never recreate a removed recording.
  const saved = await transaction('files', 'readwrite', files => {
    const current = files.get(entry.name);
    current.onsuccess = () => {
      const row = current.result as typeof entry | undefined;
      if (!row?.videos?.camera || row.content.size) return;
      try {
        files.put({ ...row, content: audio, audioDurationMillis: evidence.durationMillis,
          subtitleOffsetMs: timing.offsetMs, subtitleVideoDurationMs: timing.durationMs ?? row.durationMillis }, entry.name);
      } catch { files.transaction.abort(); }
    };
    return current;
  }, signal).catch(() => {
    signal.throwIfAborted();
    throw new Error(storageError);
  });
  if (!saved?.videos?.camera) throw new Error('The video is no longer in Library.');
  if (saved.content.size) await verify(saved.content);
  return readMeetingEntry(uri);
}

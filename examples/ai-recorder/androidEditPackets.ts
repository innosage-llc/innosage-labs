import type { EncodedPacket } from 'mediabunny';
import { readMovieTimeline } from './subtitleMovieTimeline.ts';
import { AudioStorageError, type AudioStage, type SubtitleMedia } from './subtitleVideo.ts';
import type { ExtractedAudio } from './libraryImport';

export type Editor = {
  beginAudioEdit(target: string, rate: number, channels: number, config: Uint8Array): Promise<void>;
  appendAudioEdit(target: string, input: Uint8Array): Promise<void>;
  finishAudioEdit(target: string): Promise<{ size: number; firstUs: number; frames: number }>;
  cancelAudioEdit(target: string): void;
  closeAudioEdit(target: string): Promise<void>;
};

const timeline = 'This video uses an unsupported audio edit timeline.';
// A 1024-sample AAC-LC access unit has a 6144-bit buffer per channel.
// This applies to one declared unit, never to file size or packet count.
function checkUnit(length: number, channels: number) {
  if (!Number.isInteger(length) || length <= 0 || length > 768 * channels) {
    throw new Error('The AAC track could not be read.');
  }
}

type Packet = Pick<EncodedPacket, 'timestamp' | 'duration' | 'data'>;

// Keep the demuxer's exact AAC access units and edit-aware PTS, not an
// Android extractor's device-dependent interpretation of MP4 edit lists.
// Each bridge record is [u32 encoded length, u16 skip, u16 keep, u32
// silence before, bytes]. Preroll is decoded for overlap but never saved.
export async function pumpEditPackets(packets: Iterable<Packet> | AsyncIterable<Packet>, rate: number,
  start: number, end: number, write: (data: Uint8Array) => Promise<void>, signal: AbortSignal, channels = 1) {
  const batch = new Uint8Array(65536);
  let used = 0;
  let next = start;
  let previous: number | undefined;
  for await (const packet of packets) {
    signal.throwIfAborted();
    const at = Math.round(packet.timestamp * rate);
    const until = Math.round((packet.timestamp + packet.duration) * rate);
    if (!Number.isSafeInteger(at) || !Number.isSafeInteger(until) || until <= at ||
        (previous !== undefined && previous !== at) || (next === start && at > start)) {
      throw new Error(timeline);
    }
    previous = until;
    if (next === end) {
      // Verify decode order through the suffix. A later reordered packet
      // could otherwise overlap a range already sent to the writer.
      continue;
    }
    if (at >= end) throw new Error(timeline);
    const first = Math.max(at, start);
    const stop = Math.min(at + 1024, until, end);
    const count = Math.max(0, stop - first);
    const silence = count ? first - next : 0;
    checkUnit(packet.data.length, channels);
    if (silence < 0 || silence > 0xffffffff) throw new Error(timeline);
    const size = 12 + packet.data.length;
    if (used && used + size > batch.length) {
      await write(batch.slice(0, used));
      signal.throwIfAborted();
      used = 0;
    }
    const view = new DataView(batch.buffer, used, 12);
    view.setUint32(0, packet.data.length);
    view.setUint16(4, count ? first - at : 0);
    view.setUint16(6, count);
    view.setUint32(8, silence);
    batch.set(packet.data, used + 12);
    used += size;
    if (count) next = stop;
  }
  if (next !== end) throw new Error(timeline);
  if (used) await write(batch.slice(0, used));
}

export async function renderAndroidEdit(media: SubtitleMedia, target: string,
  stage: AudioStage, signal: AbortSignal, editorForStage: () => Editor): Promise<ExtractedAudio | undefined> {
  // Do not speculatively read payload during the metadata pass. Once every
  // access unit is valid, coalesce nearby reads to avoid an OS bridge call
  // per AAC packet on long recordings.
  let validated = false;
  let window: Uint8Array | undefined;
  let base = 0;
  const read = async (start: number, end: number) => {
    signal.throwIfAborted();
    if (!validated || end - start > 65536) return media.read(start, end);
    if (!window || start < base || end > base + window.length) {
      const data = await media.read(start, Math.min(media.size, start + 65536));
      window = data;
      base = start;
    }
    return window.subarray(start - base, end - base);
  };
  const { durationMs, fragmented, audioBounds: bounds } = await readMovieTimeline(read, media.size);
  if (!bounds) return undefined;
  if (fragmented || !durationMs || bounds.end > durationMs / 1000 + 0.0005) throw new Error(timeline);
  const { Input, CustomSource, EncodedPacketSink, MP4, QTFF } = await import('mediabunny');
  const input = new Input({ formats: [MP4, QTFF], source: new CustomSource({
    getSize: () => media.size, read, maxCacheSize: 65536, prefetchProfile: 'none',
  }) });
  try {
    const tracks = await input.getAudioTracks();
    if (tracks.length !== 1 || await tracks[0].getCodec() !== 'aac') return undefined;
    const track = tracks[0];
    const config = await track.getDecoderConfig();
    if (config?.codec !== 'mp4a.40.2' || !config.description || ![1, 2].includes(config.numberOfChannels)) {
      throw new Error('The AAC track could not be read.');
    }
    const rate = config.sampleRate;
    const start = Math.round(bounds.start * rate);
    const end = start + Math.floor((bounds.end - bounds.start) * rate + 1e-6);
    if (!Number.isSafeInteger(end) || end <= start) throw new Error(timeline);
    const packets = new EncodedPacketSink(track);
    // A payload iterator internally reads ahead. Validate the complete
    // sample table via metadata first, before creating that iterator.
    let gotPacket = false;
    for await (const packet of packets.packets(undefined, undefined, { metadataOnly: true })) {
      signal.throwIfAborted();
      checkUnit(packet.byteLength, config.numberOfChannels);
      gotPacket = true;
    }
    if (!gotPacket) throw new Error('The audio track is empty.');
    validated = true;
    const editor = editorForStage();
    const desc = config.description;
    const bytes = ArrayBuffer.isView(desc) ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength) : new Uint8Array(desc);
    // Render every explicit edit. Neither the last packet's declared
    // duration nor its quantized PCM can prove a hidden suffix is empty.
    const cancel = () => editor.cancelAudioEdit(target);
    signal.addEventListener('abort', cancel);
    let result;
    try {
      signal.throwIfAborted();
      await editor.beginAudioEdit(target, rate, config.numberOfChannels, bytes.slice());
      await pumpEditPackets(packets.packets(), rate, start, end,
        batch => editor.appendAudioEdit(target, batch), signal, config.numberOfChannels);
      signal.throwIfAborted();
      result = await editor.finishAudioEdit(target);
      signal.throwIfAborted();
      if (result.frames !== end - start) throw new Error(timeline);
    } finally {
      signal.removeEventListener('abort', cancel);
      await editor.closeAudioEdit(target);
    }
    if (!Number.isSafeInteger(result.firstUs) || result.firstUs > 0) throw new Error(timeline);
    signal.throwIfAborted();
    try { await stage.finish(result.size); } catch { throw new AudioStorageError(); }
    // The M4A starts at zero. Correct its measured codec delay, not its
    // first encoded timestamp (which may be zero despite audible delay).
    return { offsetMs: Math.round(bounds.start * 1000 + result.firstUs / 1000), durationMs };
  } finally { input.dispose(); }
}

import { readMovieTimeline } from './subtitleMovieTimeline.ts';

export type SubtitleMedia = { size: number; read(start: number, end: number): Promise<Uint8Array> };
export function subtitleBlobMedia(blob: Blob): SubtitleMedia {
  return { size: blob.size, read: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()) };
}

// Only the remuxed AAC is accumulated in memory, not the source video.
const maxAudioBytes = 48 * 1024 * 1024;

/** Remux AAC and retain the movie's timing for subtitle export. */
export async function extractSubtitleAudio(media: SubtitleMedia, signal?: AbortSignal, origin: 'import' | 'camera' = 'import') {
  const { Input, CustomSource, MP4, QTFF, Output, Mp4OutputFormat, BufferTarget,
    EncodedAudioPacketSource, EncodedPacketSink } = await import('mediabunny');
  const { size } = media;
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error(origin === 'camera' ? 'This local video is not available.' : 'Choose a non-empty M4A, MP4 or MOV file.');
  }
  // Seek through both picker files and camera recordings. Movie size is not
  // a proxy for AAC size, and transcription limits apply only on submission.
  const read = (start: number, end: number) => {
    signal?.throwIfAborted();
    return media.read(start, end);
  };
  const { audioBounds: bounds, durationMs, fragmented } = await readMovieTimeline(read, size);
  const endTime = bounds?.end;
  const source = new CustomSource({ getSize: () => size, read });
  const input = new Input({ formats: [MP4, QTFF], source });
  try {
    const tracks = await input.getAudioTracks();
    if (!tracks.length) throw new Error('This video has no audio track.');
    if (tracks.length !== 1 || await tracks[0].getCodec() !== 'aac') {
      throw new Error('Choose an MP4 or MOV with one AAC audio track.');
    }
    const audio = tracks[0];
    const config = await audio.getDecoderConfig();
    if (!config) throw new Error('The AAC track could not be read.');
    // A fragmented MP4's header can cover only its initial segment. Use the
    // last packet timestamps too, without decoding the video.
    let movieDurationMs = durationMs;
    if (fragmented || durationMs === undefined) {
      const packetEndMs = Math.round(await input.computeDuration(undefined, {
        metadataOnly: true, skipLiveWait: true,
      }) * 1000);
      if (Number.isSafeInteger(packetEndMs) && packetEndMs > (durationMs ?? 0)) movieDurationMs = packetEndMs;
    }
    const sink = new EncodedPacketSink(audio);
    const first = await sink.getFirstPacket();
    if (!first) throw new Error('The audio track is empty.');
    // Accept ordinary AAC encoder priming (at most one packet) while refusing
    // trims that would expose an intentionally hidden audio prefix.
    if (bounds && first.timestamp + first.duration + 0.002 < bounds.start) {
      throw new Error('This video uses an unsupported audio edit timeline.');
    }
    const target = new BufferTarget();
    const output = new Output({ target, format: new Mp4OutputFormat() });
    const packets = new EncodedAudioPacketSource('aac');
    output.addAudioTrack(packets);
    await output.start();
    try {
      let bytes = 0;
      let count = 0;
      for await (const packet of sink.packets(first)) {
        signal?.throwIfAborted();
        if (endTime !== undefined && packet.timestamp >= endTime) break;
        bytes += packet.byteLength;
        if (bytes > maxAudioBytes || ++count > 800000) {
          throw new Error('The extracted audio is too large. Choose a shorter video.');
        }
        await packets.add(packet.clone({ timestamp: packet.timestamp - first.timestamp,
          duration: endTime === undefined ? packet.duration : Math.min(packet.duration, endTime - packet.timestamp) }),
          count === 1 ? { decoderConfig: config } : undefined);
      }
      signal?.throwIfAborted();
      if (!count) throw new Error('The audio track is empty.');
      packets.close();
      await output.finalize();
      return { buffer: target.buffer!, offsetMs: Math.round(first.timestamp * 1000), durationMs: movieDurationMs };
    } catch (error) {
      if (output.state === 'started') await output.cancel();
      throw error;
    }
  } finally {
    input.dispose();
  }
}

import { readMovieTimeline } from './subtitleMovieTimeline.ts';

export type SubtitleMedia = { size: number; read(start: number, end: number): Promise<Uint8Array> };
export function subtitleBlobMedia(blob: Blob): SubtitleMedia {
  return { size: blob.size, read: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()) };
}

// A private, seekable file is needed because the muxer patches the MP4 header.
// The adapter owns the stage until the local commit or rollback completes.
export type AudioStage = {
  write(position: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
  finish(size: number): Promise<void>;
};
export class AudioStorageError extends Error {}

/** Remux AAC and retain the movie's timing for subtitle export. */
export async function extractSubtitleAudio(media: SubtitleMedia, stage: AudioStage, signal?: AbortSignal, origin: 'import' | 'camera' = 'import') {
  const { Input, CustomSource, MP4, QTFF, Output, Mp4OutputFormat, StreamTarget,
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
  // Long stretches of consecutive AAC packets should not cross the file-system
  // bridge once per packet. Sparse audio in high-bitrate video still seeks.
  let lastEnd = -1;
  let sequential = 0;
  let windowStart = 0;
  let window: Uint8Array | undefined;
  const source = new CustomSource({
    getSize: () => size,
    // Cache one read-ahead window, not a separate entry per tiny AAC packet.
    maxCacheSize: 0,
    async read(start, end) {
      signal?.throwIfAborted();
      sequential = start === lastEnd ? sequential + 1 : 0;
      lastEnd = end;
      if (window && start >= windowStart && end <= windowStart + window.length) {
        return window.subarray(start - windowStart, end - windowStart);
      }
      if (sequential < 3 || end - start >= 65536) return read(start, end);
      const block = await read(start, Math.min(size, start + 65536));
      window = block;
      windowStart = start;
      return block.subarray(0, end - start);
    },
  });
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
    let sizeWritten = 0;
    // Backpressure bounds queued media. Only the sample tables scale with time;
    // never accumulate the full AAC or video payload in a JS buffer.
    const target = new StreamTarget(new WritableStream({
      async write({ position, data }) {
        signal?.throwIfAborted();
        try { await stage.write(position, data); }
        catch { throw new AudioStorageError('Could not write extracted audio.'); }
        sizeWritten = Math.max(sizeWritten, position + data.byteLength);
      },
    }), { chunked: true, chunkSize: 512 * 1024 });
    const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: false }) });
    const packets = new EncodedAudioPacketSource('aac');
    output.addAudioTrack(packets);
    await output.start();
    try {
      let wrotePacket = false;
      for await (const packet of sink.packets(first)) {
        signal?.throwIfAborted();
        if (endTime !== undefined && packet.timestamp >= endTime) break;
        await packets.add(packet.clone({ timestamp: packet.timestamp - first.timestamp,
          duration: endTime === undefined ? packet.duration : Math.min(packet.duration, endTime - packet.timestamp) }),
          wrotePacket ? undefined : { decoderConfig: config });
        wrotePacket = true;
      }
      signal?.throwIfAborted();
      if (!wrotePacket) throw new Error('The audio track is empty.');
      packets.close();
      await output.finalize();
      signal?.throwIfAborted();
      try { await stage.finish(sizeWritten); }
      catch { throw new AudioStorageError('Could not finalize extracted audio.'); }
      return { offsetMs: Math.round(first.timestamp * 1000), durationMs: movieDurationMs };
    } catch (error) {
      if (output.state === 'started') await output.cancel();
      throw error;
    }
  } finally {
    input.dispose();
  }
}

import type { Source } from 'mediabunny';

export const maxVideoBytes = 256 * 1024 * 1024;
const maxAudioBytes = 48 * 1024 * 1024;

/** Remux compressed AAC only. Return the movie time corresponding to the new audio's zero. */
export async function extractSubtitleAudio(source: Source, size: number, signal?: AbortSignal) {
  const { Input, MP4, QTFF, Output, Mp4OutputFormat, BufferTarget,
    EncodedAudioPacketSource, EncodedPacketSink } = await import('mediabunny');
  const input = new Input({ formats: [MP4, QTFF], source });
  try {
    if (size <= 0 || size > maxVideoBytes) throw new Error('Choose a video up to 256 MiB.');
    signal?.throwIfAborted();
    const tracks = await input.getAudioTracks();
    if (!tracks.length) throw new Error('This video has no audio track.');
    if (tracks.length !== 1 || await tracks[0].getCodec() !== 'aac') {
      throw new Error('Choose an MP4 or MOV with one AAC audio track.');
    }
    const audio = tracks[0];
    const config = await audio.getDecoderConfig();
    if (!config) throw new Error('The AAC track could not be read.');
    const sink = new EncodedPacketSink(audio);
    const first = await sink.getFirstPacket();
    if (!first) throw new Error('The audio track is empty.');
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
        bytes += packet.byteLength;
        if (bytes > maxAudioBytes || ++count > 800000) {
          throw new Error('The extracted audio is too large. Choose a shorter video.');
        }
        await packets.add(packet.clone({ timestamp: packet.timestamp - first.timestamp }),
          count === 1 ? { decoderConfig: config } : undefined);
      }
      signal?.throwIfAborted();
      packets.close();
      await output.finalize();
      return { buffer: target.buffer!, offsetMs: Math.round(first.timestamp * 1000) };
    } catch (error) {
      if (output.state === 'started') await output.cancel();
      throw error;
    }
  } finally {
    input.dispose();
  }
}

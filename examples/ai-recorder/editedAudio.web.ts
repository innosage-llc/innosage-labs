import type { AudioSampleSink, AudioSampleSource, EncodedPacketSink } from 'mediabunny';
import { readMovieTimeline } from './subtitleMovieTimeline.ts';
import { withBrowserAudioStage } from './subtitleAudioStage.web.ts';
import { AudioStorageError, subtitleBlobMedia, type AudioStage } from './subtitleVideo.ts';

const unsupportedEdit = 'This video uses an unsupported audio edit timeline.';
export const unsupportedCodec = 'This browser cannot process this edit locally. Try a browser with AAC encoding or export the audible track as M4A.';

type Interval = { start: number; end: number; sampleRate: number; numberOfChannels: number };

// An edit that only delays the entire track can still be copied. Prove
// this in decode order from the first unit, preserving the AAC overlap state.
// Neither the last packet's declared duration nor its timestamp alone can
// rule out speech hidden in a short last frame or reordered interior packet.
async function canCopyWholeTrack(sink: AudioSampleSink, packets: EncodedPacketSink,
  { start, end, sampleRate, numberOfChannels }: Interval, signal: AbortSignal) {
  const timing = packets.packets(undefined, undefined, { metadataOnly: true });
  let next = start;
  try {
    for await (const sample of sink.samples()) {
      try {
        signal.throwIfAborted();
        const packet = await timing.next();
        if (packet.done || sample.numberOfFrames !== 1024 || sample.sampleRate !== sampleRate ||
            sample.numberOfChannels !== numberOfChannels || Math.round(sample.timestamp * sampleRate) !== next ||
            Math.round(packet.value.timestamp * sampleRate) !== next || next >= end) return false;
        const frames = Math.min(1024, end - next);
        if (Math.round(packet.value.duration * sampleRate) !== frames) return false;
        if (frames < 1024) {
          const padding = new Float32Array((1024 - frames) * numberOfChannels);
          sample.copyTo(padding, { format: 'f32', planeIndex: 0, frameOffset: frames, frameCount: 1024 - frames });
          if (padding.some(value => value !== 0)) return false;
        }
        next += frames;
      } finally { sample.close(); }
    }
    return next === end && !!(await timing.next()).done;
  } finally { await timing.return(); }
}

// One AAC access unit per decoded block. Use the packet clock, not the
// decoder's smoothed timestamps: an MP4 concat may declare short internal
// silences. Clip the actual PCM before encoding, including both edge packets.
async function encodeInterval(sink: AudioSampleSink, packets: EncodedPacketSink, encoder: AudioSampleSource,
  { start, end, sampleRate, numberOfChannels }: Interval, signal: AbortSignal) {
  const { AudioSample } = await import('mediabunny');
  const timing = packets.packets(undefined, undefined, { metadataOnly: true });
  let next = start;
  // WebKit can emit its first AAC packets with shifted timestamps if it
  // receives a short first block. Feed PCM in full AAC-LC blocks and flush
  // only the audible tail. No hidden sample is used for padding.
  const block = new Float32Array(1024 * numberOfChannels);
  let used = 0;
  let previousEnd: number | undefined;
  let decodedEnd: number | undefined;
  try {
    for await (const sample of sink.samples()) {
      try {
        signal.throwIfAborted();
        const result = await timing.next();
        if (result.done || sample.sampleRate !== sampleRate || sample.numberOfChannels !== numberOfChannels) {
          throw new Error(unsupportedEdit);
        }
        const packet = result.value;
        const at = Math.round(packet.timestamp * sampleRate);
        const until = Math.round((packet.timestamp + packet.duration) * sampleRate);
        // Chrome can return one continuous decode clock; WebKit can return
        // the actual PTS after a gap. Accept only those two exact cases.
        const observed = Math.round(sample.timestamp * sampleRate);
        if (!Number.isSafeInteger(at) || !Number.isSafeInteger(until) || until <= at ||
            (previousEnd !== undefined && previousEnd !== at) ||
            (observed !== at && observed !== decodedEnd)) throw new Error(unsupportedEdit);
        decodedEnd = observed + sample.numberOfFrames;
        previousEnd = until;
        const stop = Math.min(at + sample.numberOfFrames, until, end);
        if (stop <= start) continue;
        // Only pad the silence declared between consecutive packets. Never
        // fill in a missing decode, an unknown prefix or a truncated ending.
        if (at >= end || (next === start && at > start)) throw new Error(unsupportedEdit);
        while (next < stop) {
          signal.throwIfAborted();
          const count = Math.min(1024 - used, (next < at ? at : stop) - next);
          const view = block.subarray(used * numberOfChannels, (used + count) * numberOfChannels);
          if (next < at) view.fill(0);
          else sample.copyTo(view, { format: 'f32', planeIndex: 0, frameOffset: next - at, frameCount: count });
          next += count;
          used += count;
          if (used === 1024 || next === end) {
            const clip = new AudioSample({ format: 'f32', data: block.subarray(0, used * numberOfChannels),
              numberOfChannels, sampleRate, timestamp: (next - start - used) / sampleRate });
            try { await encoder.add(clip); } finally { clip.close(); }
            used = 0;
          }
        }
        if (next === end) return;
      } finally { sample.close(); }
    }
    throw new Error(unsupportedEdit);
  } finally { await timing.return(); }
}

async function encodeToStage(sink: AudioSampleSink, packets: EncodedPacketSink, interval: Interval, bitrate: number,
  stage: AudioStage, signal: AbortSignal) {
  const { AudioSampleSource, Output, Mp4OutputFormat, StreamTarget } = await import('mediabunny');
  let size = 0;
  const target = new StreamTarget(new WritableStream({
    async write({ position, data }) {
      signal.throwIfAborted();
      try { await stage.write(position, data); }
      catch { throw new AudioStorageError(); }
      size = Math.max(size, position + data.byteLength);
    },
  }), { chunked: true, chunkSize: 512 * 1024 });
  const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: false }) });
  const encoded = new AudioSampleSource({ codec: 'aac', bitrate });
  output.addAudioTrack(encoded);
  await output.start();
  try {
    await encodeInterval(sink, packets, encoded, interval, signal);
    signal.throwIfAborted();
    encoded.close();
    await output.finalize();
    signal.throwIfAborted();
    try { await stage.finish(size); }
    catch { throw new AudioStorageError(); }
  } catch (error) {
    if (output.state === 'started') await output.cancel();
    throw error;
  }
}

// Apple Recorder movies can have 2,112 samples of encoder delay. We cannot
// assume that's silence: an ordinary trim can look identical. Only handle a
// single forward edit (+ optional leading gap) with a complete movie clock.
export async function renderEditedAudio(file: Blob, signal: AbortSignal) {
  const media = subtitleBlobMedia(file);
  const { audioBounds: bounds, durationMs, fragmented } = await readMovieTimeline((start, end) => {
    signal.throwIfAborted();
    return media.read(start, end);
  }, media.size);
  if (!bounds) return;
  const { Input, BlobSource, MP4, QTFF, AudioSampleSink, EncodedPacketSink, canEncodeAudio } = await import('mediabunny');
  const input = new Input({ formats: [MP4, QTFF], source: new BlobSource(file) });
  try {
    const tracks = await input.getAudioTracks();
    const track = tracks[0];
    if (tracks.length !== 1 || await track.getCodec() !== 'aac') return; // standard import format error
    const sampleRate = await track.getSampleRate();
    const packets = new EncodedPacketSink(track);
    const first = await packets.getFirstPacket({ metadataOnly: true });
    if (!first) return; // standard empty-track error
    if (fragmented || !durationMs || bounds.end > durationMs / 1000 + 0.0005) {
      throw new Error(unsupportedEdit);
    }
    const numberOfChannels = await track.getNumberOfChannels();
    if (!await track.canDecode()) throw new Error(unsupportedCodec);
    // Use the same start rounding as the demuxer. Only whole frames contained
    // in the edit are eligible; 1e-6 of one sample absorbs floating point noise.
    const start = Math.round(bounds.start * sampleRate);
    const end = start + Math.floor((bounds.end - bounds.start) * sampleRate + 1e-6);
    if (!Number.isSafeInteger(end) || end <= start) throw new Error(unsupportedEdit);
    const interval = { start, end, sampleRate, numberOfChannels };
    // An exact one-packet trim still needs overlap from the preceding unit.
    if (Math.round(first.timestamp * sampleRate) === start &&
        (await track.getDecoderConfig())?.codec === 'mp4a.40.2' &&
        await canCopyWholeTrack(new AudioSampleSink(track), packets, interval, signal)) return;
    const bitrate = numberOfChannels === 1 ? 96_000 : 160_000;
    if (!('AudioEncoder' in globalThis) || !globalThis.AudioEncoder ||
        !await canEncodeAudio('aac', { sampleRate, numberOfChannels, bitrate })) {
      throw new Error(unsupportedCodec);
    }
    let audio: Blob | undefined;
    signal.throwIfAborted();
    await withBrowserAudioStage(blob => { audio = blob; }, stage =>
      encodeToStage(new AudioSampleSink(track), packets, interval, bitrate, stage, signal), signal);
    signal.throwIfAborted();
    if (!audio) throw new AudioStorageError();
    return { audio, offsetMs: Math.round(bounds.start * 1000), durationMs };
  } finally { input.dispose(); }
}

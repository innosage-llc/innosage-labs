import { sparseBlackFrames } from './blackFrames';
import type { StreamTargetChunk } from 'mediabunny';
import { readMovieTimeline } from './subtitleMovieTimeline';

export class SmallerVideoError extends Error {}

// Quantizers are codec-specific. Fall back to a bitrate on encoders without
// quantizer control. No preset changes resolution, timing or audio settings.
const profiles = {
  detail:   { hevc: 25, avc: 25, bitsPerPixel: 2.5 },
  balanced: { hevc: 32, avc: 28, bitsPerPixel: 2.0 },
  small:    { hevc: 35, avc: 31, bitsPerPixel: 1.5 },
};
export type VideoProfile = keyof typeof profiles;

const unsupported = 'This browser cannot convert this video. Try the original file in the latest desktop Chrome.';
const incomplete = 'The full recording could not be verified. Your original is unchanged.';

// The MP4 writer can revisit the header. Blob slices preserve the rest of the
// file without allocating a second hour-long buffer to patch a few bytes.
export function movieTarget(signal: AbortSignal, type = 'video/mp4') {
  let file = new Blob();
  return {
    stream: new WritableStream<StreamTargetChunk>({
      write({ position, data }) {
        signal.throwIfAborted();
        if (position > file.size) throw new SmallerVideoError(incomplete);
        file = new Blob([file.slice(0, position), data, file.slice(position + data.byteLength)],
          { type });
      },
    }),
    result: () => file,
  };
}

export async function createSmallerVideo(
  source: Blob, signal: AbortSignal, progress: (fraction: number) => void, profile: VideoProfile = 'balanced',
) {
  const { Input, BlobSource, MP4, QTFF, WEBM, Output, Mp4OutputFormat, StreamTarget, Conversion, Quality, canEncodeVideo, canDecodeVideo } =
    await import('mediabunny');
  signal.throwIfAborted();
  const input = new Input({ source: new BlobSource(source), formats: [MP4, QTFF, WEBM] });
  try {
    const [videos, audio, format] = await Promise.all([input.getVideoTracks(), input.getAudioTracks(), input.getFormat()]);
    if (videos.length !== 1 || audio.length > 1) {
      throw new SmallerVideoError('Choose a movie with one video track and at most one audio track.');
    }
    const video = videos[0];
    const [width, height, duration] = await Promise.all([
      video.getDisplayWidth(), video.getDisplayHeight(), input.computeDuration(),
    ]);
    let end = duration;
    if (format === MP4 || format === QTFF) {
      const movie = await readMovieTimeline(async (start, stop) => {
        signal.throwIfAborted();
        return new Uint8Array(await source.slice(start, stop).arrayBuffer());
      }, source.size, true);
      if (!movie.fragmented && movie.durationMs) end = movie.durationMs / 1000;
      // Do not expand an edited excerpt into audio outside its playback range.
      // Allow the codec delay and final packet padding of camera AAC tracks.
      if (movie.audioBounds && audio[0]) {
        const first = await audio[0].getFirstTimestamp();
        const last = await audio[0].computeDuration();
        const rate = await audio[0].getSampleRate();
        if (first < movie.audioBounds.start - 2113 / rate || last > movie.audioBounds.end + 1025 / rate) {
          throw new SmallerVideoError('This movie has an unsupported audio trim. Use the original recording.');
        }
      }
    }
    if (!Number.isFinite(end) || end <= 0 || !width || !height) throw new SmallerVideoError(incomplete);
    signal.throwIfAborted();
    const target = movieTarget(signal);
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(target.stream, { chunked: true, chunkSize: 1024 * 1024 }),
    });
    const channels = audio[0] ? await audio[0].getNumberOfChannels() : 0;
    const selected = profiles[profile];
    const bitrate = Math.round(width * height * selected.bitsPerPixel);
    const quality = new Quality({ quantizer: selected.hevc, bitrate });
    const hevc = document.createElement('video').canPlayType('video/mp4; codecs="hvc1.1.6.L120.B0"') &&
      await canDecodeVideo('hevc') && await canEncodeVideo('hevc', { width, height, quality });
    const videoEnd = Math.min(end, await video.computeDuration());
    const aac = await audio[0]?.getCodec() === 'aac';
    const conversion = await Conversion.init({
      input, output, tracks: 'primary', tags: {}, trim: { start: 0, end },
      video: {
        codec: hevc ? 'hevc' : 'avc',
        quality: hevc ? quality : new Quality({ quantizer: selected.avc, bitrate }),
        keyFrameInterval: 5, process: sparseBlackFrames(videoEnd),
      },
      audio: aac ? { codec: 'aac' } : { codec: 'aac', quality: new Quality({ bitrate: channels > 1 ? 192_000 : 128_000 }) },
    });
    if (!conversion.isValid || conversion.discardedTracks.length) throw new SmallerVideoError(unsupported);
    signal.throwIfAborted();
    const cancel = () => { void conversion.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      conversion.onProgress = fraction => progress(Math.min(0.99, fraction));
      await conversion.execute();
      signal.throwIfAborted();
    } finally { signal.removeEventListener('abort', cancel); }

    const result = target.result();
    const check = new Input({ source: new BlobSource(result), formats: [MP4] });
    try {
      const [picture, sound, length] = await Promise.all([
        check.getPrimaryVideoTrack(), check.getPrimaryAudioTrack(), check.computeDuration(),
      ]);
      if (!picture || !!sound !== !!channels || !Number.isFinite(length) || Math.abs(length - end) > 0.25) {
        throw new SmallerVideoError(incomplete);
      }
      if (await picture.getDisplayWidth() !== width || await picture.getDisplayHeight() !== height ||
          (sound && await sound.getNumberOfChannels() !== channels)) throw new SmallerVideoError(incomplete);
      for (const [original, encoded] of [[video, picture], [audio[0], sound]] as const) {
        if (!original || !encoded) continue;
        const expected = Math.min(end, await original.computeDuration());
        if (Math.abs(await encoded.computeDuration() - expected) > 0.25) throw new SmallerVideoError(incomplete);
      }
    } finally { check.dispose(); }
    signal.throwIfAborted();
    if (result.size >= source.size) throw new SmallerVideoError('This copy would be as large as the original or larger. Keep the original.');
    return result;
  } finally { input.dispose(); }
}

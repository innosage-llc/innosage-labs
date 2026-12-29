import test from 'node:test';
import assert from 'node:assert/strict';
import { recordingSubtitles } from './recordingSubtitles.ts';
import { serializeSubtitles } from './subtitles.ts';
import { parseSubtitleVideoTiming } from './subtitleVideoTiming.ts';

test('original ranges survive reopening, video delay, Unicode and hour rollover', () => {
  const source = '[00:00.125 - 00:02.250] café 你好\n\n[00:59:59.999 - 01:00:01.000] encore\n';
  const expected = '1\n00:00:00,000 --> 00:00:02,125\n\u200B\n\n2\n00:00:02,125 --> 00:00:04,250\ncafé 你好\n\n3\n01:00:01,999 --> 01:00:03,000\nencore\n';
  assert.equal(recordingSubtitles(source, parseSubtitleVideoTiming('2000')), expected);
  assert.equal(recordingSubtitles(source, parseSubtitleVideoTiming('{"offsetMs":2000}')), expected);
});

test('reject absent and invalid timing without inventing durations', () => {
  for (const text of ['', 'untimed speech', '[00:01] only a start', '[00:02 - 00:01] reversed']) {
    assert.throws(() => recordingSubtitles(text));
  }
  assert.throws(() => serializeSubtitles([{ startMs: NaN, endMs: 100, text: 'A' }]));
});

test('video SRT spans the movie while speech stays on the original timeline', () => {
  const original = '[00:00.320 - 00:01.760] The first cue starts here.\n[00:03.360 - 00:05.200] Second sentence.';
  const anchored = recordingSubtitles(original, parseSubtitleVideoTiming('{"offsetMs":1936,"durationMs":12000}'));
  assert.equal(anchored,
    '1\n00:00:00,000 --> 00:00:02,256\n\u200B\n\n2\n00:00:02,256 --> 00:00:03,696\nThe first cue starts here.\n\n3\n00:00:05,296 --> 00:00:07,136\nSecond sentence.\n\n4\n00:00:07,136 --> 00:00:12,000\n\u200B\n');
  assert.equal(recordingSubtitles(original, { offsetMs: 1936 }),
    anchored.slice(0, anchored.lastIndexOf('\n\n4\n') + 1));
  assert.doesNotMatch(recordingSubtitles(original), /\u200B/);
});

test('clamp timed speech to the movie end and discard cues outside it', () => {
  const original = '[00:00.100 - 00:01.300] Closing\n[00:01.400 - 00:01.500] Outside';
  assert.equal(recordingSubtitles(original, { offsetMs: 1000, durationMs: 2000 }),
    '1\n00:00:00,000 --> 00:00:01,100\n\u200B\n\n2\n00:00:01,100 --> 00:00:02,000\nClosing\n');
});

import { readFile } from 'node:fs/promises';
import { BufferSource, Input, MP4 } from 'mediabunny';
import { extractSubtitleAudio as remux } from './subtitleVideo.ts';
import { readMovieTimeline } from './subtitleMovieTimeline.ts';

// In-memory fixture only. Production writes directly to its private stage.
async function extractSubtitleAudio(media, signal, origin) {
  const data = Buffer.alloc(64 * 1024);
  let buffer;
  const timing = await remux(media, {
    async write(position, bytes) {
      assert.ok(position + bytes.length <= data.length);
      data.set(bytes, position);
    },
    async finish(size) { buffer = data.subarray(0, size); },
  }, signal, origin);
  return { buffer, ...timing };
}

test('extract AAC only and retain the MOV presentation offset measured by ffprobe', async () => {
  const bytes = await readFile(new URL('./test-fixtures/subtitles/three-tones.mov', import.meta.url));
  const { buffer, offsetMs, durationMs } = await extractSubtitleAudio({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });
  // 16 kHz AAC has a 64 ms priming packet. ffprobe reports the first movie PTS at 1.936 s.
  assert.equal(offsetMs, 1936);
  assert.equal(durationMs, 6000);
  const result = new Input({ formats: [MP4], source: new BufferSource(buffer) });
  try {
    assert.equal((await result.getVideoTracks()).length, 0);
    const track = await result.getPrimaryAudioTrack();
    assert.equal(await track.getCodec(), 'aac');
    assert.equal(await track.getFirstTimestamp(), 0);
  } finally { result.dispose(); }
  const original = '[00:00.314 - 00:00.464] One\n[00:01.314 - 00:01.464] 二\n[00:02.314 - 00:02.464] Trois';
  assert.deepEqual(recordingSubtitles(original, { offsetMs, durationMs }).match(/^.* --> .*$/gm), [
    '00:00:00,000 --> 00:00:02,250', '00:00:02,250 --> 00:00:02,400', '00:00:03,250 --> 00:00:03,400',
    '00:00:04,250 --> 00:00:04,400', '00:00:04,400 --> 00:00:06,000',
  ]);
});

test('recover the presentation end when the movie header has no duration', async () => {
  const bytes = await readFile(new URL('./test-fixtures/subtitles/three-tones.mov', import.meta.url));
  const header = bytes.indexOf('mvhd') + 4;
  assert.ok(header > 4 && bytes[header] === 0);
  bytes.writeUInt32BE(0, header + 16);
  const result = await extractSubtitleAudio({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });
  assert.equal(result.offsetMs, 1936);
  assert.equal(result.durationMs, 6000);
});

test('retain speech in fragments beyond the initial header duration', async () => {
  const bytes = await readFile(new URL('./test-fixtures/subtitles/fragmented-short-header.mp4', import.meta.url));
  // This synthetic MP4 has a 533 ms movie header and a 2.021 s packet timeline.
  const { offsetMs, durationMs } = await extractSubtitleAudio({
    size: bytes.length, read: async (start, end) => bytes.subarray(start, end),
  });
  assert.equal(durationMs, 2021);
  assert.deepEqual(recordingSubtitles('[00:00.700 - 00:00.800] Speech', { offsetMs, durationMs }).match(/^.* --> .*$/gm), [
    '00:00:00,000 --> 00:00:00,700', '00:00:00,700 --> 00:00:00,800', '00:00:00,800 --> 00:00:02,021',
  ]);
});

test('reject video without audio, invalid source lengths, and cancellation', async () => {
  const bytes = await readFile(new URL('./test-fixtures/subtitles/no-audio.mp4', import.meta.url));
  await assert.rejects(extractSubtitleAudio({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) }), /no audio track/);
  for (const size of [0, -1, NaN, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(extractSubtitleAudio({ size, read: async () => assert.fail('invalid length was read') }), /non-empty/);
  }
  await assert.rejects(extractSubtitleAudio({size: bytes.length, read: async () => bytes}, AbortSignal.abort()), /abort/i);
});

test('clip retained negative AAC priming without losing later speech', () => {
  const cues = '[00:00.000 - 00:00.050] primer\n[00:00.055 - 00:00.300] café\n[00:00.500 - 00:00.750] 你好';
  assert.equal(recordingSubtitles(cues, { offsetMs: -64 }),
    '1\n00:00:00,000 --> 00:00:00,236\ncafé\n\n2\n00:00:00,436 --> 00:00:00,686\n你好\n');
});

test('picker and camera both seek past 4 GiB to remux AAC without buffering the movie', async () => {
  const bytes = await readFile(new URL('./test-fixtures/subtitles/three-tones.mov', import.meta.url));
  // Insert an extended-size free box before the trailing movie index. The media
  // offsets stay valid, but finding the timing now requires a 64-bit seek.
  const index = bytes.indexOf('moov') - 4;
  assert.ok(index > bytes.indexOf('mdat'));
  const gap = 2 ** 32;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(1, 0);
  header.write('free', 4);
  header.writeBigUInt64BE(BigInt(gap), 8);
  const prefix = Buffer.concat([bytes.subarray(0, index), header]);
  let totalRead = 0;
  const media = {
    size: bytes.length + gap,
    async read(start, end) {
      totalRead += end - start;
      assert.ok(totalRead < 1024 * 1024);
      const block = Buffer.alloc(end - start);
      if (start < prefix.length) prefix.copy(block, 0, start, Math.min(prefix.length, end));
      if (end > index + gap) bytes.copy(block, Math.max(0, index + gap - start), Math.max(index, start - gap), end - gap);
      return block;
    },
  };
  for (const origin of [undefined, 'camera']) {
    totalRead = 0;
    const result = await extractSubtitleAudio(media, undefined, origin);
    assert.equal(result.offsetMs, 1936);
    assert.equal(result.durationMs, 6000);
    assert.ok(result.buffer.byteLength > 0 && result.buffer.byteLength < bytes.length);
  }
});

test('scan more than 4096 boxes and skip large index padding without reading it', async () => {
  const pad = 64 * 1024 * 1024;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(pad);
  header.write('moov', 4);
  header.writeUInt32BE(pad - 8, 8);
  header.write('free', 12);
  const small = Buffer.alloc(8);
  small.writeUInt32BE(8);
  small.write('free', 4);
  const timeline = await readMovieTimeline(async (start, end) => {
    assert.ok(end - start <= 16);
    return start < pad ? header.subarray(start) : small;
  }, pad + 4097 * 8);
  assert.equal(timeline.fragmented, false);
  const bad = Buffer.from(small);
  bad.writeUInt32BE(4);
  await assert.rejects(readMovieTimeline(async () => bad, 8), /unsupported/);
});

test('a follow-up keeps movie padding but clips visible text at both edges of the selected take', () => {
  const first = recordingSubtitles('[00:02.000 - 00:03.500] Final words.\n[00:03.600 - 00:04.000] Outside.',
    { offsetMs: 0, durationMs: 5700 }, { startMs: 0, endMs: 2400 });
  assert.match(first, /00:00:02,000 --> 00:00:02,400\nFinal words\./);
  assert.match(first, /00:00:02,400 --> 00:00:05,700\n\u200b/);
  assert(!first.includes('Outside.'));
  const second = recordingSubtitles('[00:00.000 - 00:00.800] Next.',
    { offsetMs: 2200, durationMs: 5700 }, { startMs: 2400, endMs: 5700 });
  assert.match(second, /00:00:02,400 --> 00:00:03,000\nNext\./);
});

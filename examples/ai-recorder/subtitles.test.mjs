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
import { extractSubtitleAudio } from './subtitleVideo.ts';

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

test('reject oversized contiguous indexes before the demuxer allocates them', async () => {
  for (const type of ['moov', 'moof', 'mfra']) {
    const header = Buffer.alloc(16);
    header.writeUInt32BE(64 * 1024 * 1024);
    header.write(type, 4);
    await assert.rejects(extractSubtitleAudio({
      size: header.readUInt32BE(0),
      async read(start, end) {
        assert.deepEqual([start, end], [0, 16]);
        return header;
      },
    }), /too much metadata/);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { recordingSubtitles } from './recordingSubtitles.ts';
import { serializeSubtitles } from './subtitles.ts';

test('original ranges survive reopening, video delay, Unicode and hour rollover', () => {
  const source = '[00:00.125 - 00:02.250] café 你好\n\n[00:59:59.999 - 01:00:01.000] encore\n';
  const expected = '1\n00:00:02,125 --> 00:00:04,250\ncafé 你好\n\n2\n01:00:01,999 --> 01:00:03,000\nencore\n';
  assert.equal(recordingSubtitles(source, 2000), expected);
  assert.equal(recordingSubtitles(source, 2000), expected);
});

test('reject absent and invalid timing without inventing durations', () => {
  for (const text of ['', 'untimed speech', '[00:01] only a start', '[00:02 - 00:01] reversed']) {
    assert.throws(() => recordingSubtitles(text));
  }
  assert.throws(() => serializeSubtitles([{ startMs: NaN, endMs: 100, text: 'A' }]));
});

import { readFile } from 'node:fs/promises';
import { BufferSource, Input, MP4 } from 'mediabunny';
import { extractSubtitleAudio, maxVideoBytes } from './subtitleVideo.ts';

test('extract AAC only and retain the MOV presentation offset measured by ffprobe', async () => {
  const bytes = await readFile(new URL('./test-fixtures/subtitles/three-tones.mov', import.meta.url));
  const { buffer, offsetMs } = await extractSubtitleAudio({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });
  // 16 kHz AAC has a 64 ms priming packet. ffprobe reports the first movie PTS at 1.936 s.
  assert.equal(offsetMs, 1936);
  const result = new Input({ formats: [MP4], source: new BufferSource(buffer) });
  try {
    assert.equal((await result.getVideoTracks()).length, 0);
    const track = await result.getPrimaryAudioTrack();
    assert.equal(await track.getCodec(), 'aac');
    assert.equal(await track.getFirstTimestamp(), 0);
  } finally { result.dispose(); }
  const original = '[00:00.314 - 00:00.464] One\n[00:01.314 - 00:01.464] 二\n[00:02.314 - 00:02.464] Trois';
  assert.deepEqual(recordingSubtitles(original, offsetMs).match(/^.* --> .*$/gm), [
    '00:00:02,250 --> 00:00:02,400', '00:00:03,250 --> 00:00:03,400', '00:00:04,250 --> 00:00:04,400',
  ]);
});

test('reject video without audio, oversized video, and cancellation', async () => {
  const bytes = await readFile(new URL('./test-fixtures/subtitles/no-audio.mp4', import.meta.url));
  await assert.rejects(extractSubtitleAudio({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) }), /no audio track/);
  await assert.rejects(extractSubtitleAudio({size: maxVideoBytes + 1, read: async () => bytes}), /256 MiB/);
  await assert.rejects(extractSubtitleAudio({size: bytes.length, read: async () => bytes}, AbortSignal.abort()), /abort/i);
});

test('clip retained negative AAC priming without losing later speech', () => {
  const cues = '[00:00.000 - 00:00.050] primer\n[00:00.055 - 00:00.300] café\n[00:00.500 - 00:00.750] 你好';
  assert.equal(recordingSubtitles(cues, -64),
    '1\n00:00:00,000 --> 00:00:00,236\ncafé\n\n2\n00:00:00,436 --> 00:00:00,686\n你好\n');
});

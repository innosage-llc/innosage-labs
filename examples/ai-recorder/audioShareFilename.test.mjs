import assert from 'node:assert/strict';
import test from 'node:test';
import { audioShareFilename, defaultM4AFilename } from './audioShareFilename.ts';

test('uses a recognizable recording name with one M4A extension', () => {
  assert.equal(audioShareFilename('Field notes.M4A'), 'Field notes.M4A');
  assert.equal(audioShareFilename('20261203-153742.m4a'), '20261203-153742.m4a');
  assert.equal(audioShareFilename('2026/11/20, 9:30 AM'), 'AI Recorder - 2026 11 20, 9 30 AM.m4a');
});

test('names unnamed M4A captures from local start time without exposing the storage identity', () => {
  const start = new Date(2026, 11, 3, 9, 7, 2).getTime();
  assert.equal(defaultM4AFilename(`Recording-${start}-first.m4a`), '20261203-090702.m4a');
  assert.equal(defaultM4AFilename(`Recording-${start}-second.m4a`), '20261203-090702.m4a');
  assert.equal(defaultM4AFilename(`Recording-${start}-first.webm`), undefined);
  assert.equal(defaultM4AFilename(`Import-${start}-first.m4a`), undefined);
  assert.equal(defaultM4AFilename('Recording-9999999999999999-first.m4a'), undefined);
});

test('removes path separators, special characters and bidi controls', () => {
  assert.equal(audioShareFilename('../clip\\part:one?.m4a'), 'AI Recorder - clip part one.m4a');
  assert.equal(audioShareFilename('x\u202ey\u0000.m4a'), 'AI Recorder - x y.m4a');
  assert.equal(audioShareFilename('..\\?.m4a'), 'AI Recorder.m4a');
});

test('keeps a long Unicode label under the filename byte limit', () => {
  const name = audioShareFilename('会议🎙'.repeat(120) + '.m4a');
  assert.match(name, /^AI Recorder - 会议🎙.*\.m4a$/u);
  assert.ok(Buffer.byteLength(name) <= 255);
});

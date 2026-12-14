// macOS + Xcode + FFmpeg: node --test modules/recorder-media-probe/apple-tests/editedMovie.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import ts from 'typescript';
import { readMovieTimeline } from '../../../subtitleMovieTimeline.ts';
import { AudioStorageError, extractSubtitleAudio } from '../../../subtitleVideo.ts';

const tmp = mkdtempSync(join(tmpdir(), 'apple-audio-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
for (const name of ['DocumentPicker', 'recorder-audio-stage']) mkdirSync(join(tmp, name));
const executable = join(tmp, 'test');
execFileSync('xcrun', ['swiftc', '-j1', '../ios/EditedMovie.swift', 'Render.swift', '-o', executable],
  { cwd: import.meta.dirname });

const fixture = name => readFileSync(new URL('../../../test-fixtures/subtitles/' + name, import.meta.url));
const camera = fixture('recorder-priming.mp4');
const file = data => ({ size: data.length, read: async (a, b) => data.subarray(a, b) });
const script = ts.transpileModule(readFileSync(new URL('../../../nativeEditedAudio.ios.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function prepare(data, cancelAfter = 0) {
  const source = join(tmp, 'DocumentPicker', crypto.randomUUID() + '.mp4');
  const target = join(tmp, 'recorder-audio-stage', crypto.randomUUID() + '.pending.m4a');
  const controller = new AbortController();
  writeFileSync(source, data);
  writeFileSync(target, '');
  let finished = 0, cancellations = 0;
  const renderer = {
    renderEditedAudio(src, dst, start, end) {
      const result = JSON.parse(execFileSync(executable, [tmp, src, dst, start, end, cancelAfter].map(String)));
      if (result.error === 'cancelled') controller.abort();
      return result;
    },
    cancelEditedAudio(uri) { assert.equal(uri, target); cancellations++; },
  };
  const api = {};
  const deps = { expo: { requireNativeModule: () => renderer },
    './subtitleMovieTimeline': { readMovieTimeline }, './subtitleVideo': { AudioStorageError } };
  new Function('require', 'exports', script)(name => deps[name], api);
  const finish = size => { assert.ok(size); assert.equal(size, statSync(target).size); finished++; };
  const run = () => api.renderNativeEdit(file(data), source, target, { finish }, controller.signal);
  return { source, target, run, stats: () => [finished, cancellations] };
}

function pcm(data, raw = false) {
  // Ignore edit lists AND strip the packet table to catch hidden content.
  const exec = (input, ...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args, '-'], { input });
  const bytes = raw ? exec(data, '-ignore_editlist', '1', '-i', 'pipe:0', '-vn', '-c:a', 'copy', '-f', 'adts') : data;
  const decoded = exec(bytes, ...(raw ? ['-f', 'aac'] : []), '-i', 'pipe:0', '-ac', '1', '-ar', '48000', '-f', 's16le');
  return new Int16Array(decoded.buffer, decoded.byteOffset, decoded.length / 2);
}
const peak = samples => samples.reduce((n, v) => Math.max(n, Math.abs(v)), 0);
function tones(samples) {
  const times = [];
  for (let i = 0; i < samples.length; i += 240) {
    if (samples.subarray(i, i + 240).reduce((n, v) => n + v * v, 0) > 240 * 500 ** 2) times.push(i / 48);
  }
  return times.filter((v, i) => !i || v - times[i - 1] > 10);
}
async function render(data, offsetMs = 0, durationMs = 3000) {
  const s = prepare(data);
  assert.deepEqual(await s.run(), { offsetMs, durationMs });
  assert.deepEqual(s.stats(), [1, 0]);
  assert.deepEqual(readFileSync(s.source), data);
  return readFileSync(s.target);
}

test('real Apple writer priming is rejected by packet copy; render keeps all three cues', async () => {
  await assert.rejects(extractSubtitleAudio(file(camera), {}), /unsupported audio edit/);
  assert.deepEqual(tones(pcm(await render(camera))), [300, 1300, 2300]);
  const delayed = await render(fixture('three-tones.mov'), 1936, 6000);
  assert.equal(tones(pcm(delayed)).length, 3);
  assert.equal(await prepare(fixture('fragmented-short-header.mp4')).run(), undefined);
});

test('partial AAC packets: no hidden head or tail, no lost first syllable', async () => {
  for (const side of ['head', 'tail']) {
    const data = fixture('packet-' + side + '.mp4');
    assert.ok(peak(pcm(data, true)) > 10000);
    assert.ok(peak(pcm(await render(data, 0, 2000), true)) <= 2);
  }
  const splice = await render(fixture('packet-splice.mp4'), 0, 2000);
  assert.ok(peak(pcm(splice).subarray(0, 384)) > 5000);
});

test('a 250ms leading gap is metadata, not encoded twice; an inaudible selection stays silent', async () => {
  const b = Buffer.from(camera);
  const at = b.lastIndexOf('elst') + 12;
  b.writeUInt32BE(28800, at);
  b.writeUInt32BE(2112 + 28800, at + 4);
  b.writeUInt32BE(28800, b.lastIndexOf('tkhd') + 24);
  assert.ok(peak(pcm(await render(b), true)) <= 2);
  b.writeUInt32BE(2, at - 4);
  b.writeUInt32BE(48000, at);
  b.writeUInt32BE(2112 + 48000, at + 4);
  b.writeUInt32BE(60000, b.lastIndexOf('tkhd') + 24);
  for (const type of ['moov', 'trak', 'edts', 'elst']) {
    const size = b.lastIndexOf(type) - 4;
    b.writeUInt32BE(b.readUInt32BE(size) + 12, size);
  }
  const gap = Buffer.alloc(12);
  gap.writeUInt32BE(12000); gap.writeInt32BE(-1, 4); gap.writeUInt32BE(65536, 8);
  const middle = Buffer.concat([b.subarray(0, at), gap, b.subarray(at)]);
  assert.deepEqual(tones(pcm(await render(middle, 250))), [300]);
});

test('a 200ms gap in the compressed clock delays later cues without changing the movie clock', async () => {
  const b = Buffer.from(camera);
  const at = b.lastIndexOf('stts');
  assert.equal(b.readUInt32BE(at + 12), 143);
  for (const type of ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stts']) {
    const size = b.lastIndexOf(type) - 4;
    b.writeUInt32BE(b.readUInt32BE(size) + 16, size);
  }
  b.writeUInt32BE(146432 + 9600, b.lastIndexOf('mdhd') + 20);
  const table = Buffer.alloc(28);
  [3, 35, 1024, 1, 10624, 107, 1024].forEach((x, i) => table.writeUInt32BE(x, i * 4));
  const gap = Buffer.concat([b.subarray(0, at + 8), table, b.subarray(at + 20)]);
  assert.deepEqual(tones(pcm(await render(gap))), [300, 1500, 2500]);
});

test('no partial success, out-of-stage writes or hidden fallback after errors', async () => {
  const changed = Buffer.from(camera);
  changed.writeUInt32BE(32768, changed.lastIndexOf('elst') + 20);
  await assert.rejects(prepare(changed).run(), /unsupported audio edit/);
  const user = join(tmp, 'must-stay');
  writeFileSync(user, camera);
  const linked = prepare(camera);
  rmSync(linked.source);
  symlinkSync(user, linked.source);
  await assert.rejects(linked.run(), AudioStorageError);
  const crossed = prepare(camera);
  rmSync(crossed.target);
  symlinkSync(user, crossed.target);
  await assert.rejects(crossed.run(), AudioStorageError);
  const occupied = prepare(camera);
  writeFileSync(occupied.target, 'occupied');
  await assert.rejects(occupied.run(), AudioStorageError);
  assert.equal(readFileSync(occupied.target, 'utf8'), 'occupied');
  assert.deepEqual(readFileSync(user), camera);
  const stopped = prepare(camera, 50);
  await assert.rejects(stopped.run(), { name: 'AbortError' });
  assert.deepEqual(stopped.stats(), [0, 1]);
  assert.deepEqual(readFileSync(stopped.source), camera);
  await render(camera);
});

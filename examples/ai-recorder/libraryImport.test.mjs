import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importLibraryMedia, libraryImportAction } from './libraryImport.ts';
import { subtitleBlobMedia } from './subtitleVideo.ts';
import { noPlayableSamples, unreadablePayload } from './scripts/fixtures/library-import.mjs';

const fixture = name => readFileSync(new URL(name, import.meta.url));
const tone = fixture('./scripts/fixtures/recorder-test-tone.m4a');
const movie = name => fixture('./test-fixtures/subtitles/' + name);

function setup(name = 'tone.M4A', bytes = tone) {
  const busy = [], committed = [], probed = [];
  const selection = {
    name, media: subtitleBlobMedia(new Blob([bytes])),
    withAudioStage(run) {
      return run({ async write() {}, async finish(size) { selection.size = size; } });
    },
    async probe(video) { probed.push(video); return { decoded: true, durationMillis: 3000 }; },
    async commit(id, video, duration) { committed.push({ id, video, duration }); },
    dispose() { selection.disposed = true; },
  };
  const options = {
    attempt: { current: null }, pick: async () => selection,
    uuid: () => 'test-id', setBusy: value => busy.push(value),
  };
  return { options, selection, committed, probed, busy, run: () => importLibraryMedia(options) };
}

test('one action chooses start, cancellation or disabled for both display and press', () => {
  const calls = [];
  const action = (phase, blocked = false) => libraryImportAction(phase, blocked,
    () => calls.push('start'), () => calls.push('cancel'));
  for (const blocked of [action('recording'), action('idle', true)]) {
    assert.equal(blocked.disabled, true);
    blocked.onPress();
  }
  assert.equal(action('idle').label, 'Import audio');
  action('idle').onPress();
  assert.equal(action('importing').label, 'Cancel import');
  action('importing').onPress();
  const withDetailLocked = action('importing', true);
  assert.equal(withDetailLocked.disabled, false);
  withDetailLocked.onPress();
  assert.deepEqual(calls, ['start', 'cancel', 'cancel']);
});

test('synchronous repeated taps open one picker and dismissal stays quiet', async () => {
  const f = setup();
  let calls = 0;
  f.options.pick = async () => { calls++; };
  const outcomes = await Promise.all([f.run(), f.run()]);
  assert.deepEqual(outcomes, [{ kind: 'cancelled', message: '' }, undefined]);
  assert.equal(calls, 1);
  assert.deepEqual(f.busy, [true, false]);
  assert.equal(f.options.attempt.current, null);
});

test('reject bad media before decoding or publishing', async () => {
  for (const [name, bytes, expected] of [
    ['empty.m4a', Buffer.alloc(0), 'unsupported'], ['wrong.wav', tone, 'unsupported'],
    ['bad.m4a', Buffer.from('not an audio file'), 'malformed'],
    ['forged.m4a', noPlayableSamples(tone), 'malformed'],
    ['renamed.m4a', movie('no-audio.mp4'), 'videoTrack'],
    ['silent.mp4', movie('no-audio.mp4'), 'videoError'],
  ]) {
    const f = setup(name, bytes);
    assert.equal((await f.run()).kind, expected, name);
    assert.deepEqual(f.probed, []);
    assert.deepEqual(f.committed, []);
    assert.equal(f.selection.disposed, true);
  }
});

test('a valid packet table and positive duration cannot substitute for a decoded sample', async () => {
  const f = setup('damaged.m4a', unreadablePayload(tone));
  f.selection.probe = async () => ({ decoded: false, durationMillis: 3000 });
  assert.equal((await f.run()).kind, 'malformed');
  assert.deepEqual(f.committed, []);
});

test('cancellation during decoding drops the selection and releases the attempt', async () => {
  const f = setup();
  f.selection.probe = async () => { f.options.attempt.current.abort(); return { decoded: true }; };
  assert.deepEqual(await f.run(), { kind: 'cancelled', message: '' });
  assert.deepEqual(f.committed, []);
  assert.deepEqual(f.busy, [true, false]);
  assert.equal(f.selection.disposed, true);
  assert.equal(f.options.attempt.current, null);
});

test('failed write releases the slot, retry commits one original and keeps success after commit', async () => {
  const f = setup();
  const commit = f.selection.commit;
  f.selection.commit = async () => { throw new Error('no space'); };
  assert.equal((await f.run()).kind, 'saveFailed');
  f.selection.commit = async (...args) => { await commit(...args); f.options.attempt.current.abort(); };
  const result = await f.run();
  assert.equal(result.kind, 'saved');
  assert.match(result.id, /^Import-\d+-test-id\.m4a$/);
  assert.deepEqual(f.committed, [{ id: result.id, video: undefined, duration: 3000 }]);
  assert.deepEqual(f.busy, [true, false, true, false]);
});

test('MOV and fragmented MP4 pass the same extracted audio and timing through decode and save', async () => {
  for (const [name, duration] of [['three-tones.mov', 6000], ['fragmented-short-header.mp4', 2021]]) {
    const f = setup(name, movie(name));
    assert.equal((await f.run()).kind, 'saved');
    const video = f.committed[0].video;
    assert.equal(video, f.probed[0]);
    assert.ok(f.selection.size > 0);
    assert.ok(!('buffer' in video));
    assert.equal(video.durationMs, duration);
    if (name.endsWith('.mov')) assert.equal(video.offsetMs, 1936);
  }
});

test('stage failure or cancellation leaves no recording; a retry publishes once', async () => {
  const f = setup('tones.mov', movie('three-tones.mov'));
  const stage = f.selection.withAudioStage;
  for (const failAt of ['write', 'finish', 'cancel']) {
    f.selection.withAudioStage = async run => run({
      async write() {
        if (failAt === 'cancel') f.options.attempt.current.abort();
        if (failAt === 'write') throw new Error('No space');
      },
      async finish() { if (failAt === 'finish') throw new Error('No space'); },
    });
    assert.equal((await f.run()).kind, failAt === 'cancel' ? 'cancelled' : 'saveFailed');
    assert.deepEqual(f.probed, []);
    assert.deepEqual(f.committed, []);
    assert.equal(f.options.attempt.current, null);
  }
  f.selection.withAudioStage = stage;
  assert.equal((await f.run()).kind, 'saved');
  assert.equal(f.committed.length, 1);
});

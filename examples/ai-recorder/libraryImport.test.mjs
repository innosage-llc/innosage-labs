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

test('Cancel import during decoding works with navigation locked and releases the attempt', async () => {
  const f = setup();
  f.selection.probe = async () => {
    const action = libraryImportAction('importing', true, () => assert.fail('The import is already open'),
      () => f.options.attempt.current.abort());
    assert.equal(action.label, 'Cancel import');
    assert.equal(action.disabled, false);
    action.onPress();
    return { decoded: true };
  };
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

test('the mobile picker saves M4A as audio and dispatches MP4 directly to the original-video adapter', async () => {
  const audio = setup();
  audio.options.saveVideo = () => assert.fail('M4A must use the verified audio path');
  assert.equal((await audio.run()).kind, 'saved');
  assert.equal(audio.committed.length, 1);

  const video = setup('silent.MP4', movie('no-audio.mp4'));
  video.selection.withAudioStage = () => assert.fail('MP4 import must keep the original video');
  video.options.saveVideo = async selection => {
    assert.equal(selection, video.selection);
    return { id: 'local.mp4' };
  };
  assert.deepEqual(await video.run(), { kind: 'videoSaved', id: 'local.mp4', message: '' });
  assert.deepEqual([video.committed, video.probed], [[], []]);
  assert.equal(video.selection.disposed, true);
});

test('an invalid video or failed save leaves the picker ready to retry one video import', async () => {
  const video = setup('movie.mp4', movie('recorder-priming.mp4'));
  const picked = video.options.pick;
  video.options.pick = async () => undefined;
  video.options.saveVideo = () => assert.fail('Cancelled selection reached the video adapter');
  assert.equal((await video.run()).kind, 'cancelled');
  video.options.pick = picked;
  video.options.saveVideo = async () => null;
  assert.equal((await video.run()).kind, 'invalidVideo');
  video.options.saveVideo = async () => { throw new Error('no space'); };
  assert.equal((await video.run()).kind, 'videoSaveFailed');
  const videos = [];
  video.options.saveVideo = async ({ name }) => {
    videos.push(name);
    return { id: 'local.mp4' };
  };
  const [retry, repeat] = await Promise.all([video.run(), video.run()]);
  assert.equal(retry.kind, 'videoSaved');
  assert.equal(repeat, undefined);
  assert.deepEqual(videos, ['movie.mp4']);
  assert.deepEqual([video.committed, video.probed], [[], []]);
  assert.equal(video.options.attempt.current, null);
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

test('a native edit renderer shares cancellation, proof and atomic commit; declining keeps the original path', async () => {
  for (const mode of ['render', 'decline', 'cancel', 'reject']) {
    const f = setup('movie.mov', movie('three-tones.mov'));
    const timing = { offsetMs: 236, durationMs: 6400 };
    let calls = 0;
    f.selection.withAudioStage = (run, signal) => run({ async write() {}, async finish() {} }, async active => {
      assert.equal(active, signal);
      calls++;
      if (mode === 'cancel') f.options.attempt.current.abort();
      if (mode === 'reject') throw new Error('This video uses an unsupported audio edit timeline.');
      return mode === 'decline' ? undefined : timing;
    });
    const result = await f.run();
    assert.equal(calls, 1);
    if (mode === 'reject' || mode === 'cancel') {
      assert.equal(result.kind, mode === 'reject' ? 'videoError' : 'cancelled');
      assert.deepEqual([f.committed, f.probed], [[], []]);
    } else {
      assert.equal(result.kind, 'saved');
      assert.equal(f.committed.length, 1);
      assert.deepEqual(f.probed, [f.committed[0].video]);
      if (mode === 'render') assert.deepEqual(f.probed[0], timing);
      else assert.notDeepEqual(f.probed[0], timing);
    }
    assert.ok(f.selection.disposed);
  }
});

test('Android edit packets use AAC preroll only for decoding, trim both edges and preserve internal gaps', async () => {
  const { pumpEditPackets } = await import('./androidEditPackets.ts');
  const samples = [-2112, -1088, -64, 960, 2080, 3104].map((n, i) => ({
    timestamp: n / 48000, duration: (i === 3 ? 1120 : 1024) / 48000, data: Uint8Array.of(i),
  }));
  const intervals = [];
  const write = async buffer => {
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    for (let i = 0; i < buffer.length;) {
      const length = view.getUint32(i);
      intervals.push([view.getUint16(i + 4), view.getUint16(i + 6), view.getUint32(i + 8), buffer[i + 12]]);
      i += 12 + length;
    }
  };
  const run = packets => pumpEditPackets(packets, 48000, 0, 2304, write, new AbortController().signal);
  await run(samples);
  assert.deepEqual(intervals, [[0, 0, 0, 0], [0, 0, 0, 1], [64, 960, 0, 2],
    [0, 1024, 0, 3], [0, 224, 96, 4]]);
  await assert.rejects(run(samples.slice(0, 4)), /timeline/);
  await assert.rejects(run([samples[0], samples[2], samples[1]]), /timeline/);
  await assert.rejects(run(samples.slice(3)), /timeline/);
  // Last visible packet consumed. A later decode-order unit must not
  // overlap it in presentation time, even if no more PCM may be written.
  await assert.rejects(run([...samples.slice(0, 5), samples[3]]), /timeline/);
});

test('Android rejects an oversized AAC-LC access unit from metadata before decoder or payload allocation', async () => {
  const { renderAndroidEdit, pumpEditPackets } = await import('./androidEditPackets.ts');
  const source = Buffer.from(movie('recorder-priming.mp4'));
  // Set the last sample size on the mono track. Provide a virtual free box
  // after the movie so the invalid sample still lies within file bounds.
  const stsz = source.lastIndexOf('stsz');
  assert.equal(source.readUInt32BE(stsz + 8), 0);
  const samples = source.readUInt32BE(stsz + 12);
  source.writeUInt32BE(128 * 1024, stsz + 16 + 4 * (samples - 1));
  const header = Buffer.from([0, 2, 0, 0, 102, 114, 101, 101]);
  const reads = [];
  const media = {
    size: source.length + 128 * 1024,
    async read(start, end) {
      reads.push(end - start);
      const data = Buffer.alloc(end - start);
      if (start < source.length) source.copy(data, 0, start, end);
      if (start <= source.length && end > source.length) header.copy(data, source.length - start);
      return data;
    },
  };
  let opened = false;
  const signal = new AbortController().signal;
  await assert.rejects(renderAndroidEdit(media, 'test', {}, signal, () => { opened = true; }),
    /AAC track could not be read/);
  assert.equal(opened, false);
  assert.ok(Math.max(...reads) <= source.length, 'no sample-size-driven read before preflight');

  // Only an individual coded unit has a format bound, not the recording.
  for (const channels of [1, 2]) {
    const run = bytes => pumpEditPackets([{timestamp: 0, duration: 1024, data: new Uint8Array(bytes)}],
      1, 0, 1024, async chunk => assert.equal(chunk.length, bytes + 12), signal, channels);
    await run(768 * channels);
    await assert.rejects(run(768 * channels + 1), /AAC track/);
    await assert.rejects(run(128 * 1024), /AAC track/);
  }
});

test('Android picker selects by actual edit and waits for native proof before exposing a stage', async () => {
  const { renderAndroidEdit } = await import('./androidEditPackets.ts');
  const { recordingSubtitles } = await import('./recordingSubtitles.ts');
  const run = async (name, mode = 'ok') => {
    const calls = [], target = 'private-stage', attempt = new AbortController();
    let frames = 0, sampleRate;
    const editor = {
      beginAudioEdit(uri, rate, channels, description) {
        assert.equal(uri, target);
        assert.ok(rate > 0 && channels === 1 && description.length >= 2);
        sampleRate = rate;
        calls.push('encode');
        frames = 0;
      },
      appendAudioEdit(uri, bytes) {
        assert.equal(uri, target);
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < bytes.length; i += 12 + view.getUint32(i)) {
          frames += view.getUint16(i + 6) + view.getUint32(i + 8);
        }
        if (mode === 'cancel') attempt.abort();
      },
      finishAudioEdit() {
        // The emulator encoder delivered its first unit at PTS 0 despite
        // a measured 2048-frame delay. A different codec may add less.
        const delayFrames = mode === 'different' ? 1024 : 2048;
        const firstUs = mode === 'invalid' ? 1 : -Math.floor(delayFrames * 1e6 / sampleRate);
        return { frames: frames + Number(mode === 'missing'), size: 1234, firstUs };
      },
      closeAudioEdit() { calls.push('close'); },
      cancelAudioEdit() { calls.push('cancel'); },
    };
    const stage = { async finish(size) { calls.push(size); } };
    const saved = renderAndroidEdit(subtitleBlobMedia(new Blob([movie(name)])), target, stage, attempt.signal, () => editor);
    if (mode === 'cancel' || mode === 'missing' || mode === 'invalid') {
      await assert.rejects(saved, mode === 'cancel' ? /abort/i : /timeline/);
    } else {
      const timing = await saved;
      if (name === 'recorder-priming.mp4') {
        const offsetMs = mode === 'different' ? -21 : -43;
        assert.deepEqual(timing, { offsetMs, durationMs: 3000 });
        const cue = '[00:00.' + (300 - offsetMs) + ' - 00:00.800] Hello';
        assert.match(recordingSubtitles(cue, timing), /00:00:00,300 -->/);
      }
      if (name === 'three-tones.mov') {
        assert.deepEqual(timing, { offsetMs: 1936 - 128, durationMs: 6000 });
      }

    }
    return calls;
  };
  assert.deepEqual(await run('recorder-priming.mp4'), ['encode', 'close', 1234]);
  assert.deepEqual(await run('recorder-priming.mp4', 'different'), ['encode', 'close', 1234]);
  assert.deepEqual(await run('recorder-priming.mp4', 'invalid'), ['encode', 'close']);
  // Even a nominally silent short last packet must be rendered. S16 silence
  // does not prove the original encoded samples can be copied.
  for (const file of ['three-tones.mov', 'packet-head.mp4', 'packet-tail.mp4', 'packet-splice.mp4']) {
    assert.deepEqual(await run(file), ['encode', 'close', 1234]);
  }
  assert.deepEqual(await run('fragmented-short-header.mp4'), []);
  assert.deepEqual(await run('recorder-priming.mp4', 'cancel'), ['encode', 'cancel', 'close']);
  assert.deepEqual(await run('recorder-priming.mp4', 'missing'), ['encode', 'close']);
});

test('Android bridge backpressures large packet streams without an aggregate import cutoff', async () => {
  const { pumpEditPackets } = await import('./androidEditPackets.ts');
  const samples = 800_001;
  const data = new Uint8Array(64);
  function* generated() {
    for (let i = 0; i < samples; i++) {
      yield { timestamp: i * 1024 / 48000, duration: 1024 / 48000, data };
    }
  }
  let size = 0;
  await pumpEditPackets(generated(), 48000, 0, samples * 1024, async batch => {
    assert.ok(batch.length > 0 && batch.length <= 65536);
    size += batch.length;
  }, new AbortController().signal);
  assert.equal(size, samples * (data.length + 12));
});

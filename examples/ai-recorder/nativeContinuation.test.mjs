import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as continuation from './continuation.ts';
import * as interview from './ui/interviewLibraryModel.ts';

// In-memory Expo adapter. Recreate the production services from the durable
// entries to cover cold launch, changed listing order and stale UI closures.
function fixture(os) {
  const data = new Map();
  const state = { reverse: false, noSpace: false, failJoin: false, failCleanup: false };
  class File {
    constructor(parent, name) { this.uri = name ? parent.uri + '/' + name : parent; }
    get name() { return this.uri.split('/').at(-1); }
    get exists() { return data.has(this.uri); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
    create() { this.writeSync(''); }
    async text() { return this.textSync(); }
    async write(value) { this.writeSync(value); }
    get size() { return data.get(this.uri)?.length ?? 0; }
    get lastModified() { return Number(data.get(this.uri)); }
    textSync() { return data.get(this.uri); }
    writeSync(value) { data.set(this.uri, value); }
    delete() { data.delete(this.uri); }
    moveSync(dest) {
      assert(!dest.exists);
      dest.writeSync(this.textSync());
      this.delete();
    }
    async move(dest) {
      if (state.noSpace) throw Error('No space');
      this.moveSync(dest);
    }
  }
  class Directory extends File {
    create() { data.set(this.uri, ''); }
    list() {
      const entries = [...data.keys()].filter(key => key.startsWith(this.uri + '/')).map(key => new File(key));
      return state.reverse ? entries.reverse() : entries;
    }
  }
  const document = new Directory('file:///documents');
  const file = (dir, name) => new File(new Directory(document, dir), name);
  const audio = id => file('recordings', id);
  const intent = id => file('recorder-joins', id + '.intent');
  const stopped = id => file('ExpoAudio', id);
  const movie = id => file('movies', id);
  const videoEntries = [];
  const deps = {
    'expo-file-system': { Directory, File, Paths: { document } },
    'expo-crypto': { randomUUID },
    'react-native': { Platform: { OS: os } },
    expo: { requireNativeModule: () => ({
      pendingRecordingDurationMillis: async () => 1500,
      savedVideoUri: async id => movie(id).exists ? movie(id).uri : null,
      listVideos: async () => videoEntries,
      removeVideo: async id => { movie(id).delete(); return true; },
      async joinRecording(inputs, output) {
        state.onJoin?.();
        new File(output).writeSync(inputs.map(uri => new File(uri).textSync()).join('|'));
        if (state.failJoin) throw Error('Interrupted render');
        return inputs.map(() => 1500);
      },
    }) },
    'expo-secure-store': {
      getItemAsync: async () => null,
      deleteItemAsync: async () => { if (state.failCleanup) throw Error('Secure storage unavailable'); },
    },
    './recordingMarkers': { recordingMarkerSuffix: '.markers.json' },
    './meetingTransfer': { clearMeetingShares: async () => {} },
    './transcriptTransfer': { forgetLocalTranscriptShares: async () => {} },
    './transcriptCompletion': { inCompletionLane: async (_key, action) => action() },
    './draftDocumentStore': { forgetDraftDocuments: async () => {} },
    './savedRecordingDocuments': { savedSummaryFiles: () => [] },
    './ProClient': {},
    './recordingShare': { forgetLocalAudioShares: async () => {} },
    './continuation': continuation, './ui/interviewLibraryModel': interview,
  };
  function load(name) {
    const source = readFileSync(new URL(name + '.ts', import.meta.url), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } }).outputText;
    const api = {};
    new Function('require','exports',code)(id => { assert(id in deps, id); return deps[id]; }, api);
    return api;
  }
  const adapter = deps['./finalizedCapture'] = load('./finalizedCapture.' + os);
  const deletion = deps['./recordingDeletion'] = load('./recordingDeletion.native');
  const folder = new Directory(document, 'recordings');
  folder.create();
  const recover = () => deletion.recoverRecordingDeletions(folder, api.removeContinuations);
  let api;
  const restart = () => { api = load('./nativeContinuation'); return api; };
  restart();
  function root(title) {
    const id = 'Recording-1720000000000-' + randomUUID() + '.m4a';
    audio(id).writeSync(title);
    return api.sourceTimeline({ createdAt: 1720000000000, durationSeconds: 1.5 }, id);
  }
  function stop(item) {
    new Directory(document, 'ExpoAudio').create();
    stopped(item.id).writeSync('B');
    stopped(item.id + '.stop-requested').writeSync('');
  }
  const choices = () => api.pendingChoices(api.scanContinuations(), videoEntries);
  const saved = parent => api.scanContinuations().timelines.get(parent.takes[0].id);
  return { adapter, restart, recover, root, stop, intent, stopped, audio, file, movie, videoEntries, choices, saved, state };
}

for (const os of ['android','ios']) {
  for (const reverse of [false,true]) test(os + ' binds retries and discards to each pending owner, reverse=' + reverse, async () => {
    const f = fixture(os);
    const api = f.restart();
    const roots = [f.root('A'), f.root('B')];
    const items = roots.map(owner => api.reserveTake(owner));
    f.state.failJoin = true;
    for (const item of items) {
      f.audio(item.id).writeSync(item.id);
      await assert.rejects(api.publishTake(item), /Interrupted/);
    }
    f.state.failJoin = false;
    f.state.reverse = reverse;
    const cold = f.restart();
    const choices = f.choices();
    assert.equal(choices.length, 2);
    const [a,b] = items.map(item => choices.find(row => row.attempt.id === item.id));
    await assert.rejects(cold.abandonTake(a.attempt, b), /Recording changed/);
    const journal = f.intent(b.attempt.id);
    const original = journal.textSync();
    journal.writeSync(JSON.stringify({ ...b.attempt, parent: roots[0] }));
    await assert.rejects(cold.abandonTake(b.attempt, b), /Recording changed/);
    await assert.rejects(cold.publishTake(b.attempt, b), /Recording changed/);
    journal.writeSync(original);
    f.state.reverse = !reverse;
    await cold.abandonTake(b.attempt, b);
    assert(!f.audio(b.attempt.id).exists);
    assert(f.audio(a.attempt.id).exists);
    await assert.rejects(cold.abandonTake(b.attempt, b), /Recording changed/);
    await cold.publishTake(a.attempt, a);
    await assert.rejects(cold.abandonTake(a.attempt, a), /Recording changed/);
    assert(f.audio(a.attempt.id).exists);
    assert.deepEqual(roots.map(parent => f.audio(parent.takes[0].id).textSync()), ['A','B']);
    assert.deepEqual(f.choices(), []);
  });

  for (const mode of ['audio', 'camera']) test(os + ' dates pending and saved ' + mode + ' from Record across midnight and restart', async () => {
    const f = fixture(os);
    const api = f.restart();
    const id = os === 'ios' ? randomUUID().toUpperCase() + '.mp4' : 'interview-20251210-101000-12345678.mp4';
    f.movie(id).writeSync('first');
    const parent = mode === 'audio' ? f.root('first') : api.sourceTimeline({ videoKind: 'camera', durationSeconds: 2 }, id);
    const preview = new Date(2026,11,1,23,59,55).getTime();
    const capture = new Date(2026,11,2,0,0,10).getTime();
    const item = api.reserveTake(parent);
    item.recordedAt = preview;
    f.intent(item.id).writeSync(JSON.stringify(item));
    if (mode === 'audio') {
      f.audio(item.id).writeSync('next');
      const sidecar = f.audio(item.id + '.capture.json');
      for (const invalid of ['{', '{"recordedAt":-1}', '{"recordedAt":1e30}', '{"recordedAt":"42"}']) {
        sidecar.writeSync(invalid);
        assert.equal(f.choices()[0].capturedAt, preview);
      }
      sidecar.writeSync(JSON.stringify({ recordedAt: capture }));
    } else {
      f.movie(item.id).writeSync('next');
      const video = { id: item.id, createdAt: os === 'ios' ? 0 : capture + 20000 };
      f.videoEntries.push(video);
      assert.equal(f.choices()[0].capturedAt, preview);
      if (os === 'android') f.file('recorder-joins', item.id + '.started').writeSync(String(capture));
      else video.createdAt = capture;
    }
    assert.equal(f.choices()[0].capturedAt, capture);
    const cold = f.restart();
    const [card] = f.choices();
    assert.equal(card.capturedAt, capture);
    assert.equal(JSON.stringify(card.attempt), f.intent(item.id).textSync());
    assert.equal(card.attempt.recordedAt, preview);
    await cold.publishTake(item, card);
    f.restart();
    assert.equal(f.saved(parent).takes[1].recordedAt, capture);
  });
}

test('iOS failed move gates only this owner, supports immediate retry, cold start and a failed retry', async () => {
  const f = fixture('ios');
  const api = f.restart();
  const parent = f.root('A');
  const b = api.reserveTake(parent);
  f.stop(b);
  f.state.noSpace = true;
  const recovery = f.adapter.getFinalizedCapture({}, {});
  await assert.rejects(recovery.save(f.stopped(b.id).uri));
  assert.throws(() => api.reserveTake(parent), /previous session/);
  api.reserveTake(f.root('unrelated'));
  const [choice] = f.choices();
  await assert.rejects(api.publishTake(b, choice), /No space/);
  assert(f.stopped(b.id).exists);
  const cold = f.restart();
  await assert.rejects(recovery.recover());
  assert.throws(() => cold.reserveTake(parent));
  f.state.noSpace = false;
  await cold.publishTake(b, choice);
  await recovery.recover();
  assert(!f.stopped(b.id).exists);
  assert.equal(f.audio(b.id).textSync(), 'B');
  assert.equal(f.saved(parent).takes.length, 2);
  assert.deepEqual(f.choices(), []);
});

test('an older stopped B is appended only by explicit fresh choice, preserving A and C once', async () => {
  const f = fixture('ios');
  const api = f.restart();
  const parent = f.root('A');
  const b = api.reserveTake(parent), c = api.reserveTake(parent);
  f.stop(b);
  const [stale] = f.choices();
  f.audio(c.id).writeSync('C');
  await api.publishTake(c);
  const cold = f.restart();
  await f.adapter.getFinalizedCapture({}, {}).recover();
  await assert.rejects(cold.publishTake(b), /Recording changed/);
  await assert.rejects(cold.abandonTake(b, stale), /Recording changed/);
  const [choice] = f.choices();
  assert.equal(choice.latest.takes.length, 2);
  f.state.failJoin = true;
  await assert.rejects(cold.publishTake(b, choice));
  assert.equal(cold.playbackFile(f.saved(parent)).textSync(), 'A|C');
  f.state.failJoin = false;
  await cold.publishTake(b, choice);
  await assert.rejects(cold.publishTake(b, choice));
  await assert.rejects(cold.abandonTake(b, choice));
  f.restart();
  assert.equal(cold.playbackFile(f.saved(parent)).textSync(), 'A|C|B');
  assert.deepEqual(f.choices(), []);
});

for (const os of ['ios','android']) {
  for (const retry of ['cold','manual']) test(os + ' interrupted discard allows only cleanup retry, ' + retry, async () => {
    const f = fixture(os);
    const api = f.restart();
    const parent = f.root('A');
    const other = f.root('other');
    const id = parent.takes[0].id;
    const mark = f.audio(id + '.markers.json');
    mark.writeSync('kept');
    const b = api.reserveTake(parent);
    f.audio(b.id).writeSync('B');
    f.state.failJoin = true;
    await assert.rejects(api.publishTake(b), /Interrupted/);
    f.state.failJoin = false;
    const [old] = f.choices();
    f.state.failCleanup = true;
    const discarding = api.abandonTake(b, old);
    const stale = api.publishTake(b, old);
    await assert.rejects(discarding, /Secure storage/);
    await assert.rejects(stale, /Recording changed/);
    const tombstone = f.file('recorder-joins', b.id + '.discard');
    const marker = f.audio(b.id + '.delete-pending');
    assert(tombstone.exists && marker.exists && f.audio(b.id).exists);
    assert.throws(() => api.reserveTake(parent));
    const cold = f.restart();
    await assert.rejects(f.recover(), /recording deletion/);
    assert(f.choices()[0].discarding);
    await assert.rejects(cold.publishTake(b, f.choices()[0]));
    await assert.rejects(cold.publishTake(b));
    // A legacy failed discard can have only the generic deletion marker.
    tombstone.delete();
    assert(f.choices()[0].discarding);
    await assert.rejects(cold.publishTake(b, old));
    f.state.failCleanup = false;
    if (retry === 'manual') await cold.abandonTake(b, f.choices()[0]);
    await f.recover();
    await f.recover();
    assert(!marker.exists && !tombstone.exists && !f.audio(b.id).exists && !f.intent(b.id).exists);
    assert.deepEqual(f.choices(), []);
    const c = cold.reserveTake(parent);
    f.audio(c.id).writeSync('C');
    await cold.publishTake(c);
    assert.equal(cold.playbackFile(f.saved(parent)).textSync(), 'A|C');
    assert.equal(f.audio(other.takes[0].id).textSync(), 'other');
    assert.equal(mark.textSync(), 'kept');
  });

  for (const reverse of [false, true]) test(os + ' preserves a published source on legacy child cleanup, whole delete wins, reverse=' + reverse, async () => {
    const f = fixture(os);
    const api = f.restart();
    const parent = f.root('A');
    const other = f.root('other');
    const owner = parent.takes[0].id;
    const b = api.reserveTake(parent);
    f.audio(b.id).writeSync('B');
    const [old] = f.choices();
    await api.publishTake(b);
    const marker = f.audio(b.id + '.delete-pending');
    marker.writeSync(b.id);
    f.state.reverse = reverse;
    const cold = f.restart();
    await f.recover();
    await f.recover();
    assert(!marker.exists && f.audio(b.id).exists);
    await assert.rejects(cold.abandonTake(b, old));
    assert.throws(() => cold.discardOnStop(b.id));
    const c = cold.reserveTake(f.saved(parent));
    f.audio(c.id).writeSync('C');
    await cold.publishTake(c);
    marker.writeSync(b.id);
    await f.recover();
    assert.equal(f.audio(b.id).textSync(), 'B');
    assert.equal(cold.playbackFile(f.saved(parent)).textSync(), 'A|B|C');
    marker.writeSync(b.id);
    f.audio(owner + '.delete-pending').writeSync('Delete all');
    await f.recover();
    await f.recover();
    assert(!marker.exists && !f.audio(owner).exists && !f.audio(b.id).exists && !f.audio(c.id).exists);
    assert.equal(f.audio(other.takes[0].id).textSync(), 'other');
    assert.equal(f.saved(parent), undefined);
  });

  test(os + ' a discard arriving mid-render prevents publication', async () => {
    const f = fixture(os);
    const api = f.restart();
    const parent = f.root('A');
    const b = api.reserveTake(parent);
    f.audio(b.id).writeSync('B');
    f.state.onJoin = () => api.discardOnStop(b.id);
    await assert.rejects(api.publishTake(b), /Recording changed/);
    assert.equal(f.saved(parent), undefined);
    assert(f.choices()[0].discarding);
    await api.abandonTake(b, f.choices()[0]);
    assert.equal(f.audio(parent.takes[0].id).textSync(), 'A');
  });
}

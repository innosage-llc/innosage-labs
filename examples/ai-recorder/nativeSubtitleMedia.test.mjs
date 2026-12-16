import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { importLibraryMedia } from './libraryImport.ts';
import { interviewAudioFilename } from './ui/interviewLibraryModel.ts';
import { renderNativeEdit as defaultRender } from './nativeEditedAudio.ts';

const clip = 'interview-20261211-173000-c6800001.mp4';
const name = interviewAudioFilename(clip);
const source = readFileSync(new URL('./nativeSubtitleMedia.ts', import.meta.url), 'utf8');
const script = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function launch(files = new Map(), extraction = async () => ({
  buffer: new Uint8Array([1, 2, 3]).buffer, offsetMs: 80, durationMs: 6800,
})) {
  let moveReplyLost = false, diskFull = false;
  class Entry {
    constructor(parent, basename) { this.uri = basename ? parent.uri + '/' + basename : parent; }
    get name() { return this.uri.split('/').at(-1); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
  }
  class Directory extends Entry {
    create() {}
    get exists() { return this.list().length !== 0; }
    list() { return [...files.keys()].filter(uri => uri.startsWith(this.uri + '/')).map(uri => new File(uri)); }
  }
  class File extends Entry {
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.length; }
    textSync() { return files.get(this.uri); }
    create() { files.set(this.uri, new Uint8Array(0)); }
    open(mode) {
      const file = this;
      if (mode === 'r') return { offset: 0, close() {}, async readBytes(length) {
        return files.get(file.uri).subarray(this.offset, this.offset + length);
      } };
      assert.equal(mode, 'rw');
      return { offset: 0, close() {}, async writeBytes(bytes) {
        if (diskFull === true) throw new Error('disk full');
        const output = new Uint8Array(Math.max(file.size, this.offset + bytes.length));
        output.set(files.get(file.uri));
        output.set(bytes, this.offset);
        this.offset += bytes.length;
        files.set(file.uri, output);
      } };
    }
    async copy(target) {
      assert.ok(!target.exists);
      files.set(target.uri, files.get(this.uri).slice());
      if (diskFull === 'copy') throw new Error('disk full copying pending');
    }
    async write(value) { files.set(this.uri, value); }
    delete() { files.delete(this.uri); }
    async move(target) {
      assert.ok(!target.exists);
      files.set(target.uri, files.get(this.uri));
      this.delete();
      this.uri = target.uri;
      if (moveReplyLost) throw new Error('Lost native reply');
    }
  }
  const document = new Directory('file:///documents');
  const cache = new Directory('file:///cache');
  const dir = new Directory(document, 'recorder-interview-audio');
  const video = new File(document, clip);
  if (!video.exists) files.set(video.uri, 'original mp4');
  const picker = 'file:///cache/DocumentPicker/' + crypto.randomUUID() + '.mov';
  const library = new Directory(document, 'recordings');
  const deps = {
    'expo-file-system': { File, Directory, Paths: { document, cache }, FileMode: { ReadWrite: 'rw', ReadOnly: 'r' } },
    'expo-document-picker': { getDocumentAsync: async () => {
      files.set(picker, readFileSync(new URL('./test-fixtures/subtitles/three-tones.mov', import.meta.url)));
      if (diskFull === 'picker') throw new Error('disk full in picker');
      return { assets: [{ name: 'media.mov', uri: picker }] };
    } },
    'expo-crypto': { randomUUID: () => crypto.randomUUID() },
    expo: { requireNativeModule: () => ({ async decodedSamples(uri) {
      assert.ok(uri.startsWith('file:///cache/recorder-audio-stage/'));
      assert.equal(Buffer.from(files.get(uri)).subarray(4, 8).toString(), 'ftyp');
      return 1024;
    } }) },
    './nativeEditedAudio': { renderNativeEdit: defaultRender },
    './subtitleVideo': { extractSubtitleAudio: async (_media, stage, signal, origin) => {
      assert.equal(origin, 'camera');
      const { buffer, ...timing } = await extraction();
      await stage.write(0, new Uint8Array(buffer.byteLength));
      await stage.write(0, new Uint8Array(buffer));
      await stage.finish(buffer.byteLength);
      return timing;
    } },
    './ui/interviewLibraryModel': { interviewAudioFilename },
  };
  const api = {};
  new Function('require', 'exports', script)(key => {
    assert.ok(key in deps, 'unexpected dependency: ' + key);
    return deps[key];
  }, api);
  return {
    loseMoveReply() { moveReplyLost = true; },
    picker, pick: () => api.pickNativeImport(library),
    async importMovie(full) {
      diskFull = full;
      return importLibraryMedia({ attempt: { current: null }, setBusy() {}, uuid: () => crypto.randomUUID(),
        pick: () => api.pickNativeImport(library) });
    },
    files, video, dir, path: new File(dir, name).uri,
    prepare: (signal = new AbortController().signal, directory = dir, filename = name) =>
      api.extractInterviewAudio(video, clip, directory, filename, signal),
  };
}

for (const state of [[], ['.pending'], ['.pending', '.subtitle-offset-ms'],
  ['.pending', '.subtitle-offset-ms', '.name'], ['.subtitle-offset-ms', '.name']]) {
  test('retry camera audio after interruption: ' + (state.join(' ') || 'before staging'), async () => {
    const { files, video, path } = launch();
    for (const suffix of state) files.set(path + suffix, 'interrupted');
    const keep = [path + '.original.txt', path + '.summary.json', path + '.revision.txt', path + '.other.pending'];
    for (const key of keep) files.set(key, 'preserve');
    await launch(files).prepare();
    assert.equal(files.get(video.uri), 'original mp4');
    assert.ok(![...files.keys()].some(uri => uri.startsWith('file:///cache/recorder-audio-stage/')));
    assert.deepEqual(files.get(path), new Uint8Array([1, 2, 3]));
    assert.equal(files.get(path + '.name'), clip);
    assert.deepEqual(JSON.parse(files.get(path + '.subtitle-offset-ms')), { offsetMs: 80, durationMs: 6800 });
    assert.ok(!files.has(path + '.pending'));
    for (const key of keep) assert.equal(files.get(key), 'preserve');
    const published = new Map(files);
    await launch(files, () => assert.fail('do not re-extract a committed track')).prepare();
    assert.deepEqual(files, published);
  });
}

test('abort, pending deletion, mismatched IDs and other directories never trigger cleanup', async () => {
  const f = launch();
  f.files.set(f.path + '.pending', 'do not delete');
  const before = new Map(f.files);
  await assert.rejects(f.prepare(AbortSignal.abort()));
  await assert.rejects(f.prepare(undefined, f.video.parentDirectory));
  await assert.rejects(f.prepare(undefined, f.dir, 'another.m4a'));
  assert.deepEqual(f.files, before);
  f.files.set(f.path + '.delete-pending', 'intentional deletion');
  await assert.rejects(f.prepare());
  assert.equal(f.files.get(f.path + '.pending'), 'do not delete');
  assert.ok(!f.files.has(f.path));
});

test('a concurrent camera preparation cannot consume an active writer’s files', { timeout: 2000 }, async () => {
  const ready = Promise.withResolvers();
  const f = launch(new Map(), () => ready.promise);
  const first = f.prepare();
  await assert.rejects(f.prepare(), /progress/);
  ready.resolve({ buffer: new Uint8Array([1]).buffer, offsetMs: 0, durationMs: 100 });
  await first;
  assert.equal(f.files.get(f.path).length, 1);
});

test('a lost native move reply does not remove committed audio or its offset', async () => {
  const f = launch();
  f.loseMoveReply();
  await assert.rejects(f.prepare(), /Lost native reply/);
  assert.ok(f.files.has(f.path));
  assert.equal(f.files.get(f.path + '.name'), clip);
  assert.equal(JSON.parse(f.files.get(f.path + '.subtitle-offset-ms')).offsetMs, 80);
  const publication = new Map(f.files);
  await launch(f.files).prepare();
  assert.deepEqual(f.files, publication);
});

test('a deletion started during extraction prevents publishing a derivative', async () => {
  const f = launch(new Map(), async () => {
    f.files.set(f.path + '.delete-pending', 'in progress');
    return { buffer: new Uint8Array([1]).buffer, offsetMs: 0, durationMs: 100 };
  });
  await assert.rejects(f.prepare());
  assert.equal(f.files.get(f.path + '.delete-pending'), 'in progress');
  assert.ok(!f.files.has(f.path));
});

test('a new extraction reclaims an interrupted private stage, not unrelated cache files', async () => {
  const f = launch(new Map(), async () => { throw new Error('interrupted'); });
  const stage = 'file:///cache/recorder-audio-stage/';
  const stale = stage + crypto.randomUUID() + '.pending.m4a';
  f.files.set(stale, 'temporary');
  f.files.set(stage + 'other.m4a', 'keep');
  await assert.rejects(f.prepare(), /interrupted/);
  assert.ok(!f.files.has(stale));
  assert.equal(f.files.get(stage + 'other.m4a'), 'keep');
  assert.deepEqual([...f.files.keys()].filter(uri => uri.endsWith('.pending.m4a')), []);
  assert.ok(!f.files.has(f.path));
});

test('native picker uses the real remux, cleans failed cache writes, and retries to one row', async () => {
  const f = launch();
  const before = new Map(f.files);
  assert.equal((await f.importMovie('picker')).kind, 'unavailable');
  assert.deepEqual(f.files, before);
  assert.equal((await f.importMovie('copy')).kind, 'saveFailed');
  assert.deepEqual(f.files, before);
  assert.equal((await f.importMovie(true)).kind, 'saveFailed');
  assert.deepEqual(f.files, before);
  const saved = await f.importMovie(false);
  assert.equal(saved.kind, 'saved');
  const path = 'file:///documents/recordings/' + saved.id;
  assert.ok(f.files.get(path).length > 0);
  assert.equal(f.files.get(path + '.name'), 'media.mov');
  assert.deepEqual(JSON.parse(f.files.get(path + '.subtitle-offset-ms')), { offsetMs: 1936, durationMs: 6000 });
  assert.equal(f.files.size, before.size + 3);
});

test('a lost move reply after publishing an import reports success and retains one recording', async () => {
  const f = launch();
  const before = f.files.size;
  f.loseMoveReply();
  const result = await f.importMovie(false);
  assert.equal(result.kind, 'saved');
  const audio = 'file:///documents/recordings/' + result.id;
  assert.ok(f.files.get(audio).length > 0);
  assert.equal(f.files.get(audio + '.name'), 'media.mov');
  assert.deepEqual(JSON.parse(f.files.get(audio + '.subtitle-offset-ms')), { offsetMs: 1936, durationMs: 6000 });
  assert.equal(f.files.size, before + 3);
});

test('relaunch reclaims only the interrupted picker, stage and unpublished import, preserving a concurrent owner', async () => {
  const f = launch();
  const cache = 'file:///cache/DocumentPicker/';
  const library = 'file:///documents/recordings/Import-1797219468743-';
  const published = library + crypto.randomUUID() + '.m4a';
  const interrupted = library + crypto.randomUUID() + '.m4a';
  const keep = [cache + crypto.randomUUID() + '.mp4', cache + 'other.mov', published,
    published + '.import.pending', published + '.name', published + '.subtitle-offset-ms',
    interrupted + '.pending', interrupted + '.original.txt', library + 'other.m4a.import.pending'];
  for (const key of keep) f.files.set(key, 'preserve');
  const before = new Map(f.files);
  const active = await f.pick();
  assert.ok(active && f.files.has(f.picker));
  await assert.rejects(f.pick(), /unavailable/);
  assert.ok(f.files.has(f.picker));
  // Simulate process death without dispose/rollback at the final copy.
  for (const suffix of ['.import.pending', '.name', '.subtitle-offset-ms']) f.files.set(interrupted + suffix, 'temporary');
  f.files.set('file:///cache/recorder-audio-stage/' + crypto.randomUUID() + '.pending.m4a', 'temporary');
  const next = launch(f.files);
  const retry = await next.pick();
  assert.ok(!f.files.has(f.picker));
  assert.ok(f.files.has(next.picker));
  retry.dispose();
  assert.deepEqual(f.files, before);
  assert.equal((await next.importMovie(false)).kind, 'saved');
  assert.equal(f.files.size, before.size + 3);
});

test('recovery does not guess owners when multiple picker copies appeared', async () => {
  const f = launch();
  await f.pick();
  const other = 'file:///cache/DocumentPicker/' + crypto.randomUUID() + '.mov';
  f.files.set(other, 'preserve');
  const next = launch(f.files);
  (await next.pick()).dispose();
  assert.ok(f.files.has(f.picker));
  assert.equal(f.files.get(other), 'preserve');
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { interviewAudioFilename } from './ui/interviewLibraryModel.ts';

const clip = 'interview-20261211-173000-c6800001.mp4';
const name = interviewAudioFilename(clip);
const source = readFileSync(new URL('./nativeSubtitleMedia.ts', import.meta.url), 'utf8');
const script = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function launch(files = new Map(), extraction = async () => ({
  buffer: new Uint8Array([1, 2, 3]).buffer, offsetMs: 80, durationMs: 6800,
})) {
  let moveReplyLost = false;
  class Entry {
    constructor(parent, basename) { this.uri = basename ? parent.uri + '/' + basename : parent; }
    get name() { return this.uri.split('/').at(-1); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
  }
  class Directory extends Entry { create() {} }
  class File extends Entry {
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.length; }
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
  const dir = new Directory(document, 'recorder-interview-audio');
  const video = new File(document, clip);
  if (!video.exists) files.set(video.uri, 'original mp4');
  const deps = {
    'expo-file-system': { File, Directory, Paths: { document } },
    'expo-document-picker': {}, 'expo-crypto': {}, expo: {},
    './subtitleVideo': { extractSubtitleAudio: extraction },
    './ui/interviewLibraryModel': { interviewAudioFilename },
  };
  const api = {};
  new Function('require', 'exports', script)(key => {
    assert.ok(key in deps, 'unexpected dependency: ' + key);
    return deps[key];
  }, api);
  return {
    loseMoveReply() { moveReplyLost = true; },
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

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { interviewAudioFilename } from './ui/interviewLibraryModel.ts';
import { recordingMarkerSuffix } from './recordingMarkers.ts';

function fixture() {
  const files = new Map();
  const removedKeys = [];
  const clearedMeetings = [];
  const clearedShares = [];
  const clearedCaptureNames = [];
  let failMetadata = false;
  class Entry {
    constructor(parent, name) { this.uri = name === undefined ? parent : parent.uri + '/' + name; }
    get name() { return this.uri.split('/').at(-1); }
  }
  class Directory extends Entry {
    get exists() { return true; }
    list() { return [...files.keys()].filter(key => key.startsWith(this.uri + '/')).map(key => new File(key)); }
  }
  class File extends Entry {
    get exists() { return files.has(this.uri); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
    async write(text) { files.set(this.uri, text); }
    async text() { return files.get(this.uri); }
    delete() { files.delete(this.uri); }
  }
  const document = new Directory('file:///documents');
  const library = new Directory(document, 'recordings');
  const clearedDrafts = [];
  const dependencies = {
    './ui/interviewLibraryModel': { interviewAudioFilename },
    'expo-file-system': { File, Directory, Paths: { document } },
    'expo-secure-store': {
      async getItemAsync() { return null; },
      async deleteItemAsync(key) {
        if (failMetadata) throw new Error('Keychain unavailable');
        removedKeys.push(key);
      },
    },
    './transcriptCompletion': { inCompletionLane: async (_key, action) => action() },
    './savedRecordingDocuments': { savedSummaryFiles: output => library.list().filter(f => f.name.startsWith(output.name + '.')) },
    './draftDocumentStore': { forgetDraftDocuments: async file => clearedDrafts.push(file.name) },
    './ProClient': { forgetLocalProSession: async () => assert.fail('no Pro session present') },
    './finalizedCapture': { forgetLocalCapture: name => clearedCaptureNames.push(name) },
    './recordingMarkers': { recordingMarkerSuffix },
    './meetingTransfer': { clearMeetingShares: async name => clearedMeetings.push(name) },
    './transcriptTransfer': { forgetLocalTranscriptShares: async () => {} },
    './recordingShare': { forgetLocalAudioShares: async (file, label) => clearedShares.push([file.name, label]) },
  };
  const source = readFileSync(new URL('./recordingDeletion.native.ts', import.meta.url), 'utf8');
  const executable = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', executable)(id => {
    assert.ok(id in dependencies, 'unexpected dependency ' + id);
    return dependencies[id];
  }, module, module.exports);
  return {
    File, Directory, document, library, removedKeys, clearedMeetings, clearedShares, clearedCaptureNames, clearedDrafts,
    failMetadata: value => { failMetadata = value; },
    ...module.exports,
  };
}

test('removes only the selected recording and the associated local data', async () => {
  const f = fixture();
  const selected = new f.File(f.library, 'selected.m4a');
  const other = new f.File(f.library, 'selected-extra.m4a');
  await selected.write('audio');
  await other.write('other audio');
  const sidecars = ['.name', '.subtitle-offset-ms', '.capture.json', '.capture.json.pending', '.original.txt', '.speakers.json',
    '.summary.json.1.json', '.summary.json.2.json.pending', recordingMarkerSuffix, recordingMarkerSuffix + '.pending']
    .map(suffix => new f.File(f.library, selected.name + suffix));
  for (const file of sidecars) await file.write('owned data');
  await f.deleteLocalRecording(selected, f.library, 'Selected recording');
  assert.equal(selected.exists, false);
  assert.equal(f.recordingDeletionPending(selected), false);
  assert.ok(sidecars.every(file => !file.exists));
  assert.equal(other.exists, true);
  assert.deepEqual(f.removedKeys, ['transcription.selected.m4a']);
  assert.deepEqual(f.clearedMeetings, ['selected.m4a']);
  assert.deepEqual(f.clearedShares, [['selected.m4a', 'Selected recording']]);
  assert.deepEqual(f.clearedCaptureNames, ['selected.m4a']);
  assert.deepEqual(f.clearedDrafts, ['selected.m4a']);
});

test('an interrupted deletion leaves the audio and resumes from the marker', async () => {
  const f = fixture();
  const selected = new f.File(f.library, 'selected.m4a');
  await selected.write('audio');
  f.failMetadata(true);
  await assert.rejects(f.deleteLocalRecording(selected, f.library, 'Selected recording'));
  assert.equal(selected.exists, true);
  assert.equal(f.recordingDeletionPending(selected), true);
  f.failMetadata(false);
  await f.recoverRecordingDeletions(f.library);
  await f.recoverRecordingDeletions(f.library);
  assert.equal(selected.exists, false);
  assert.equal(f.recordingDeletionPending(selected), false);
  assert.deepEqual(f.removedKeys, ['transcription.selected.m4a']);
});

test('refuses to delete a file outside the app Library', async () => {
  const f = fixture();
  const other = new f.File(f.document, 'unrelated.m4a');
  await other.write('unrelated audio');
  await assert.rejects(f.deleteLocalRecording(other, f.library), /does not belong to the Library/);
  assert.equal(other.exists, true);
  assert.deepEqual(f.removedKeys, []);
});

test('camera deletion cleans only that take’s derivative and transcript, with safe retry', async () => {
  for (const id of ['interview-20261211-011001-ab234567.mp4', 'B37399F2-94AE-4E85-BF6C-C63F0FFB22A9.mp4']) {
    const f = fixture();
    const dir = new f.Directory(f.document, 'recorder-interview-audio');
    const name = interviewAudioFilename(id);
    const clip = new f.File(dir, name);
    const other = new f.File(f.library, name);
    const files = ['', '.name', '.subtitle-offset-ms', '.revision.txt', '.original.txt', '.pending', recordingMarkerSuffix]
      .map(s => new f.File(dir, name + s));
    files.push(new f.File(dir, '.' + name));
    for (const file of [...files, other]) await file.write('local');
    await assert.rejects(f.deleteLocalVideoData('../' + id));
    await assert.rejects(f.deleteLocalRecording(clip, dir));
    f.failMetadata(true);
    await assert.rejects(f.deleteLocalVideoData(id));
    assert.ok(clip.exists && f.recordingDeletionPending(clip));
    f.failMetadata(false);
    await f.deleteLocalVideoData(id);
    assert.ok(files.every(file => !file.exists));
    assert.ok(other.exists && !f.recordingDeletionPending(clip));
    assert.ok(f.removedKeys.includes('transcription.' + name));
  }
});

test('deleting a silent movie clears its markers without an extracted audio file', async () => {
  const f = fixture();
  const id = 'B37399F2-94AE-4E85-BF6C-C63F0FFB22A9.mp4';
  const dir = new f.Directory(f.document, 'recorder-interview-audio');
  const marker = new f.File(dir, interviewAudioFilename(id) + recordingMarkerSuffix);
  await marker.write('[{"id":"one","seconds":4.25}]');
  await f.deleteLocalVideoData(id);
  assert.equal(marker.exists, false);
});

test('the owner marker precedes removal of any generation and retries interrupted cleanup on restart', async () => {
  const f = fixture();
  const parent = new f.File(f.library, 'parent.m4a');
  await parent.write('prior');
  const calls = [];
  const cleanup = async id => {
    assert(f.recordingDeletionPending(parent));
    assert(parent.exists);
    calls.push(id);
    if (calls.length === 1) throw new Error('Interrupted');
  };
  await assert.rejects(f.deleteLocalRecording(parent, f.library, 'same', cleanup), /Interrupted/);
  await f.recoverRecordingDeletions(f.library, cleanup);
  await f.recoverRecordingDeletions(f.library, cleanup);
  assert.deepEqual(calls, [parent.name, parent.name]);
  assert(!parent.exists && !f.recordingDeletionPending(parent));
});

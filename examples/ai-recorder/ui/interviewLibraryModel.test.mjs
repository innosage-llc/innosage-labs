import assert from 'node:assert/strict';
import test from 'node:test';
import { interviewKey, interviewSummary, mergeInterviews } from './interviewLibraryModel.ts';
import { handoffReducer, initialHandoff } from './libraryHandoff.ts';

const earlier = { id: 'interview-20261211-011001-ab234567.mp4', createdAt: 1000, durationMs: 12600 };
const later = { id: 'interview-20261211-013000-ab234567.mp4', createdAt: 2000, durationMs: 12300 };

test('separate local video keys keep older items and deduplicate an export refresh', () => {
  const rows = mergeInterviews([earlier, later], [earlier, later, { ...later, id: '../unsafe.mp4' }]);
  assert.deepEqual(rows, [later, earlier]);
  const row = interviewSummary(earlier);
  assert.equal(row.uri, interviewKey(earlier.id));
  assert.match(row.uri, /^recorder-interview:/);
  assert.equal(row.durationSeconds, 12.6);
});

test('only an explicit successful commit opens Library at the newly saved item', () => {
  const idle = handoffReducer(initialHandoff, { type: 'saved', uri: 'old' });
  assert.equal(idle.request, undefined);
  const saved = handoffReducer(idle, { type: 'committed', uri: interviewKey(later.id) });
  assert.equal(saved.request.uri, interviewKey(later.id));
  assert.equal(saved.request.located, false);
  const ignored = handoffReducer(saved, { type: 'located', id: saved.request.id - 1 });
  assert.equal(ignored, saved);
  assert.equal(handoffReducer(saved, { type: 'located', id: saved.request.id }).request.located, true);
});


test('audio derivation has one permanent name per saved video; paths and drafts are invalid', async () => {
  const { interviewAudioFilename } = await import('./interviewLibraryModel.ts');
  assert.equal(interviewAudioFilename('interview-20261211-173000-c6800001.mp4'),
    'interview-20261211-173000-c6800001.m4a');
  assert.notEqual(interviewAudioFilename('interview-20261211-173000-c6800001.mp4'),
    interviewAudioFilename('interview-20261211-173000-c6800002.mp4'));
  for (const id of ['../interview-20261211-173000-c6800001.mp4', 'part-001.mp4', 'interview-20261211-173000-c6800001.mp4\n']) {
    assert.throws(() => interviewAudioFilename(id), /saved video/i);
  }
});

test('saved iPhone movies, including silent ones, have one Library row and stable audio identities', async () => {
  const { interviewAudioFilename } = await import('./interviewLibraryModel.ts');
  const id = 'ACF40B09-7096-436D-915C-14270FBB7FCD.mp4';
  const clip = { ...later, id, hasAudio: false };
  assert.deepEqual(mergeInterviews([clip], [clip, earlier]), [clip, earlier]);
  assert.equal(interviewSummary(clip).videoKind, 'camera');
  assert.equal(interviewSummary(earlier).videoKind, 'camera');
  assert.equal(interviewSummary(clip).recordedAt, clip.createdAt);
  assert.equal(interviewAudioFilename(id), id.replace('.mp4', '.m4a'));
  for (const invalid of [id.toLowerCase(), id + '\n', 'Pending/' + id, '../' + id, id.replace('-', ''), id + '.m4a']) {
    assert.deepEqual(mergeInterviews([], [{ ...clip, id: invalid }]), []);
    assert.throws(() => interviewAudioFilename(invalid));
  }
});

test('camera audio requires a native video and an approved service lane', async () => {
  const { allowsInterviewAudio } = await import('./interviewLibraryModel.ts');
  const native = { platform: 'android', camera: true, publicStore: false, stagingBridge: false };
  assert.equal(allowsInterviewAudio({ ...native, publicStore: true }), true, 'GitHub or Preview');
  assert.equal(allowsInterviewAudio({ ...native, publicStore: true, camera: false }), false, 'Play or unsupported Android');
  assert.equal(allowsInterviewAudio(native), false, 'local camera verification');
  assert.equal(allowsInterviewAudio({ ...native, stagingBridge: true }), true, 'explicit Staging preview');
  assert.equal(allowsInterviewAudio({ ...native, stagingBridge: true, publicStore: true }), false, 'mixed profiles');
  assert.equal(allowsInterviewAudio({ ...native, platform: 'ios' }), true, 'internal iOS');
  assert.equal(allowsInterviewAudio({ ...native, platform: 'ios', publicStore: true }), false, 'public iOS');
  assert.equal(allowsInterviewAudio({ ...native, platform: 'web' }), false, 'not native');
});

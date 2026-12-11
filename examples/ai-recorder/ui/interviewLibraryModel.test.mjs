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

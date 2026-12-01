import test from 'node:test';
import assert from 'node:assert/strict';
import { formatRecordingTime, knownRecordingDuration, updateTranscriptBadges } from './recording-display.ts';
import { destinations, canSwitchDestination, canLeaveTranscript, canEditTranscript } from './navigation.ts';

test('scrolling retains known offscreen transcript badges and refreshes only checked or removed files', () => {
  const library = new Set(['first', 'second', 'third']);
  const firstPage = updateTranscriptBadges(new Set(), library, new Map([['first', true], ['second', false]]));
  const scrolled = updateTranscriptBadges(firstPage, library, new Map([['third', true]]));
  assert.deepEqual([...scrolled], ['first', 'third']);
  assert.equal(updateTranscriptBadges(scrolled, library, new Map([['first', true]])), scrolled);
  const updated = updateTranscriptBadges(scrolled, new Set(['first', 'second']), new Map([['first', false], ['second', true], ['third', true]]));
  assert.deepEqual([...updated], ['second']);
  assert.deepEqual([...scrolled], ['first', 'third']);
});

test('roots represent existing product destinations, not actions', () => {
  assert.deepEqual(destinations.map(d => d.id), ['record', 'library', 'settings']);
  assert.equal(new Set(destinations.map(d => d.id)).size, 3);
});
test('active recording can change roots without unmounting audio controller', () => {
  assert.equal(canSwitchDestination('recording'), true);
  assert.equal(canSwitchDestination('idle'), true);
  for (const phase of ['starting', 'saving', 'importing']) assert.equal(canSwitchDestination(phase), false);
});
test('top and system Back share operation and unsaved-result guard', () => {
  assert.equal(canLeaveTranscript(false, false, false), true);
  for (const flags of [[true,false,false], [false,true,false], [false,false,true], [true,true,true]]) {
    assert.equal(canLeaveTranscript(...flags), false);
  }
});

test('revision cannot change while asynchronous save owns its snapshot', () => {
  assert.equal(canEditTranscript(false, false), true);
  assert.equal(canEditTranscript(false, true), false);
  assert.equal(canEditTranscript(true, false), false);
  assert.equal(canEditTranscript(true, true), false);
});


test('the same encoded duration rounds consistently for display while elapsed time counts completed seconds', () => {
  for (const seconds of [17.98, 18, 18.02]) assert.equal(knownRecordingDuration(seconds), knownRecordingDuration(18));
  assert.equal(formatRecordingTime(17.98), '0:17');
  assert.equal(knownRecordingDuration(0), undefined);
});

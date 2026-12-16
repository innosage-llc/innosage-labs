import test from 'node:test';
import assert from 'node:assert/strict';
import { formatRecordingTime, knownRecordingDuration, libraryRecordingMetadata, recordingDuration, recordingTimeLabel } from './recording-display.ts';
import { destinations, canSwitchDestination, canLeaveTranscript, canEditTranscript } from './navigation.ts';
import { playableTranscriptTime } from './document-content.ts';

test('saved movie offsets map transcript cues onto the playback clock', () => {
  assert.equal(playableTranscriptTime('0:00.314', 6, 1936), 2.25);
  assert.equal(playableTranscriptTime('0:03.750', 4, 250), undefined);
  assert.equal(playableTranscriptTime('0:00.050', 4, -100), undefined);
  assert.equal(playableTranscriptTime('0:01.250', 6), 1.25);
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


test('saved recording durations show hours, minutes and seconds without regrouping units', () => {
  for (const [seconds, label] of [
    [0.2, '1s'], [17.98, '18s'], [18.02, '18s'], [49, '49s'], [59.5, '1 min'],
    [3169, '52 min 49s'], [3599.5, '1h'], [3603, '1h 3s'], [5400, '1h 30 min'],
    [5403, '1h 30 min 3s'], [187249, '52h 49s'],
  ]) assert.equal(knownRecordingDuration(seconds), label, `duration in seconds: ${seconds}`);
  for (const missing of [undefined, 0, -1, NaN, Infinity]) {
    assert.equal(knownRecordingDuration(missing), undefined);
    assert.equal(recordingDuration(missing), 'Duration unknown');
  }
});

test('elapsed clocks count completed seconds and gain an hour field at one hour', () => {
  for (const [seconds, clock] of [
    [0, '0:00'], [17.98, '0:17'], [3599.9, '59:59'],
    [3600, '1:00:00'], [5403.9, '1:30:03'], [86400, '24:00:00'],
  ]) assert.equal(formatRecordingTime(seconds), clock);
});

test('Library uses zero-padded durations and shows a clock only for a known capture', () => {
  const start = new Date(2026, 11, 3, 15, 37, 42);
  const capture = { uri: 'recorder-local:/capture', label: '20261203-153742.m4a', createdAt: start.getTime(), recordedAt: start.getTime() };
  for (const [seconds, expected] of [[0.2, '00:00:01'], [96, '00:01:36'], [3599.8, '01:00:00'], [4025, '01:07:05'], [360005, '100:00:05']]) {
    assert.deepEqual(libraryRecordingMetadata({ ...capture, durationSeconds: seconds }), {
      title: capture.label, time: recordingTimeLabel(start, 'minute'), duration: expected,
    });
  }
  const imported = { uri: 'recorder-local:/import', label: 'interview-audio.m4a', createdAt: start.getTime(), durationSeconds: 553 };
  assert.deepEqual(libraryRecordingMetadata(imported), { title: imported.label, time: undefined, duration: '00:09:13' });
  assert.equal(libraryRecordingMetadata({ ...capture, durationSeconds: NaN }).duration, undefined);
  assert.equal(libraryRecordingMetadata({ ...capture, recordedAt: NaN }).time, undefined);
});

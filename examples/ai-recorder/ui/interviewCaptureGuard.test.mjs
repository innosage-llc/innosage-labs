import { strict as assert } from 'node:assert';
import test from 'node:test';
import { canStartCameraTake, createCaptureInterlock, sensorGestureIsCurrent } from './interviewCaptureGuard.ts';

test('audio and camera capture cannot claim the recorder concurrently', () => {
  const lock = createCaptureInterlock();
  const audio = lock.tryClaim();
  assert.ok(audio);
  assert.equal(lock.tryClaim(), null);
  lock.release(audio);
  const video = lock.tryClaim();
  assert.ok(video);
  lock.release(audio); // an old audio stop cannot release the video claim
  assert.equal(lock.tryClaim(), null);
  lock.release(video);
  assert.ok(lock.tryClaim());
});

test('a sensor permission response is not a fresh tap across a native or JS background transition', () => {
  const tap = { nativeEpoch: 5, appEpoch: 7 };
  assert.equal(sensorGestureIsCurrent(tap, tap, true), true);
  assert.equal(sensorGestureIsCurrent(tap, { nativeEpoch: 6, appEpoch: 7 }, true), false);
  assert.equal(sensorGestureIsCurrent(tap, { nativeEpoch: 5, appEpoch: 8 }, true), false);
  assert.equal(sensorGestureIsCurrent(tap, tap, false), false);
});

test('a camera take needs a ready input, not necessarily a live camera', () => {
  assert.equal(canStartCameraTake(false, true), true);
  assert.equal(canStartCameraTake(true, false), true);
  assert.equal(canStartCameraTake(true, true), true);
  assert.equal(canStartCameraTake(false, false), false);
});

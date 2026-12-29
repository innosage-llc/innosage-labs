import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendTake, boundaries, totalMs } from './continuation.ts';
const take = (id, days, minutes) => ({ id: id + '.m4a', durationMs: minutes * 60000, recordedAt: 1777777777777 + days * 86400000 });
const original = { mode: 'audio', takes: [take('old', 0, 12)] };
test('two follow-ups across reloads use the media clock and leave the original unchanged', () => {
  const next = appendTake(original, 'old.m4a', 'audio', take('new', 1, 5));
  assert.equal(totalMs(next), 17 * 60000);
  const last = appendTake(JSON.parse(JSON.stringify(next)), 'new.m4a', 'audio', take('latest', 3, 1));
  assert.deepEqual(boundaries(last).map(b => b.startMs), [0, 720000, 1020000]);
  assert.equal(original.takes.length, 1);
  assert.equal(appendTake(last, 'old.m4a', 'audio', take('new', 1, 5)), last);
});
test('reject stale writers, malformed durations, traversal and mixed modes', () => {
  for (const [head, mode, newTake] of [['x', 'audio', take('y', 1, 1)], ['old.m4a', 'camera', take('y', 1, 1)],
    ['old.m4a', 'audio', take('../x', 1, 1)], ['old.m4a', 'audio', take('x', 1, 0)]]) {
    assert.throws(() => appendTake(original, head, mode, newTake));
  }
});

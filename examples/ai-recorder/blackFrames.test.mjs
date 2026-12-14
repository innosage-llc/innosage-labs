import assert from 'node:assert/strict';
import test from 'node:test';
import { sparseBlackFrames, uniformBlack } from './blackFrames.ts';

function black(fullRange = false) {
  return new Uint8Array(24).fill(fullRange ? 0 : 16, 0, 16).fill(128, 16);
}

test('only exact black luma with neutral chroma qualifies', () => {
  for (const range of [true, false]) {
    const bytes = black(range);
    assert.equal(uniformBlack(bytes, 16, range), true);
    assert.equal(uniformBlack(bytes, 16, !range), false);
    assert.equal(uniformBlack(bytes, 15, range), false);
    for (const i of [0, 3, 15, 16, 23]) {
      const changed = bytes.slice();
      changed[i]++;
      assert.equal(uniformBlack(changed, 16, range), false);
    }
  }
});

function frame(timestamp, overrides) {
  return {
    timestamp, duration: 0.1, visibleRect: { width: 4, height: 4 },
    format: 'NV12', colorSpace: { fullRange: false },
    allocationSize: () => 24, copyTo: dest => dest.set(black()), ...overrides,
  };
}

test('hold black across pauses, keep one visible frame, exact edges, heartbeat and last frame', async () => {
  const process = sparseBlackFrames(2);
  const kept = [];
  for (let n = 0; n < 20; n++) {
    const sample = frame(n / 10, n === 4 ? { copyTo: dest => { dest.set(black()); dest[7]++; } } : {});
    if (await process(sample)) kept.push(n);
  }
  assert.deepEqual(kept, [0, 4, 5, 15, 19]);
});

test('unknown formats, unreadable pictures and the next black frame survive', async () => {
  const process = sparseBlackFrames(5);
  for (const sample of [frame(0), frame(0.1, { format: 'RGBA' }), frame(0.2),
    frame(0.3, { copyTo() { throw Error(); } }), frame(0.4, { format: 'I420' })]) {
    assert.equal(await process(sample), sample);
  }
});

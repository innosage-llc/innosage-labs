import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CARD,
  breakfastParts,
  contourPeak,
  customParts,
  filmPose,
  foldPoint,
  hinges,
  FRAME_COUNT,
  FPS,
} from '../src/model.js';

test('the filmed path is a closed five-second loop with a paper reveal and close shot', () => {
  assert.deepEqual(filmPose(0), filmPose(1));
  assert.equal(FRAME_COUNT / FPS, 5);
  assert.ok(filmPose(0.5)[0] > 85);
  assert.ok(filmPose(0.72)[3] < 50);
});
test('all moving flats stay within the folded card and links stay parallel at every angle', () => {
  for (const scene of [
    breakfastParts(),
    customParts(new Uint8Array(81 * 67), 81, 67, 0.68, 0.38),
  ]) {
    for (const part of [scene.mid, scene.near]) {
      assert.ok(part.depth + contourPeak(part.outline) <= CARD.leaf);
      const parent = part === scene.near ? scene.mid.depth : 0;
      for (const h of hinges(part, parent)) {
        assert.ok(h.height > 0 && h.height < contourPeak(part.outline));
        for (const angle of [0, 18, 45, 75, 90]) {
          const a = foldPoint(h.height, part.depth, angle),
            b = foldPoint(h.height, parent, angle);
          assert.equal(a.y, b.y);
          assert.ok(Math.abs(a.z - b.z - h.span) < 1e-10);
        }
      }
    }
  }
});
test('photo cuts follow the requested image edges and preserve front/middle ordering', () => {
  const w = 81,
    h = 67,
    gray = Uint8Array.from({ length: w * h }, (_, i) => {
      const y = Math.floor(i / w);
      return y < 24 ? 10 : y < 44 ? 244 : 5;
    });
  const parts = customParts(gray, w, h, 0.68, 0.38);
  assert.ok(Math.abs(parts.mid.outline[12][1] - 0.36) < 0.06);
  assert.ok(Math.abs(parts.near.outline[12][1] - 0.66) < 0.06);
  const crossed = customParts(gray, w, h, 0.2, 0.72);
  for (let i = 0; i < crossed.mid.outline.length - 2; i++)
    assert.ok(crossed.near.outline[i][1] > crossed.mid.outline[i][1]);
});

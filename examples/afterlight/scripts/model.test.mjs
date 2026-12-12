import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoTrace, sample, closestShot, unpack, story, runtime } from '../src/model.js';
import { city, sampleCity } from '../src/city.js';

test('interpolation uses elapsed time and clamps at both endpoints', () => {
  const rows = [
    [0, 8],
    [0.33, 16],
    [0.4, 24],
  ];
  assert.equal(sample(rows, -1)[1], 8);
  assert.equal(sample(rows, 0.165)[1], 12);
  assert.equal(sample(rows, 2)[1], 24);
  assert.equal(
    closestShot(
      [
        [1, 4],
        [13, 16],
      ],
      10,
    ),
    1,
  );
});
test('demo distance follows nonnegative speed, including a stationary interval', () => {
  const r = demoTrace();
  for (let i = 1; i < r.length; i++) {
    const d = r[i][2] - r[i - 1][2];
    assert.ok(d >= 0);
    assert.ok(Math.abs(d - r[i][1] / 108) < 1e-10);
  }
  assert.equal(sample(r, 12)[2], sample(r, 14)[2]);
});
test('guided film holds time, lifts and returns without jumping backward', () => {
  for (const [spans, length] of [
    [
      [
        [4, 12],
        [23, 31],
      ],
      32,
    ],
    [
      [
        [16, 24],
        [65, 75],
      ],
      80,
    ],
  ]) {
    const shot = (t) => story(t, spans, length);
    let prior = -1;
    for (let n = 0; n <= runtime * 30; n++) {
      const s = shot(n / 30);
      assert.ok(s.source >= prior && s.source < length);
      for (const key of ['space', 'aerial', 'orbit', 'lift']) assert.ok(s[key] >= 0 && s[key] <= 1);
      prior = s.source;
    }
    assert.equal(shot(14).source, shot(24).source);
    assert.equal(shot(22).orbit, 1);
    assert.equal(shot(28).aerial, 1);
    assert.equal(shot(35).shot, 1);
    assert.equal(shot(runtime).space, 0);
    assert.equal(story(20, spans, length, true).lift, 0);
  }
});
test('signed centimetres and unsigned RGB survive the portable format', () => {
  const b = Buffer.alloc(9);
  b.writeInt16LE(-250);
  b.writeInt16LE(380, 2);
  b.writeInt16LE(1100, 4);
  b.set([190, 255, 63], 6);
  const { xyz, rgb } = unpack(b.toString('base64'));
  assert.deepEqual(
    Array.from(xyz, (v) => +v.toFixed(2)),
    [-2.5, 3.8, 11],
  );
  assert.deepEqual([...rgb], [190, 255, 63]);
  assert.throws(() => unpack('AA=='));
});
test('the public point cloud is sampled deterministically from the street geometry', () => {
  const layout = city();
  layout.update(1, 2);
  const points = sampleCity(layout.scene);
  assert.equal(points.xyz.length, 3 * 130000);
  assert.ok(points.xyz.every(Number.isFinite));
  assert.deepEqual(points, sampleCity(city().scene));
});

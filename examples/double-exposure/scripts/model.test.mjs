import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cat, mountain } from '../src/targets.js';
import { writeSTL } from '../src/mesh.js';
import {
  FPS,
  FRAMES,
  SECONDS,
  BENCH,
  revealAngle,
  screenPoints,
} from '../src/optics.js';
import { loadSolid, measure, compare, meshMask } from './measure.mjs';
const mesh = await loadSolid(),
  report = measure(mesh);
test('one positive-volume watertight, consistently wound, bed-oriented body', () => {
  const t = report.topology;
  assert.equal(t.components, 1);
  for (const k of [
    'openEdges',
    'windingErrors',
    'nonManifold',
    'degenerate',
    'min_z',
  ])
    assert.equal(t[k], 0);
  assert.equal(report.sections.open_contour_layers, 0);
  assert.equal(report.sections.empty_layers, 0);
  assert.ok(t.volume_mm3 > 39900 && t.volume_mm3 < 40300);
  assert.deepEqual(t.dimensions_mm, [55.4, 46.7, 60]);
});
test('the two STL shadows agree with independently rasterized drawings, while the intermediate is different', () => {
  for (const endpoint of [report.cat_0, report.mountain_90])
    assert.ok(endpoint.iou > 0.9999);
  assert.ok(report.mid_45_vs_cat.iou < 0.65);
  assert.ok(report.mid_45_vs_mountain.iou < 0.5);
  assert.ok(cat.length > 100 && mountain.length > 12);
});
test('the interactive solid downloads byte for byte as the fabrication sample', async () => {
  const gpu = JSON.parse(
    await readFile(new URL('../src/solid.json', import.meta.url), 'utf8'),
  );
  const stl = await readFile(
    new URL('../public/sample/mountain-cat.stl', import.meta.url),
  );
  assert.ok(stl.equals(Buffer.from(writeSTL(gpu))));
  assert.deepEqual(mesh, gpu);
});
test('nearby light uses depth-dependent magnification and parallax', () => {
  const uv = screenPoints([10, -15, 30, 10, 15, 30], 0, 'lamp');
  assert.ok(uv[0] > uv[2] && uv[0] > 10);
  assert.equal(uv[1], BENCH.lampHeight);
  assert.ok(compare(meshMask(mesh, 0), meshMask(mesh, 0, 'lamp')).iou < 0.9);
});
test('the film holds both endpoints, pauses in the middle and travels continuously', () => {
  assert.equal(FRAMES / FPS, SECONDS);
  assert.equal(revealAngle(0), 0);
  assert.equal(revealAngle(0.43), 45);
  assert.equal(revealAngle(1), 90);
  const frames = Array.from({ length: FRAMES }, (_, i) =>
    revealAngle(i / (FRAMES - 1)),
  );
  assert.ok(
    frames.every(
      (v, i) => !i || (v >= frames[i - 1] && v - frames[i - 1] < 1.4),
    ),
  );
});

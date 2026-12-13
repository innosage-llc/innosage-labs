import test from 'node:test';
import assert from 'node:assert/strict';
import { addSubtitles, defaultSelection, selection, guide, readable, timeLabel } from './meetingPackage.ts';

function meeting() {
  return { owner: 'secret-path.m4a', warnings: [], duration: 20, assets: [
    { name: 'screen.webm', kind: 'screen', label: 'Screen', bytes: 12 },
    { name: 'camera.webm', kind: 'camera', label: 'Camera', bytes: 19 },
    { name: 'audio.webm', kind: 'audio', label: 'Audio', bytes: 13 },
    { name: 'revision.txt', kind: 'edit', label: 'Edited', text: 'Private edit' },
  ], original: '[00:00:02.000 - 00:00:04.000] 这个', timing: { offsetMs: 250, durationMs: 20000 } };
}
test('two views use one mix, with original audio timing and corrected movie subtitles', () => {
  const data = meeting();
  addSubtitles(data);
  const files = selection(data, defaultSelection(data), true, true);
  assert.deepEqual(files.map(a => a.name), ['meeting.txt', 'screen.webm', 'camera.webm', 'subtitles.srt']);
  assert.match(files[3].text, /00:00:02,250/);
  assert.match(files[0].text, /shared audio once/);
  assert.match(files[0].text, /250 ms/);
  assert.ok(files[0].text.includes(guide));
  assert.equal(files[0].bytes, Buffer.byteLength(files[0].text));
  assert.doesNotMatch(files[0].text, /Private|secret|revision|audio.webm/);
});
test('the guide uses only the current selection and never restores omitted speech', () => {
  const data = meeting();
  const selected = new Set(['camera.webm']);
  const files = selection(data, selected, true, false);
  assert.doesNotMatch(files[0].text, /这个|screen.webm|250 ms|Private/);
  assert.deepEqual(selection(data, selected, false, false), [data.assets[1]]);
  assert.deepEqual(selection(data, new Set(), false, false), []);
  assert.deepEqual(readable(files), [files[0]]);
  assert.deepEqual(files, selection(data, selected, true, false));
});
test('no transcript required and unknown timing never makes a guessed SRT', () => {
  const data = meeting();
  data.timingUnavailable = true;
  addSubtitles(data);
  assert.equal(data.warnings.length, 1);
  assert.ok(!data.assets.some(a => a.kind === 'srt'));
  data.assets = data.assets.slice(2);
  data.original = undefined;
  data.audioSubtitle = undefined;
  assert.deepEqual([...defaultSelection(data)], ['audio.webm']);
  assert.equal(timeLabel(3700.125), '01:01:40.125');
});
test('audio-only export and preview use unshifted audio time without the guide', () => {
  const data = meeting();
  addSubtitles(data);
  const chosen = new Set(['subtitles.srt', 'audio.webm']);
  const audio = selection(data, chosen, false, true);
  assert.match(audio[0].text, /SRT uses audio time/);
  assert.ok(!audio[0].text.includes(guide));
  assert.match(audio.at(-1).text, /00:00:02,000/);
  chosen.add('camera.webm');
  const movie = selection(data, chosen, false, true);
  assert.match(movie[0].text, /SRT uses movie time/);
  assert.match(movie.at(-1).text, /00:00:02,250/);
});
test('a legacy import without movie timing still offers SRT for extracted audio only', () => {
  const data = meeting();
  data.assets = data.assets.slice(2);
  data.timing = undefined;
  data.timingUnavailable = true;
  addSubtitles(data);
  const chosen = defaultSelection(data);
  const files = selection(data, chosen, false, true);
  assert.match(files[0].text, /Movie alignment is unknown/);
  assert.match(files.at(-1).text, /00:00:02,000/);
  chosen.delete('audio.webm');
  assert.equal(selection(data, chosen, false, false).length, 0);
  data.assets.push({ name: 'camera.mp4', kind: 'camera', label: 'Camera' });
  chosen.add('audio.webm');
  chosen.add('camera.mp4');
  assert.ok(!selection(data, chosen, true, true).some(file => file.kind === 'srt'));
});

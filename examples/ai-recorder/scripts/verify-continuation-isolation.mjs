// Loopback export only. Browser contexts, tones, edits and service replies are disposable.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [, , url, out, ...selected] = process.argv;
assert(['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
await mkdir(out);
const ids = [0, 1].map(n => 'Recording-' + (1766000000000 + 86400000 * n) + '-session' + n + '.m4a');
const tones = [370, 820];
const lengths = [2400, 3300];
for (const [i, hz] of tones.entries()) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + hz + ':duration=' + lengths[i] / 1000,
    '-ar', i ? '48000' : '44100', '-ac', i ? '2' : '1', '-c:a', 'aac', join(out, i + '.m4a')]);
}
const combined = join(out, 'combined.m4a');
execFileSync('ffmpeg', ['-v', 'error', '-i', join(out, '0.m4a'), '-i', join(out, '1.m4a'),
  '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1', '-c:a', 'aac', combined]);
const bytes = await Promise.all(['0.m4a', '1.m4a', 'combined.m4a'].map(async name =>
  readFile(join(out, name), 'base64')));

const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const btn = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const marks = page => btn(page, /^Seek to marker at /);
const add = page => btn(page, /^Add marker at /);
const ranges = page => btn(page, /–.* · .* · (Untranscribed|Transcript)$/);
const rows = page => page.getByTestId('recorder-library-row');
async function seed(page) {
  await page.goto(url);
  await btn(page, 'Library').click();
  await page.waitForFunction(async () => (await indexedDB.databases()).some(db => db.name === 'innosage.audio-recorder'));
  await page.evaluate(async ({ ids, bytes, lengths }) => {
    const clips = bytes.map(value => new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))], { type: 'audio/mp4' }));
    const takes = ids.map((id, i) => ({ id, recordedAt: Number(id.split('-')[1]), durationMs: lengths[i] }));
    const db = await window.openLibrary();
    const tx = db.transaction(['files', 'settings'], 'readwrite');
    const files = tx.objectStore('files');
    const put = (name, content, rest) => files.add({ name, content, ...rest }, name);
    put(ids[0], clips[0], { recordedAt: takes[0].recordedAt, label: 'Interview', durationMillis: 5700,
      timeline: { mode: 'audio', takes }, joined: { content: clips[2] } });
    put(ids[1], clips[1], { recordedAt: takes[1].recordedAt, parent: ids[0], durationMillis: lengths[1] });
    for (const [i, id] of ids.entries()) {
      put(id + '.original.txt', '[00:00.200 - 00:00.800] Original ' + (i + 1) + '.');
      put(id + '.revision.txt', 'Saved wording ' + (i + 1) + '.');
    }
    put(ids[0] + '.summary.json', JSON.stringify({ id: 'old', recipe: 'brief', model: 'offline',
      text: 'Old summary.', source: 'revision' }));
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    db.close();
  }, { ids, bytes, lengths });
}
async function snapshot(page, names) {
  return page.evaluate(async names => {
    const db = await window.openLibrary();
    const request = db.transaction('files').objectStore('files').getAll();
    const all = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
    db.close();
    // Compare logical session IDs across upgrades from the early inline layout.
    const entries = all.map(row => ({ ...row, name: row.name.split('.session.').at(-1) }))
      .filter(row => !names || names.some(id => row.name === id || row.name.startsWith(id + '.')));
    for (const row of entries) {
      for (const value of [row, row.joined]) if (value?.content instanceof Blob) {
        const bytes = new Uint8Array(await value.content.arrayBuffer());
        value.content = btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
      }
    }
    return Object.fromEntries(entries.map(entry => [entry.name, entry]));
  }, names);
}
async function open(page, row = 0, count = 1) {
  await page.goto(url);
  await btn(page, 'Library').click();
  await rows(page).nth(count - 1).waitFor();
  assert.equal(await rows(page).count(), count);
  await rows(page).nth(row).click();
  await btn(page, 'More recording actions').waitFor();
  await page.waitForFunction(() => Number.isFinite(window.player?.duration));
}
async function play(page, until) {
  await btn(page, /^Play /).first().click();
  await page.waitForFunction(time => window.player?.currentTime > time, until);
  await btn(page, /^Pause /).first().click();
}
async function menu(page, name) {
  await btn(page, 'More recording actions').click();
  await btn(page, name).click();
}
async function deleteCurrent(page) {
  await menu(page, 'Recording info');
  page.once('dialog', dialog => dialog.accept());
  await btn(page, /^Delete recording /).click();
  await rows(page).nth(1).waitFor({ state: 'detached' });
}
async function testMarkers(context, a, order) {
  const b = await context.newPage();
  await Promise.all([open(a), open(b)]);
  await ranges(a).nth(1).click();
  await a.waitForFunction(() => Math.abs(window.player.currentTime - 2.4) < .03);
  for (const page of [a, b]) {
    await tab(page, 'Markers').click();
    await add(page).waitFor();
    assert.equal(await marks(page).count(), 0);
  }
  if (order === 'concurrent') await Promise.all([add(a).click(), add(b).click()]);
  else {
    const [first, second] = order === 'later-first' ? [a, b] : [b, a];
    await add(first).click();
    await marks(first).first().waitFor();
    await add(second).click();
  }
  const check = async page => {
    await marks(page).nth(1).waitFor();
    assert.equal(await marks(page).count(), 2);
    const row = (await snapshot(page, ids))[ids[0] + '.markers.json'];
    const saved = JSON.parse(row.content);
    assert.equal(new Set(saved.map(mark => mark.id)).size, 2);
    assert.deepEqual(saved.map(mark => Math.round(mark.seconds * 1000)), [0, 2400]);
  };
  await Promise.all([check(a), check(b)]);
  await open(a);
  await tab(a, 'Markers').click();
  await check(a);
  await a.screenshot({ path: join(out, order + '.png') });
  // A stale tab must not recreate a deleted owner or its sidecar.
  await a.evaluate(async id => {
    const db = await window.openLibrary();
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').delete(id);
    tx.objectStore('files').delete(id + '.markers.json');
    await new Promise(resolve => { tx.oncomplete = resolve; });
    db.close();
  }, ids[0]);
  await add(b).click();
  await b.getByText('Could not save the marker. Try again.').waitFor();
  const after = await snapshot(b, ids);
  assert(!after[ids[0]] && !after[ids[0] + '.markers.json']);
}
async function testMixed(page, order) {
  const first = order === 'mono-first' ? 0 : 1;
  const second = 1 - first;
  const boundary = lengths[first] / 1000;
  await page.evaluate(async ({ ids, bytes, lengths, first, second }) => {
    const db = await window.openLibrary();
    const tx = db.transaction('files', 'readwrite');
    const store = tx.objectStore('files');
    store.clear();
    const take = (i, media) => ({
      name: ids[i], recordedAt: Number(ids[i].split('-')[1]), durationMillis: lengths[media],
      content: new Blob([Uint8Array.from(atob(bytes[media]), c => c.charCodeAt(0))], { type: 'audio/mp4' }),
    });
    store.add({ ...take(0, first), label: 'Mixed rates', pending: { expected: ids[0], take: take(1, second) } }, ids[0]);
    const key = ids[0] + '.markers.json';
    store.add({ name: key, content: JSON.stringify([{ id: 'before', seconds: .5 }]) }, key);
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    db.close();
  }, { ids, bytes, lengths, first, second });
  await open(page);
  const before = await snapshot(page, ids);
  await page.evaluate(() => { window.failPublish = true; });
  await btn(page, 'Retry saving session').click();
  await page.getByText(/Could not update this session/).waitFor();
  assert.deepEqual(await snapshot(page, ids), before);
  await play(page, .25);
  await open(page);
  await btn(page, 'Retry saving session').click();
  await ranges(page).nth(1).waitFor();
  const saved = await snapshot(page, ids);
  assert.equal(saved[ids[0]].content, bytes[first]);
  assert.equal(saved[ids[1]].content, bytes[second]);
  assert.equal(saved[ids[1]].parent, ids[0]);
  assert.equal(saved[ids[0] + '.joined-sessions'].timeline.takes.length, 2);
  assert(!saved[ids[0]].pending);
  await ranges(page).nth(1).click();
  await page.waitForFunction(time => Math.abs(window.player.currentTime - time) < .06, boundary);
  await tab(page, 'Markers').click();
  await marks(page).first().waitFor();
  await add(page).click();
  await marks(page).nth(1).waitFor();
  await open(page);
  await tab(page, 'Markers').click();
  for (const [i, target] of [.5, boundary].entries()) {
    await marks(page).nth(i).click();
    await page.waitForFunction(time => Math.abs(window.player.currentTime - time) < .06, target);
  }
  const positions = JSON.parse((await snapshot(page, ids))[ids[0] + '.markers.json'].content).map(mark => mark.seconds);
  assert.equal(positions.length, 2);
  assert.equal(positions[0], .5);
  assert(Math.abs(positions[1] - boundary) < .06);
  await page.screenshot({ path: join(out, order + '.png') });
  const download = page.waitForEvent('download');
  await btn(page, 'Share recording').click();
  const path = join(out, order + '.m4a');
  await (await download).saveAs(path);
  const stream = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=duration,sample_rate,channels', '-of', 'json', path])).streams[0];
  assert(Math.abs(Number(stream.duration) - 5.7) < .12);
  assert.equal(Number(stream.sample_rate), 48000);
  assert.equal(stream.channels, 2);
  const measured = [];
  for (const [i, at] of [[first, positions[0]], [second, positions[1] + .1]]) {
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-ss', String(at), '-t', '1',
      '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1']);
    assert.equal(pcm.length, 32000);
    let hz = 0;
    for (let j = 2; j < pcm.length; j += 2) if (pcm.readInt16LE(j - 2) <= 0 && pcm.readInt16LE(j) > 0) hz++;
    assert(Math.abs(hz - tones[i]) <= 2);
    measured.push(hz);
  }
  console.log('EXPORT', order, stream.duration, 'seconds', measured, 'Hz', positions, 'markers');
}

async function testCoverage(page, uploads) {
  await page.evaluate(async ids => {
    const db = await window.openLibrary();
    const tx = db.transaction('files','readwrite');
    const files = tx.objectStore('files');
    const name = ids[0] + '.original.txt';
    files.put({ name, content: '[00:02.000 - 00:03.500] Final words.' }, name);
    files.delete(ids[0] + '.revision.txt');
    files.delete(ids[1] + '.original.txt');
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    db.close();
  }, ids);
  await open(page);
  await page.getByText('Saved wording 2.', { exact: false }).first().waitFor();
  const ready = btn(page, /–.* · .* · Transcript$/);
  await ready.nth(1).waitFor();
  await ready.first().click();
  await page.getByText('Final words.', { exact: false }).first().waitFor();
  await ready.nth(1).waitFor();
  await page.screenshot({ path: join(out, 'partial.png') });
  const download = page.waitForEvent('download');
  await menu(page, 'Save subtitles (.srt)');
  const path = join(out, 'partial.srt');
  await (await download).saveAs(path);
  const srt = await readFile(path, 'utf8');
  assert.match(srt, /00:00:02,000 --> 00:00:02,400\nFinal words\./);
  assert.match(srt, /00:00:02,400 --> 00:00:05,700\n\u200b/);
  assert.equal(uploads.length, 0);
}

async function testPending(page, uploads) {
  await page.evaluate(async ids => {
    const db = await window.openLibrary();
    const tx = db.transaction('files','readwrite');
    for (const suffix of ['.original.txt', '.revision.txt']) tx.objectStore('files').delete(ids[1] + suffix);
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    db.close();
  }, ids);
  await open(page);
  await btn(page, 'Send audio and transcribe').click();
  await btn(page, /–.* · Transcribing$/).waitFor();
  await btn(page, /–.* · Transcript$/).first().click();
  await page.getByText('Saved wording 1.', { exact: false }).first().waitFor();
  await btn(page, /–.* · (Job saved|Transcribing)$/).waitFor();
  await page.screenshot({ path: join(out, 'pending.png') });
  assert.equal(uploads.length, 1);
}

async function testCopy(page, index, uploads) {
  const before = await snapshot(page, ids);
  await open(page);
  await ranges(page).nth(index).click();
  await page.getByText('Saved wording ' + (index + 1) + '.', { exact: false }).first().waitFor();
  if (!index) await page.getByText(/Summary out of date/).waitFor();
  let confirmation;
  page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.accept(); });
  await menu(page, 'Transcribe session ' + (index + 1) + ' again');
  await rows(page).nth(1).waitFor({ state: 'attached' });
  assert(confirmation.includes('session ' + (index + 1) + ' only'));
  const all = await snapshot(page);
  const copy = Object.keys(all).find(key => key.endsWith('.m4a') && !ids.includes(key));
  assert(copy);
  const entry = all[copy];
  assert.deepEqual(Object.keys(entry).sort(), ['content', 'durationMillis', 'label', 'name', 'recordedAt']);
  assert.equal(entry.content, bytes[index]);
  assert.equal(entry.durationMillis, lengths[index]);
  assert.equal(entry.recordedAt, before[ids[index]].recordedAt);
  assert.equal(uploads.length, 0);
  await btn(page, 'Send audio and transcribe').waitFor();
  assert.equal(await ranges(page).count(), 0);
  // Decode the new Library row and check its tone, not just its label.
  const media = Buffer.from(entry.content, 'base64');
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '16000',
    '-f', 's16le', 'pipe:1'], { input: media });
  assert(Math.abs(pcm.length / 32 - lengths[index]) < 100);
  let hz = 0;
  for (let i = 3200; i < 35200; i += 2) if (pcm.readInt16LE(i - 2) <= 0 && pcm.readInt16LE(i) > 0) hz++;
  assert(Math.abs(hz - tones[index]) <= 2);
  console.log('DECODE', index + 1, hz, 'Hz', pcm.length / 32, 'ms');
  await play(page, .35);
  await tab(page, 'Markers').click();
  await add(page).click();
  await marks(page).first().waitFor();
  await tab(page, 'Transcript').click();
  await btn(page, 'Send audio and transcribe').click();
  await page.getByText('Synthetic copy.', { exact: false }).first().waitFor();
  assert.equal(uploads.length, 1);
  await menu(page, 'Edit transcript');
  const revision = 'Independent copy edit ' + index;
  await page.getByRole('textbox', { name: 'Transcript text' }).fill(revision);
  await btn(page, 'Save revision').click();
  await page.getByText(revision, { exact: true }).first().waitFor();
  const edited = await snapshot(page, [copy]);
  assert.equal(edited[copy + '.revision.txt'].content, revision);
  assert.equal(JSON.parse(edited[copy + '.markers.json'].content).length, 1);
  assert.deepEqual(await snapshot(page, ids), before);
  await page.screenshot({ path: join(out, 'copy-' + index + '.png') });

  // Interrupt publication on the copy, reload, then retry only that take.
  await menu(page, 'Continue recording');
  await page.evaluate(() => { window.failPublish = true; });
  await btn(page, 'Start recording').click();
  await btn(page, 'Stop and save recording').waitFor();
  await page.waitForTimeout(1300);
  await btn(page, 'Stop and save recording').click();
  await btn(page, 'Retry saving session').first().waitFor();
  assert.deepEqual(await snapshot(page, ids), before);
  await open(page, 0, 2);
  await btn(page, 'Retry saving session').click();
  await page.getByText(/Session 2 of 2/).waitFor();
  const retried = await snapshot(page);
  const joined = retried[copy + '.joined-sessions'];
  const child = joined.timeline.takes[1].id;
  assert.equal(retried[child].parent, copy);
  assert.equal(joined.timeline.takes.length, 2);
  assert(!retried[copy + '.pending-session']);
  assert.deepEqual(await snapshot(page, ids), before);
  const keep = index ? ids : [copy, child];
  const remove = index ? [copy, child] : ids;
  const expected = await snapshot(page, keep);
  if (!index) await open(page, 1, 2);
  await deleteCurrent(page);
  await open(page);
  assert.deepEqual(await snapshot(page, keep), expected);
  assert.deepEqual(await snapshot(page, remove), {});
  await ranges(page).first().click();
  await page.getByText(index ? 'Saved wording 1.' : revision, { exact: false }).first().waitFor();
  await play(page, 2.52);
  await tab(page, 'Markers').click();
  if (!index) await marks(page).first().waitFor();
  else assert.equal(await marks(page).count(), 0);
  await menu(page, 'Continue recording');
  await btn(page, 'Cancel').click();
  await page.screenshot({ path: join(out, 'after-delete-' + index + '.png') });
  assert.equal(uploads.length, 1);
}

try {
  for (const name of selected.length ? selected : ['coverage', 'pending', 'later-first', 'zero-first', 'concurrent', 'first', 'later', 'mono-first', 'stereo-first']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const uploads = [];
    await context.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin === new URL(url).origin) return route.continue();
      if (!request.url().includes('/recorder/v1/')) return route.abort();
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, x-identify-speakers' };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (request.url().endsWith('/guests')) return route.fulfill({ headers, json: {
        token: 'test-guest-'.padEnd(45,'x'), environment: 'staging' } });
      if (request.method() === 'PUT') uploads.push(request.postDataBuffer());
      if (name === 'pending') return route.fulfill({ headers, json: { state: 'PROCESSING' } });
      return route.fulfill({ headers, json: { state: 'COMPLETED',
        transcript: '[00:00.200 - 00:00.800] Synthetic copy.' } });
    });
    await context.addInitScript(() => {
      window.openLibrary = () => new Promise(resolve => {
        const r = indexedDB.open('innosage.audio-recorder'); r.onsuccess = () => resolve(r.result);
      });
      Object.defineProperty(navigator, 'canShare', { value: () => false });
      window.Audio = class extends Audio { constructor(...args) { super(...args); window.player = this; } };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (window.failPublish && value.joined && !value.pending) throw new DOMException('full', 'QuotaExceededError');
        return put.call(this, value, ...args);
      };
    });
    context.setDefaultTimeout(8000);
    const page = await context.newPage();
    try {
      await seed(page);
      if (name === 'coverage') await testCoverage(page, uploads);
      else if (name === 'pending') await testPending(page, uploads);
      else if (name === 'first' || name === 'later') await testCopy(page, name === 'later' ? 1 : 0, uploads);
      else if (name === 'mono-first' || name === 'stereo-first') await testMixed(page, name);
      else await testMarkers(context, page, name);
      console.log('PASS', name);
    } catch (error) {
      console.error(name, (await page.locator('body').innerText()).slice(0, 700));
      await page.screenshot({ path: join(out, name + '-failed.png') });
      throw error;
    } finally { await context.close(); }
  }
} finally { await browser.close(); }

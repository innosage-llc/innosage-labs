import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

// Actual InterviewMovie.swift writer with generated monochrome frames, a
// camera-privacy pause and 200 ms tones at 0.3, 1.3 and 2.3 seconds. No sensors.
const source = await readFile(new URL('../test-fixtures/subtitles/recorder-priming.mp4', import.meta.url));
function edited(start, length, delay = 0, rate = 65536) {
  // This short fixture has one trailing moov, v0, 48 kHz movie + audio clocks.
  const b = Buffer.from(source);
  const at = b.lastIndexOf('elst') + 12;
  assert.ok(at > b.indexOf('mdat') && b.readUInt32BE(at + 4) === 2112);
  b.writeUInt32BE(length, at);
  b.writeUInt32BE(2112 + start, at + 4);
  b.writeUInt32BE(rate, at + 8);
  b.writeUInt32BE(length + delay, b.lastIndexOf('tkhd') + 24);
  if (!delay) return b;
  const gap = Buffer.alloc(12);
  gap.writeUInt32BE(delay); gap.writeInt32BE(-1, 4); gap.writeUInt32BE(65536, 8);
  for (const type of ['moov', 'trak', 'edts', 'elst']) {
    const box = b.lastIndexOf(type) - 4;
    b.writeUInt32BE(b.readUInt32BE(box) + gap.length, box);
  }
  b.writeUInt32BE(2, at - 4);
  return Buffer.concat([b.subarray(0, at), gap, b.subarray(at)]);
}

// An AAC access unit still contains 1024 decoded samples even if stts
// declares a 448-sample ending. Keep the hidden marker in that last unit.
function shortenedTail(data) {
  const b = Buffer.from(data);
  const stts = b.lastIndexOf('stts');
  const stsz = b.lastIndexOf('stsz');
  assert.equal(b.readUInt32BE(stts + 12), 47);
  b.writeUInt32BE(24000, b.lastIndexOf('mdhd') + 20);
  b.writeUInt32BE(24, b.lastIndexOf('sbgp') + 16);
  b.writeUInt32BE(24, b.lastIndexOf('stsc') + 16);
  b.writeUInt32BE(24, stsz + 12);
  b.writeUInt32BE(20 + 24 * 4, stsz - 4);
  b.writeUInt32BE(32, stts - 4);
  b.writeUInt32BE(2, stts + 8);
  b.writeUInt32BE(23, stts + 12);
  const tail = Buffer.alloc(8);
  tail.writeUInt32BE(1); tail.writeUInt32BE(448, 4);
  for (const type of ['moov', 'trak', 'mdia', 'minf', 'stbl']) {
    const index = b.lastIndexOf(type) - 4;
    b.writeUInt32BE(b.readUInt32BE(index) + 8 - 23 * 4, index);
  }
  return Buffer.concat([b.subarray(0, stts + 20), tail,
    b.subarray(stts + 20, stsz + 16 + 24 * 4), b.subarray(stsz + 16 + 47 * 4)]);
}

// Reverse two presentation timestamps without changing packet order or the
// declared endpoints. A first/last comparison cannot prove this is safe.
function reordered(data) {
  const b = Buffer.from(data);
  const at = b.lastIndexOf('stsc') - 4;
  const ctts = Buffer.alloc(48);
  ctts.writeUInt32BE(ctts.length); ctts.write('ctts', 4); ctts.writeUInt8(1, 8);
  ctts.writeUInt32BE(4, 12);
  [1,0, 1,1024, 1,-1024, 21,0].forEach((x, i) => ctts.writeInt32BE(x, 16 + 4 * i));
  for (const type of ['moov', 'trak', 'mdia', 'minf', 'stbl']) {
    const index = b.lastIndexOf(type) - 4;
    b.writeUInt32BE(b.readUInt32BE(index) + ctts.length, index);
  }
  return Buffer.concat([b.subarray(0, at), ctts, b.subarray(at)]);
}

function pcm(data, raw = false) {
  // Ignoring elst is insufficient: demux to ADTS first so even a shortened
  // stts duration cannot mask the excluded samples from the assertion.
  const input = raw ? execFileSync('ffmpeg', ['-v', 'error', '-ignore_editlist', '1', '-i', 'pipe:0',
    '-vn', '-c:a', 'copy', '-f', 'adts', 'pipe:1'], {input:data}) : data;
  return execFileSync('ffmpeg', ['-v', 'error', ...(raw ? ['-f', 'aac'] : []),
    '-i', 'pipe:0', '-vn', '-f', 's16le', '-ac', '1', '-ar', '48000', 'pipe:1'], {input});
}
function ranges(bytes) {
  const active = [];
  // 5 ms windows. Only the middle tone is audible in the edited variant.
  for (let n = 0; n + 480 <= bytes.length; n += 480) {
    let power = 0;
    for (let i = n; i < n + 480; i += 2) power += bytes.readInt16LE(i) ** 2;
    if (Math.sqrt(power / 240) > 500) active.push(n / 96);
  }
  return active.filter((v, i) => !i || v - active[i - 1] > 10);
}
const server = await serveExport(process.argv[2]);
const dir = await mkdtemp(join(tmpdir(), 'recorder-edits-'));
const engine = process.argv[3] === 'webkit' ? webkit : chromium;
const browser = await engine.launchPersistentContext(dir, {
  channel: engine === chromium ? 'chrome' : undefined,
  headless: true, serviceWorkers: 'block', viewport: {width: 1440, height: 900},
});
try {
  console.log(engine.name(), browser.browser()?.version(), server.artifact.sha256);
  const page = browser.pages()[0] ?? await browser.newPage();
  const expectedGuestRequests = process.argv[4] ? ['POST', 'POST', 'POST'] : ['POST', 'POST'];
  const outbound = [];
  const guestRequests = [];
  const reservedReads = [];
  const openAIResponses = [];
  let mockedReservation;
  let mockOpenAI = false;
  let stubGuest = false;
  await page.route(/^https?:/, route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === new URL(server.url).origin && request.method() === 'GET') return route.continue();
    if (mockOpenAI && url.href === 'https://api.openai.com/v1/audio/transcriptions') {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type',
        'access-control-allow-methods': 'POST, OPTIONS' };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (request.method() === 'POST' && openAIResponses.length < 2) {
        const status = openAIResponses.length ? 503 : 429;
        openAIResponses.push(status);
        return route.fulfill({ headers, status, json: {} });
      }
    }
    if (mockedReservation && url.href === 'https://rd.innosage.co:8443/recorder/v1/jobs/' + mockedReservation) {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization',
        'access-control-allow-methods': 'GET, OPTIONS' };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (request.method() === 'GET') {
        reservedReads.push(request.method());
        return route.fulfill({ headers, json: { state: 'RESERVED' } });
      }
    }
    // The real submission UI reaches guest access only after local prepare.
    // A locally intercepted denial prevents this synthetic test from uploading.
    if (stubGuest && url.origin === 'https://rd.innosage.co:8443' && url.pathname === '/recorder/v1/guests') {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'POST, OPTIONS' };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      guestRequests.push(request.method());
      return route.fulfill({ headers, status: 503, json: {} });
    }
    outbound.push(request.method()); return route.abort();
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(value, key) {
      const request = add.call(this, value, key);
      if (this.name === 'settings' && String(key).startsWith('recorder:import-stage:') && window.failStage) {
        window.failStage = false;
        this.transaction.abort();
      }
      if (window.cancelRender && this.name === 'settings' && String(key).startsWith('recorder:import-stage:')) {
        const cancel = [...document.querySelectorAll('button,[role=button]')]
          .find(el => (el.getAttribute('aria-label') ?? el.textContent) === 'Cancel import');
        if (cancel) { window.cancelRender = false; cancel.click(); }
      }
      if (window.cancelVideoAtStage && this.name === 'settings' && String(key).startsWith('recorder:import-stage:')) {
        window.cancelVideoAtStage = false;
        window.videoSubmitController.abort();
      }
      return request;
    };
    const OriginalAbortController = window.AbortController;
    window.AbortController = class extends OriginalAbortController {
      constructor() {
        super();
        if (window.captureVideoSubmit) {
          window.videoSubmitController = this;
          window.captureVideoSubmit = false;
        }
      }
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...args) {
      if (this.name === 'files' && value.videos && !window.seedLegacyVideo && value.audioEditPolicy !== undefined) {
        throw new Error('Preparing audio attempted to rewrite the original movie');
      }
      if (window.failVideoCommit && this.name === 'files' && value.name?.endsWith('.prepared-audio') && value.audioEditPolicy === 1) {
        window.failVideoCommit = false;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return put.call(this, value, ...args);
    };
  });
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  const action = page.getByRole('button', { name: 'Import audio', exact: true });
  async function select(name, buffer, cancelled = false) {
    const next = page.waitForEvent('filechooser');
    await action.click();
    await (await next).setFiles(typeof buffer === 'string' ? buffer : { name, buffer, mimeType: 'video/mp4' });
    await action.waitFor();
    if (cancelled) return;
    await page.waitForFunction(() => /Audio imported|[Tt]his video|[Tt]his browser|Could not|[Tt]ry this video/.test(document.body.innerText), null, {timeout:10000});
  }
  async function stored() {
    return page.evaluate(async () => {
      const get = req => new Promise((resolve,reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
      const db = await get(indexedDB.open('innosage.audio-recorder'));
      try {
        const rows = await get(db.transaction('files').objectStore('files').getAll());
        const keys = await get(db.transaction('settings').objectStore('settings').getAllKeys());
        if (keys.some(s => String(s).startsWith('recorder:import-stage:'))) throw new Error('Leaked stage');
        return Promise.all(rows.map(async r => ({ label:r.label, offset:r.subtitleOffsetMs, duration:r.subtitleVideoDurationMs,
          data:Array.from(new Uint8Array(await r.content.arrayBuffer())) })));
      } finally { db.close(); }
    });
  }
  await page.evaluate(() => { window.failStage = true; });
  await select('Camera.mp4', source);
  assert.match(await page.locator('body').innerText(), /available storage/);
  assert.deepEqual(await stored(), []);
  await page.evaluate(() => { window.cancelRender = true; });
  await select('Camera.mp4', source, true);
  assert.equal(await page.evaluate(() => window.cancelRender), false);
  assert.deepEqual(await stored(), []);
  let count = 0;
  for (const [name, media, delay, expected] of [
    ['Camera.mp4', source, 0, [300,1300,2300]],
    ['Only the middle.mp4', edited(48000,48000,12000), 250, [300]],
    ['Irregular gap.mp4', edited(50400,36000,3744), 78, [250]],
    ['Silent selection.mp4', edited(28800,28800), 0, []],
  ]) {
    await select(name, media);
    const rows = await stored();
    assert.equal(rows.length,++count,await page.locator('body').innerText());
    const entry = rows.find(x => x.label === name);
    assert.equal(entry.offset, delay);
    assert.equal(entry.duration, 3000);
    const payload = Buffer.from(entry.data);
    const onsets = ranges(pcm(payload));
    const decoded = pcm(payload,true);
    if (!expected.length) {
      let peak = 0;
      for (let i = 0; i < decoded.length; i += 2) peak = Math.max(peak, Math.abs(decoded.readInt16LE(i)));
      assert.ok(peak <= 2, 'Hidden audio recovered from supposedly silent cut: ' + peak);
    }
    console.log(name, onsets, 'raw AAC including hidden packets', ranges(decoded));
    assert.equal(onsets.length,expected.length);
    assert.ok(expected.every((time,i) => Math.abs(onsets[i]-time) <= 5), JSON.stringify(onsets));
    assert.equal(ranges(decoded).length, expected.length);
  }
  // 48 kHz synthetic 3 kHz pulses. The old one-packet allowance exposed
  // [560,800) before media_time=960 and [24180,24460) after end=24000.
  // Dropping a whole packet also loses AAC overlap: the third recording's
  // audible marker starts just 56 samples after a full 1024-sample trim.
  const peak = b => {
    let value = 0;
    for (let i = 0; i < b.length; i += 2) value = Math.max(value, Math.abs(b.readInt16LE(i)));
    return value;
  };
  for (const side of ['head', 'tail', 'splice']) {
    const name = 'packet-' + side + '.mp4';
    const input = await readFile(new URL('../test-fixtures/subtitles/' + name, import.meta.url));
    assert.ok(peak(pcm(input, true)) > 10_000);
    await select(name, input);
    const rows = await stored();
    assert.equal(rows.length, ++count, await page.locator('body').innerText());
    const entry = rows.find(x => x.label === name);
    assert.equal(entry.offset, 0);
    assert.equal(entry.duration, 2000);
    const saved = Buffer.from(entry.data);
    if (side === 'splice') {
      // A simple packet skip yields silence for the first 384 samples.
      const early = peak(pcm(saved).subarray(0, 384 * 2));
      console.log(name, 'first 8 ms peak', early);
      assert.ok(early > 5000);
    } else {
      const raw = peak(pcm(saved, true));
      console.log(name, 'raw peak', raw);
      assert.ok(raw <= 2, 'Recovered a hidden marker from the ' + side);
    }
  }
  const short = shortenedTail(await readFile(new URL('../test-fixtures/subtitles/packet-tail.mp4', import.meta.url)));
  const physical = pcm(short, true);
  assert.equal(physical.length / 2, 24576);
  assert.ok(peak(physical.subarray(24000 * 2)) > 10000);
  // A real, sparse file verifies large source addressing in the edited
  // path. Its actual audio is short; long remux is tested independently.
  const large = join(dir, 'Short ending.mp4');
  const file = await open(large, 'wx');
  try {
    const gap = 320 * 1024 * 1024;
    const header = Buffer.alloc(8);
    header.writeUInt32BE(gap); header.write('free', 4);
    await file.writeFile(Buffer.concat([short, header]));
    await file.truncate(short.length + gap);
    console.log('sparse edited source', (await file.stat()).size, 'bytes');
  } finally { await file.close(); }
  await select('Short ending.mp4', large);
  const shortened = (await stored()).find(x => x.label === 'Short ending.mp4');
  assert.equal(shortened.offset, 0);
  assert.equal(shortened.duration, 2000);
  assert.ok(Math.abs(pcm(Buffer.from(shortened.data)).length / 2 - 24000) <= 2048);
  const rawEnd = peak(pcm(Buffer.from(shortened.data), true));
  console.log('short final packet raw peak', rawEnd);
  assert.ok(rawEnd <= 2, 'Hidden tail recovered by stripping movie timing');
  count++;
  await select('Reordered.mp4', reordered(short));
  assert.equal((await stored()).length, count);
  assert.match(await page.locator('body').innerText(), /unsupported audio edit/);
  await select('Variable rate.mp4', edited(48000,48000,0,32768));
  assert.equal((await stored()).length, count);
  assert.match(await page.locator('body').innerText(), /unsupported audio edit/);
  const before = await stored();
  await page.reload();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  assert.deepEqual(await stored(), before);
  // The movie's +250 ms edit gap is not encoded in the sound. Applying
  // its persisted offset once maps the selected tone to 550 ms, not 300.
  await page.context().setOffline(true);
  const restored = (await stored()).find(r => r.label === 'Only the middle.mp4');
  assert.equal(restored.duration, 3000);
  const [cue] = ranges(pcm(Buffer.from(restored.data)));
  assert.ok(Math.abs(cue + restored.offset - 550) <= 5);
  const camera = (await stored()).find(r => r.label === 'Camera.mp4');
  assert.ok(ranges(pcm(Buffer.from(camera.data))).every((ms, i) => Math.abs(ms + camera.offset - (300 + 1000 * i)) <= 5));
  console.log('offline restored movie', restored.duration, 'ms; edited cue', cue + restored.offset, 'ms');
  await page.context().setOffline(false);
  // Simulate a browser without WebCodecs AAC encoding: no hidden-data fallback.
  await page.evaluate(() => {
    window.savedAudioEncoder = globalThis.AudioEncoder;
    Object.defineProperty(globalThis, 'AudioEncoder', {value:undefined, configurable:true});
  });
  await select('Needs codec.mp4', source);
  assert.match(await page.locator('body').innerText(), /browser.*AAC/);
  assert.deepEqual(await stored(),before);
  const ordinary = await readFile(new URL('../test-fixtures/subtitles/three-tones.mov', import.meta.url));
  await select('Still supported.mov', ordinary);
  const row = (await stored()).find(x => x.label === 'Still supported.mov');
  assert.equal(row.offset, 1936);
  const bare = Buffer.from(source);
  const edits = bare.lastIndexOf('edts');
  assert.ok(edits > bare.lastIndexOf('trak'));
  bare.write('free', edits); // no declared audio edits: still packet-remux without WebCodecs.
  await select('No edits.mp4', bare);
  const unedited = (await stored()).find(x => x.label === 'No edits.mp4');
  assert.equal(unedited.offset, 0);
  assert.equal(unedited.duration, 3000);
  console.log('no edits, no encoder:', unedited.offset, unedited.duration);
  await page.evaluate(() => Object.defineProperty(globalThis, 'AudioEncoder',
    { value: window.savedAudioEncoder, configurable: true }));

  // Same timed fixture via #291's distinct video path. Preserve the existing
  // file and any stale derivative through cancellation/failure, then use only
  // the verified replacement on explicit submission. No live service contact.
  const button = name => page.getByRole('button', { name, exact: true });
  // WebKit's existing native-details focusout closes the menu before a
  // pointer click (also reproducible on the unchanged previous release).
  // Use the working keyboard action to exercise actual local asset egress.
  const menuAction = name => engine === webkit ? button(name).press('Enter') : button(name).click();
  const transcribe = button('Transcribe audio');
  const ready = () => page.waitForFunction(() =>
    [...document.querySelectorAll('button,[role="button"]')].some(el =>
      (el.getAttribute('aria-label') ?? el.textContent) === 'Transcribe audio' &&
      !el.disabled && el.getAttribute('aria-disabled') !== 'true'));
  async function chooseVideo(name, data) {
    const picked = page.waitForEvent('filechooser');
    await button('Import video').click();
    await (await picked).setFiles({ name, buffer: data, mimeType: 'video/mp4' });
    await ready();
  }
  async function videoRow(label, legacyAudio, completed = false) {
    return page.evaluate(async ({ label, legacyAudio, completed }) => {
      const get = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
      });
      const db = await get(indexedDB.open('innosage.audio-recorder'));
      const bytes = async (blob, kind) => {
        try { return Array.from(new Uint8Array(await blob.arrayBuffer())); }
        catch (error) { throw Error(label + ': could not read saved ' + kind + ' (' + blob.size + ' bytes): ' + error); }
      };
      try {
        // Seed an old row from independently owned synthetic bytes, not an
        // already persisted WebKit File reference that this test would replace.
        const existing = legacyAudio
          ? (await get(db.transaction('files').objectStore('files').getAll())).find(item => item.label === label)
          : undefined;
        const movieSnapshot = existing && new Blob([await existing.videos.camera.arrayBuffer()], { type: existing.videos.camera.type });
        const { row, derivative, document, transcript } = await new Promise((resolve, reject) => {
          const tx = db.transaction('files', legacyAudio ? 'readwrite' : 'readonly');
          const files = tx.objectStore('files');
          let row, derivative, document, transcript;
          const all = files.getAll();
          all.onsuccess = () => {
            row = all.result.find(item => item.label === label);
            if (!row?.videos?.camera) return;
            const proof = row.name + '.proof.txt';
            const originalText = row.name + '.original.txt';
            if (legacyAudio) {
              row.content = new Blob([new Uint8Array(legacyAudio)], { type: 'audio/mp4' });
              row.videos = { camera: movieSnapshot };
              delete row.audioEditPolicy;
              window.seedLegacyVideo = true;
              try { files.put(row, row.name); } finally { window.seedLegacyVideo = false; }
              files.put({ name: proof, content: 'Existing local document' }, proof);
              if (completed) files.put({ name: originalText, content: '[00:00.550 - 00:00.850] Existing completed transcript.' }, originalText);
            }
            const derived = files.get(row.name + '.prepared-audio');
            derived.onsuccess = () => { derivative = derived.result; };
            const read = files.get(proof);
            read.onsuccess = () => { document = read.result?.content; };
            const original = files.get(originalText);
            original.onsuccess = () => { transcript = original.result?.content; };
          };
          tx.oncomplete = () => resolve({ row, derivative, document, transcript });
          tx.onabort = () => reject(tx.error);
        });
        if (!row?.videos?.camera) throw Error('Missing original video');
        const audio = derivative ?? row;
        return { name: row.name, offset: audio.subtitleOffsetMs, duration: audio.subtitleVideoDurationMs,
          policy: audio.audioEditPolicy, audio: await bytes(audio.content, 'audio'),
          legacyBytes: derivative ? await bytes(row.content, 'unchanged legacy audio') : undefined,
          video: await bytes(row.videos.camera, 'original video'), document, transcript };
      } finally { db.close(); }
    }, { label, legacyAudio, completed });
  }
  const title = 'Edited library video.mp4';
  const original = edited(48000,48000,12000);
  const legacyAudio = camera.data;
  await chooseVideo(title, original);
  const stale = await videoRow(title, legacyAudio);
  assert.deepEqual(Buffer.from(stale.video), original);
  assert.equal(stale.policy, undefined);
  assert.deepEqual(ranges(pcm(Buffer.from(stale.audio))), [300, 1300, 2300]);
  await page.reload();
  await button('Library').click();
  await page.getByRole('button', { name: /^Edited library video\.mp4, Imported/ }).click();
  await ready();
  stubGuest = true;
  await button('Download original').waitFor();
  await button('Prepare audio for export').waitFor();
  assert.equal(await button('Download audio').count(), 0);

  await page.evaluate(() => { window.captureVideoSubmit = true; window.cancelVideoAtStage = true; });
  await transcribe.click();
  await page.waitForFunction(() => !window.cancelVideoAtStage && window.videoSubmitController?.signal.aborted);
  await ready();
  assert.deepEqual(await videoRow(title), stale);
  assert.deepEqual(guestRequests, []);

  await page.evaluate(() => { window.failVideoCommit = true; });
  await transcribe.click();
  await page.getByText(/Could not save the extracted audio/).waitFor();
  await ready();
  assert.deepEqual(await videoRow(title), stale);
  assert.deepEqual(guestRequests, []);

  async function prepareThenDenyGuest() {
    const denied = page.waitForResponse(response => response.url() === 'https://rd.innosage.co:8443/recorder/v1/guests'
      && response.request().method() === 'POST' && response.status() === 503);
    await transcribe.click();
    await denied; // The existing app does not request guest access before the local commit.
    await ready();
  }
  await prepareThenDenyGuest();
  const verified = await videoRow(title);
  assert.equal(verified.policy, 1);
  assert.equal(verified.name, stale.name);
  assert.equal(verified.document, 'Existing local document');
  assert.deepEqual(verified.video, stale.video);
  assert.deepEqual(verified.legacyBytes, stale.audio);
  assert.equal(verified.offset, 250);
  assert.equal(verified.duration, 3000);
  assert.deepEqual(ranges(pcm(Buffer.from(verified.audio))), [300]);
  assert.equal(ranges(pcm(Buffer.from(verified.audio), true)).length, 1);
  assert.deepEqual(guestRequests, ['POST']);
  await page.evaluate(() => Object.defineProperty(globalThis, 'AudioEncoder', {value:undefined, configurable:true}));
  await prepareThenDenyGuest();
  assert.deepEqual(await videoRow(title), verified);
  assert.deepEqual(guestRequests, ['POST', 'POST']);

  // A cold document shares only persisted origin storage with the old page.
  // Load the shell, then reopen the Library item and play the original offline.
  const offlinePage = await browser.newPage();
  try {
    await offlinePage.route(/^https?:/, route => {
      const request = route.request();
      if (new URL(request.url()).origin === new URL(server.url).origin && request.method() === 'GET') return route.continue();
      outbound.push(request.method()); return route.abort();
    });
    await offlinePage.goto(server.url);
    await offlinePage.getByRole('button', { name: 'Library', exact: true }).click();
    await browser.setOffline(true);
    await offlinePage.getByRole('button', { name: /^Edited library video\.mp4, Imported/ }).click();
    await offlinePage.getByRole('button', { name: 'Download audio', exact: true }).waitFor();
    const movie = offlinePage.locator('video').first();
    await movie.evaluate(async node => { node.muted = true; await node.play(); });
    await offlinePage.waitForFunction(() => {
      const video = document.querySelector('video');
      return video && !video.error && video.videoWidth > 0 && video.currentTime > 0.15;
    });
    await movie.evaluate(node => node.pause());
    console.log('cold offline original playback and verified audio available');
  } finally {
    await browser.setOffline(false);
    await offlinePage.close();
  }

  await button('Back to Library').click();
  const unsupported = 'Unsupported library video.mp4';
  const unsupportedVideo = edited(48000,48000,0,32768);
  await chooseVideo(unsupported, unsupportedVideo);
  const notPrepared = await videoRow(unsupported);
  await transcribe.click();
  await page.getByText(/unsupported audio edit/).waitFor();
  assert.deepEqual(await videoRow(unsupported), notPrepared);
  assert.deepEqual(Buffer.from(notPrepared.video), unsupportedVideo);
  assert.equal(notPrepared.policy, undefined);
  assert.deepEqual(notPrepared.audio, []);
  assert.deepEqual(guestRequests, ['POST', 'POST']);

  // An already completed legacy recording must keep its transcript and
  // permit safe local preparation without forcing a new transcription.
  await ready();
  await button('Back to Library').click();
  const completed = 'Completed library video.mp4';
  await chooseVideo(completed, original);
  const completedLegacy = await videoRow(completed, legacyAudio, true);
  await page.reload();
  await button('Library').click();
  await page.getByRole('button', { name: /^Completed library video\.mp4, Imported/ }).click();
  await page.getByText('Existing completed transcript.', { exact: true }).waitFor();
  assert.equal(await button('Download audio').count(), 0);
  await button('More recording actions').click();
  assert.equal(await page.getByRole('button', { name: /^(Transcribe again|Generate subtitle timing)$/ }).count(), 0);
  await menuAction('Send to AI');
  await page.getByText('Choose what to share. Continue in your own AI app.').waitFor();
  await page.getByText(/^camera\.mp4 ·/).waitFor();
  assert.equal(await page.getByText(/^audio\.m4a ·/).count(), 0);
  await button('Close').click();
  await button('Prepare audio for export').click();
  await button('Download audio').waitFor();
  const repaired = await videoRow(completed);
  assert.equal(repaired.name, completedLegacy.name);
  assert.deepEqual(repaired.video, completedLegacy.video);
  assert.equal(repaired.document, completedLegacy.document);
  assert.equal(repaired.transcript, completedLegacy.transcript);
  assert.equal(repaired.policy, 1);
  assert.deepEqual(ranges(pcm(Buffer.from(repaired.audio))), [300]);
  assert.deepEqual(guestRequests, ['POST', 'POST']);
  await button('More recording actions').click();
  await button('Transcribe again').waitFor();
  await menuAction('Send to AI');
  await page.getByText(/^audio\.m4a ·/).waitFor();
  await button('Close').click();
  await button('More recording actions').click();
  await menuAction('Recording info');
  page.once('dialog', dialog => dialog.accept());
  await button('Delete recording ' + completed).click();
  await page.getByRole('button', { name: /^Completed library video\.mp4, Imported/ }).waitFor({state:'hidden'});
  const savedKeys = (name, tab = page) => tab.evaluate(async name => {
    const req = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const db = await req(indexedDB.open('innosage.audio-recorder'));
    try {
      const files = db.transaction('files').objectStore('files');
      return await Promise.all([name, name + '.prepared-audio', name + '.original.txt'].map(key => req(files.getKey(key))));
    } finally { db.close(); }
  }, name);
  assert.deepEqual(await savedKeys(repaired.name), [undefined,undefined,undefined]);

  if (process.argv[4]) {
    const older = await serveExport(process.argv[4]);
    const oldTab = await browser.newPage();
    try {
      // Serve the pinned old export in a second real browser tab at the NEW
      // app's origin, exactly like a tab left open across a release. Route
      // all older bundle requests to a different loopback-only server.
      await oldTab.route(/^https?:/, async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== new URL(server.url).origin || request.method() !== 'GET') {
          outbound.push(request.method()); return route.abort();
        }
        const response = await route.fetch({ url: new URL(url.pathname + url.search, older.url).href });
        await route.fulfill({ response });
      });
      const mixed = 'Mixed release video.mp4';
      await chooseVideo(mixed, original);
      await oldTab.goto(server.url);
      const old = label => oldTab.getByRole('button', {name: label, exact:true});
      await old('Start recording').waitFor();
      await old('Library').click();
      const oldRow = oldTab.getByRole('button',{name:/^Mixed release video\.mp4, Imported/});
      // A real old tab can keep the owner detail open across the new
      // derivative write. It need not support a cross-version list refresh.
      await oldRow.click();
      await old('Download original').waitFor();
      await prepareThenDenyGuest();
      const special = await videoRow(mixed);
      assert.equal(special.policy,1);
      assert.deepEqual(special.legacyBytes,[]);
      await page.evaluate(async name => {
        const db = await new Promise((resolve,reject) => {
          const open = indexedDB.open('innosage.audio-recorder');
          open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
        });
        try {
          await new Promise((resolve,reject) => {
            const tx = db.transaction('files','readwrite');
            const key = name + '.original.txt';
            tx.objectStore('files').put({name:key,content:'[00:00.550 - 00:00.850] Traversed the legacy delete route.'},key);
            tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
          });
        } finally { db.close(); }
      }, special.name);
      const sharedKeys=[special.name,special.name+'.prepared-audio',special.name+'.original.txt'];
      assert.deepEqual(await savedKeys(special.name),sharedKeys);
      assert.deepEqual(await savedKeys(special.name,oldTab),sharedKeys);
      assert.equal(await old('Download audio').count(),0);
      await old('More recording actions').click();
      await old('Recording info').press('Enter');
      oldTab.once('dialog', dialog=>dialog.accept());
      await old('Delete recording '+mixed).click();
      await old('Start recording').waitFor({state:'hidden'});
      await oldTab.getByRole('heading',{name:'Library',exact:true}).waitFor();
      await oldRow.waitFor({state:'hidden'});
      assert.deepEqual(await savedKeys(special.name),[undefined,undefined,undefined]);
      // The old tab changed the live store; reopen the new tab's Library.
      await page.reload();
      await button('Library').click();
      assert.equal(await page.getByRole('button',{name:/^Mixed release video\.mp4, Imported/}).count(),0);
      console.log('mixed-release deletion removed owner, private derivative, and document keys; base digest',older.artifact.sha256);
    } finally { await oldTab.close(); await older.close(); }
  }

  // Restore a real saved Free operation in the UI and serve its reserved
  // status locally. The same Web guard is exercised for Pro by operationRecovery.test.
  const reservedTitle = 'Reserved library video.mp4';
  await chooseVideo(reservedTitle, original);
  const reserved = await videoRow(reservedTitle, legacyAudio);
  mockedReservation = '2f8be362-0d8c-4e28-969c-ae656adbab76';
  const seedOperation = (name, id, lane) => page.evaluate(async ({ name, id, lane }) => {
    const req = r => new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const db = await req(indexedDB.open('innosage.audio-recorder'));
    try {
      const prior = await req(db.transaction('settings').objectStore('settings').get('@recorder-key'));
      const key = prior ?? await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const token = 'local-reserved-fixture-token-not-for-network';
      const utf = new TextEncoder();
      const fingerprint = await crypto.subtle.digest('SHA-256', utf.encode(token));
      const accountScope = Array.from(new Uint8Array(fingerprint), b => b.toString(16).padStart(2, '0')).join('');
      const url = 'https://rd.innosage.co:8443/recorder';
      const values = lane === 'openai'
        ? [['transcription.' + name, { lane, id, identifySpeakers: false }],
          ['recorder.openai.key', 'sk-synthetic-local-test-key'], ['recorder.transcription.service', 'openai']]
        : [['transcription.' + name, { lane, id, identifySpeakers: false, service: 'staging', accountScope }],
          ['recorder.gateway.staging', { url, token, accountScope, service: 'staging' }]];
      const cipherRows = await Promise.all(values.map(async ([label, value]) => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf.encode(label) },
          key, utf.encode(typeof value === 'string' ? value : JSON.stringify(value)));
        return { iv, ciphertext };
      }));
      await new Promise((resolve, reject) => {
        const tx = db.transaction('settings', 'readwrite');
        const store = tx.objectStore('settings');
        if (!prior) store.put(key, '@recorder-key');
        values.forEach(([name], i) => store.put(cipherRows[i], 'value:' + name));
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
      return Array.from(new Uint8Array(cipherRows[0].ciphertext));
    } finally { db.close(); }
  }, { name, id, lane });
  const sealed = await seedOperation(reserved.name, mockedReservation, 'free');
  await page.reload();
  await button('Library').click();
  await page.getByRole('button', { name: /^Reserved library video\.mp4, Imported/ }).click();
  await page.getByText('Original upload reserved', { exact: true }).waitFor();
  assert(reservedReads.length >= 1);
  assert.equal(await button('Resume upload').count(), 0);
  assert.equal(await button('Download audio').count(), 0);
  for (let i = 0; i < 2; i++) {
    await button('Create verified audio copy').click();
    await page.getByText(/verified audio\)\.m4a is saved in Library/).waitFor();
  }
  const recoveryCopy = owner => page.evaluate(async owner => {
    const req = r => new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const db = await req(indexedDB.open('innosage.audio-recorder'));
    try {
      const rows = await req(db.transaction('files').objectStore('files').getAll());
      const copies = rows.filter(row => row.audioRecoveryFor === owner);
      if (copies.length !== 1) throw Error('Expected one verified recovery copy, found ' + copies.length);
      const copy = copies[0];
      const settings = db.transaction('settings').objectStore('settings');
      const [older, newer] = await Promise.all([req(settings.get('value:transcription.' + owner)),
        req(settings.get('value:transcription.' + copy.name))]);
      return { name: copy.name, offset: copy.subtitleOffsetMs, duration: copy.subtitleVideoDurationMs,
        hasVideo: !!copy.videos, hasDocuments: rows.some(row => row.name.startsWith(copy.name + '.')),
        bytes: Array.from(new Uint8Array(await copy.content.arrayBuffer())),
        oldOperation: Array.from(new Uint8Array(older.ciphertext)), newOperation: !!newer };
    } finally { db.close(); }
  }, owner);
  const copy = await recoveryCopy(reserved.name);
  assert.notEqual(copy.name, reserved.name);
  assert.equal(copy.offset, 250);
  assert.equal(copy.duration, 3000);
  assert.equal(copy.hasVideo, false);
  assert.equal(copy.hasDocuments, false);
  assert.equal(copy.newOperation, false);
  assert.deepEqual(copy.oldOperation, sealed);
  assert.deepEqual(await videoRow(reservedTitle), reserved);
  assert.deepEqual(ranges(pcm(Buffer.from(copy.bytes))), [300]);
  assert.equal(ranges(pcm(Buffer.from(copy.bytes), true)).length, 1);
  assert.deepEqual(guestRequests, expectedGuestRequests);

  // A configured OpenAI binding has no queryable request state. Creating its
  // copy stays offline; an explicitly approved new send sees a fixture quota
  // rejection, and declining any retry keeps the number of calls unchanged.
  await button('Back to Library').click();
  const openAITitle = 'OpenAI library video.mp4';
  await chooseVideo(openAITitle, original);
  const openAIOriginal = await videoRow(openAITitle, legacyAudio);
  const openAISealed = await seedOperation(openAIOriginal.name, '18f2d927-a0ca-45e4-a8d9-149b9bd32e59', 'openai');
  mockOpenAI = true;
  await page.reload();
  await button('Library').click();
  await page.getByRole('button', { name: /^OpenAI library video\.mp4, Imported/ }).click();
  await page.getByText(/earlier OpenAI request has no verifiable status/).waitFor();
  assert.equal(await button('Retry transcription').count(), 0);
  await button('Create verified audio copy').click();
  await page.getByText(/verified audio\)\.m4a is saved in Library/).waitFor();
  const openAICopy = await recoveryCopy(openAIOriginal.name);
  assert.equal(openAICopy.newOperation, false);
  assert.deepEqual(openAICopy.oldOperation, openAISealed);
  assert.deepEqual(await videoRow(openAITitle), openAIOriginal);
  assert.deepEqual(openAIResponses, []);
  await button('Back to Library').click();
  await page.getByRole('button', { name: /^OpenAI library video \(verified audio\)\.m4a,/ }).click();
  async function consent(label, accept) {
    const confirmation = page.waitForEvent('dialog').then(async dialog => {
      assert.match(dialog.message(), /earlier submission may have succeeded.*another charge/s);
      await (accept ? dialog.accept() : dialog.dismiss());
    });
    await button(label).click();
    await confirmation;
  }
  await consent('Transcribe', false);
  assert.deepEqual(openAIResponses, []);
  await consent('Transcribe', true);
  await page.getByText(/Check your OpenAI project quota/).waitFor();
  assert.deepEqual(openAIResponses, [429]);
  await consent('Retry transcription', false);
  assert.deepEqual(openAIResponses, [429]);
  await consent('Retry transcription', true);
  await page.getByText(/OpenAI transcription may have completed/).waitFor();
  assert.deepEqual(openAIResponses, [429, 503]);
  assert.deepEqual((await recoveryCopy(openAIOriginal.name)).oldOperation, openAISealed);
  assert.deepEqual(await videoRow(openAITitle), openAIOriginal);
  console.log('both Web Library paths: 550 ms cue; original intact; legacy cancel, failure, replacement, cache reuse and unsupported edit verified');
  assert.deepEqual(errors, []);
  assert.deepEqual(outbound, []);
} finally { await browser.close(); await server.close(); await rm(dir, {recursive:true, force:true}); }

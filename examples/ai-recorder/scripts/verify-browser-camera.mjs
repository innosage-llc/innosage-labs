// Loopback-only acceptance test. Chrome sees a unique synthetic tab and fake devices.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { unzipSync } from 'fflate';

const [, , url, folder] = process.argv;
assert(url && folder && ['localhost', '127.0.0.1'].includes(new URL(url).hostname),
  'Usage: verify-browser-camera.mjs <loopback-url> <new-output-dir>');
const out = resolve(folder);
await mkdir(out);
const title = 'Synthetic presentation ' + process.pid;
const mic = join(out, 'mic.wav');
const ffmpeg = args => execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', ...args]);
ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=431:sample_rate=48000:duration=18', mic]);
const browser = await chromium.launch({
  channel: 'chrome', headless: true, ignoreDefaultArgs: ['--mute-audio'],
  args: ['--auto-select-tab-capture-source-by-title=' + title, '--use-fake-device-for-media-stream=device-count=2',
    '--use-file-for-fake-audio-capture=' + mic, '--auto-accept-camera-and-microphone-capture'],
});
const errors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const requests = [];
const uploads = [];
await context.route(/^https:/, async route => {
  const req = route.request();
  if (!req.url().startsWith('https://rd.innosage.co:8443/recorder/v1/')) return route.abort();
  requests.push(req.method());
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, PUT, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-identify-speakers' };
  if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
  if (req.url().endsWith('/guests')) return route.fulfill({ headers, json: { token: 'test-guest-'.padEnd(45, 'x'), environment: 'staging' } });
  if (req.method() === 'PUT') uploads.push(req.postDataBuffer());
  return route.fulfill({ headers, json: { state: 'COMPLETED', transcript: '[00:02.000] Synthetic presentation.' } });
});
await context.grantPermissions(['camera', 'microphone'], { origin: new URL(url).origin });
const screen = await context.newPage();
await screen.setContent('<title>' + title + '</title><body style="background:#aef;font:64px sans-serif">Synthetic presentation <button>Play tone</button><output></output></body>');
await screen.evaluate(() => {
  document.querySelector('button').onclick = () => {
    const context = new AudioContext();
    const source = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = 0.08;
    source.frequency.value = 883;
    source.connect(gain).connect(context.destination);
    source.start();
    window.fixture = { context, source };
    setInterval(() => { document.querySelector('output').value = performance.now().toFixed(); }, 90);
  };
});
await screen.getByRole('button').click();
const page = await context.newPage();
page.setDefaultTimeout(7500);
page.on('console', msg => { if (msg.type() === 'warning') console.log(msg.text().slice(0,160)); });
page.on('pageerror', e => errors.push(e.message));
const shot = async name => {
  await page.screenshot({ path: join(out, name + '.png') });
  assert.equal(await page.evaluate(() => Array.from(document.querySelectorAll('main,.capture-view,.capture-inner'))
    .some(el => el.scrollWidth > el.clientWidth + 1)), false, 'overflow in ' + name);
};
const button = name => page.getByRole('button', { name, exact: true });
// Chrome may focus the shared tab after the picker. A user returns to
// Recorder before interacting with it again.
const click = async name => { await page.bringToFront(); await button(name).click(); };
const heading = name => page.getByRole('heading', { name, exact: true }).waitFor();
const download = async label => {
  const event = page.waitForEvent('download');
  await click(label);
  const file = await event;
  const path = join(out, file.suggestedFilename());
  await file.saveAs(path);
  return readFile(path);
};
const noLiveTracks = async () => assert.deepEqual(await page.evaluate(() =>
  window.audit.tracks.filter(t => t.readyState === 'live').map(t => t.kind)), []);
async function snapshot() {
  return page.evaluate(async () => {
    const request = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await request(indexedDB.open('innosage.audio-recorder'));
    const entries = await request(db.transaction('files').objectStore('files').getAll());
    db.close();
    return entries.map(e => ({ name: e.name, audio: e.content.type, camera: e.videos?.camera.size, screen: e.videos?.screen?.size }));
  });
}
await page.addInitScript(() => {
  const devices = navigator.mediaDevices;
  const audit = window.audit = { tracks: [], display: [], writes: [], videos: new Set() };
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = blob => {
    const url = create(blob);
    if (blob.type?.startsWith('video/')) audit.videos.add(url);
    return url;
  };
  URL.revokeObjectURL = url => { audit.videos.delete(url); revoke(url); };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (this instanceof HTMLAudioElement && !this.muted) audit.audio = this;
    return play.call(this);
  };
  for (const method of ['getDisplayMedia', 'getUserMedia']) {
    const original = devices[method].bind(devices);
    devices[method] = async options => {
      if (method === 'getDisplayMedia') {
        audit.display.push(options);
        if (audit.deny) throw new DOMException('Denied', 'NotAllowedError');
      }
      if (method === 'getUserMedia' && audit.denyInput) throw new DOMException('Denied', 'NotAllowedError');
      const stream = await original(options).catch(e => { console.warn(method, e.name, e.message); throw e; });
      audit.tracks.push(...stream.getTracks());
      if (method === 'getDisplayMedia') {
        audit.screen = stream.getVideoTracks()[0];
        if (audit.silent) stream.getAudioTracks().forEach(t => { t.stop(); stream.removeTrack(t); });
      } else {
        if (options.video) audit.camera = stream.getVideoTracks()[0];
        if (options.audio) audit.mic = stream.getAudioTracks()[0];
      }
      if (method === 'getUserMedia' && audit.waitInput) await new Promise(resolve => { audit.release = resolve; });
      return stream;
    };
  }
  const original = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function (value, key) {
    if (value.videos) {
      audit.writes.push([key, value.content.size, value.videos.camera.size, value.videos.screen?.size]);
      if (audit.full) throw new DOMException('Full', 'QuotaExceededError');
    }
    return original.apply(this, arguments);
  };
});
try {
  await page.goto(url);
  await click('Screen + camera');
  await shot('setup');
  await noLiveTracks();
  const sound = page.getByRole('switch', { name: 'Share system audio' });
  assert.equal(await sound.getAttribute('aria-checked'), 'true');
  await click('Choose screen');
  await button('Start recording').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('video')].every(v => v.videoWidth > 0));
  await shot('preview');
  assert.equal(await page.locator('main h1').count(), 1);
  assert.equal(await page.locator('.recorder-wide-root-header').count(), 0);
  assert.equal(await button('Record').getAttribute('aria-current'), 'page');
  for (const name of ['Camera', 'Microphone']) {
    const select = page.getByRole('combobox', { name });
    const options = await select.locator('option').evaluateAll(rows => rows.map(row => row.value));
    const initial = await select.inputValue();
    const next = options.find(id => id !== initial);
    assert(next, 'Chrome should provide another synthetic ' + name);
    for (const device of [next, initial]) {
      await select.selectOption(device);
      await page.waitForFunction(([name, id]) => {
        const track = window.audit.tracks.find(t => t.readyState === 'live' && t.getSettings().deviceId === id);
        return track && document.querySelector('select[aria-label="' + name + '"]').value === id;
      }, [name, device]);
    }
  }
  await sound.click();
  assert.equal(await sound.getAttribute('aria-checked'), 'false');
  await page.bringToFront();
  await sound.click();
  await page.waitForFunction(() => document.querySelector('[role=switch]')?.ariaChecked === 'true');
  await click('Change shared screen');
  await page.waitForFunction(() => window.audit.display.length === 3 && window.audit.tracks.filter(t => t.readyState === 'live').length === 4);
  await page.setViewportSize({ width: 380, height: 820 });
  await shot('narrow-desktop');
  assert.equal(await page.locator('main video').count(), 2);
  await page.setViewportSize({ width: 1440, height: 900 });
  await click('Start recording');
  await button('Pause camera').waitFor();
  await page.waitForTimeout(1600);
  await shot('recording');
  assert(await button('Library').isDisabled());
  await click('Pause camera');
  assert.equal(await page.evaluate(() => window.audit.camera.readyState), 'ended');
  await page.waitForTimeout(1400);
  await shot('paused');
  await click('Mute mic');
  await page.waitForTimeout(1300);
  await click('Resume camera');
  await page.waitForTimeout(1250);
  await click('Unmute mic');
  await page.waitForTimeout(900);
  await page.evaluate(() => { const t = window.audit.screen; t.stop(); t.dispatchEvent(new Event('ended')); });
  await heading('Screen + camera');
  await button('Share screen again').waitFor();
  await noLiveTracks();
  await shot('lost');
  const paused = await page.locator('.capture-clock').innerText();
  await page.waitForTimeout(1100);
  assert.equal(await page.locator('.capture-clock').innerText(), paused);
  await click('Share screen again');
  await heading('Screen ready to resume');
  await click('Resume screen');
  await button('Resume camera').waitFor();
  assert(await button('Resume camera').isVisible() && await button('Unmute mic').isVisible());
  await page.waitForTimeout(1200);
  await click('Stop and save recording');
  await heading('Recording saved');
  await noLiveTracks();
  await shot('saved');
  const entries = await snapshot();
  assert.equal(entries.length, 1);
  assert(entries[0].audio.startsWith('audio/') && entries[0].camera && entries[0].screen);
  const endTimes = [];
  const zip = unzipSync(await download('Download both'));
  assert.equal(Object.keys(zip).length, 2);
  function checkContainer(filename, bytes) {
    const meta = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_entries',
      'format=format_name:stream=codec_name,codec_type', '-of', 'json', 'pipe:0'], { input: bytes }));
    const formats = meta.format.format_name.split(',');
    const codec = kind => meta.streams.find(stream => stream.codec_type === kind)?.codec_name;
    if (filename.endsWith('.mp4')) {
      assert(formats.includes('mp4') && codec('video') === 'h264' && codec('audio') === 'aac');
    } else {
      assert(filename.endsWith('.webm') && formats.includes('webm'));
      assert(['vp8', 'vp9', 'av1'].includes(codec('video')) && ['opus', 'vorbis'].includes(codec('audio')));
    }
  }
  const mp4 = Object.keys(zip).every(name => name.endsWith('.mp4'));
  assert(mp4 || Object.keys(zip).every(name => name.endsWith('.webm')));
  for (const [filename, bytes] of Object.entries(zip)) {
    const source = filename.includes('-camera.') ? 'camera' : 'screen';
    assert.equal(bytes.length, entries[0][source]);
    const file = join(out, filename);
    await writeFile(file, bytes);
    checkContainer(filename, bytes);
    const last = type => Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', type,
      '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file]).toString().trim().split('\n').at(-1));
    const ends = [last('a'), last('v')];
    console.log(source, 'last audio/video timestamps', ends);
    endTimes.push(...ends);
    // The fake camera can have near-zero luma and saturated green chroma.
    // Decode all color channels before measuring visible light or privacy black.
    const pixels = ffmpeg(['-i', file, '-vf', 'fps=4,scale=64:36,format=rgb24', '-f', 'rawvideo', '-']);
    const stride = 64 * 36 * 3;
    const brightness = Array.from({ length: pixels.length / stride }, (_, i) =>
      Math.round(pixels.subarray(i * stride, (i + 1) * stride).reduce((a, b) => a + b, 0) / stride));
    console.log(source, 'frame brightness at 4 fps', brightness);
    assert(brightness.length >= 24 && brightness[4] > 20 && brightness[22] > 20);
    if (source === 'camera') {
      assert(brightness.slice(9, 17).every(v => v < 4) && brightness.at(-2) < 4);
    } else assert(brightness[10] > 20 && brightness.at(-2) > 20);
    const pcm = ffmpeg(['-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
    function tone(frequency, start) {
      let x = 0, y = 0;
      for (let i = 0; i < 3200; i++) {
        const value = pcm.readInt16LE((start * 8000 + i) * 2);
        x += value * Math.cos(i * frequency * Math.PI / 4000);
        y += value * Math.sin(i * frequency * Math.PI / 4000);
      }
      return Math.hypot(x, y) / 3200;
    }
    // Two screenshots and the pause transition follow the 3 s of explicit
    // waits. Sample inside the 2.55 s mute, away from its leading edge.
    console.log(source, 'mic before/during mute and system during mute', tone(431, 1), tone(431, 4), tone(883, 4));
    assert(tone(431, 1) > 50 && tone(431, 4) < 15 && tone(883, 4) > 40);
  }
  assert(Math.max(...endTimes) - Math.min(...endTimes) < 0.25, 'audio/video end timestamps drifted');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('compact-result');
  assert(await page.getByText('Record', { exact: true }).filter({ visible: true }).count());
  assert.equal(await page.locator('main h1').count(), 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await click('Library');
  const saved = page.getByRole('button', { name: /^Screen \+ camera, Recorded at .+, Duration / });
  await saved.waitFor();
  await shot('library');
  await saved.click();
  const preview = page.locator('.recorder-video video');
  await page.getByText('Your audio stays here until you choose to send it.').waitFor();
  assert.equal(await button('Camera').getAttribute('aria-pressed'), 'true');
  const inSync = async (label, playing, after) => page.waitForFunction(([label, playing, after]) => {
    const video = document.querySelector('.recorder-video video');
    const audio = window.audit.audio;
    return video && video.ariaLabel === label + ' video' && video.muted && !video.controls && video.videoWidth &&
      !video.seeking && video.readyState >= 2 && video.paused === !playing && audio && audio.paused === !playing &&
      audio.currentTime >= after && Math.abs(audio.currentTime - video.currentTime) < 0.2 &&
      window.audit.videos.has(video.src) && [...window.audit.videos].every(url => url === audio.src || url === video.src);
  }, [label, playing, after]);
  await click('Play Screen + camera');
  await inSync('Camera', true, 0.3);
  await shot('library-camera');
  const before = await preview.evaluate(video => video.currentTime);
  await click('Screen');
  await inSync('Screen', true, before);
  await click('Pause Screen + camera');
  await inSync('Screen', false, before);
  await shot('library-screen');
  const slider = page.getByRole('slider', { name: 'Playback position for Screen + camera' });
  const rect = await slider.boundingBox();
  await slider.click({ position: { x: rect.width / 2, y: rect.height / 2 } });
  await inSync('Screen', false, 3);
  const stopped = await preview.evaluate(video => video.currentTime);
  await click('Camera');
  await inSync('Camera', false, 3);
  assert(Math.abs(await preview.evaluate(video => video.currentTime) - stopped) < 0.15);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('library-narrow');
  await page.setViewportSize({ width: 1440, height: 900 });
  await click('Back to Library');
  await page.context().setOffline(true);
  await saved.click();
  await click('Play Screen + camera');
  await inSync('Camera', true, 0.15);
  await click('Pause Screen + camera');
  await button('Download both').waitFor();
  const reopened = unzipSync(await download('Download both'));
  assert.deepEqual(reopened, zip);
  await click('Back to Library');
  await page.waitForFunction(() => !window.audit.videos.size);
  await page.context().setOffline(false);
  await click('Record');
  await click('Screen + camera');
  await page.evaluate(() => { window.audit.silent = true; });
  await click('Choose screen');
  await heading('System audio wasn’t shared');
  assert.equal(await button('Start recording').count(), 0);
  await click('Continue without system audio');
  assert.equal(await sound.getAttribute('aria-checked'), 'false');
  await click('Close preview');
  await noLiveTracks();
  await sound.click();
  await page.evaluate(() => { window.audit.full = true; window.audit.silent = false; });
  await click('Choose screen');
  await button('Start recording').waitFor();
  assert.equal(await page.evaluate(() => window.audit.display.at(-1).audio), false);
  // Force a partial start after the first MP4 recorder is already running.
  await page.evaluate(() => {
    const start = MediaRecorder.prototype.start;
    window.audit.mp4Starts = 0;
    MediaRecorder.prototype.start = function (...args) {
      if (this.mimeType.startsWith('video/mp4') && ++window.audit.mp4Starts === 1) {
        const stop = this.stop.bind(this);
        this.stop = () => setTimeout(stop, 150);
        // A later listener can run after the app's promise continuations.
        // Observe entry into the actual stop callback on the first encoder.
        const notify = this.onstop;
        this.onstop = event => {
          window.audit.released = true;
          notify.call(this, event);
        };
      } else if (this.mimeType.startsWith('video/mp4')) {
        // A positive capability result and a successful return from start()
        // do not imply a start event. Report allocation failure in a later task.
        setTimeout(() => this.dispatchEvent(new Event('error')), 10);
        return;
      } else if (this.mimeType.startsWith('video/webm')) {
        MediaRecorder.prototype.start = start;
        window.audit.waitedForRelease = !!window.audit.released;
      }
      return start.apply(this, args);
    };
  });
  await click('Start recording');
  await page.waitForTimeout(1400);
  if (await page.evaluate(() => window.audit.mp4Starts >= 2)) {
    assert.equal(await page.evaluate(() => window.audit.mp4Starts), 2);
    assert.equal(await page.evaluate(() => window.audit.waitedForRelease), true);
  }
  await click('Stop sharing');
  await button('Share screen again').waitFor();
  await noLiveTracks();
  await click('Stop and save recording');
  await heading('Storage is full');
  assert.equal((await snapshot()).length, 1);
  // Exercise combined ZIP32 overflow without allocating gigabytes.
  await page.evaluate(() => {
    const size = Object.getOwnPropertyDescriptor(Blob.prototype, 'size');
    Object.defineProperty(Blob.prototype, 'size', { ...size, get() {
      return this.type.startsWith('video/') ? 2 ** 31 : size.get.call(this);
    } });
    window.audit.restoreSize = () => Object.defineProperty(Blob.prototype, 'size', size);
  });
  await click('Download backup');
  await page.getByRole('dialog', { name: 'Download files separately' }).waitFor();
  await click('Close');
  await button('Download backup').waitFor();
  assert.equal(await button('I saved my copy').count(), 0);
  await click('Download backup');
  const singles = {};
  for (const kind of ['camera', 'screen']) {
    const name = await page.getByRole('dialog').getByRole('button', { name: new RegExp('-' + kind + '[.]webm$') }).innerText();
    singles[name.slice('Download '.length)] = await download(name);
    checkContainer(name, singles[name.slice('Download '.length)]);
  }
  await click('Done');
  await button('I saved my copy').waitFor();
  await page.evaluate(() => window.audit.restoreSize());
  const backup = unzipSync(await download('Download backup'));
  for (const [name, bytes] of Object.entries(singles)) assert(bytes.equals(backup[name]));
  assert.equal(Object.keys(backup).length, 2);
  await page.evaluate(() => { window.audit.full = false; });
  await click('Retry save');
  await heading('Recording saved');
  const writes = await page.evaluate(() => window.audit.writes);
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(unzipSync(await download('Download both')), backup);
  assert.equal((await snapshot()).length, 2);
  await click('New recording');
  assert.equal(await sound.getAttribute('aria-checked'), 'true');
  await page.evaluate(() => { window.audit.deny = true; });
  await click('Choose screen');
  await page.getByRole('alert').waitFor();
  await noLiveTracks();
  await page.evaluate(() => { window.audit.deny = false; window.audit.denyInput = true; });
  await click('Choose screen');
  await page.getByRole('alert').waitFor();
  await noLiveTracks();
  await page.evaluate(() => { window.audit.denyInput = false; window.audit.waitInput = true; });
  await click('Choose screen');
  await page.waitForFunction(() => window.audit.release);
  await click('Meeting audio');
  await page.evaluate(() => window.audit.release());
  await noLiveTracks();
  await page.evaluate(() => {
    window.audit.waitInput = false;
    const original = MediaRecorder.prototype.stop;
    MediaRecorder.prototype.stop = function () {
      original.call(this);
      // Inject after the session has relinquished ownership but before onstop.
      if (this.mimeType.startsWith('video/')) this.dispatchEvent(new Event('error'));
    };
  });
  await click('Screen + camera');
  await click('Choose screen');
  await click('Start recording');
  // Hold one permission request open while turning off the other live input.
  await click('Pause camera');
  await page.evaluate(() => { window.audit.release = null; window.audit.waitInput = true; });
  await click('Resume camera');
  await page.waitForFunction(() => !!window.audit.release);
  await click('Mute mic');
  assert.equal(await page.evaluate(() => window.audit.mic.readyState), 'ended');
  await page.evaluate(() => { window.audit.release(); window.audit.release = null; });
  await button('Pause camera').waitFor();
  await click('Unmute mic');
  await page.waitForFunction(() => !!window.audit.release);
  await click('Pause camera');
  assert.equal(await page.evaluate(() => window.audit.camera.readyState), 'ended');
  await page.evaluate(() => { window.audit.waitInput = false; window.audit.release(); });
  await button('Mute mic').waitFor();
  await click('Resume camera');
  await button('Pause camera').waitFor();
  await page.waitForTimeout(1250);
  await click('Stop and save recording');
  await heading('Recording interrupted');
  await noLiveTracks();
  assert.equal((await snapshot()).length, 2);
  assert.equal(Object.keys(unzipSync(await download('Download backup'))).length, 3);
  await click('Discard incomplete take');
  // Verify a real captured take against a local, controlled transcription response.
  // Only the mixed audio may leave the player, after explicit consent.
  await click('Library');
  await page.getByTestId('recorder-library-row').last().click();
  await button('Send audio and transcribe').waitFor();
  assert.deepEqual(requests, []);
  await click('Send audio and transcribe');
  await button('Seek to 00:02.000').waitFor();
  assert.equal(uploads.length, 1);
  const uploadedAudio = join(out, 'upload.m4a');
  await writeFile(uploadedAudio, uploads[0]);
  assert.equal(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', uploadedAudio]).toString().trim(), 'audio');
  await click('Seek to 00:02.000');
  await page.waitForFunction(() => {
    const video = document.querySelector('.recorder-video video');
    return video && !video.seeking && video.paused && Math.abs(video.currentTime - 2) < 0.1;
  });
  await shot('library-transcript');
  await click('Back to Library');
  // Use a three-second audio fixture with the longer original take to
  // reproduce older recordings whose sidecar stopped when the mic muted.
  const shortMix = await readFile(new URL('./fixtures/recorder-test-tone.m4a', import.meta.url));
  // Keep the container, duration and initial AAC samples intact. A metadata
  // check (or just decoding the first frame) cannot catch this corruption.
  const damaged = Buffer.from(uploads[0]);
  const packets = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'packet=pos,size,pts_time',
    '-of', 'json', uploadedAudio]).toString()).packets;
  for (const packet of packets) {
    if (Number(packet.pts_time) > 1) damaged.fill(1, Number(packet.pos), Number(packet.pos) + Number(packet.size));
  }
  assert(!damaged.equals(uploads[0]));
  await page.evaluate(async ([name, bytes, damaged]) => {
    const brokenAudio = new Blob([new Uint8Array(damaged)], { type: 'audio/mp4' });
    const player = new Audio();
    player.preload = 'metadata';
    const url = URL.createObjectURL(brokenAudio);
    await new Promise((resolve, reject) => {
      player.onloadedmetadata = resolve;
      player.onerror = reject;
      player.src = url;
    });
    if (!(player.duration > 4)) throw new Error('Expected intact AAC metadata.');
    URL.revokeObjectURL(url);
    const db = await new Promise(resolve => {
      const open = indexedDB.open('innosage.audio-recorder');
      open.onsuccess = () => resolve(open.result);
    });
    const tx = db.transaction('files', 'readwrite');
    const files = tx.objectStore('files');
    const read = files.get(name);
    read.onsuccess = () => {
      const entry = read.result;
      const legacy = 'Recording-1000000000000-legacy.' + name.split('.').pop();
      files.add({ name: legacy, content: entry.content, durationMillis: entry.durationMillis, label: 'Legacy audio' }, legacy);
      const short = 'Recording-1100000000000-short.m4a';
      files.add({ ...entry, name: short, content: new Blob([new Uint8Array(bytes)], { type: 'audio/mp4' }) }, short);
      const corrupt = new Blob(['damaged sidecar'], { type: 'audio/mp4' });
      const dual = 'Recording-1090000000000-dual.m4a';
      files.add({ ...entry, name: dual, content: corrupt }, dual);
      const document = (base, suffix, content) => {
        const name = base + suffix;
        files.add({ name, content }, name);
      };
      document(dual, '.original.txt', '[00:01.000] Original camera transcript.');
      document(dual, '.revision.txt', 'Saved camera edit.');
      const phone = 'Recording-1080000000000-phone.m4a';
      files.add({ ...entry, name: phone, content: new Blob([], { type: 'audio/mp4' }), videos: { camera: entry.videos.camera } }, phone);
      document(phone, '.revision.txt', 'Only the edit survives.');
      const untranscribed = 'Recording-1060000000000-untranscribed.m4a';
      files.add({ ...entry, name: untranscribed, content: corrupt }, untranscribed);
      const damagedAAC = 'Recording-1050000000000-damaged.m4a';
      files.add({ ...entry, name: damagedAAC, content: brokenAudio }, damagedAAC);
      const withEdit = 'Recording-1040000000000-edited.m4a';
      files.add({ ...entry, name: withEdit, content: brokenAudio }, withEdit);
      document(withEdit, '.original.txt', '[00:01.000] Saved before AAC damage.');
      document(withEdit, '.revision.txt', 'Edited before AAC damage.');
      const clean = 'Recording-1030000000000-clean.m4a';
      files.add({ ...entry, name: clean }, clean);
      entry.videos.camera = new Blob(['corrupt'], { type: 'video/webm' });
      const screenOnly = 'Recording-1070000000000-screen.webm';
      files.add({ ...entry, name: screenOnly, content: new Blob(['damaged'], { type: 'audio/webm' }) }, screenOnly);
      document(screenOnly, '.original.txt', '[00:02.000] Saved before remux failed.');
      files.put(entry, name);
    };
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    db.close();
  }, [entries[0].name, [...shortMix], [...damaged]]);
  await page.reload();
  await click('Library');
  await page.getByTestId('recorder-library-row').nth(1).click();
  await button('Retry video').waitFor();
  await button('Seek to 00:02.000').waitFor();
  await click('Play Screen + camera');
  await page.waitForFunction(() => window.audit.audio?.currentTime > 0.2);
  await click('Screen');
  await inSync('Screen', true, 0.2);
  await click('Back to Library');
  await page.waitForFunction(() => !window.audit.videos.size && window.audit.audio.paused);
  await page.getByTestId('recorder-library-row').nth(2).click();
  await button('Send audio and transcribe').waitFor();
  await slider.waitFor();
  await click('Play Screen + camera');
  await inSync('Camera', true, 3.25);
  await click('Back to Library');
  await page.waitForFunction(() => !window.audit.videos.size);
  const beforeDamaged = requests.length;
  for (const [index, title, source] of [[3, 'Screen + camera', 'Camera'], [4, 'Camera video', 'Camera'], [5, 'Screen + camera', 'Screen']]) {
    await page.getByTestId('recorder-library-row').nth(index).click();
    await page.getByText(/Transcription is unavailable/).waitFor();
    await page.getByRole('slider', { name: 'Playback position for ' + title }).waitFor();
    assert.equal(await button('Send audio and transcribe').count(), 0);
    assert(await button(title === 'Camera video' ? 'Download video' : 'Download both').isEnabled());
    if (index === 3) {
      await page.getByText('Saved camera edit.', { exact: true }).waitFor();
      await click('More recording actions');
      assert.equal(await button('Transcribe again').count(), 0);
      await click('View original');
      await page.getByText('Original camera transcript.', { exact: true }).waitFor();
      await click('Back to transcript');
      await page.getByText('Saved camera edit.', { exact: true }).waitFor();
    } else if (index === 4) {
      await page.getByText('Only the edit survives.', { exact: true }).waitFor();
    } else {
      await page.getByText('Saved before remux failed.', { exact: true }).waitFor();
      await click('Screen');
    }
    await click('Play ' + title);
    await inSync(source, true, 0.25);
    if (index === 3) {
      await click('Screen');
      await inSync('Screen', true, 0.35);
      await shot('library-embedded-mix');
    }
    await click('Back to Library');
    await page.waitForFunction(() => !window.audit.videos.size && window.audit.audio.paused);
  }
  for (const index of [6, 7]) {
    await page.getByTestId('recorder-library-row').nth(index).click();
    await page.getByText(/Transcription is unavailable/).waitFor();
    await slider.waitFor();
    assert.equal(await button('Send audio and transcribe').count(), 0);
    await click('Play Screen + camera');
    await inSync('Camera', true, index === 7 ? 1.5 : 0.25);
    await click('Back to Library');
  }
  assert.equal(requests.length, beforeDamaged);
  await page.getByRole('button', { name: /^Legacy audio,/ }).click();
  await button('Share original').waitFor();
  assert.equal(await preview.count(), 0);
  await click('Play Legacy audio');
  await button('Pause Legacy audio').waitFor();
  await click('Back to Library');
  assert.equal(uploads.length, 1);
  // Reopen these same local recordings without WebCodecs. The fallback
  // must validate the entire AAC stream before offering a new submission.
  await page.addInitScript(() => {
    delete window.AudioDecoder;
    window.decodedChunks = 0;
    const decode = OfflineAudioContext.prototype.decodeAudioData;
    OfflineAudioContext.prototype.decodeAudioData = function (...args) {
      window.decodedChunks++;
      return decode.apply(this, args);
    };
  });
  await page.reload();
  assert.equal(await page.evaluate(() => typeof AudioDecoder), 'undefined');
  await click('Library');
  await page.evaluate(() => {
    window.audit.submissionOffered = false;
    const observer = new MutationObserver(() => {
      if (document.body.innerText.includes('Send audio and transcribe')) window.audit.submissionOffered = true;
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.audit.stopObserving = () => observer.disconnect();
  });
  await page.getByTestId('recorder-library-row').nth(7).click();
  await page.getByText(/Transcription is unavailable/).waitFor();
  assert.equal(await button('Send audio and transcribe').count(), 0);
  await slider.waitFor();
  await click('Play Screen + camera');
  await inSync('Camera', true, 1.5);
  await click('Screen');
  await inSync('Screen', true, 1.5);
  await click('Back to Library');
  await page.getByTestId('recorder-library-row').nth(8).click();
  await page.getByText(/Transcription is unavailable/).waitFor();
  await page.getByText('Edited before AAC damage.', { exact: true }).waitFor();
  await click('More recording actions');
  assert.equal(await button('Transcribe again').count(), 0);
  await click('View original');
  await page.getByText('Saved before AAC damage.', { exact: true }).waitFor();
  await click('Back to transcript');
  await click('Back to Library');
  assert.equal(await page.evaluate(() => {
    window.audit.stopObserving();
    return window.audit.submissionOffered;
  }), false);
  assert.equal(requests.length, beforeDamaged);
  const checks = await page.evaluate(() => window.decodedChunks);
  assert(checks > 0, 'Corrupt AAC must exercise the fallback decoder');
  await page.getByTestId('recorder-library-row').nth(9).click();
  await button('Send audio and transcribe').waitFor();
  assert(await page.evaluate(() => window.decodedChunks) >= checks + 2, 'Decode clean audio in multiple chunks');
  assert.equal(uploads.length, 1);
  await click('Send audio and transcribe');
  await button('Seek to 00:02.000').waitFor();
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads[1], uploads[0]);
  await click('Back to Library');
  const mobile = await browser.newPage({ userAgent: 'Android Mobile', viewport: { width: 390, height: 844 }, isMobile: true });
  await mobile.addInitScript(() => {
    window.requests = 0;
    window.inputs = [];
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await open(constraints);
      window.inputs.push(...stream.getTracks());
      return stream;
    };
    navigator.mediaDevices.getDisplayMedia = () => { window.requests++; throw new Error(); };
  });
  await mobile.goto(url);
  assert.equal(await mobile.getByText('Screen + camera').count(), 0);
  await mobile.getByRole('button', { name: 'Preview camera' }).click();
  const phoneButton = name => mobile.getByRole('button', { name, exact: true });
  await phoneButton('Open camera').waitFor();
  assert.deepEqual(await mobile.evaluate(() => window.inputs.map(t => t.kind)), ['audio']);
  await phoneButton('Mute mic').click();
  assert(await phoneButton('Start recording').isDisabled());
  await phoneButton('Unmute mic').click();
  await phoneButton('Open camera').click();
  await phoneButton('Turn camera off').click();
  assert.equal(await mobile.evaluate(() => window.inputs.find(t => t.kind === 'video').readyState), 'ended');
  await phoneButton('Start recording').click();
  await phoneButton('Resume camera').waitFor();
  await mobile.waitForTimeout(1100);
  await phoneButton('Resume camera').click();
  await phoneButton('Pause camera').waitFor();
  await mobile.waitForTimeout(1100);
  await mobile.getByRole('button', { name: 'Pause camera' }).click();
  await mobile.waitForTimeout(1100);
  await mobile.screenshot({ path: join(out, 'phone.png') });
  await mobile.getByRole('button', { name: 'Mute mic' }).click();
  await mobile.getByRole('button', { name: 'Resume camera' }).click();
  await mobile.getByRole('button', { name: 'Unmute mic' }).waitFor();
  await mobile.waitForTimeout(800);
  await mobile.getByRole('button', { name: 'Stop and save recording' }).click();
  await mobile.getByText('Recording saved').waitFor();
  const mobileFile = mobile.waitForEvent('download');
  await mobile.getByRole('button', { name: 'Download video' }).click();
  const camera = await mobileFile;
  assert(/-camera[.](mp4|webm)$/.test(camera.suggestedFilename()));
  const mobilePath = join(out, camera.suggestedFilename());
  await camera.saveAs(mobilePath);
  // Muting the final input must leave silent samples through the last frame.
  const tail = selector => Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', selector,
    '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', mobilePath]).toString().trim().split('\n').at(-1));
  assert(Math.abs(tail('a') - tail('v')) < 0.25);
  await mobile.reload();
  await mobile.getByRole('button', { name: 'Menu', exact: true }).click();
  await mobile.getByRole('dialog').getByRole('button', { name: 'Library' }).click();
  await mobile.getByRole('button', { name: /^Camera video, Recorded at .+, Duration / }).click();
  await mobile.getByRole('button', { name: 'Play Camera video' }).click();
  await mobile.waitForFunction(() => {
    const video = document.querySelector('.recorder-video video');
    return video && video.muted && !video.paused && video.currentTime > 1.5;
  });
  assert.equal(await mobile.getByRole('group', { name: 'Video source' }).count(), 0);
  await mobile.screenshot({ path: join(out, 'library-phone.png') });
  assert.equal(await mobile.evaluate(() => window.requests), 0);
  assert.deepEqual(errors, []);
  console.log('PASS', browser.version(), entries);
} catch (error) {
  await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  console.error(await page.locator('main').innerText().catch(() => ''), errors, requests);
  throw error;
} finally { await browser.close(); }

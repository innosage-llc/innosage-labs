// Use a disposable, non-private WebKit profile so IndexedDB can persist blobs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { devices, webkit } from 'playwright';

const url = new URL(process.argv[2]);
assert(['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol === 'http:');
async function fixture(context, legacy = false) {
  const page = await context.newPage();
  const button = name => page.getByRole('button', { name, exact: true });
  // Make the first replacement source stay live without yielding a frame.
  // Exercise the real pump timeout, blackout and retry paths on both layouts.
  await page.route('**/recorder-video.worker.js', async route => {
    const response = await route.fetch();
    const body = await response.text() + `
      const receive = self.onmessage;
      const Processor = self.MediaStreamTrackProcessor;
      self.onmessage = event => {
        if (event.data.silent) {
          event.data.seed?.close();
          event.data.seed = undefined;
          self.MediaStreamTrackProcessor = class { readable = new ReadableStream(); };
        } else self.MediaStreamTrackProcessor = Processor;
        return receive(event);
      };`;
    await route.fulfill({ response, body });
  });
  await page.addInitScript(legacy => {
    const media = Object.getPrototypeOf(navigator.mediaDevices);
    media.enumerateDevices = async () => {
      if (window.holdList) await new Promise(resolve => { window.releaseList = resolve; });
      return [];
    };
    media.getUserMedia = async (constraints = { audio: true, video: true }) => {
      if (window.holdOpen && constraints.video) await new Promise(resolve => { window.releaseOpen = resolve; });
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const dest = audio.createMediaStreamDestination();
      tone.connect(dest);
      tone.start();
      void audio.resume();
      if (!constraints.video) return dest.stream;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(30);
      const [track] = stream.getVideoTracks();
      window.latest = track;
      const timer = setInterval(() => {
        if (track.readyState === 'ended') return clearInterval(timer);
        ctx.fillStyle = 'cyan';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }, 34);
      if (constraints.audio) stream.addTrack(dest.stream.getAudioTracks()[0]);
      return stream;
    };
    let shareCount = legacy ? 1 : 0;
    if (legacy) {
      window.Worker = class extends Worker {
        constructor(path, options) {
          if (path.includes('recorder-video.worker')) throw Error('No frame APIs');
          super(path, options);
        }
      };
      const proto = HTMLMediaElement.prototype;
      const state = Object.getOwnPropertyDescriptor(proto, 'readyState').get;
      Object.defineProperty(proto, 'readyState', { get() {
        return window.silent && this instanceof HTMLVideoElement ? 0 : state.call(this);
      } });
    }
    media.getDisplayMedia = async () => {
      const stream = await media.getUserMedia();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const still = canvas.captureStream(30);
      // The second selection is the first take. Change the picture when
      // resharing. Neither window repaints after Start or Resume.
      const color = ++shareCount === 2 ? 'red' : 'lime';
      const timer = setInterval(() => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }, 30);
      setTimeout(() => clearInterval(timer), 350);
      stream.getVideoTracks()[0].stop();
      still.addTrack(stream.getAudioTracks()[0]);
      return still;
    };
    window.opens = window.clones = window.terminated = 0;
    const terminate = Worker.prototype.terminate;
    Worker.prototype.terminate = function () {
      window.terminated++;
      terminate.call(this);
    };
    // Hold the pause message until the test checks that the UI still
    // indicates an active camera and cannot race ahead with another resume.
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (data, ...rest) {
      if (data?.width && ++window.opens === 2 && window.blockScreen) return;
      if (data?.input && window.silent) data.silent = true;
      if (data?.input && window.holdReplacement) {
        window.releaseReplacement = () => send.call(this, data, ...rest);
        return;
      }
      if (data?.input) window.clones++;
      if (data?.sequence && !data.input && !window.releasePause) {
        window.releasePause = () => send.call(this, data, ...rest);
      } else send.call(this, data, ...rest);
    };
  }, legacy);
  await page.goto(url.href);
  return { page, button };
}

const context = await webkit.launchPersistentContext('', { ...devices['iPhone 13'], acceptDownloads: true });
try {
  // No device track or seed is available when recording starts microphone-only.
  const black = await fixture(context);
  await black.button('Preview camera').click();
  // Do not hold the worker's initial black input as if it were a delayed pause.
  await black.page.evaluate(() => { window.releasePause = () => {}; });
  await black.button('Start recording').click();
  await black.button('Resume camera').waitFor();
  await black.page.waitForTimeout(1500);
  assert.equal(await black.page.evaluate(() => !!window.latest), false);
  await black.button('Stop and save recording').click();
  const [blackFile] = await Promise.all([black.page.waitForEvent('download'), black.button('Download video').click()]);
  const path = await blackFile.path();
  const pixels = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-vf', 'fps=5,scale=1:1,format=gray', '-f', 'rawvideo', '-']);
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  assert(pixels.length >= 5 && pixels.every(p => p < 8));
  assert(pcm.length >= 16000 && new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2).some(s => Math.abs(s) > 100));
  await black.page.close();
  console.log('PASS WebKit camera never opened, black picture with audible tone');
  for (const latePermission of [false, true]) {
    const { page, button } = await fixture(context);
    await button('Preview camera').click();
    await page.evaluate(() => { window.releasePause = () => {}; window.holdOpen = window.holdList = true; });
    await button('Start recording').click();
    await button('Resume camera').click();
    await page.waitForFunction(() => !!window.releaseOpen);
    await page.getByText('Opening camera…', { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await page.getByText(/will be black/).count(), 0);
    assert.equal(await page.getByText(/Your mic is still recording. Video resumes/).count(), 1);
    if (!latePermission) {
      await page.evaluate(() => window.releaseOpen());
      await page.waitForFunction(() => !!window.releaseList);
      await button('Pause camera').waitFor({ timeout: 2000 });
      assert.equal(await page.getByText('Camera paused', { exact: true }).count(), 0);
    }
    await page.waitForTimeout(800);
    await button('Stop and save recording').click();
    await button('Download video').waitFor();
    await page.evaluate(late => late ? window.releaseOpen() : window.releaseList(), latePermission);
    await page.waitForFunction(() => window.latest?.readyState === 'ended');
    assert.equal(await button('Pause camera').count(), 0);
    await page.close();
  }
  console.log('PASS mobile pending resume, delayed device list, Stop disarms late camera grants');
  const { page, button } = await fixture(context);
  await button('Preview camera').click();
  await button('Open camera').click();
  await button('Start recording').click();
  await button('Pause camera').waitFor();
  await page.waitForTimeout(1100);
  await button('Pause camera').click();
  await page.waitForFunction(() => !!window.releasePause);
  assert(await button('Pause camera').isDisabled());
  assert.equal(await button('Resume camera').count(), 0);
  await page.evaluate(() => window.releasePause());
  await button('Resume camera').waitFor();
  await page.waitForTimeout(1300);
  await page.evaluate(() => { window.silent = true; });
  await button('Resume camera').click();
  await page.getByText(/Camera unavailable. Check permissions/).waitFor({ timeout: 6000 });
  assert(await button('Stop and save recording').isEnabled());
  await page.evaluate(() => { window.silent = false; });
  await button('Resume camera').click();
  await button('Pause camera').waitFor();
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    window.releasePause = undefined;
    window.latest.stop();
    window.latest.dispatchEvent(new Event('ended'));
  });
  await page.waitForFunction(() => !!window.releasePause);
  assert(await button('Pause camera').isDisabled());
  assert.equal(await button('Resume camera').count(), 0);
  await page.evaluate(() => window.releasePause());
  await button('Resume camera').click();
  await button('Pause camera').waitFor();
  await page.waitForTimeout(1300);
  await button('Stop and save recording').click();
  const [file] = await Promise.all([page.waitForEvent('download'), button('Download video').click()]);
  assert(file.suggestedFilename().endsWith('.mp4'));
  const samples = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', await file.path(),
    '-vf', 'fps=5,scale=1:1,format=gray', '-f', 'rawvideo', '-']);
  assert(samples.length >= 15 && samples.at(2) > 80 && samples.at(-2) > 80);
  assert(samples.filter(x => x < 8).length >= 4);
  console.log('PASS WebKit delayed pause, blackout, resume, MP4 download');
} finally { await context.close(); }

for (const legacy of [false, true]) {
  const desktop = await webkit.launchPersistentContext('');
  try {
    const { page, button } = await fixture(desktop, legacy);
    page.setDefaultTimeout(8000);
    await button('Screen + camera').click();
    if (!legacy) {
      await button('Choose screen').click();
      await page.evaluate(() => { window.blockScreen = true; });
      await button('Start recording').click();
      await page.waitForFunction(() => window.opens === 2);
      assert.equal(await page.evaluate(() => window.clones), 0);
      await button('Close preview').click();
      assert.equal(await page.evaluate(() => window.terminated), 2);
    }

    await button('Choose screen').click();
    await button('Start recording').waitFor();
    await page.waitForTimeout(800);
    await button('Start recording').click();
    await button('Pause camera').waitFor();
    await page.waitForTimeout(1000);
    await button('Stop sharing').click();
    if (!legacy) {
      await page.waitForFunction(() => !!window.releasePause);
      assert(await button('Share screen again').isDisabled());
      assert.equal(await page.getByText('Camera off', { exact: true }).count(), 0);
      assert.equal(await page.getByText(/Both pictures and all sound are off/).count(), 0);
      assert(await page.getByText('Stopping camera…').first().isVisible());
      await page.evaluate(() => window.releasePause());
    }
    await page.getByText('Camera off', { exact: true }).first().waitFor();
    await page.evaluate(() => { window.silent = true; });
    await button('Share screen again').click();
    await button('Resume screen').click();
    await button('Share screen again').waitFor();
    assert(await button('Stop and save recording').isEnabled());
    await page.evaluate(() => { window.silent = false; });
    await button('Share screen again').click();
    await button('Resume screen').waitFor();
    await page.waitForTimeout(800);
    await page.evaluate(() => { window.holdReplacement = true; });
    await button('Resume screen').click();
    if (!legacy) {
      await page.waitForFunction(() => !!window.releaseReplacement);
      assert(await button('Resume screen').isVisible());
      assert.equal(await button('Stop and save recording').count(), 0);
      assert(await button('Stop & save').isEnabled());
      await page.evaluate(() => window.releaseReplacement());
    }
    await button('Resume camera').waitFor();
    await page.waitForTimeout(1200);
    await button('Stop and save recording').click();
    const [zip] = await Promise.all([page.waitForEvent('download'), button('Download both').click()]);
    const files = unzipSync(await readFile(await zip.path()));
    for (const kind of ['screen', 'camera']) {
      const input = files[Object.keys(files).find(k => k.endsWith('-' + kind + '.mp4'))];
      assert(input);
      const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf',
        'fps=5,scale=1:1,format=rgb24', '-f', 'rawvideo', '-'], { input });
      assert(rgb.length >= 21);
      if (kind === 'screen') {
        assert(rgb[6] > 180 && rgb[7] < 50);
        assert(rgb.at(-6) < 50 && rgb.at(-5) > 180);
      } else {
        assert(rgb[7] > 180 && rgb.at(-5) < 8);
      }
    }
    console.log('PASS WebKit stills, silent reshare and retry', legacy ? 'canvas' : 'worker');
  } finally { await desktop.close(); }
}

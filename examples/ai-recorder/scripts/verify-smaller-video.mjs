// Run with a disposable Chrome profile against a served Web export.
// The only input is generated locally. Block all uploads, including on Staging.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const target = new URL(process.argv[2]);
assert(['127.0.0.1', 'localhost', 'recorder-staging.innosage.co'].includes(target.hostname));
const folder = await mkdtemp(join(tmpdir(), 'recorder-smaller-'));
const source = join(folder, 'sample.mp4');
const output = join(folder, 'copy.mp4');
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { encoding: 'utf8' });
const audioHash = file => ffmpeg('-i', file, '-map', '0:a', '-c', 'copy', '-f', 'hash', '-hash', 'sha256', '-');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=16',
    '-f', 'lavfi', '-i', 'sine=frequency=620:sample_rate=48000:duration=16',
    '-vf', "drawbox=enable='between(t,2,12)':x=0:y=0:w=iw:h=ih:c=black:t=fill",
    '-c:v', 'libx264', '-profile:v', 'baseline', '-crf', '8', '-g', '30', '-c:a', 'aac', '-b:a', '96k', source);
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (['GET', 'HEAD'].includes(request.method()) && url.origin === target.origin) return route.continue();
    // Staging injects these scripts independently of Recorder. Block them and
    // their exact beacon routes as well as all other outbound traffic.
    const edge = target.hostname === 'recorder-staging.innosage.co' && (
      (request.method() === 'GET' && url.origin === 'https://static.cloudflareinsights.com' &&
        url.pathname.startsWith('/beacon.min.js/')) ||
      (request.method() === 'POST' && url.origin === target.origin &&
        (url.pathname === '/cdn-cgi/rum' || url.pathname.startsWith('/cdn-cgi/challenge-platform/')))
    );
    if (!edge) errors.push(request.method() + ' ' + url.origin);
    return route.abort();
  });
  await page.goto(target.href);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Library').click();
  const choose = async () => {
    const picker = page.waitForEvent('filechooser');
    await button('Import video').click();
    await (await picker).setFiles(source);
  };
  const hash = data => createHash('sha256').update(data).digest('hex');
  const download = async (label, file) => {
    const event = page.waitForEvent('download');
    await button(label).click();
    await (await event).saveAs(file);
  };
  const detail = page.getByTestId('recorder-web-detail');
  const row = page.getByRole('button', { name: /^sample\.mp4, Imported/ });
  const original = join(folder, 'original.mp4');
  const digest = hash(readFileSync(source));
  const before = statSync(source).size;
  const expectedAudio = audioHash(source);

  // A failed commit must leave no partial entry and allow the same pick again.
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, ...args) {
      if (this.name === 'files' && value.videos) {
        IDBObjectStore.prototype.add = add;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return add.call(this, value, ...args);
    };
  });
  await choose();
  await page.getByText(/Could not save the video in this browser/).waitFor();
  assert.equal(await row.count(), 0);
  await choose();
  await detail.getByText(/Original saved in this browser/).waitFor();
  await rm(source);
  await page.reload();
  await button('Library').click();
  await row.click();
  await download('Download original', original);
  assert.equal(hash(readFileSync(original)), digest);
  const quality = page.getByRole('combobox', { name: 'Video quality' });
  assert.equal(await quality.inputValue(), 'balanced');
  await quality.selectOption('small');
  await quality.selectOption('balanced');
  await button('Create smaller video').click();
  await button('Cancel conversion').click();
  await button('Create smaller video').click();
  await button('Download smaller MP4').or(detail.getByRole('alert')).waitFor({ timeout: 90000 });
  assert.equal(await detail.getByRole('alert').count(), 0, await detail.innerText());
  await download('Download smaller MP4', output);
  const after = statSync(output).size;
  assert(after < before);
  assert.equal(audioHash(output), expectedAudio);
  const preview = await detail.locator('video').evaluate(async video => {
    video.muted = true;
    await video.play();
    video.pause();
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const visible = [];
    for (const at of [1, 2.1, 11.9, 12.1, 15.8]) {
      await new Promise((resolve, reject) => {
        video.onseeked = resolve;
        video.onerror = () => reject(video.error);
        video.currentTime = at;
      });
      ctx.drawImage(video, 0, 0, 64, 36);
      visible.push(ctx.getImageData(0, 0, 64, 36).data.some((value, i) => i % 4 !== 3 && value > 80));
    }
    return [video.videoWidth, video.videoHeight, Math.round(video.duration * 100), visible];
  });
  assert.deepEqual(preview, [640, 360, 1600, [true, false, false, true, true]]);
  await button('Send to AI').click();
  const zip = join(folder, 'selection.zip');
  await download('Download files', zip);
  const files = unzipSync(readFileSync(zip));
  assert(!files['camera.mp4']);
  assert.equal(hash(files['camera-smaller.mp4']), hash(readFileSync(output)));
  await button('Close').click();
  await button('Back to original').click();
  await button('Back to Library').click();
  await row.waitFor();
  assert.equal(await row.count(), 1);
  await row.click();
  await download('Download original', original);
  assert.equal(hash(readFileSync(original)), digest);
  page.once('dialog', confirm => confirm.accept());
  await button('Delete recording sample.mp4').click();
  await page.getByText('No recordings yet').waitFor();
  assert.deepEqual(errors, []);
  console.log({ before, after, preview, audio: 'identical AAC', errors });
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}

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
    // The test below requires bit-identical AAC. Edited AAC is a separate
    // local-render scenario in library-import-edits-web.mjs. The no-edit AAC
    // stream includes one priming packet. Trim 1024 input samples and
    // offset input PTS so the first encoded AAC packet begins at zero
    // without shifting AVC. Both unedited tracks must end at exactly 16s.
    '-af', 'atrim=end_sample=766976,asetpts=PTS+1024',
    '-c:v', 'libx264', '-profile:v', 'baseline', '-crf', '8', '-g', '30', '-c:a', 'aac', '-b:a', '96k', '-use_editlist', '0', source);
  const fixtureClocks = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,start_time,duration:format=duration', '-of', 'json', source], {encoding:'utf8'}));
  assert.deepEqual(fixtureClocks.streams.map(x=>[x.codec_type,x.start_time,x.duration]),
    [['video','0.000000','16.000000'],['audio','0.000000','16.000000']]);
  assert.equal(fixtureClocks.format.duration,'16.000000');
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(20000);
  const errors = [];
  const uploads = [];
  const requests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (['GET', 'HEAD'].includes(request.method()) && url.origin === target.origin) return route.continue();
    // Intercept the real submission path. The browser never contacts an AI provider.
    if (url.origin === 'https://rd.innosage.co:8443' && url.pathname.startsWith('/recorder/v1/')) {
      requests.push(request.method());
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, PUT, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, x-identify-speakers' };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (url.pathname.endsWith('/guests')) return route.fulfill({ headers,
        json: { token: 'test-guest-'.padEnd(45, 'x'), environment: 'staging' } });
      if (request.method() === 'PUT') uploads.push(request.postDataBuffer());
      return route.fulfill({ headers, json: { state: 'COMPLETED', transcript: '[00:02.000] Local sample.' } });
    }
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
  const failNextVideoSave = () => page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, ...args) {
      if (this.name === 'files' && value.videos) {
        IDBObjectStore.prototype.add = add;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return add.call(this, value, ...args);
    };
  });
  await failNextVideoSave();
  await choose();
  await page.getByText(/Could not save the video in this browser/).waitFor();
  assert.equal(await row.count(), 0);
  await choose();
  await button('Transcribe audio').waitFor();
  // A visible DOM node may still be clipped by the recording panel.
  for (const [width, height] of [[1910, 850], [1366, 768], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    const visible = await button('Transcribe audio').evaluate(element => new Promise(resolve => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        resolve(entry.intersectionRatio);
      });
      observer.observe(element);
    }));
    assert(visible >= 0.99, 'Transcribe audio clipped at ' + width + ' × ' + height);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('tab', { name: 'Summary' }).click();
  await button('Go to Transcript').click();
  await button('Transcribe audio').waitFor();
  assert.equal(await button('Download audio').count(), 0);
  assert.deepEqual(requests, []);
  await rm(source);
  await page.reload();
  await button('Library').click();
  await row.click();
  await download('Download original', original);
  assert.equal(hash(readFileSync(original)), digest);
  await button('Smaller video').click();
  const quality = page.getByRole('combobox', { name: 'Video quality' });
  assert.equal(await quality.inputValue(), 'balanced');
  await quality.selectOption('small');
  await quality.selectOption('balanced');
  await button('Create smaller video').click();
  await button('Cancel conversion').click();
  await failNextVideoSave();
  await button('Create smaller video').click();
  await page.getByRole('dialog').getByText(/Could not save the video in this browser/).waitFor({ timeout: 90000 });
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
  const smaller = page.getByRole('button', { name: /^sample-smaller\.mp4, Smaller copy/ });
  await button('Transcribe audio').waitFor();
  assert.deepEqual(requests, []);
  await button('More recording actions').click();
  await button('Send to AI').click();
  const zip = join(folder, 'selection.zip');
  await download('Download files', zip);
  const files = unzipSync(readFileSync(zip));
  assert.equal(hash(files['camera.mp4']), hash(readFileSync(output)));
  await button('Close').click();
  await button('Back to Library').click();
  await smaller.waitFor();
  assert.equal(await row.count(), 1);
  assert.equal(await smaller.count(), 1);
  await page.reload();
  await button('Library').click();
  await row.click();
  await download('Download original', original);
  assert.equal(hash(readFileSync(original)), digest);
  // A failed audio write must neither start a service request nor replace the video.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'files' && ((value.videos && value.content.size) ||
        (value.name?.endsWith('.prepared-audio') && value.content.size))) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return put.call(this, value, ...args);
    };
  });
  await button('Transcribe audio').click();
  await page.getByText(/Could not save the extracted audio/).waitFor();
  assert.deepEqual(requests, []);
  assert.equal(await button('Download audio').count(), 0);
  const transcribe = async count => {
    await button('Transcribe audio').click();
    await button('Seek to 00:02.000').waitFor();
    assert.equal(uploads.length, count);
    const audio = join(folder, 'extracted.m4a');
    await download('Download audio', audio);
    assert.equal(hash(readFileSync(audio)), hash(uploads.at(-1)));
    assert.equal(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', audio],
      { encoding: 'utf8' }).trim(), 'audio');
    assert.equal(audioHash(audio), expectedAudio);
    await button('Seek to 00:02.000').click();
    await page.waitForFunction(() => {
      const video = document.querySelector('.recorder-imported-video video');
      return video && !video.seeking && Math.abs(video.currentTime - 2) < 0.1;
    });
  };
  await transcribe(1);
  await page.reload();
  await button('Library').click();
  await row.click();
  await button('Seek to 00:02.000').waitFor();
  await button('Download audio').waitFor();
  await page.getByRole('tab', { name: 'Summary' }).click();
  await button('Summarize').waitFor();
  await button('Back to Library').click();
  await smaller.click();
  await button('Transcribe audio').waitFor();
  assert.equal(await button('Download audio').count(), 0);
  assert.equal(uploads.length, 1);
  await transcribe(2);
  const remove = async label => {
    await button('More recording actions').click();
    await button('Recording info').click();
    page.once('dialog', confirm => confirm.accept());
    await button('Delete recording ' + label).click();
  };
  await remove('sample-smaller.mp4');
  await row.click();
  await button('Seek to 00:02.000').waitFor();
  await download('Download original', original);
  assert.equal(hash(readFileSync(original)), digest);
  await remove('sample.mp4');
  await page.getByText('No recordings yet').waitFor();
  assert.equal(uploads.length, 2);
  assert.deepEqual(errors, []);
  console.log({ before, after, preview, audio: 'identical AAC', interceptedAudioUploads: uploads.length, errors });
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}

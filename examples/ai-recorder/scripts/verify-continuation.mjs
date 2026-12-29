// Mounted acceptance on a loopback release export with synthetic devices only.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const [, , url, out, ...modes] = process.argv;
assert(['127.0.0.1','localhost'].includes(new URL(url).hostname));
await mkdir(out);
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
try {
  for (const mode of modes.length ? modes : ['audio', 'camera', 'screen-camera']) {
    const camera = mode !== 'audio';
    const phone = mode === 'camera';
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 950 },
      ...(phone ? { userAgent: 'Synthetic Mobile' } : {}), acceptDownloads: true });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const uploads = [];
    await page.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin === new URL(url).origin) return route.continue();
      if (!request.url().includes('/recorder/v1/')) return route.abort();
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, x-identify-speakers' };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (request.url().endsWith('/guests')) return route.fulfill({ headers, json: {
        token: 'test-guest-'.padEnd(45,'x'), environment: 'staging' } });
      if (request.method() === 'PUT') uploads.push(request.postDataBuffer());
      return route.fulfill({ headers, json: { state: 'COMPLETED',
        transcript: '[00:00.200 - 00:00.800] Synthetic follow-up.' } });
    });
    await page.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.tracks = [];
      navigator.mediaDevices.getUserMedia = async options => {
        if (window.denied) throw new DOMException('denied', 'NotAllowedError');
        const stream = await original(options);
        window.tracks.push(...stream.getTracks());
        return stream;
      };
      navigator.mediaDevices.getDisplayMedia = () => navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (window.noSpace && value.joined && !value.pending) throw new DOMException('full', 'QuotaExceededError');
        return put.call(this, value, ...args);
      };
      window.Audio = class extends Audio { constructor(...args) { super(...args); window.player = this; } };
      Object.defineProperty(navigator, 'canShare', { value: () => false });
    });
    const click = label => page.getByRole('button', { name: label, exact: true }).click();
    const shot = name => page.screenshot({ path: join(out, mode + '-' + name + '.png') });
    const text = label => page.getByText(label, { exact: true });
    async function capture(discard = false) {
      if (camera) {
        await click(phone ? 'Preview camera' : 'Choose screen');
        if (phone) await click('Open camera');
        if (phone) await page.getByRole('button', { name: 'Turn camera off', exact: true }).waitFor();
        await page.waitForFunction(() => [...document.querySelectorAll('video')].some(video => video.videoWidth));
      }
      await click('Start recording');
      await page.getByRole('button', { name: 'Stop and save recording' }).waitFor();
      await page.waitForTimeout(1350);
      if (camera && !discard) {
        await click('Pause camera');
        await page.waitForTimeout(900);
        await click('Resume camera');
        await page.waitForTimeout(950);
      }
      await click(discard ? 'Discard this attempt' : 'Stop and save recording');
    }
    async function open() {
      await page.reload();
      if (phone && !await page.getByRole('button', { name: 'Library', exact: true }).isVisible()) {
        const menu = page.getByRole('button', { name: /navigation|menu/i });
        if (await menu.count()) await menu.first().click();
      }
      await click('Library');
      const row = page.getByTestId('recorder-library-row');
      await row.first().waitFor();
      assert.equal(await row.count(), 1);
      await row.click();
    }
    async function more() {
      await click('More recording actions');
      await text('Continue recording').click();
      await text('Cancel').waitFor();
      assert(await page.evaluate(() => window.tracks.every(track => track.readyState !== 'live')));
    }
    const state = () => page.evaluate(async () => {
      const result = req => new Promise((resolve,reject) => {
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
      });
      const db = await result(indexedDB.open('innosage.audio-recorder'));
      const rows = await result(db.transaction('files').objectStore('files').getAll());
      db.close();
      const byName = new Map(rows.map(row => [row.name, row]));
      return rows.filter(r => r.content instanceof Blob && !r.parent).map(r => {
        const published = byName.get(r.name + '.joined-sessions') ?? r;
        const pending = byName.get(r.name + '.pending-session')?.pending ?? r.pending;
        if (pending) {
          const staged = byName.get(r.name + '.session.' + pending.take.name);
          if (staged?.parent !== r.name || !staged.content.size) throw new Error('Pending media missing.');
        }
        return {
          id: r.name, label: r.label, recordedAt: r.recordedAt, size: r.content.size,
          count: published.timeline?.takes.length ?? 1, duration: published.durationMillis,
          pending: !!pending, takes: published.timeline?.takes, joined: published.joined?.content.size,
        };
      });
    });
    try {
      await page.goto(url);
      if (mode === 'screen-camera') await click('Screen + camera');
      await capture();
      await page.waitForFunction(async () => {
        const db = await new Promise(resolve => { const r = indexedDB.open('innosage.audio-recorder'); r.onsuccess = () => resolve(r.result); });
        const count = await new Promise(resolve => { const r = db.transaction('files').objectStore('files').count(); r.onsuccess = () => resolve(r.result); });
        db.close();
        return count > 0;
      });
      const [root] = await state();
      if (!camera) await page.evaluate(async id => {
        const db = await new Promise(resolve => { const r = indexedDB.open('innosage.audio-recorder'); r.onsuccess = () => resolve(r.result); });
        const tx = db.transaction('files', 'readwrite');
        for (const [suffix, content] of [['.original.txt', '[00:00.000 - 00:00.700] First meeting.'],
          ['.revision.txt', 'Earlier wording preserved.']]) {
          const name = id + suffix;
          tx.objectStore('files').put({ name, content }, name);
        }
        await new Promise((resolve,reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
        db.close();
      }, root.id);
      await open();
      await more();
      await shot('ready');
      if (!camera) {
        await page.evaluate(() => window.denied = true);
        await click('Start recording');
        await page.getByRole('button', { name: 'Start recording' }).waitFor();
        assert.deepEqual(await state(), [root]);
      }
      await click('Cancel');
      await page.evaluate(() => window.denied = false);
      await more();
      await capture(true);
      await page.getByRole('button', { name: 'More recording actions' }).waitFor();
      assert.deepEqual(await state(), [root]);
      for (const n of [2, 3]) {
        await more();
        if (n === 2) await page.evaluate(() => window.noSpace = true);
        await capture();
        if (n === 2) {
          await text('Retry saving session').first().waitFor({ timeout: 30000 });
          const [pending] = await state();
          assert.equal(pending.pending, true);
          assert.equal(pending.count, 1);
          await open();
          await click('Retry saving session');
        }
        await page.getByText(new RegExp('Session ' + n + ' of ' + n)).first().waitFor({ timeout: 30000 });
        const [item] = await state();
        assert.equal(item.id, root.id);
        assert.equal(item.recordedAt, root.recordedAt);
        assert.equal(item.label, root.label);
        assert.equal(item.size, root.size);
        assert.equal(item.count, n);
        assert(!item.pending && item.joined > 0);
        assert.equal(item.duration, item.takes.reduce((sum,t) => sum + t.durationMs,0));
        await shot('saved-' + n);
        await open();
      }
      const [item] = await state();
      const ranges = page.getByRole('button', { name: /–.* · .* · (Untranscribed|Transcript)$/ });
      await ranges.nth(2).waitFor();
      assert.equal(await ranges.count(), 3);
      for (const n of [0, 1, 2]) {
        await ranges.nth(n).click();
        const offset = item.takes.slice(0,n).reduce((sum,t) => sum+t.durationMs,0) / 1000;
        await page.waitForFunction(expected => Math.abs(window.player.currentTime - expected) < .15, offset);
      }
      await page.getByRole('tab', { name: 'Markers' }).click();
      await page.getByRole('button', { name: /^Add marker at / }).click();
      const mark = page.getByRole('button', { name: /^Seek to marker at / });
      await mark.waitFor();
      await open();
      await page.getByRole('tab', { name: 'Markers' }).click();
      await mark.click();
      const start = item.takes.slice(0, 2).reduce((sum,t) => sum+t.durationMs,0) / 1000;
      await page.waitForFunction(expected => Math.abs(window.player.currentTime - expected) < .16, start);
      await page.getByRole('tab', { name: 'Transcript' }).click();
      const download = page.waitForEvent('download');
      await click(camera ? (phone ? 'Download video' : 'Download both') : 'Share recording');
      const file = await download;
      const path = join(out, mode + '-' + file.suggestedFilename());
      await file.saveAs(path);
      let movie = path;
      if (mode === 'screen-camera') {
        const combined = page.waitForEvent('download', { timeout: 60000 });
        await click('Download combined video');
        const download = await combined;
        movie = join(out, mode + '-' + download.suggestedFilename());
        await download.saveAs(movie);
        execFileSync('ffmpeg', ['-v','error','-xerror','-i',movie,'-f','null','-']);
      }
      {
        const meta = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-show_format','-of','json',movie]));
        assert(meta.streams.some(track => track.codec_type === 'audio'));
        assert.equal(meta.streams.some(track => track.codec_type === 'video'), camera);
        assert(Math.abs(+meta.format.duration - item.duration/1000) < .25);
      }
      assert.equal(uploads.length, 0);
      if (!camera) {
        await ranges.first().click();
        await page.getByText('Earlier wording preserved.', { exact: false }).first().waitFor();
        await ranges.last().click();
        await click('Send audio and transcribe');
        await click('Seek to 00:00.200');
        const offset = item.takes.slice(0, 2).reduce((sum,t) => sum+t.durationMs,0);
        await page.waitForFunction(expected => Math.abs(window.player.currentTime - expected) < .15, (offset+200)/1000);
        assert.equal(uploads.length, 1);
        const upload = join(out, 'transcription.m4a');
        await writeFile(upload, uploads[0]);
        const duration = +execFileSync('ffprobe', ['-v','error','-show_entries','format=duration','-of','csv=p=0',upload]);
        assert(Math.abs(duration - item.takes[2].durationMs / 1000) < .15);
        await click('More recording actions');
        const subtitle = page.waitForEvent('download');
        await text('Save subtitles (.srt)').click();
        const srt = await (await subtitle).createReadStream();
        let content = '';
        for await (const chunk of srt) content += chunk;
        assert(content.includes(new Date(offset + 200).toISOString().slice(11,23).replace('.',',')));
        await writeFile(join(out,'followup.srt'), content);
        await open();
        await ranges.first().click();
        await page.getByText('Earlier wording preserved.', { exact: false }).first().waitFor();
        assert.equal(uploads.length, 1);
      }
      assert.deepEqual(errors, []);
      await writeFile(join(out, mode + '.json'), JSON.stringify(item, null, 2));
      console.log('PASS',mode,item.count,item.duration);
    } catch (error) {
      console.error(mode,errors,await page.locator('body').innerText().then(v=>v.slice(0,600)),await state().catch(()=>null));
      await shot('failure');
      throw error;
    } finally { await context.close(); }
  }
} finally { await browser.close(); }

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.env.QA_OUTPUT
  ? resolve(process.env.QA_OUTPUT)
  : await mkdtemp(join(tmpdir(), 'paper-street-'));
await mkdir(out, { recursive: true });
const server = await preview({
  root,
  preview: { port: 0, host: '127.0.0.1', open: false },
});
const host = 'http://127.0.0.1:' + server.httpServer.address().port;
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || (existsSync(mac) ? mac : undefined),
  args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const errors = [],
  requests = [];
try {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport: size });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) requests.push(new URL(r.url()).origin);
    });
    await page.goto(host);
    const status = page.locator('#status-text'),
      canvas = page.locator('#scene'),
      fold = page.locator('#fold-range');
    await page.waitForFunction(
      () => !document.querySelector('#play-btn').disabled,
    );
    assert.ok((await status.innerText()).includes('就绪'));
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const rect = await canvas.boundingBox();
    assert.ok(rect.width >= 290 && rect.height >= 175);
    await page.screenshot({
      path: join(out, 'screen-' + size.width + '.png'),
      fullPage: true,
    });
    const original = await canvas.screenshot();
    await fold.focus();
    await fold.press('Home');
    assert.equal(await fold.inputValue(), '10');
    assert.notDeepEqual(await canvas.screenshot(), original);
    await fold.press('End');
    assert.equal(await fold.inputValue(), '90');
    await page.locator('#play-btn').click();
    await page.waitForFunction(
      () => !document.querySelector('#play-btn').disabled,
    );
    assert.match(await status.innerText(), /播放完成/);
    for (const ext of ['mp4', 'pdf']) {
      const a = page.locator('a[href$=".' + ext + '"]').first();
      assert.equal(
        (
          await page.request.get(
            new URL(await a.getAttribute('href'), host).href,
          )
        ).status(),
        200,
      );
    }
    if (size.width === 1440) {
      // An independently drawn image exercises the ordinary file picker with known scene boundaries.
      const png = await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 900;
        c.height = 525;
        const g = c.getContext('2d');
        g.fillStyle = '#b6dbdf';
        g.fillRect(0, 0, 900, 525);
        g.fillStyle = '#17475d';
        g.beginPath();
        g.moveTo(0, 330);
        g.lineTo(320, 135);
        g.lineTo(660, 290);
        g.lineTo(900, 200);
        g.lineTo(900, 525);
        g.lineTo(0, 525);
        g.fill();
        g.fillStyle = '#c9753f';
        g.fillRect(0, 350, 900, 175);
        return c.toDataURL().split(',')[1];
      });
      await page
        .locator('#photo-input')
        .setInputFiles({
          name: 'blue-hills.png',
          mimeType: 'image/png',
          buffer: Buffer.from(png, 'base64'),
        });
      await page.waitForFunction(
        () => !document.querySelector('#near-range').disabled,
      );
      await page.locator('#title-input').fill('山下的橘色田野');
      await page.locator('#near-range').focus();
      await page.locator('#near-range').press('ArrowRight');
      await canvas.screenshot({ path: join(out, 'local-photo.png') });
      for (const [id, ext] of [
        ['save-pattern-btn', 'pdf'],
        ['save-film-btn', 'mp4'],
      ]) {
        const pending = page.waitForEvent('download', { timeout: 180000 });
        await page.locator('#' + id).click();
        const download = await pending;
        assert.equal(download.suggestedFilename(), 'paper-street.' + ext);
        await download.saveAs(join(out, 'local-photo.' + ext));
        await page.waitForFunction(
          () => !document.querySelector('#restore-btn').disabled,
        );
      }
      const pdf = await readFile(join(out, 'local-photo.pdf'));
      assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
      const movie = await readFile(join(out, 'local-photo.mp4'));
      const decoded = await page.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
          video = document.createElement('video');
        const url = URL.createObjectURL(
          new Blob([bytes], { type: 'video/mp4' }),
        );
        video.src = url;
        try {
          await new Promise((ok, bad) => {
            video.onloadedmetadata = ok;
            video.onerror = bad;
          });
          video.currentTime = 2;
          await new Promise((ok) => (video.onseeked = ok));
          return [video.videoWidth, video.videoHeight, video.duration];
        } finally {
          URL.revokeObjectURL(url);
        }
      }, movie.toString('base64'));
      assert.deepEqual(decoded, [720, 1280, 5]);
      await page
        .locator('#photo-input')
        .setInputFiles({
          name: 'invalid.jpg',
          mimeType: 'image/jpeg',
          buffer: Buffer.from('invalid bytes'),
        });
      await page.waitForFunction(
        () => document.querySelector('#status-bar').dataset.tone === 'error',
      );
      await page.locator('#restore-btn').click();
      await page.waitForFunction(() =>
        document.querySelector('#status-text').textContent.includes('已恢复'),
      );
      assert.equal(await page.locator('#near-range').isDisabled(), true);
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual([...new Set(requests)], [host]);
  console.log(
    'Desktop, mobile, local-photo exports, playback, invalid file and local-only traffic passed. Evidence: ' +
      out,
  );
} finally {
  await browser.close();
  await server.close();
}

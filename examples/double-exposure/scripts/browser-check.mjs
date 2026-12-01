import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url)),
  out = process.env.QA_OUTPUT
    ? resolve(process.env.QA_OUTPUT)
    : await mkdtemp(join(tmpdir(), 'shadow-bench-'));
await mkdir(out, { recursive: true });
const server = await preview({
    root,
    preview: { port: 0, host: '127.0.0.1', open: false },
  }),
  host = 'http://127.0.0.1:' + server.httpServer.address().port;
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || (existsSync(mac) ? mac : undefined),
  args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const errors = [],
  network = [];
try {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport: size });
    page.setDefaultTimeout(120000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (/Shader Error|program not valid/.test(m.text()))
        errors.push(m.text());
    });
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) network.push(new URL(r.url()).origin);
    });
    await page.goto(host);
    const slider = page.locator('#angle-range'),
      canvas = page.locator('#scene');
    await page.waitForFunction(
      () => !document.getElementById('play-btn').disabled,
    );
    assert.match(await page.locator('#status-text').innerText(), /就绪/);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const rect = await canvas.boundingBox();
    assert.ok(rect.width > 285 && rect.height > 170);
    await page.screenshot({
      path: join(out, 'screen-' + size.width + '.png'),
      fullPage: true,
    });
    // Test visible pixels on the object and shadow halves separately. A valid
    // projected mask alone cannot pass if a GPU shader loses the bronze mesh.
    const sample = () =>
      canvas.evaluate((el) => {
        const w = el.width,
          h = el.height,
          g = el.getContext('2d'),
          p = g.getImageData(0, 0, w, h).data,
          portrait = w / h < 1.16;
        let bronze = 0,
          ink = 0,
          obj = 0,
          screen = 0;
        for (let y = 0; y < h; y += 3)
          for (let x = 0; x < w; x += 3) {
            const i = 4 * (y * w + x),
              r = p[i],
              g = p[i + 1],
              b = p[i + 2],
              isObject = portrait ? y >= h * 0.52 : x < w * 0.51;
            if (isObject) {
              obj++;
              if (r > 66 && r > g * 1.24 && g > b * 1.13) bronze++;
            } else {
              screen++;
              if (r < 94 && g < 94 && b < 94) ink++;
            }
          }
        return { bronze: bronze / obj, ink: ink / screen };
      });
    const cat = await sample();
    assert.ok(cat.bronze > 0.035, JSON.stringify(cat));
    assert.ok(cat.ink > 0.045 && cat.ink < 0.6);
    for (const [id, value] of [
      ['angle-mid', '45'],
      ['angle-mountain', '90'],
    ]) {
      await page.locator('#' + id).click();
      assert.equal(await slider.inputValue(), value);
      assert.equal(
        await page.locator('#' + id).getAttribute('aria-pressed'),
        'true',
      );
    }
    const mountain = await sample();
    assert.ok(mountain.bronze > 0.025);
    assert.ok(Math.abs(mountain.ink - cat.ink) > 0.012);
    const parallel = await canvas.screenshot();
    await page.locator('#light-lamp').click();
    assert.notDeepEqual(await canvas.screenshot(), parallel);
    assert.equal(
      await page.locator('#light-lamp').getAttribute('aria-pressed'),
      'true',
    );
    await slider.focus();
    await slider.press('Home');
    assert.equal(await slider.inputValue(), '0');
    await page.mouse.move(
      rect.x + rect.width * 0.32,
      rect.y + rect.height * 0.56,
    );
    await page.mouse.down();
    await page.mouse.move(
      rect.x + rect.width * 0.64,
      rect.y + rect.height * 0.56,
      { steps: 5 },
    );
    await page.mouse.up();
    assert.ok(
      Number(await slider.inputValue()) > 20 &&
        Number(await slider.inputValue()) < 48,
    );
    await page.locator('#angle-mid').click();
    await page.locator('#play-btn').click();
    await page.waitForFunction(
      () => !document.getElementById('play-btn').disabled,
    );
    assert.equal(await slider.inputValue(), '45');
    assert.match(await page.locator('#status-text').innerText(), /揭晓完成/);
    if (size.width === 1440) {
      for (const [id, name] of [
        ['save-model-btn', 'mountain-cat.stl'],
        ['save-film-btn', 'double-exposure.mp4'],
      ]) {
        const pending = page.waitForEvent('download', { timeout: 180000 });
        await page.locator('#' + id).click();
        const down = await pending;
        assert.equal(down.suggestedFilename(), name);
        await down.saveAs(join(out, name));
        await page.waitForFunction(
          () => !document.getElementById('play-btn').disabled,
        );
      }
      assert.deepEqual(
        await readFile(join(out, 'mountain-cat.stl')),
        await readFile(join(root, 'public/sample/mountain-cat.stl')),
      );
      const size = await page.evaluate(
        async (b64) => {
          const v = document.createElement('video');
          const url = URL.createObjectURL(
            new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], {
              type: 'video/mp4',
            }),
          );
          try {
            v.src = url;
            await new Promise((ok, bad) => {
              v.onloadedmetadata = ok;
              v.onerror = bad;
            });
            v.currentTime = 6;
            await new Promise((ok) => (v.onseeked = ok));
            return [v.videoWidth, v.videoHeight, v.duration];
          } finally {
            URL.revokeObjectURL(url);
          }
        },
        (await readFile(join(out, 'double-exposure.mp4'))).toString('base64'),
      );
      assert.equal(size[0], 720);
      assert.equal(size[1], 1280);
      assert.ok(Math.abs(size[2] - 8) < 0.04);
    }
    for (const suffix of ['.stl', '.mp4']) {
      const dest = await page
        .locator('a[href$="' + suffix + '"]')
        .first()
        .getAttribute('href');
      assert.equal(
        (await page.request.get(new URL(dest, host).href)).status(),
        200,
      );
    }
    await page.close();
  }
  const local = await browser.newPage();
  await local.goto(pathToFileURL(join(root, 'dist/index.html')).href);
  await local.waitForFunction(
    () => !document.getElementById('play-btn').disabled,
  );
  assert.match(await local.locator('#status-text').innerText(), /就绪/);
  await local.close();

  const fallback = await browser.newPage();
  await fallback.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgl2' ? null : getContext.call(this, type, ...args);
    };
  });
  await fallback.goto(host);
  await fallback.waitForFunction(() =>
    document.querySelector('#status-text').textContent.includes('初始化失败'),
  );
  assert.equal(await fallback.locator('#play-btn').isDisabled(), true);
  const message = await fallback.locator('#status-text').innerText();
  assert.match(message, /WebGL 2。仍可直接下载示例 STL/);
  assert.doesNotMatch(message, /。。/);
  assert.equal(await fallback.locator('a[href*="sample/"]').count(), 2);
  await fallback.close();
  assert.deepEqual([...new Set(network)], [host]);
  assert.deepEqual(errors, []);
  console.log(
    'Desktop, phone, offline file, both GPU panels, angles, lamp, drag, STL and eight-second movie passed. Evidence: ' +
      out,
  );
} finally {
  await browser.close();
  await server.close();
}

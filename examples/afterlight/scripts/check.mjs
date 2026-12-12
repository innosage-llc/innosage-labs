// Runs against local files only. Supply an optional private build as a CLI argument.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const bin = process.env.CHROME_BIN;
const browser = await chromium.launch({
  ...(bin ? { executablePath: bin } : { channel: 'chrome' }),
  args: ['--enable-unsafe-swiftshader'],
});
const files = ['dist/index.html', ...process.argv.slice(2)];
const errors = [];
async function check(file, width, fallback = false) {
  const page = await browser.newPage({
    viewport: { width, height: width < 500 ? 844 : 850 },
    reducedMotion: width < 500 ? 'reduce' : 'no-preference',
  });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push('Unexpected network request');
  });
  if (fallback)
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        return kind === 'webgl2' ? null : original.call(this, kind, ...args);
      };
    });
  const click = (selector) => page.locator(selector).click();
  const set = async (seconds) => {
    await page.locator('#seek').evaluate((e, s) => {
      e.value = s;
      e.dispatchEvent(new Event('input'));
    }, seconds);
    await page.waitForTimeout(210);
  };
  const inspect = async (id) =>
    page.evaluate((key) => {
      const c = document.getElementById(key);
      const shadow = document.createElement('canvas');
      shadow.width = 100;
      shadow.height = 80;
      const ctx = shadow.getContext('2d');
      ctx.drawImage(c, 0, 0, 100, 80);
      try {
        const data = ctx.getImageData(0, 0, 100, 80).data;
        return new Set(new Uint32Array(data.buffer)).size;
      } catch (e) {
        if (key === 'street' && e.name === 'SecurityError') return Infinity;
        throw e;
      }
    }, id);
  try {
    await page.goto(pathToFileURL(resolve(file)).href);
    await page.locator('#wait').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('#video').seeking);
    const local = await page.locator('#video').evaluate((v) => Boolean(v.currentSrc));
    assert.equal(local, file !== files[0]);
    assert.equal(await page.isChecked('#quiet'), width < 500);
    if (fallback) {
      assert.equal(await page.isDisabled('[data-view=space]'), true);
      await click('#explore');
      await click('[data-view=route]');
      await page.waitForFunction(() => document.querySelector('#trail').style.opacity === '1');
      assert.ok((await inspect('trail')) > 30);
      return;
    }
    assert.equal(await page.isVisible('#fallback'), false);
    assert.ok((await inspect('street')) > 30);
    await click('#start');
    await page.waitForFunction(() => +document.querySelector('#seek').value > 0.15);
    await page.keyboard.press('Space');
    await set(20);
    assert.ok((await inspect('cloud')) > 25);
    await set(28);
    assert.ok((await inspect('trail')) > 50);
    await set(35);
    assert.ok((await inspect('cloud')) > 25);
    await set(45.92);
    await click('#play');
    await page.waitForSelector('#play[aria-label="Play"]');
    assert.equal(await page.textContent('#time'), '00:46');
    await click('#free');
    await click('[data-view=grid]');
    assert.ok(await page.isVisible('#quad'));
    if (width < 500) {
      await page.setViewportSize({ width: 568, height: 320 });
      const labels = await page
        .locator('#quad span')
        .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().y + n.clientHeight / 2));
      assert.ok(labels[0] < 160 && labels[1] < 160 && labels[2] > 160 && labels[3] > 160);
      await page.setViewportSize({ width, height: 844 });
    }
    await click('[data-view=street]');
    await click('[data-direction="1"]');
    await page.waitForSelector('[data-direction="1"][aria-pressed=true]');
    await click('[data-view=space]');
    await click('[data-shot="0"]');
    const bottom = await page.locator('#shots').boundingBox();
    assert.ok(bottom.x >= 0 && bottom.x + bottom.width <= width + 1);
    await page.mouse.move(width * 0.6, 410);
    await page.mouse.down();
    await page.mouse.move(width * 0.35, 370, { steps: 4 });
    await page.mouse.up();
    await page.mouse.wheel(0, 90);
    await click('#compare');
    await page.mouse.click(width * 0.25, 430);
    await page.waitForFunction(() => parseFloat(document.querySelector('#wipe').style.left) < 27);
    await click('#reset');
    await click('[data-shot="1"]');
    assert.equal(await page.isVisible('#wipe'), false);
    await click('[data-view=route]');
    await click('#info');
    await page.check('#quiet');
    await click('.done');
    await click('#audio');
    assert.equal(await page.getAttribute('#audio', 'aria-pressed'), 'true');
    await page.keyboard.press('m');
    await page.keyboard.press('Escape');
    assert.ok(await page.isVisible('#cover'));
    if (local)
      assert.ok(await page.locator('#video').evaluate((v) => v.duration > 0 && v.readyState >= 1));
  } finally {
    await page.close();
  }
  console.log('Passed', file === files[0] ? 'synthetic' : 'local', width);
}
try {
  for (const f of files) for (const width of [1440, 390]) await check(f, width);
  for (const f of files) await check(f, 960, true);
  assert.deepEqual(errors, []);
  console.log('Passed fallback and offline checks');
} finally {
  await browser.close();
}

// Run against a loopback Release export. Do not open a camera or start a recording.
import assert from 'node:assert/strict';
import { chromium, devices, webkit } from 'playwright';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:5300').origin;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname));
const engine = process.env.BROWSER ?? 'chrome';
assert.ok(['chrome', 'webkit'].includes(engine));
const browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
try {
  for (const mobile of [false, true]) {
    const context = await browser.newContext(mobile ? devices[engine === 'webkit' ? 'iPhone 13' : 'Pixel 7'] : { viewport: { width: 1280, height: 800 } });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    const title = mobile ? 'Preview camera' : 'Screen + camera';
    await page.addInitScript(({ title }) => {
      let previous = false;
      const entries = [];
      function probe() {
        const button = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === title && b.getClientRects().length);
        if (button) {
          if (!previous) entries.push([]);
          const { x, y, width, height } = button.getBoundingClientRect();
          entries.at(-1).push([x, y, width, height]);
        }
        previous = Boolean(button);
        requestAnimationFrame(probe);
      }
      window.cameraTabSamples = entries;
      requestAnimationFrame(probe);
    }, { title });
    await page.goto(origin);
    const action = page.getByRole('button', { name: title, exact: true });
    await action.waitFor();
    async function select(name) {
      const nav = page.getByRole('button', { name, exact: true }).filter({ visible: true });
      if (!await nav.count()) await page.getByRole('button', { name: 'Menu', exact: true }).click();
      await nav.first().click();
    }
    const paint = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    for (const other of ['Library', 'Settings', 'Library', 'Settings', 'Library', 'Settings']) {
      await select(other); await action.waitFor({ state: 'hidden' }); await paint();
      await select('Record'); await action.waitFor(); await paint();
    }
    const samples = await page.evaluate(() => window.cameraTabSamples);
    assert.equal(samples.length, 7, 'cold entry and all six returns');
    for (const entry of samples) {
      assert.ok(entry.length >= 2);
      const settled = entry.at(-1);
      assert.ok(entry.every(frame => frame.every((v, i) => Math.abs(v - settled[i]) <= 1)), title);
    }
    console.log(engine, title, ': stable from first animation frame in all seven entries');
    await context.close();
  }
} finally {
  await browser.close();
}

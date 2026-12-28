// End-to-end check of the disposable, offline Menu 1 server in usage_demo.py.
'use strict';

const assert = require('node:assert/strict');
const { launchBrowser, resolvePlaywright } = require('./test_v2_ui_promises.cjs');

async function check() {
  const { url, usage } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  assert.equal(new URL(url).hostname, '127.0.0.1');
  assert.equal(usage.simulated, true);
  const browser = await launchBrowser(resolvePlaywright());
  try {
    const page = await browser.newPage();
    await page.goto(url);
    const selector = '.wb-verify-summary .pc-usage';
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 844 });
      if (width === 360) await page.reload();
      await page.click('.wb-usage-toggle');
      const summary = page.locator(selector);
      const text = await summary.innerText();
      assert.match(text, /模拟数据/);
      assert.ok(text.includes(usage.raw.toLocaleString('en-US')));
      const value = usage.value.toLocaleString('en-US');
      assert.ok((await page.locator('.wb-efficiency').innerText()).includes(value));
      assert.equal(text.includes(value), false);
      if (usage.method === 'api_key') {
        assert.match(text, /API 密钥/);
        if (usage.usd === null) {
          assert.match(text, /暂无 API 费用估算/);
          assert.doesNotMatch(text, /USD|\$/);
        } else assert.ok(text.includes('$' + usage.usd + ' USD'));
      } else {
        assert.match(text, /ChatGPT/);
        assert.doesNotMatch(text, /USD|\$|额度/);
      }
      assert.ok(await summary.evaluate(el => el.clientWidth >= el.scrollWidth));
      await page.click('.wb-verify-head');
      await page.click('.wb-verify-link');
      const help = page.locator('#rh-ai-how .pc-usage');
      await help.waitFor();
      assert.ok((await help.innerText()).includes(value));
      assert.equal(await help.locator('dl').innerText(), await summary.locator('dl').innerText());
      assert.equal(await help.locator('.pc-usage-head').innerText(), await summary.locator('.pc-usage-head').innerText());
      await page.keyboard.press('Escape');
    }
  } finally {
    await browser.close();
  }
}

check().catch(() => { process.exitCode = 1; }); // Never print the private workbench URL.

// Run through check_completion.py on disposable media.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fixture = JSON.parse(fs.readFileSync(0, 'utf8'));
const engine = process.argv[2];

async function check() {
  for (const url of Object.values(fixture)) assert.equal(new URL(url).hostname, '127.0.0.1');
  const browser = engine === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: engine === 'chrome' ?
      { width: 1180, height: 780 } : { width: 390, height: 844 } });
    page.setDefaultTimeout(12000);
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() === 'POST') writes.push(new URL(request.url()).pathname.split('/').at(-1));
    });
    const name = label => ({ name: label, exact: true });
    const primary = page.locator('.result-actions .primary:visible');
    const library = page.locator('main').getByRole('link', name('打开精选素材库'));
    const result = page.getByRole('heading', name('整理完成'));

    await page.goto(fixture.event + '?next=1&events=1');
    await page.getByRole('button', name('确认整理全部文件')).click();
    await page.getByRole('dialog').getByRole('button', name('确认整理全部文件')).click();
    await result.waitFor();
    await page.getByText('有 2 项精选素材可预览，勾选后可导出或成片。').waitFor();
    assert.equal(await primary.count(), 1);
    assert.equal(await primary.innerText(), '打开精选素材库');
    assert.equal(await page.getByRole('button', name('结束整理')).count(), 0);
    assert.match(await library.getAttribute('href'), /\?next=1&events=1&library=1&from=result$/);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.PC_SCREEN) await page.screenshot({ path: process.env.PC_SCREEN + engine + '.png' });

    await page.locator('.result-options summary').click();
    await page.getByRole('button', name('一键还原')).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('button', name('一键还原')).isVisible(), false);
    await library.click();
    await page.getByText('2 个事件 · 2 项素材', { exact: true }).waitFor();
    const exportButton = page.getByRole('button', name('导出精选集'));
    const movieButton = page.getByRole('button', { name: /一键成片/ });
    assert(await exportButton.isDisabled());
    assert(await movieButton.isDisabled());
    await page.getByRole('checkbox', name('全选')).first().check();
    assert(await exportButton.isEnabled());
    assert(await movieButton.isEnabled());
    await page.getByRole('link', name('返回整理结果')).click();
    await result.waitFor();
    assert.deepEqual(writes, ['confirm']);
    await page.getByRole('button', name('继续调整')).click();
    await page.getByRole('button', name('确认整理全部文件')).waitFor();
    assert.match(page.url(), /\?next=1&events=1$/);

    for (const query of ['', 'next=1']) {
      await page.goto(fixture.classic + (query ? '?' + query : ''));
      await result.waitFor();
      await page.getByText('有 2 项精选素材可预览，勾选后可导出或成片。').waitFor();
      const libraryQuery = '?' + (query ? query + '&' : '') + 'library=1&from=result';
      assert.equal(new URL(await library.getAttribute('href'), fixture.classic).search, libraryQuery);
      await library.click();
      await page.getByRole('link', name('返回整理结果')).click();
      await result.waitFor();
      assert.equal(new URL(page.url()).search, query ? '?' + query : '');
    }
    // The result stays usable while availability is unknown, without flashing a wrong primary action.
    let releaseLookup;
    const waiting = new Promise(resolve => { releaseLookup = resolve; });
    const indexUrl = fixture.empty + 'highlights';
    await page.route(indexUrl, async route => { await waiting; await route.continue(); });
    const folder = page.getByRole('button', name('打开原文件夹'));
    try {
      await page.goto(fixture.empty);
      await result.waitFor();
      await page.getByText('正在检查精选素材…', { exact: true }).waitFor();
      assert.equal(await primary.count(), 0);
      assert(await folder.isEnabled());
      assert(await page.getByRole('button', name('继续调整')).isEnabled());
      await folder.focus();
    } finally {
      releaseLookup();
    }
    await page.getByText('当前没有可用的精选素材。', { exact: true }).waitFor();
    assert.equal(await primary.innerText(), '打开原文件夹');
    assert(await folder.evaluate(button => button === document.activeElement));
    await page.unroute(indexUrl);
    // A failed lookup means availability is unknown. The library can retry.
    await page.route(indexUrl, route => route.fulfill({ status: 409 }));
    await page.reload();
    await page.getByText('暂时无法读取精选素材。可打开素材库重试。', { exact: true }).waitFor();
    await library.waitFor();
    assert.equal(await primary.innerText(), '打开精选素材库');
    await page.unroute(indexUrl);
    await page.goto(fixture.pending + '?next=1');
    await result.waitFor();
    await page.getByText('当前没有可用的精选素材。', { exact: true }).waitFor();
    assert.match(await page.locator('.notice').innerText(), /1 个独立视频待归档/);
    assert.equal(await primary.innerText(), '继续调整');
    await primary.click();
    await page.getByRole('heading', name('截图与视频 · 1 个')).waitFor();
    assert.deepEqual(writes, ['confirm', 'continue', 'continue']);
    assert.deepEqual(errors, []);
    console.log(engine + ' completion flow passed');
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });

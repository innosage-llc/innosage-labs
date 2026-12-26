// PC-14. Real loopback handler, worker, media, tabs and controls. Only recognition is gated.
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { launchBrowser, resolvePlaywright, parseArgs } = require('./test_v2_ui_promises.cjs');
const { captureDir } = parseArgs(process.argv.slice(2));

async function withFolder(scenario, test) {
  const child = spawn('python3', ['-B', '-u', path.join(__dirname, 'audio_pass_fixture.py'), scenario],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const command = text => child.stdin.write(text + '\n');
  const read = async () => (await lines.next()).value;
  let completed = false;
  try {
    const info = JSON.parse(await read());
    await test({ ...info, command, read });
    completed = true;
  } finally {
    if (child.exitCode === null) child.stdin.end('stop\n');
    const calls = await read();
    const [code] = await closed;
    assert.equal(code, 0, 'Fixture failed or original media changed');
    if (completed) {
      const names = JSON.parse(calls);
      assert.equal(names.length, { idle: 0, partial: 3, failure: 1 }[scenario] ?? 2);
      if (scenario === 'partial') assert.equal(names[1], names[2], 'Only the failed item should retry');
    }
  }
}

const state = (page, name) => page.locator('#wb-pass[data-state="' + name + '"]:visible').waitFor();
const tab = (page, name) => page.locator('.wb-tab[data-tab="' + name + '"]').click();
const get = (folder, endpoint) => fetch(folder.url + endpoint).then(r => r.json());
const post = (folder, endpoint, payload = {}) => fetch(folder.url + endpoint, {
  method: 'POST', headers: { Origin: new URL(folder.url).origin, 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});
async function shot(page, name) {
  if (!captureDir) return;
  fs.mkdirSync(captureDir, { recursive: true });
  await page.screenshot({ path: path.join(captureDir, 'audio-' + name + '.png'), animations:'disabled' });
}
async function open(browser, folder, query = '?tab=curate&group=time') {
  const page = await browser.newPage({ viewport: { width: 1250, height: 850 } });
  page.setDefaultTimeout(10000);
  page.errors = [];
  page.on('pageerror', e => { page.errors.push(e.message); console.error(e.message); });
  page.starts = 0;
  page.on('request', r => { if (r.url() === folder.url + 'audio-fill') page.starts++; });
  await page.route('**/*', route => route.request().url().startsWith(folder.url) ?
    route.continue() : route.abort());
  await page.goto(folder.url + query);
  await page.locator('.wb-search, .lib-search').first().waitFor();
  return page;
}
async function optIn(page) {
  await page.locator('#wb-audio-btn').click();
  const dlg = page.locator('.wb-audio-dialog');
  await dlg.getByRole('switch').check();
  await dlg.getByText(/补充声音分析 · 2 项/).waitFor();
  assert.match(await dlg.innerText(), /暂时不能编辑/);
  await dlg.locator('.wb-dlg-close').click();
  await state(page, 'ready');
}
async function start(page) {
  await page.locator('.wb-pass-action').dblclick();
  await state(page, 'running');
  assert.equal(page.starts, 1);
}
async function finish(page) {
  assert.deepEqual(page.errors, []);
  await page.close();
}

async function journey(browser, folder) {
  const page = await open(browser, folder);
  const pick = page.locator('.wb-check-btn').first();
  assert.equal(await page.locator('#wb-pass').isVisible(), false);
  assert.equal((await post(folder, 'audio-fill')).status, 409, 'opt-in required');
  await optIn(page);
  assert.equal((await get(folder, 'workbench')).review_summary.scope, 'visual_only');
  await tab(page, 'library');
  const choice = page.locator('.lib-check').first();
  await choice.check();
  const selected = await choice.inputValue();
  await tab(page, 'curate');
  await shot(page, 'ready');
  await start(page);
  await page.getByText('已分析 0 / 2 项', { exact:true }).waitFor();
  const first = await get(folder, 'video-progress');
  assert.ok(first.active && first.job && first.kind === 'audio-fill');
  assert.equal(await pick.isDisabled(), true);
  assert.ok(await page.locator('#wb-pass .ac-phones').isVisible());
  assert.ok(await page.locator('#wb-pass .ac-wave i').first().evaluate(x => x.getAnimations().length));
  await page.locator('.wb-pass-motion').click();
  assert.equal(await page.locator('#wb-pass .ac-wave i').first().evaluate(x => x.getAnimations().length), 0);
  await page.locator('.wb-pass-motion').click();
  await page.keyboard.press('c');
  assert.equal(await page.locator('body.fb-active').count(), 0);
  await page.locator('#wb-audio-btn').click();
  assert.ok(await page.getByRole('switch').isDisabled());
  assert.match(await page.locator('.wb-audio-dialog').innerText(), /正在分析声音/);
  await page.keyboard.press('Escape');
  await page.locator('.wb-btn, button').filter({hasText:/批量与设置/}).first().click();
  assert.ok(await page.getByText('将当前筛选照片全部保留').isDisabled());
  await page.keyboard.press('Escape');
  await page.locator('.wb-search').fill('park');
  await page.locator('.wb-photo-thumb img').first().click();
  await page.locator('dialog[open] [data-audio-frozen]').first().waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.wb-search').fill('');
  await page.locator('.wb-pill[data-status=keep]').click();
  await tab(page, 'library');
  await state(page, 'running');
  assert.ok(await choice.isChecked());
  assert.equal(await choice.inputValue(), selected);
  for (const name of ['.lib-check', '.lib-all input', '.lib-reset', '.lib-export', 'button.lib-create']) {
    assert.ok(await page.locator(name).first().isDisabled(), name);
  }
  await page.locator('.lib-tile').first().click();
  await page.locator('.lib-view[open]').waitFor();
  assert.ok(await page.locator('.lib-view .lib-check').isDisabled());
  await page.keyboard.press('Escape');
  await shot(page, 'library');
  for (const name of ['selection', 'selection_batch', 'hold', 'strength', 'reset', 'event-edit',
    'event-seen', 'cleanup', 'cleanup-undo', 'library-export', 'burst_export', 'event-movie', 'feedback',
    'live_mode', 'live_still', 'audio-setting', 'audio-fill', 'review-help', 'video/begin', 'video/prepare',
    'video/choose', 'video/trim', 'video/context', 'video/subtitles', 'video/edit', 'video/export']) {
    const res = await post(folder, name, { id:folder.photo, selection:false });
    assert.equal(res.status, 409, name);
    assert.match((await res.json()).error, /暂时只读/, name);
  }
  folder.command('review');
  assert.equal(await folder.read(), 'blocked');
  folder.command('0');
  await page.getByText('已分析 1 / 2 项', {exact:true}).waitFor();
  await page.goBack();
  await state(page, 'running');
  await page.locator('.wb-search').waitFor();
  assert.equal(await page.locator('.wb-pill[data-status=keep]').getAttribute('aria-pressed'), 'true');
  await shot(page, 'running');
  await page.reload();
  await state(page, 'running');
  assert.equal(await page.locator('#wb-pass').count(), 1);
  assert.equal(await page.locator('#app .ac-stage').count(), 0);
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.getByText('已减少动态效果').waitFor();
  assert.equal(await page.locator('.wb-pill[data-status=keep]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#wb-pass .ac-wave i').first().evaluate(x => x.getAnimations().length), 0);
  await page.setViewportSize({ width:390, height:820 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot(page, 'narrow');
  await page.setViewportSize({ width:1250, height:850 });
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await page.route('**/event-run', route => route.abort());
  await tab(page, 'library');
  await state(page, 'reconnecting');
  assert.ok(await choice.isDisabled());
  await shot(page, 'connection');
  await page.unroute('**/event-run');
  await page.locator('.wb-pass-action').click();
  await state(page, 'running');
  assert.equal((await get(folder, 'video-progress')).job, first.job);
  await withFolder('idle', async other => {
    const idle = await open(browser, other);
    assert.equal((await get(other, 'workbench')).folder, (await get(folder, 'workbench')).folder);
    assert.ok(await idle.locator('.wb-check-btn').first().isEnabled());
    assert.equal((await post(other, 'selection', { id:other.photo, selection:false })).status, 200);
    assert.equal(await idle.locator('#wb-pass').isVisible(), false);
    await finish(idle);
  });
  await page.locator('.lib-search').fill('park');
  folder.command('1');
  await state(page, 'complete');
  assert.equal(await page.locator('.lib-search').inputValue(), 'park');
  assert.ok(await choice.isEnabled());
  assert.match(await page.locator('#wb-pass').innerText(), /2 项素材中找到 2 条声音线索/);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await page.locator('.wb-pass-action').click();
  assert.match(await page.locator('.wb-audio-dialog').innerText(), /可选 · 让 AI 复核这 2 项/);
  await shot(page, 'results');
  await page.keyboard.press('Escape');
  await tab(page, 'curate');
  await state(page, 'complete');
  await shot(page, 'complete');
  assert.equal(page.starts, 1);
  const after = await get(folder, 'workbench');
  assert.equal(after.audio_job.job, first.job);
  assert.equal(after.review_summary.scope, 'visual_only');
  assert.equal(after.audio.videos.awaiting, 2);
  assert.equal(after.items.find(x => x.id === folder.photo).selection, true);
  assert.ok(await pick.isEnabled());
  assert.equal((await post(folder, 'selection', { id:folder.photo, selection:false })).status, 200);
  await finish(page);
}

async function recovery(browser, folder, scenario) {
  const page = await open(browser, folder);
  await optIn(page);
  if (scenario === 'preview') {
    // A rejected request cannot lock the folder. Losing a *successful* response
    // must discover the original worker without offering another submission.
    await page.route('**/audio-fill', route => route.fulfill({status:409, json:{error:'test rejection'}}));
    await page.locator('.wb-pass-action').click();
    await page.getByText('test rejection').waitFor();
    assert.ok(await page.locator('.wb-check-btn').first().isEnabled());
    assert.equal((await get(folder, 'workbench')).audio_job, null);
    await page.unroute('**/audio-fill');
    await page.route('**/audio-fill', async route => {
      assert.equal((await route.fetch()).status(), 202);
      await route.abort();
    });
    const second = await open(browser, folder, '?tab=library');
    await page.locator('#wb-audio-btn').click();
    await page.getByText(/补充声音分析 · 2 项/).click();
    await state(page, 'running');
    await page.locator('.wb-pass-progress strong').filter({hasText:/预览/}).waitFor();
    const id = (await get(folder, 'video-progress')).job;
    await state(second, 'running');
    await second.reload();
    await state(second, 'running');
    folder.command('preview');
    await second.getByText('已分析 0 / 2 项', {exact:true}).waitFor();
    assert.equal((await get(folder, 'video-progress')).job, id);
    folder.command('0');
    folder.command('1');
    await state(second, 'complete');
    assert.equal(second.starts, 0);
    await finish(second);
    await state(page, 'complete');
    assert.equal(page.starts, 2);
  } else {
    await start(page);
    if (scenario === 'partial') {
      await page.locator('.video-preview-screen').first().click();
      await page.locator('.video-dialog[open]').waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('.video-dialog video')].some(v => v.currentTime > 0));
      const player = await page.evaluateHandle(() => [...document.querySelectorAll('.video-dialog video')].find(v => {
        if (!v.currentTime) return false;
        v.pause();
        return true;
      }));
      const position = await player.evaluate(v => v.currentTime);
      await page.locator('.video-wave-surface').focus();
      await page.keyboard.press('Enter');
      assert.ok(await page.locator('.video-remember').isDisabled());
      assert.ok(await page.locator('.video-wave-fields input').first().isDisabled());
      folder.command('0');
      folder.command('1');
      await state(page, 'partial');
      await page.getByText('已恢复编辑。已保存 1 项素材的 1 条声音线索。').waitFor({state:'attached'});
      assert.ok(await player.evaluate(v => v.isConnected && v.paused));
      assert.equal(await player.evaluate(v => v.currentTime), position);
      assert.ok(await page.locator('.video-remember').isEnabled());
      await page.keyboard.press('Escape');
      await shot(page, 'partial');
      await page.getByText('重试这 1 项').click();
      await state(page, 'running');
      await page.getByText('已分析 0 / 1 项', {exact:true}).waitFor();
      folder.command('2');
      await state(page, 'complete');
      assert.equal(page.starts, 2);
    } else {
      await tab(page, 'library');
      folder.command('0');
      folder.command('1');
      await state(page, scenario === 'failure' ? 'failed' : 'complete');
      assert.ok(await page.locator('.lib-check').first().isEnabled());
      if (scenario === 'failure') {
        await page.getByText('重新分析', {exact:true}).waitFor();
        await shot(page, 'failure');
      } else {
        assert.match(await page.locator('#wb-pass').innerText(), /未找到声音线索，已恢复编辑/);
        assert.equal(await page.locator('.wb-pass-action').isVisible(), false);
      }
      await tab(page, 'curate');
      assert.ok(await page.locator('.wb-check-btn').first().isEnabled());
      assert.equal(page.starts, 1);
    }
  }
  await finish(page);
}

async function run() {
  const browser = await launchBrowser(resolvePlaywright());
  try {
    await withFolder('success', folder => journey(browser, folder));
    for (const scenario of ['preview', 'partial', 'failure', 'silent']) {
      await withFolder(scenario, folder => recovery(browser, folder, scenario));
    }
    console.log('PC-14 passed including lost acknowledgement, preview, retry, failure and silence');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });

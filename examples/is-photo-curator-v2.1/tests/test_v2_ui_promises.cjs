#!/usr/bin/env node
/**
 * Tier 2 Playwright UI Promise & Privacy Spec for Photo Curator v2.1 (PC-10).
 *
 * Launches a disposable 0-token Hero Fixture preview via `workspace.py sample --mode preview --no-open`,
 * connects headless Chrome/Playwright to the real loopback app_v2.py server, and verifies:
 *   1. Zero console errors, zero page errors, zero failed network requests.
 *   2. /workbench `review_summary` counts & strict privacy redaction (zero paths/tokens).
 *   3. Outcome, independent verification and usage disclosures, and keyboard access.
 *   4. `帮助` drawer -> `AI 是如何给出这些建议的？` 4-stage flow + live per-folder verification block.
 *   5. Hero video assessment visibility (`VID_0010.mp4`).
 *   6. Zero internal protocol jargon in rendered UI text.
 *   7. Optional `--capture-evidence <dir>` saving `workbench-events.png` and `workbench-verify-summary.png`.
 *   8. Run-scoped usage in both languages and at phone width, using synthetic response fields.
 */
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXAMPLE_DIR = path.resolve(__dirname, '..');
const WORKSPACE_PY = path.join(EXAMPLE_DIR, 'skill', 'is-photo-curator', 'scripts', 'workspace.py');

const PRIVATE_LEAK_RE = /(\/Users\/|\/home\/|[A-Za-z]:\\Users\\|\/private\/tmp|\/var\/folders\/|\/tmp\/|127\.0\.0\.1:\d+|"token"\s*:\s*"[0-9a-f]{16}")/i;
const PROTOCOL_JARGON = [
  'curation-begin',
  'curation-submit',
  'submission_shape',
  'review_token',
  'sheet_key',
  'recheck_token',
  'boundary_review.token',
];

function resolvePlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_MODULE) candidates.push(process.env.PLAYWRIGHT_MODULE);
  candidates.push('playwright');

  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  if (fs.existsSync(npxRoot)) {
    const entries = fs.readdirSync(npxRoot)
      .map(name => path.join(npxRoot, name, 'node_modules', 'playwright'))
      .filter(p => fs.existsSync(p))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    candidates.push(...entries);
  }
  const examplesDir = path.resolve(EXAMPLE_DIR, '..');
  if (fs.existsSync(examplesDir)) {
    for (const name of fs.readdirSync(examplesDir)) {
      const p = path.join(examplesDir, name, 'node_modules', 'playwright');
      if (fs.existsSync(p)) candidates.push(p);
    }
  }

  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {
      // try next
    }
  }
  throw new Error(
    'Playwright module not found. Install playwright or set PLAYWRIGHT_MODULE / NODE_PATH.'
  );
}

function parseArgs(argv) {
  let captureDir = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--capture-evidence') {
      if (!argv[i + 1]) throw new Error('--capture-evidence requires a directory path');
      captureDir = path.resolve(argv[++i]);
    }
  }
  return { captureDir };
}

function assertCleanText(label, text) {
  const leak = PRIVATE_LEAK_RE.exec(text);
  assert.equal(leak, null, `Privacy leak in ${label}: ${leak ? leak[0] : ''}`);
  for (const jargon of PROTOCOL_JARGON) {
    assert.equal(
      text.includes(jargon),
      false,
      `Internal protocol jargon "${jargon}" leaked into ${label}`
    );
  }
}

async function launchBrowser(playwright) {
  try {
    return await playwright.chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    return await playwright.chromium.launch({ headless: true });
  }
}

async function withHero(check) {
  const { captureDir } = parseArgs(process.argv.slice(2));
  const playwright = resolvePlaywright();

  const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-ui-promise-'));
  const sampleDir = path.join(tempBase, 'sunny-park-and-birthday');
  let serverPid = null;
  let browser = null;
  let cleaned = false;

  function cleanupSync() {
    if (cleaned) return;
    cleaned = true;
    if (serverPid) {
      try { process.kill(serverPid, 'SIGTERM'); } catch {}
      serverPid = null;
    }
    try { fs.rmSync(tempBase, { recursive: true, force: true }); } catch {}
  }

  const onSigInt = () => { cleanupSync(); process.exit(130); };
  const onSigTerm = () => { cleanupSync(); process.exit(143); };
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  try {
    const raw = execFileSync(
      'python3',
      ['-B', WORKSPACE_PY, 'sample', '--mode', 'preview', '--out', sampleDir, '--no-open', '--json'],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }
    );
    const info = JSON.parse(raw);
    assert.equal(info.mode, 'preview');
    assert.ok(info.url && info.url.startsWith('http://127.0.0.1:'), `Unexpected URL: ${info.url}`);
    assert.equal(info.verification?.result, 'passed');
    assert.equal(info.verification?.pending_count, 0);
    serverPid = info.pid || null;

    browser = await launchBrowser(playwright);
    await check({ browser, info, captureDir, sampleDir });
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    if (browser) {
      try { await browser.close(); } catch {}
    }
    cleanupSync();
  }
}

module.exports = { withHero, resolvePlaywright, launchBrowser, parseArgs };

// Bound the clock and responses here. test_fresh_review.py exercises the
// actual one-use service and independent launcher without a browser clock.
async function checkFreshDrawer(page) {
  const endpoint = /\/review-help$/;
  let sequence = 0, phase = 'waiting', offline = false;
  let holdStatus, releaseStatus;
  const replacements = [];
  await page.route(endpoint, async route => {
    if (route.request().method() === 'GET') {
      if (offline) return route.fulfill({ status: 200, body: 'interrupted response' });
      const response = await route.fetch();
      const json = await response.json();
      json.fresh_handoff = { sequence, phase };
      if (holdStatus) await holdStatus;
      return route.fulfill({ response, json });
    }
    const payload = route.request().postDataJSON();
    assert.equal(payload.action, 'fresh');
    if (payload.op === 'preview') {
      replacements.push(payload.replace);
      return route.fulfill({ json: { token: 'fixture', folder: 'Album', revision: 'fixture' } });
    }
    assert.equal(payload.op, 'confirm');
    sequence++;
    phase = 'waiting';
    return route.fulfill({ json: { phase, sequence, prompts: ['中文 ' + sequence, 'English ' + sequence] } });
  });
  await page.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
  await page.click('#rh-open');
  await page.click('.rh-start button');
  await page.click('.rh-confirm');
  await page.getByText('复制新对话指令', { exact: true }).click();
  assert.equal(await page.evaluate(() => window.copied), '中文 1');
  offline = true;
  await page.getByText('此页面已断开连接', { exact: true }).waitFor();
  offline = false;
  await page.getByRole('button', { name: '重新连接' }).click();
  await page.getByText('复制新对话指令', { exact: true }).click();
  assert.equal(await page.evaluate(() => window.copied), '中文 1');
  phase = 'expired';
  await page.getByText('指令已过期', { exact: true }).waitFor();
  assert.equal(await page.getByText('已复制，请在新对话中发送').count(), 0);
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByText('Prompt expired', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  holdStatus = new Promise(resolve => { releaseStatus = resolve; });
  const refresh = page.waitForResponse(r => endpoint.test(r.url()) && r.request().method() === 'GET');
  await page.click('#rh-open');
  await page.getByRole('button', { name: 'Get new prompt' }).click();
  await page.getByText('Analyze this folder from scratch?', { exact: true }).waitFor();
  releaseStatus();
  await refresh;
  await page.click('.rh-confirm');
  await page.getByRole('button', { name: 'Copy prompt for new chat' }).click();
  assert.equal(await page.evaluate(() => window.copied), 'English 2');
  phase = 'claimed';
  await page.getByText('New chat connected', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Get new prompt' }).count(), 0);
  phase = 'not_started';
  await page.getByText(/Prompt used, analysis did not start/).waitFor();
  await page.getByRole('button', { name: '中文', exact: true }).click();
  await page.getByRole('button', { name: '获取新指令' }).click();
  await page.click('.rh-confirm');
  await page.getByText('复制新对话指令', { exact: true }).click();
  assert.equal(await page.evaluate(() => window.copied), '中文 3');
  assert.deepEqual(replacements, [undefined, 1, 2]);
  phase = 'tools';
  await page.getByText('请先检查本机媒体工具', { exact: true }).waitFor();
  const restored = page.waitForResponse(r => endpoint.test(r.url()) && r.request().method() === 'GET');
  await page.getByRole('button', { name: '返回帮助' }).click();
  await restored;
  await page.getByRole('button', { name: /重新评估或恢复审核/ }).waitFor();
  assert.deepEqual(replacements, [undefined, 1, 2]);
  await page.keyboard.press('Escape');
  await page.unroute(endpoint);
  await page.reload({ waitUntil: 'networkidle' });
}

// Keep the real controls, timing report and two generated event covers. Vary
// the read-only receipt independently from selection and usage evidence.
async function checkReviewOutcome(page, captureDir, sampleDir) {
  let state = 'complete';
  const endpoint = /\/workbench$/;
  // The synthetic unassigned clip needs a playable preview in the Other tray.
  const clipPreview = '**/event-preview/clip';
  await page.route(clipPreview, route => route.fulfill({ path: path.join(sampleDir, 'VID_0010.mp4') }));
  await page.route(endpoint, async route => {
    const response = await route.fetch();
    const w = await response.json();
    const rs = w.review_summary;
    w.items = w.items.filter(i => i.kind === 'photo' && i.selection && !i.paired_id).slice(0, 2);
    w.events = [w.events[0], w.events[2]].map((e, i) => ({
      ...e, cover: w.items[i].id, photos: 1, videos: 0, kept_count: 1, discard_count: 0,
      scenes: [{ ...e.scenes[0], ids: [w.items[i].id] }],
    }));
    w.video.items = [];
    w.audio.videos.total = w.audio.live.total = 0;
    w.counts = { all: 2, photos: 2, videos: 0, keep: 2, hold: 0, discard: 0 };
    w.duplicates = w.cleanup = w.extras = {};
    rs.scope = 'visual_only';
    rs.photos = { total: 2, reviewed: 2, kept: 2, held: 0, discarded: 0, boundaries_checked: 1 };
    rs.live_photos = rs.videos = { total: 0 };
    rs.events.total_events = 2;
    rs.usage = {
      status: 'measured', method: 'unknown', host_calls: 3, calls: 3, simulated: false,
      input: 1000, cached: 800, output: 50, reasoning: 0, raw: 1050,
      weighted: 490, unit: 'photos', value: 24500, photos: 2,
    };
    if (state === 'hold') {
      Object.assign(rs.photos, { kept: 1, held: 1 });
      Object.assign(w.counts, { keep: 1, hold: 1 });
      w.items[1].user_hold = true;
    } else if (state === 'error') {
      w.items[1].analysis_unavailable = true;
    } else if (state === 'stillOnly') {
      rs.live_photos = { total: 1 };
      w.cleanup = { discard_primary_count: 0, discard_file_count: 1, screenshot_count: 1 };
    } else if (state === 'clip' || state === 'separate') {
      w.coverage = { pending: 1, awaiting_confirmation: state === 'clip' ? 1 : 0 };
      w.counts.other = 1;
      w.items.push({ id: 'clip', kind: 'video_unverified', path: 'clip.mp4', video_metadata: { has_video_stream: true } });
      w.extras = { video_unverified: ['clip'] };
      w.can_assign = state === 'separate';
      w.assignable = { clip: w.events[0].day };
      w.clip_reasons = w.clip_holds = { clip: state === 'clip' ? '检查归属' : '已选择保持独立' };
    } else if (state === 'unplayable') {
      w.coverage = { pending: 1, awaiting_confirmation: 0, playback_unknown: 1 };
    } else if (state === 'screen') {
      w.extras = { screen: ['recording'] };
      w.video.items = [{ id: 'recording', preview_unavailable: true }];
    } else if (state === 'video' || state === 'editedVideo') {
      rs.photos = { total: 0, reviewed: 0, kept: 0 };
      rs.videos = { total: 1, grounded: 0 };
      w.counts = { all: 1, photos: 0, videos: 1, keep: 0, hold: 1, discard: 0 };
      if (state === 'editedVideo') {
        rs.videos.protected = 1;
        Object.assign(w.counts, { keep: 1, hold: 0 });
      }
      rs.usage = { status: 'no_calls' };
    } else if (state !== 'complete') {
      rs.verification = { status: state, passed: false, pending_count: state === 'pending' ? 0 : 2 };
      rs.photos.reviewed = state === 'pending' ? 1 : 0;
      rs.usage = { status: 'unavailable' };
    }
    await route.fulfill({ response, json: w });
  });
  const host = page.locator('.wb-verify-summary');
  const review = host.getByRole('button', { name: '核验详情' });
  const usage = host.getByRole('button', { name: '用量明细' });
  const method = host.locator('.pc-method > summary');
  async function focusVisible(locator) {
    assert.ok(await locator.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el === document.activeElement && box.top >= document.querySelector('.wb-header').getBoundingClientRect().bottom &&
        box.bottom <= document.querySelector('.wb-footer').getBoundingClientRect().top;
    }), 'Keyboard focus must clear the sticky header and footer');
  }
  async function checkCover(file) {
    assert.ok(await page.evaluate(() => scrollY === 0 &&
      document.querySelector('.wb-event-cover img').getBoundingClientRect().top <
      document.querySelector('.wb-footer').getBoundingClientRect().top), 'First photo should enter the initial viewport');
    if (captureDir) await page.screenshot({ path: path.join(captureDir, file) });
  }
  await page.setViewportSize({ width: 1280, height: 633 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => scrollTo(0, 0));
  assert.match(await host.innerText(), /核验通过\s*2 张照片全部保留\s*无待办/);
  assert.match(await host.innerText(), /实测 1,050 Token 合计/);
  assert.doesNotMatch(await host.innerText(), /实况|视频|pc-work|加权/);
  await checkCover('two-photos.png');
  await review.press('Enter');
  assert.equal(await review.getAttribute('aria-expanded'), 'true');
  assert.equal(await usage.getAttribute('aria-expanded'), 'false');
  assert.match(await host.innerText(), /照片核验\s*2\/2\s*相邻分界\s*1\s*已记录事件\s*2\s*日常随拍\s*1/);
  assert.match(await host.innerText(), /仅画面[\s\S]*原件始终留在原位/);
  assert.doesNotMatch(await host.innerText(), /实况|视频|同组复核|质量观察|pc-work|加权/);
  await checkCover('two-photos-evidence.png');
  await page.keyboard.press('Tab');
  await focusVisible(usage);
  await page.keyboard.press('Space');
  assert.equal(await usage.getAttribute('aria-expanded'), 'true');
  assert.match(await host.innerText(), /Token 总数\s*1,050/);
  assert.doesNotMatch(await host.innerText(), /pc-work/);
  await method.press('Enter');
  assert.match(await host.innerText(), /pc-work-v1/);
  assert.equal((await host.innerText()).split('24,500').length, 2, 'Efficiency appears once with all details open');
  const timing = page.locator('.wb-time-report > details');
  assert.equal(await timing.evaluate(el => el.open), false);
  await timing.locator(':scope > summary').press('Enter');
  await review.press('Space');
  assert.ok(await timing.evaluate(el => el.open), 'Changing verification must leave timing open');
  assert.equal(await usage.getAttribute('aria-expanded'), 'true');
  await page.reload({ waitUntil: 'networkidle' });
  await page.setViewportSize({ width: 320, height: 740 });
  assert.equal(await host.locator('[aria-expanded=true], details[open]').count(), 0);
  await review.press('Space');
  await usage.press('Enter');
  await page.keyboard.press('Tab');
  await focusVisible(host.locator('.wb-verify-link'));
  await page.keyboard.press('Tab');
  await focusVisible(method);
  await page.keyboard.press('Space');
  assert.ok(await host.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
  for (const [name, expected] of Object.entries({
    hold: /1 项待复核[\s\S]*已保留 1 项/, error: /预览或分析异常/, clip: /1 条短片待确认/,
    stillOnly: /1 个文件列入清理计划[\s\S]*已保留 2 项/,
    unplayable: /1 条短片未能确认可播放/,
    video: /1 项待复核[\s\S]*视频仅核验 0\/1[\s\S]*已保留 0 项/,
    pending: /核验未完成[\s\S]*1\/2/, in_progress: /2 项待办[\s\S]*核验进行中[\s\S]*0\/2/,
  })) {
    state = name;
    await page.evaluate(() => window.eventReload());
    const result = await host.innerText();
    assert.match(result, expected);
    if (state === 'unplayable') assert.doesNotMatch(result, /待确认/);
    assert.doesNotMatch(result, /核验通过|全部保留|无待办|无法核实或估算|undefined|NaN/);
    if (state === 'clip') {
      await page.click('[data-media="other"]');
      assert.match(await page.locator('#wb-content').innerText(), /1 条待确认/);
      await page.click('[data-media="all"]');
    }
  }
  for (state of ['separate', 'screen']) {
    await page.evaluate(() => window.eventReload());
    assert.match(await host.innerText(), /核验通过\s*2 张照片全部保留\s*无待办/);
    assert.doesNotMatch(await host.innerText(), /短片待确认|预览或分析异常/);
    if (state === 'separate') {
      await page.click('[data-media="other"]');
      const tray = await page.locator('#wb-content').innerText();
      assert.match(tray, /已选择保持独立/);
      assert.doesNotMatch(tray, /待确认/);
      assert.ok(await page.getByLabel('设置事件归属').isEnabled());
      await page.click('[data-media="all"]');
    }
  }
  state = 'editedVideo';
  await page.evaluate(() => window.eventReload());
  assert.match(await host.innerText(), /核验通过[\s\S]*1 条视频沿用手动编辑[\s\S]*已保留 1 项[\s\S]*无待办/);
  assert.doesNotMatch(await host.innerText(), /仅核验|0\/1|0\/0/);
  if (await review.getAttribute('aria-expanded') !== 'true') await review.press('Enter');
  assert.match(await host.locator('#wb-evidence').innerText(), /沿用手动编辑\s*1/);
  await page.unroute(clipPreview);
  await page.unroute(endpoint);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload({ waitUntil: 'networkidle' });
}

async function checkRunUsage(page, captureDir) {
  // Exercise both real views without recording usage or contacting a provider.
  // Deliberately include prices and scores in cases that must suppress them.
  const photos = {
    status: 'measured', method: 'chatgpt', model: 'example-model', simulated: false, calls: 3,
    input: 10000, cached: 8000, output: 500, reasoning: 120, raw: 10500, weighted: 4900,
    unit: 'photos', value: 24500, photos: 20, seconds: null, usd: 0.000142, price_date: '2026-10-01',
  };
  const video = { ...photos, method: 'api_key', unit: 'video', value: 2450, photos: null, seconds: 120 };
  const mixed = JSON.parse(execFileSync('python3', ['-B', path.join(__dirname, 'ordinary_usage.py')]));
  let usage = mixed.usage;
  const endpoints = /\/(workbench|review-help)$/;
  await page.route(endpoints, async route => {
    const response = await route.fetch();
    const json = await response.json();
    if (usage === mixed.usage) {
      json.review_summary = mixed;
      if (json.counts) {
        Object.assign(json.counts, { keep: 115, discard: 0, hold: 1, hold_videos: 1 });
        json.cleanup = { discard_primary_count: 0, discard_file_count: 0 };
      }
    } else {
      json.review_summary.usage = usage;
      if (usage?.efficiency?.observed === 207) {
        Object.assign(json.review_summary.photos, {total: 240, reviewed: 240});
        Object.assign(json.review_summary.videos, {total: 165, grounded: 165});
        if (json.counts) Object.assign(json.counts, {keep: 340, discard: 65, hold: 0});
      }
    }
    await route.fulfill({ response, json });
  });
  const details = page.locator('.wb-verify-summary');
  const summary = details.locator('#wb-usage');
  const help = page.locator('#rh-ai-how .pc-usage');
  const review = details.locator('.wb-verify-head');
  const breakdown = details.locator('.wb-usage-toggle');
  const method = summary.locator('.pc-method > summary');
  const glance = details.locator('.wb-efficiency');
  async function expandUsage() {
    if (await breakdown.isHidden()) return glance.innerText();
    await breakdown.press('Enter');
    await summary.waitFor();
    if (await method.isVisible()) await method.press('Space');
    return summary.innerText();
  }
  async function checkHelp() {
    await review.press('Enter');
    await details.locator('.wb-verify-link').click();
    await help.waitFor();
    // Help is standalone, so includes the index. Every other line in the
    // breakdown and methodology must still be present in both views.
    if (await summary.isVisible()) {
      const lines = await summary.locator('.pc-usage > *, .pc-method > div > *').allInnerTexts();
      const helpLines = await help.locator(':scope > *').allInnerTexts();
      const normalized = texts => texts.map(text => text.replace(/\s+/g, '')).sort();
      assert.deepEqual(normalized(lines), normalized(helpLines));
    } else {
      assert.match(await help.innerText(), /未调用 AI|No AI calls/);
    }
    await fits(help);
  }
  async function show(next) {
    usage = next;
    await page.evaluate(() => window.eventReload());
    const text = await expandUsage();
    assertCleanText('run usage', text);
    assert.doesNotMatch(text, /undefined|null|NaN|quota|额度|配额/i);
    return text;
  }
  async function fits(locator) {
    await locator.scrollIntoViewIfNeeded();
    assert.ok(await locator.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth;
    }), 'Usage must wrap inside the viewport');
  }

  const cases = JSON.parse(execFileSync('python3', ['-B', path.join(__dirname, 'ordinary_usage.py'), '--cases']));
  const captured = [];
  const gapWarning = /Usage unavailable|用量不可用|No verified token count|无法核实或估算|matching Codex records|匹配本轮 Codex|Direct OpenAI API|直接调用 OpenAI API/;
  async function reloadUsage(width, height) {
    // Resize after navigation so a reload cannot cancel freshly exposed lazy thumbnails.
    await page.reload({ waitUntil: 'networkidle' });
    await page.setViewportSize({ width, height });
  }
  async function checkSources(lang) {
    const en = lang === 'en';
    const controls = {
      estimate: [en ? /Estimated 120 tokens total/ : /估算 120 Token 合计/, /pc-payload-v1/],
      host: [en ? /Measured 1,200/ : /实测 1,200/, /Codex/, /1,200/],
      direct: [en ? /Measured 5,250/ : /实测 5,250/, /5,250/],
      partial: [en ? /Measured part 1,200.+Unmetered work estimate 120/s : /部分实测 1,200.+未计量部分估算 120/s, /1,200/, /20,000/],
      local: [en ? /No AI calls/ : /未调用 AI/, en ? /No AI calls/ : /未调用 AI/],
    };
    for (const width of [1280, 320]) {
      for (const [name, receipt] of Object.entries(cases)) {
        usage = receipt;
        await reloadUsage(width, width === 320 ? 960 : 844);
        await details.waitFor();
        assert.equal(await details.locator('[aria-expanded=true]').count(), 0);
        assert.equal(await details.locator('.is-passed').isVisible(), true);
        const short = await glance.innerText();
        const gap = ['absent', 'stale', 'insufficient'].includes(name);
        if (gap) {
          assert.match(short, en
            ? /No verified token count or estimate\. Agent reviews need matching Codex records for exact counts\./
            : /Token 用量无法核实或估算。普通助手分析需匹配本轮 Codex 记录才能实测。/);
        } else {
          assert.match(short, controls[name][0]);
          assert.doesNotMatch(short, gapWarning);
        }
        assert.equal(await glance.isVisible(), true);
        assert.equal(await glance.getAttribute('lang'), lang);
        await fits(glance);
        async function capture(locator, view) {
          if (!captureDir || (gap && name !== 'absent')) return;
          const file = `usage-${gap ? 'unavailable' : name}-${lang}-${width}-${view}.png`;
          await locator.evaluate(el => el.scrollIntoView({ block: 'center' }));
          await locator.screenshot({ path: path.join(captureDir, file) });
          captured.push(file);
        }
        await capture(details, 'summary');
        const text = await expandUsage();
        assertCleanText(name, short + text);
        if (gap) {
          assert.match(text, en ? /Usage unavailable/ : /用量不可用/);
          assert.match(text, en ? /doesn’t affect the review results/ : /不影响复核结果/);
          assert.match(text, en ? /enough matching data for a local estimate/ : /匹配的留存信息也不足以在本地估算/);
          assert.match(text, en ? /For agent reviews, exact counts require a matching Codex record for each response used to make a decision/ : /普通助手分析需要 Codex 提供与本轮选片回复匹配的用量记录才能实测/);
          assert.match(text, en ? /Codex can use a ChatGPT login or an API key, but neither proves usage/ : /Codex.*ChatGPT.*API 密钥.*仅凭.*无法确认用量/);
          assert.match(text, en ? /Direct OpenAI API reviews can use the counts the API returns/ : /直接调用 OpenAI API.*接口返回的用量/);
          assert.match(text, en ? /Those counts and local estimates work without Codex/ : /直接调用和本地估算都无需 Codex/);
          assert.doesNotMatch(short + text, /Unknown method|调用方式未知|No AI calls|未调用 AI|weighted units|加权单位|\$|USD|Codex (?:is )?required|must use Codex|必须使用 Codex|install Codex|安装 Codex|sign in|请登录/i);
          assert.doesNotMatch(short + text, en ? /[\u4e00-\u9fff]/ : /agent reviews|local estimate|Usage unavailable/i);
        } else {
          for (const pattern of controls[name].slice(1)) assert.match(short + text, pattern);
          assert.doesNotMatch(text, gapWarning);
        }
        if (name !== 'local') {
          await fits(summary);
          await capture(details, 'expanded');
        } else assert.equal(await breakdown.isVisible(), false);
        await checkHelp();
        if (gap) assert.equal(await help.innerText(), text);
        if (gap) await capture(help, 'help');
        await page.keyboard.press('Escape');
        await help.waitFor({ state: 'hidden' });
      }
    }
  }
  const perRun = JSON.parse(execFileSync('python3', ['-B', path.join(__dirname, 'ordinary_usage.py'), '--efficiency']));
  async function checkEfficiency(lang) {
    const en = lang === 'en';
    for (const width of [1280, 320]) {
      for (const [source, receipt] of Object.entries(perRun)) {
        usage = receipt;
        await reloadUsage(width, 900);
        await glance.waitFor();
        const compact = await glance.innerText();
        assert.match(compact, en ? /tokens\/photo.*tokens\/source min/s : /每张照片.*每分钟原视频/s);
        assert.match(compact, en ? /Review 79 s\/source min.*Resubmissions 1/s : /复核耗时 79 秒.*重复提交 1/s);
        assert.match(compact, source === 'estimated' ? /未知|Unknown/ : /50%/);
        assert.doesNotMatch(compact, /加权|weighted|USD|\$/);
        if (source === 'partial') assert.match(compact, en ? /Measured part.*Unmetered work estimate/s : /部分实测.*未计量部分估算/s);
        await fits(glance);
        const capture = async name => {
          if (!captureDir) return;
          const file = `efficiency-${source}-${lang}-${width}-${name}.png`;
          // Keep the sticky navigation and action bar clear of the captured region.
          const height = Math.ceil((await details.boundingBox()).height);
          await page.setViewportSize({width, height: Math.max(900, height + 800)});
          await details.evaluate(el => el.scrollIntoView({block: 'center'}));
          await details.screenshot({path: path.join(captureDir, file)});
          await page.setViewportSize({width, height: 900});
          captured.push(file);
        };
        await capture('summary');
        await breakdown.press('Enter');
        const text = await summary.innerText();
        assert.doesNotMatch(text, /undefined|null|NaN|weighted|加权|USD|\$/);
        assert.match(text, en ? /Sampled frames 660.*Tokens\/frame/ : /采样 660 帧.*每帧 Token/);
        assert.match(text, en ? /Tokens by stage.*Usage over time/s : /各阶段 Token.*本轮用量/s);
        assert.match(text, source === 'partial' ? /99\/207/ : source === 'estimated' ? /0\/207/ : /207\/207/);
        await fits(summary);
        await capture('details');
        await method.press('Space');
        assert.match(await summary.innerText(), en ? /weighted units/ : /加权单位/);
        await checkHelp();
        await page.keyboard.press('Escape');
      }
    }
  }
  await checkEfficiency('zh-CN');
  await checkSources('zh-CN');
  async function checkDefault(expected, name, width, height) {
    usage = mixed.usage;
    await reloadUsage(width, height);
    await glance.waitFor();
    assert.equal(await details.locator('[aria-expanded=true]').count(), 0);
    assert.match(await glance.innerText(), expected);
    assert.match(await details.locator('.is-warning').last().innerText(), /17\/18/);
    assert.match(await details.innerText(), /98\/98/);
    assert.doesNotMatch(await details.innerText(), /无待办|Nothing pending|核验通过|Verified/);
    await fits(glance);
    if (captureDir) await page.locator('.wb-verify-summary').screenshot({path: path.join(captureDir, name)});
    const text = await expandUsage();
    assert.match(text, /pc-payload-v1/);
    assert.doesNotMatch(text, /\$|USD|Unknown method|调用方式未知|用量不可用|Usage unavailable/);
    await checkHelp();
    assert.match(await help.innerText(), /25,000/);
    assert.match(await details.locator('#wb-evidence').innerText(), /71[\s\S]*29[\s\S]*17\/18[\s\S]*8/);
    await page.keyboard.press('Escape');
  }
  await checkDefault(/留存记录估算.+15,000 Token 合计/, 'mixed-summary.png', 1280, 900);

  const simulated = { ...video, simulated: true, unit: 'total', value: 4900 };
  assert.doesNotMatch(await show(simulated), /USD|\$|2026-10-01/);
  usage = { ...cases.absent, collecting: true };
  await page.evaluate(() => window.eventReload());
  assert.equal(await glance.innerText(), '');
  await show({ status: 'estimated', collecting: true, estimate: { raw: 800, value: 900, unit: 'photos' } });
  assert.match(await glance.innerText(), /估算.*800/);
  usage = photos;
  await page.waitForFunction(() => document.querySelector('.wb-efficiency')
    ?.innerText.includes('10,500'), null, {timeout: 10000});
  assert.equal(await breakdown.getAttribute('aria-expanded'), 'true');
  assert.equal(await method.evaluate(el => el.parentElement.open && document.activeElement === el), true);
  const zh = await summary.innerText();
  assert.match(zh, /本轮 Token 用量 · 实测/);
  assert.match(zh, /ChatGPT · example-model · 调用 3 次/);
  assert.match(zh, /24,500/);
  assert.match(await glance.innerText(), /实测 10,500 Token 合计/);
  assert.match(zh, /其中已缓存\s*8,000/);
  assert.match(zh, /其中用于推理\s*120/);
  assert.match(zh, /本轮加权单位\s*4,900/);
  assert.match(zh, /符合条件的照片\s*20/);
  assert.doesNotMatch(zh, /\$|USD|2026-10-01/);
  await fits(summary);
  await checkHelp();
  assert.match(await help.innerText(), /参考指数 · 每 100 张符合条件的照片 24,500 加权单位/);
  await page.getByRole('button', { name: 'English', exact: true }).click();
  const en = await help.innerText();
  assert.equal(await details.locator('[aria-expanded=true]').count(), 2);
  assert.match(await summary.innerText(), /Total tokens\s*10,500[\s\S]*pc-work-v1/);
  assert.doesNotMatch(await details.innerText(), /[\u4e00-\u9fff]/);
  assert.equal((await details.innerText()).split('24,500').length, 2);
  assert.match(en, /Reference index · 24,500 weighted units per 100 eligible photos/);
  assert.match(en, /Total tokens\s*10,500/);
  assert.match(en, /pc-work-v1 = uncached input \+ 0\.05 × cached input \+ 5 × output/);
  assert.doesNotMatch(en, /\$|USD|quota|2026-10-01/i);
  await page.keyboard.press('Escape');

  await checkDefault(/Saved evidence estimate.+15,000 tokens total/, 'mixed-summary-en.png', 320, 740);
  const api = await show(video);
  assert.match(await glance.innerText(), /Measured 10,500 tokens total/);
  assert.match(api, /2,450/);
  assert.match(api, /Source video \(seconds\)\s*120/);
  assert.doesNotMatch(api, /USD|\$|2026-10-01/);
  await fits(summary);
  assert.ok(await page.locator('.wb-verify-summary').evaluate(el => el.scrollWidth <= el.clientWidth));
  await checkHelp();
  assert.match(await help.innerText(), /2,450 weighted units per minute of source video/);
  await page.keyboard.press('Escape');

  const partial = await show({ ...video, status: 'partial', reasoning: null, cached: 0 });
  assert.match(partial, /Only recorded counts/);
  assert.match(partial, /Cached input\s*0/);
  assert.match(partial, /Recorded tokens\s*10,500/);
  assert.doesNotMatch(partial, /Reasoning output|weighted|pc-work-v1|2,450|4,900|\$|USD|2026-10-01/);
  const combined = await show({ ...video, status: 'partial', covered: 2, recorded_index: { value: 2400, unit: 'video' },
    estimate: { value: 1300, raw: 900, unit: 'video' } });
  assert.match(combined, /Calls with token counts · 2\/3/);
  assert.match(combined, /1,300/);
  await checkHelp();
  assert.match(await help.innerText(), /Unmetered work estimate · 1,300 weighted units/);
  assert.match(await help.innerText(), /Measured part · 2,400 weighted units/);
  await page.keyboard.press('Escape');
  assert.doesNotMatch(combined, /3,700|USD/);
  assert.match(await glance.innerText(), /Measured part 10,500.+Unmetered work estimate 900/s);
  await fits(glance);
  const simulation = await show(simulated);
  assert.match(simulation, /Simulation/);
  assert.match(await glance.innerText(), /Simulation.*10,500 tokens total/);
  assert.doesNotMatch(simulation, /USD|\$|2026-10-01/);
  assert.doesNotMatch(simulation, /Measured|per minute|Estimated standard API cost/);
  for (const method of ['chatgpt', 'unknown', 'mixed', 'ambiguous']) {
    assert.doesNotMatch(await show({ ...simulated, method }), /\$|USD|2026-10-01|API cost/);
  }
  const missing = await show({ status: 'unavailable', method: 'ambiguous', calls: 2 });
  assert.match(missing, /Usage unavailable/);
  assert.match(missing, /Direct OpenAI API reviews can use the counts the API returns/);
  assert.match(missing, /Method unclear · 2 AI calls/);
  assert.doesNotMatch(missing, /No AI calls|Total tokens|weighted|\$/);
  assert.doesNotMatch(await show({ status: 'unavailable', calls: 0 }), /0 AI calls|No AI calls/);
  assert.match(await show({ ...cases.absent, simulated: true }), /Simulation · Usage unavailable/);
  assert.match(await glance.innerText(), /Simulation · No verified token count/);
  assert.match(await show({ status: 'no_calls', calls: 0 }), /No AI calls/);
  assert.match(await show(undefined), /Usage unavailable/);
  assert.match(await glance.innerText(), /matching Codex records/);
  await checkSources('en');
  await checkEfficiency('en');
  await page.unroute(endpoints);
  return captured;
}

if (require.main === module) {
  withHero(async ({ browser, info, captureDir, sampleDir }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
    });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', err => pageErrors.push(String(err)));
    page.on('requestfailed', req => failedRequests.push(`${req.method()} ${req.url()} (${req.failure()?.errorText || 'failed'})`));
    page.on('response', res => {
      if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(info.url, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wb-controls');
    await page.waitForSelector('.wb-verify-summary');

    // 1. Validate /workbench review_summary JSON contract & privacy redaction
    const wbPayload = await page.evaluate(async () => {
      const r = await fetch(location.pathname + 'workbench', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    });
    const rs = wbPayload.review_summary;
    assert.ok(rs, 'Missing review_summary on /workbench');
    assert.equal(rs.storage_slot, '.photo-curator/v2.1');
    assert.equal(rs.scope, 'visual_and_sound');
    assert.deepEqual(rs.verification, { status: 'passed', pending_count: 0, passed: true });
    assert.equal(rs.photos.total, 8);
    assert.equal(rs.photos.reviewed, 8);
    assert.equal(rs.photos.kept, 6);
    assert.equal(rs.photos.discarded, 2);
    assert.equal(rs.photos.quality_tagged, 3);
    assert.equal(rs.photos.groups_checked, 1);
    assert.equal(rs.photos.boundaries_checked, 5);
    assert.equal(rs.live_photos.total, 1);
    assert.equal(rs.live_photos.best_moment_suggested, 1);
    assert.equal(rs.live_photos.sound_reviewed, 1);
    assert.equal(rs.videos.total, 3);
    assert.equal(rs.videos.grounded, 3);
    assert.ok(rs.videos.highlights >= 1);
    assert.equal(rs.videos.excerpts, 1);
    assert.equal(rs.videos.silent_kept, 1);
    assert.equal(rs.events.total_events, 3);
    assert.equal(rs.events.daily_snapshots, 1);
    assertCleanText('/workbench review_summary JSON', JSON.stringify(rs));

    // Confirm collapsed by default (zero permanent clutter on the main photo canvas)
    const result = page.getByRole('region', { name: '本轮核验摘要' });
    assert.equal(await result.locator('[aria-expanded=true]').count(), 0);
    assert.match(await result.innerText(), /模拟数据 · 未调用 AI/);

    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
      await page.screenshot({ path: path.join(captureDir, 'workbench-events.png') });
    }

    // 2. Expand `本轮核验摘要` and verify real Hero counts + zero leaks/jargon
    await page.click('.wb-verify-head');
    await page.waitForSelector('#wb-evidence');
    const verifyText = await page.$eval('.wb-verify-summary', el => el.innerText);
    assert.match(verifyText, /核验通过[\s\S]*已保留 9 项[\s\S]*2 项待淘汰/);
    assert.match(verifyText, /质量观察\s*3[\s\S]*同组复核\s*1[\s\S]*相邻分界\s*5/);
    assert.match(verifyText, /实况照片\s*1[\s\S]*原声核对\s*1/);
    assert.match(verifyText, /精选片段\s*1[\s\S]*无声静景保留\s*1/);
    assert.match(verifyText, /8\/8/);
    assert.match(verifyText, /3\/3/);
    assert.match(verifyText, /事件\s*3/);
    assert.match(verifyText, /\.photo-curator\/v2\.1/);
    assertCleanText('本轮核验摘要 UI', verifyText);

    // 3. Open `帮助` drawer -> `AI 是如何给出这些建议的？` & verify 4 stages + live counts
    await page.click('.wb-verify-link');
    await page.waitForSelector('#rh[open]');
    await page.waitForSelector('#rh-ai-how:not([hidden])');
    await page.waitForSelector('[data-help-verify="true"] .rh-verify-badge');
    const helpText = await page.$eval('#rh-ai-how', el => el.innerText);
    assert.match(helpText, /本机准备（零 Token）/);
    assert.match(helpText, /逐批领取证据/);
    assert.match(helpText, /共用选片标准（curation-v3）/);
    assert.match(helpText, /本机硬门禁核验/);
    assert.equal(helpText.includes('1. 1.'), false, 'No duplicate stage numbering');
    assert.match(helpText, /文件夹核验记录[\s\S]*本轮核验通过/);
    assert.match(helpText, /8\/8/);
    assert.match(helpText, /3\/3/);
    assert.match(helpText, /已记录事件：3 个[\s\S]*本轮核验范围：画面/);
    assertCleanText('帮助抽屉 AI 机制与核验区块', helpText);

    if (captureDir) {
      await page.screenshot({ path: path.join(captureDir, 'workbench-verify-summary.png') });
    }

    // Close help drawer
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('rh')?.open);

    await page.waitForFunction(() => document.activeElement.matches('.wb-verify-link'));
    await checkReviewOutcome(page, captureDir, sampleDir);
    await checkFreshDrawer(page);

    // 4. Verify Hero video assessment visibility (`VID_0010.mp4`)
    await page.click('[data-media="videos"]');
    await page.waitForFunction(() => document.body.innerText.includes('VID_0010.mp4') || document.body.innerText.includes('生日'));
    const bodyText = await page.$eval('#wb-content', el => el.innerText);
    assert.ok(
      bodyText.includes('VID_0010.mp4') || bodyText.includes('生日快乐') || bodyText.includes('生日蛋糕'),
      'Expected Hero video assessment content to render in Videos filter'
    );
    assertCleanText('Videos view text', bodyText);

    // 5. Exercise the usage states independently of the Hero's provider data.
    const usageCaptures = await checkRunUsage(page, captureDir);

    // 6. Verify zero runtime console/page/network errors
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(failedRequests, [], `Failed requests: ${failedRequests.join('; ')}`);

    console.log(JSON.stringify({
      status: 'passed',
      promise: 'PC-10',
      review_summary_verified: true,
      help_drawer_verified: true,
      video_view_verified: true,
      run_usage_verified: true,
      privacy_clean: true,
      captured: captureDir ? ['workbench-events.png', 'workbench-verify-summary.png', 'two-photos.png', 'two-photos-evidence.png', 'mixed-summary.png', 'mixed-summary-en.png', ...usageCaptures] : [],
    }, null, 2));
  }).catch(err => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}

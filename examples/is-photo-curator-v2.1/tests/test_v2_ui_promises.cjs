#!/usr/bin/env node
/**
 * Tier 2 Playwright UI Promise & Privacy Spec for Photo Curator v2.1 (PC-10).
 *
 * Launches a disposable 0-token Hero Fixture preview via `workspace.py sample --mode preview --no-open`,
 * connects headless Chrome/Playwright to the real loopback app_v2.py server, and verifies:
 *   1. Zero console errors, zero page errors, zero failed network requests.
 *   2. /workbench `review_summary` counts & strict privacy redaction (zero paths/tokens).
 *   3. Compact collapsible `本轮核验摘要` card (collapsed by default, real verified Hero counts when opened).
 *   4. `帮助` drawer -> `AI 是如何给出这些建议的？` 4-stage flow + live per-folder verification block.
 *   5. Hero video assessment visibility (`VID_0010.mp4`).
 *   6. Zero internal protocol jargon in rendered UI text.
 *   7. Optional `--capture-evidence <dir>` saving `workbench-events.png` and `workbench-verify-summary.png`.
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
    await check({ browser, info, captureDir });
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

if (require.main === module) {
  withHero(async ({ browser, info, captureDir }) => {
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
    const initiallyOpen = await page.$eval('.wb-verify-summary', el => el.open);
    assert.equal(initiallyOpen, false, '本轮核验摘要 must stay collapsed by default');

    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
      await page.screenshot({ path: path.join(captureDir, 'workbench-events.png') });
    }

    // 2. Expand `本轮核验摘要` and verify real Hero counts + zero leaks/jargon
    await page.click('.wb-verify-summary > summary');
    await page.waitForSelector('.wb-verify-summary[open]');
    const verifyText = await page.$eval('.wb-verify-summary', el => el.innerText);
    assert.match(verifyText, /本轮核验摘要/);
    assert.match(verifyText, /已通过核验\s*·\s*待办\s*0/);
    assert.match(verifyText, /8\/8/);
    assert.match(verifyText, /3\/3/);
    assert.match(verifyText, /3 个事件/);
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
    assert.match(helpText, /已通过核验\s*·\s*待办\s*0/);
    assert.match(helpText, /8\/8/);
    assert.match(helpText, /3\/3/);
    assert.match(helpText, /3 个事件/);
    assertCleanText('帮助抽屉 AI 机制与核验区块', helpText);

    if (captureDir) {
      await page.screenshot({ path: path.join(captureDir, 'workbench-verify-summary.png') });
    }

    // Close help drawer
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('rh')?.open);

    // 4. Verify Hero video assessment visibility (`VID_0010.mp4`)
    await page.click('[data-media="videos"]');
    await page.waitForFunction(() => document.body.innerText.includes('VID_0010.mp4') || document.body.innerText.includes('生日'));
    const bodyText = await page.$eval('#wb-content', el => el.innerText);
    assert.ok(
      bodyText.includes('VID_0010.mp4') || bodyText.includes('生日快乐') || bodyText.includes('生日蛋糕'),
      'Expected Hero video assessment content to render in Videos filter'
    );
    assertCleanText('Videos view text', bodyText);

    // 5. Verify zero runtime console/page/network errors
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(failedRequests, [], `Failed requests: ${failedRequests.join('; ')}`);

    console.log(JSON.stringify({
      status: 'passed',
      promise: 'PC-10',
      review_summary_verified: true,
      help_drawer_verified: true,
      video_view_verified: true,
      privacy_clean: true,
      captured: captureDir ? ['workbench-events.png', 'workbench-verify-summary.png'] : [],
    }, null, 2));
  }).catch(err => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}

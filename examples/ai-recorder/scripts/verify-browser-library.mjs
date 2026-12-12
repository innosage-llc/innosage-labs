// Generated audio and local browser profile only. No provider calls, user data, or hosted target.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, mkdir, writeFile, rm, mkdtemp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';

const [, , target, outArg] = process.argv;
assert.ok(target && outArg, 'Usage: verify-browser-library.mjs <loopback-url> <new-output-dir>');
const origin = new URL(target).origin;
assert.match(origin, /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const out = resolve(outArg);
await mkdir(out);
const temp = await mkdtemp(join(tmpdir(), 'recorder-library-profile-'));
const makeAudio = (frequency, name) => {
  const file = join(temp, name);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + frequency + ':duration=5', '-c:a', 'aac', file]);
  return file;
};
const laterFile = makeAudio(451, 'Field notes.m4a');
const earlierFile = makeAudio(853, 'Customer call.m4a');
const digest = data => createHash('sha256').update(data).digest('hex');
const result = { status: 'FAIL', target, widths: [], externalRequests: [] };
const view = (width, height) => ({ width, height });
const start = () => chromium.launchPersistentContext(join(temp, 'profile'), { channel: 'chrome', acceptDownloads: true });
let context;
async function prepare(ctx, page) {
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => { throw error; });
  await ctx.route('**/*', async route => {
    const request = route.request();
    if (request.url().startsWith(origin + '/') && ['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.continue();
    if (request.url().startsWith('blob:') || request.url().startsWith('data:')) return route.continue();
    result.externalRequests.push(request.method() + ' ' + new URL(request.url()).origin);
    return route.abort();
  });
  await page.addInitScript(() => {
    const AudioElement = window.Audio;
    window.fixtureAudio = [];
    window.Audio = class extends AudioElement {
      constructor(...args) { super(...args); window.fixtureAudio.push(this); }
    };
  });
}
const button = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' });
const fieldNotes = p => button(p, /^Field notes\.m4a/);
const customerCall = p => button(p, /^Customer call\.m4a/);
const detail = p => p.getByTestId('recorder-web-detail');
async function settle(p) {
  await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
const media = p => p.evaluate(() => window.fixtureAudio.filter(audio => !audio.paused).length);
const measured = async locator => { const bounds = await locator.boundingBox(); assert.ok(bounds); return bounds; };
async function openLibrary(p, width) {
  if (width < 768) await button(p, 'Menu').click();
  await button(p, 'Library').click();
  await p.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  if (width < 768) await p.waitForFunction(() => document.activeElement?.matches('main[aria-label="Library"]'));
}
async function noOverflow(p, width) {
  assert.equal(await p.evaluate(() => {
    const main = document.querySelector('.recorder-web-main');
    const detail = document.querySelector('.recorder-detail-shell');
    return Math.max(document.documentElement.scrollWidth, main.scrollWidth) <= innerWidth &&
      (!detail || detail.scrollWidth <= detail.clientWidth);
  }), true, 'horizontal scroll at ' + width + ' CSS pixels');
}
try {
  context = await start();
  let page = context.pages()[0];
  await prepare(context, page);
  await page.setViewportSize(view(1440, 860));
  await page.goto(target);
  await openLibrary(page, 1440);
  await page.getByRole('heading', { name: 'No recordings yet' }).waitFor();
  await page.screenshot({ path: join(out, '1440-empty.png'), animations: 'disabled' });
  await button(page, 'Record audio').click();
  await button(page, 'Start recording').waitFor();
  await openLibrary(page, 1440);
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Import audio').click();
  await (await chooser).setFiles([]);
  assert.equal(await page.getByTestId('recorder-library-row').count(), 0);
  assert.equal(await page.getByText(/Import cancelled/).count(), 0);
  const pick = async file => {
    const chooser = page.waitForEvent('filechooser');
    await button(page, 'Import audio').click();
    await (await chooser).setFiles(file);
  };
  await pick({ name: 'invalid.m4a', mimeType: 'audio/mp4', buffer: Buffer.from('unplayable') });
  await page.getByText('Choose a playable audio-only M4A file.').waitFor();
  await pick(earlierFile);
  await page.getByText('Audio imported to this device.').waitFor();
  assert.match(await customerCall(page).getAttribute('aria-label'), /Imported, Duration 00:00:05$/);
  assert.doesNotMatch(await customerCall(page).getAttribute('aria-label'), /Recorded at/);
  await customerCall(page).click();
  assert.match(await page.locator('.recorder-detail-meta').innerText(), /^Imported .* · On this device$/);
  await button(page, 'Back to Library').click();
  await detail(page).waitFor({ state: 'hidden' });
  result.import = 'real file picker, quiet cancel, local invalid-file error, valid M4A import and truthful provenance';

  // Give the same real Library indexed records with distinguishable original audio and a timestamp tie.
  // The browser uses the actual app store and adapters; no UI/service stubs are needed.
  await page.evaluate(async ({ later, earlier }) => {
    const db = await new Promise((ok, fail) => {
      const request = indexedDB.open('innosage.audio-recorder', 1);
      request.onsuccess = () => ok(request.result);
      request.onerror = () => fail(request.error);
    });
    const done = new Promise((ok, fail) => {
      const tx = db.transaction('files', 'readwrite');
      tx.oncomplete = ok;
      tx.onerror = () => fail(tx.error);
      const store = tx.objectStore('files');
      store.clear();
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      yesterday.setHours(16, 10, 0, 0);
      const ending = yesterday.getTime();
      const morning = new Date(ending);
      morning.setHours(9, 15);
      const now = new Date();
      now.setHours(18, 0, 0, 0);
      function row(ts, id, label, bytes) {
        const name = 'Recording-' + ts + '-' + id + '.m4a';
        store.add({ name, label, recordedAt: ts, durationMillis: 5000, content: new Blob([new Uint8Array(bytes)], { type: 'audio/mp4' }) }, name);
        return name;
      }
      for (let i = 0; i < 17; i++) row(now.getTime() - 360000 * i, 'fixture-' + i, 'Earlier fixture ' + i + '.m4a', earlier);
      const latest = row(ending, 'field-test', 'Field notes.m4a', later);
      row(ending, 'tie-test', 'Same second.m4a', earlier);
      row(morning.getTime(), 'customer-test', 'Customer call.m4a', earlier);
      store.add({ name: latest + '.original.txt', content: 'Local transcript from yesterday. End of fixture.' }, latest + '.original.txt');
    });
    await done;
    db.close();
  }, { later: [...await readFile(laterFile)], earlier: [...await readFile(earlierFile)] });
  await page.reload();
  await page.setViewportSize(view(2560, 1080));
  await openLibrary(page, 2560);
  const list = page.locator('.recorder-library-list');
  const field = fieldNotes(page);
  await field.waitFor();
  const startList = await measured(list);
  await page.screenshot({ path: join(out, '2560-list.png'), animations: 'disabled' });
  await field.scrollIntoViewIfNeeded();
  const startRow = await measured(field);
  assert.equal(Math.round(startList.x), 328);
  assert.equal(Math.round(startList.width), 920);
  await field.focus();
  await page.keyboard.press('Enter');
  await detail(page).waitFor();
  await page.getByText('Local transcript from yesterday. End of fixture.').waitFor();
  assert.equal(await media(page), 0, 'opening a recording is not playback consent');
  assert.equal(await field.getAttribute('aria-current'), 'true');
  assert.deepEqual(await measured(list), startList);
  assert.deepEqual(await measured(field), startRow);
  await button(page, /^Play Field notes/).click();
  await page.waitForFunction(() => window.fixtureAudio.some(audio => !audio.paused && audio.currentTime > 0.2));
  await customerCall(page).click();
  await page.getByRole('heading', { name: 'Customer call.m4a' }).waitFor();
  assert.equal(await media(page), 0, 'changing selection stops the previously playing file');
  await page.getByRole('heading', { name: 'No transcript yet' }).waitFor();
  await page.screenshot({ path: join(out, '2560-selected.png'), animations: 'disabled' });
  await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true }));
  const download = page.waitForEvent('download');
  await button(page, 'Share original').click();
  const saved = await download;
  assert.equal(saved.suggestedFilename(), 'Customer call.m4a');
  assert.equal(digest(await readFile(await saved.path())), digest(await readFile(earlierFile)));
  result.original = { file: saved.suggestedFilename(), sha256: digest(await readFile(earlierFile)) };

  // A supported native picker is simulated, with actual data and trusted click usage.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }) => {
      window.fixtureShare = { activation: navigator.userActivation.isActive, file: files[0].name, bytes: [...new Uint8Array(await files[0].arrayBuffer())] };
      throw new DOMException('User cancelled', 'AbortError');
    } });
  });
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await button(page, 'Share original').click();
  await page.waitForFunction(() => window.fixtureShare != null);
  const share = await page.evaluate(() => window.fixtureShare);
  assert.equal(share.activation, true);
  assert.equal(share.file, 'Customer call.m4a');
  assert.equal(digest(Buffer.from(share.bytes)), result.original.sha256);
  assert.equal(downloads, 0, 'cancel does not fall back to download');
  assert.equal(await page.getByText(/Could not open sharing/).count(), 0);
  result.shareCancellation = 'simulated native-picker cancellation; no upload, automatic download or error';
  await page.getByRole('tab', { name: 'Summary' }).click();
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: async () => {
    throw new DOMException('Sharing rejected', 'NotAllowedError');
  } }));
  await button(page, 'Share original').click();
  await page.getByText('Could not open sharing. Download the audio instead.').waitFor();
  assert.equal(downloads, 0, 'failure requires an explicit download action');
  const fallbackDownload = page.waitForEvent('download');
  await button(page, 'Download audio').click();
  const fallback = await fallbackDownload;
  assert.equal(fallback.suggestedFilename(), result.original.file);
  assert.equal(digest(await readFile(await fallback.path())), result.original.sha256);
  result.shareFallback = 'explicit byte-identical audio download remains available on Summary after failed sharing';
  await page.goBack();
  await detail(page).waitFor({ state: 'hidden' });
  assert.equal(await customerCall(page).evaluate(row => row === document.activeElement), true);
  assert.deepEqual(await measured(list), startList);

  for (const width of [2560, 1920, 1440, 1024, 390, 320]) {
    await page.setViewportSize(view(width, width > 1024 ? 860 : 720));
    await noOverflow(page, width);
    const row = fieldNotes(page);
    await row.scrollIntoViewIfNeeded();
    const scroll = page.getByTestId('web-library-scroll');
    const y = await scroll.evaluate(element => element.scrollTop);
    await row.focus();
    await page.keyboard.press('Enter');
    await detail(page).waitFor();
    await page.getByText('Local transcript from yesterday. End of fixture.').waitFor();
    await settle(page);
    assert.equal(await page.locator('.recorder-library-list').isVisible(), width >= 1880);
    assert.ok((await measured(detail(page))).width <= 638);
    await noOverflow(page, width);
    if ([1920, 1440, 390, 320].includes(width)) await page.screenshot({ path: join(out, width + '-selected.png'), animations: 'disabled' });
    await button(page, 'Back to Library').click();
    await detail(page).waitFor({ state: 'hidden' });
    assert.equal(await row.evaluate(node => node === document.activeElement), true);
    assert.equal(await scroll.evaluate((element, before) => Math.abs(element.scrollTop - before) < 2, y), true);
    result.widths.push(width);
  }

  await page.setViewportSize(view(390, 844));
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await settle(page);
  assert.equal(await page.locator('.recorder-compact-bar:visible').count(), 1);
  assert.equal(await page.locator('.recorder-compact-bar:visible').evaluate(node => getComputedStyle(node).borderBlockEndWidth), '0px');
  await page.screenshot({ path: join(out, '390-dark-list.png'), animations: 'disabled' });
  const menu = button(page, 'Menu');
  await menu.click();
  const dialog = page.getByRole('dialog', { name: 'Workspace menu' });
  await dialog.waitFor();
  assert.equal(await dialog.evaluate(node => getComputedStyle(node).animationName), 'none');
  assert.equal(await button(page, 'Close menu').evaluate(node => node === document.activeElement), true);
  await page.screenshot({ path: join(out, '390-dark-drawer.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Menu');
  await menu.click();
  await page.mouse.click(350, 180);
  await dialog.waitFor({ state: 'hidden' });
  await menu.click();
  await button(page, 'Settings').click();
  await page.waitForFunction(() => document.activeElement?.matches('main[aria-label="Settings"]'));
  await openLibrary(page, 390);
  await customerCall(page).click();
  await page.getByRole('heading', { name: 'No transcript yet' }).waitFor();
  await button(page, 'Send audio and transcribe').scrollIntoViewIfNeeded();
  await noOverflow(page, 390);
  await page.screenshot({ path: join(out, '390-dark-consent.png'), animations: 'disabled' });
  result.drawer = 'Esc, outside click, focus restoration, focus on accepted destination, reduced motion';

  await page.evaluate(async bytes => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('innosage.audio-recorder', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      const name = 'Recording-' + Date.now() + '-copied-video-fixture.m4a';
      transaction.objectStore('files').add({
        name, label: 'Copied interview.mov', recordedAt: null, durationMillis: 5000,
        content: new Blob([new Uint8Array(bytes)], { type: 'audio/mp4' }),
      }, name);
    });
    db.close();
  }, [...await readFile(earlierFile)]);
  const about = new URL('about/index.html', target).href;
  await page.goto(about);
  await page.goto(target);
  await openLibrary(page, 390);
  await button(page, /^Copied interview\.mov/).click();
  await button(page, 'Share extracted audio').waitFor();
  await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true }));
  const extractedDownload = page.waitForEvent('download');
  await button(page, 'Share extracted audio').click();
  const extractedAudio = await extractedDownload;
  assert.equal(extractedAudio.suggestedFilename(), 'Copied interview.m4a');
  assert.equal(digest(await readFile(await extractedAudio.path())), result.original.sha256);
  result.extractedCopy = 'imported video copy shares the stored audio, labelled and downloaded as M4A';
  await page.reload();
  await page.waitForFunction(() => !history.state?.recorderLibraryDetail);
  await detail(page).waitFor({ state: 'hidden' });
  await page.goBack();
  assert.equal(page.url(), about);
  result.reloadHistory = 'reload leaves no dead Back step before About Recorder';

  await context.close();
  context = await start();
  page = context.pages()[0];
  await prepare(context, page);
  await page.setViewportSize(view(1440, 860));
  await page.goto(target);
  await openLibrary(page, 1440);
  await context.setOffline(true);
  await fieldNotes(page).click();
  await page.getByText('Local transcript from yesterday. End of fixture.').waitFor();
  await button(page, /^Play Field notes/).click();
  await page.waitForFunction(() => window.fixtureAudio.some(audio => !audio.paused && audio.currentTime > 0.2));
  assert.deepEqual(result.externalRequests, []);
  result.restart = 'fresh Chrome process with same test profile; Library, offline audio and stored transcript reopen without service requests';
  result.status = 'PASS';
} catch (error) {
  result.error = String(error);
  const page = context?.pages()[0];
  await page?.screenshot({ path: join(out, 'failed.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  await writeFile(join(out, 'result.json'), JSON.stringify(result, null, 2));
  await context?.close();
  await rm(temp, { recursive: true, force: true });
}

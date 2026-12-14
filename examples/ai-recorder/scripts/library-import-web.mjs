import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open as openFile, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { noPlayableSamples, unreadablePayload } from './fixtures/library-import.mjs';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

// Exercise the real startup export with controlled storage failures and autoplay restrictions.
const [directory, out] = process.argv.slice(2);
const audio = await readFile(new URL('./fixtures/recorder-test-tone.m4a', import.meta.url));
const digest = createHash('sha256').update(audio).digest('hex');
const server = await serveExport(directory);
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({viewport: {width: 1440, height: 900}, serviceWorkers: 'block'});
  const outbound = [];
  await context.route(/^https?:/, route => {
    if (new URL(route.request().url()).origin === new URL(server.url).origin) return route.continue();
    outbound.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined });
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.muted && !this.isConnected && window.probeMode) {
        window.probeAttempts = (window.probeAttempts || 0) + 1;
        if (window.probeMode === 'hold') {
          this.preload = 'none';
          return new Promise(() => {});
        }
        return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
      }
      return play.call(this);
    };
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      const request = add.call(this, value, key);
      if (window.failImport && this.name === 'files' && value.content instanceof Blob && /^Import-/.test(key)) {
        window.failImport = false;
        this.transaction.abort();
      }
      if (window.cancelAt && this.name === 'files' && /^Import-/.test(key)) {
        // Exercise the real UI at the last abortable request and at the
        // first irrevocable point, before the application sees completion.
        const [target, event] = window.cancelAt === 'before' ? [request, 'success'] : [this.transaction, 'complete'];
        target.addEventListener(event, () => {
          const button = [...document.querySelectorAll('button, [role="button"]')]
            .find(el => (el.getAttribute('aria-label') ?? el.textContent) === 'Cancel import');
          if (button) { window.cancelAt = undefined; button.click(); }
        }, { once: true });
      }
      return request;
    };
  });
  const page = await context.newPage();
  let choosers = 0;
  page.on('filechooser', () => choosers++);
  const button = name => page.getByRole('button', { name, exact: true });
  const action = button('Import audio');
  await page.goto(server.url);
  page.setDefaultTimeout(10000);
  await button('Library').click();
  await action.waitFor();
  assert.equal(await action.count(), 1);
  assert.equal(await action.evaluate(element => element.tagName), 'BUTTON');
  assert.equal(await action.isEnabled(), true);
  const open = page.waitForEvent('filechooser');
  await action.focus();
  await page.keyboard.press('Enter');
  const first = await open;
  await page.keyboard.press('Enter');
  // Simulate the browser's cancel notification on the actual pending input.
  await first.element().dispatchEvent('cancel');
  await action.waitFor();
  assert.equal(choosers, 1);
  const choose = async file => {
    const next = page.waitForEvent('filechooser');
    await action.click();
    await (await next).setFiles(file);
  };
  const select = (name, buffer, mimeType = 'audio/mp4') => choose({name, mimeType, buffer});
  async function saved(active = page) {
    return active.evaluate(async () => {
      const db = await new Promise(resolve => { const req = indexedDB.open('innosage.audio-recorder'); req.onsuccess = () => resolve(req.result); });
      try {
        const rows = await new Promise(resolve => {const req = db.transaction('files').objectStore('files').getAll(); req.onsuccess = () => resolve(req.result);});
        return Promise.all(rows.map(async ({name, content, label, subtitleOffsetMs, subtitleVideoDurationMs}) => ({name, label, subtitleOffsetMs, subtitleVideoDurationMs, value: content instanceof Blob
          ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await content.arrayBuffer())), b => b.toString(16).padStart(2,'0')).join('') : content})));
      } finally { db.close(); }
    });
  }
  assert.deepEqual(await saved(), []);
  await select('Bad.m4a', Buffer.from('not an audio file'));
  await page.getByText('Choose a playable audio-only M4A file.', {exact:true}).waitFor();
  assert.deepEqual(await saved(), []);
  await select('Forged.m4a', noPlayableSamples(audio));
  await page.getByText('Choose a playable audio-only M4A file.', {exact:true}).waitFor();
  assert.deepEqual(await saved(), []);
  await select('DamagedPackets.m4a', unreadablePayload(audio));
  await action.waitFor();
  await page.getByText('Choose a playable audio-only M4A file.', {exact:true}).waitFor();
  assert.deepEqual(await saved(), []);
  const label = 'Library tone.m4a';
  await page.evaluate(() => { window.cancelAt = 'before'; });
  await select(label, audio);
  await action.waitFor();
  assert.equal(await page.evaluate(() => window.cancelAt), undefined);
  assert.deepEqual(await saved(), []);
  await page.evaluate(() => { window.failImport = true; });
  await select(label, audio);
  await page.getByText('Could not import the audio. Check available storage and try again.', {exact:true}).waitFor();
  assert.deepEqual(await saved(), []);
  await page.evaluate(() => { window.probeMode = 'deny'; });
  await select('BlockedDamaged.m4a', unreadablePayload(audio));
  await page.getByText('Choose a playable audio-only M4A file.', {exact:true}).waitFor({timeout: 16000});
  assert.deepEqual(await saved(), []);
  await page.evaluate(() => { window.cancelAt = 'after'; });
  await select(label, audio);
  await page.getByRole('button', {name: /^Library tone/}).waitFor({timeout: 16000});
  assert.equal(await page.evaluate(() => window.cancelAt), undefined);
  assert.equal(await page.evaluate(() => window.probeAttempts), 2);
  await page.evaluate(() => { window.probeMode = undefined; });
  const rows = await saved();
  assert.equal(rows.length, 1);
  const id = rows.find(row => row.value === digest)?.name;
  assert.match(id, /^Import-.+\.m4a$/);
  assert.equal(rows[0].label, label);
  await page.screenshot({path:join(out, 'library-web.png')});
  // Opening an existing recording locks its detail while Import is busy.
  // The user must still be able to cancel without an extra recording.
  await page.setViewportSize({width: 2000, height: 1000});
  await page.getByRole('button', {name: /^Library tone/}).click();
  await button('Play ' + label).waitFor();
  await page.evaluate(() => { window.probeMode = 'hold'; });
  await select('Cancel.m4a', audio);
  await page.waitForFunction(() => window.probeAttempts === 3);
  await button('Cancel import').click();
  await action.waitFor();
  assert.deepEqual(await saved(), rows);
  await page.evaluate(() => { window.probeMode = undefined; });
  await button('Back to Library').click();
  await page.setViewportSize({width: 1440, height: 900});
  async function stages() {
    return page.evaluate(async () => {
      const db = await new Promise(resolve => { const req = indexedDB.open('innosage.audio-recorder'); req.onsuccess = () => resolve(req.result); });
      try {
        const keys = await new Promise(resolve => {
          const req = db.transaction('settings').objectStore('settings').getAllKeys();
          req.onsuccess = () => resolve(req.result);
        });
        return keys.filter(key => String(key).startsWith('recorder:import-stage:'));
      } finally { db.close(); }
    });
  }
  // Closing a tab without running finally must not leave blobs behind.
  // Another tab in the middle of its own import must retain its blobs.
  const tones = await readFile(new URL('../test-fixtures/subtitles/three-tones.mov', import.meta.url));
  const held = await context.newPage();
  await held.goto(server.url);
  await held.getByRole('button', { name: 'Library', exact: true }).click();
  await held.evaluate(() => { window.probeMode = 'hold'; });
  const picker = held.waitForEvent('filechooser');
  await held.getByRole('button', { name: 'Import audio' }).click();
  await (await picker).setFiles({ name: 'Held.mov', mimeType: 'video/quicktime', buffer: tones });
  await held.waitForFunction(() => window.probeAttempts === 1);
  const active = await stages();
  assert.ok(active.length > 0);
  await page.evaluate(() => { window.cancelAt = 'before'; });
  await select('Cancel.mov', tones, 'video/quicktime');
  await action.waitFor();
  assert.equal(await page.evaluate(() => window.cancelAt), undefined);
  assert.deepEqual(await stages(), active);
  assert.deepEqual(await saved(), rows);
  await held.close();
  assert.deepEqual(await stages(), active);
  for (const [name, type, offset, duration] of [
    ['three-tones.mov', 'video/quicktime', 1936, 6000],
    ['fragmented-short-header.mp4', 'video/mp4', 0, 2021],
  ]) {
    await select(name, await readFile(new URL('../test-fixtures/subtitles/' + name, import.meta.url)), type);
    await page.getByRole('button', {name: new RegExp('^' + name)}).waitFor();
    const stored = (await saved()).find(row => row.label === name);
    assert.equal(stored.subtitleOffsetMs, offset);
    assert.equal(stored.subtitleVideoDurationMs, duration);
    assert.deepEqual(await stages(), []);
  }
  // A real, sparse picker file exercises the Blob adapter beyond the former
  // 256 MiB limit without checking in or allocating hundreds of MiB.
  const largePath = join(out, 'large-tones.mov');
  const large = await openFile(largePath, 'wx');
  try {
    const mov = await readFile(new URL('../test-fixtures/subtitles/three-tones.mov', import.meta.url));
    const gap = 320 * 1024 * 1024;
    const header = Buffer.alloc(8);
    header.writeUInt32BE(gap);
    header.write('free', 4);
    await large.writeFile(Buffer.concat([mov, header]));
    await large.truncate(mov.length + gap);
    await page.evaluate(() => { window.failImport = true; });
    await choose(largePath);
    await page.getByText('Could not import the audio. Check available storage and try again.', {exact:true}).waitFor();
    assert.equal((await saved()).length, 3);
    await choose(largePath);
    await page.getByRole('button', {name: /^large-tones/}).waitFor();
  } finally {
    await large.close();
    await unlink(largePath);
  }
  const withMovies = await saved();
  assert.equal(withMovies.length, 4);
  const storedMovie = withMovies.find(row => row.label === 'large-tones.mov');
  assert.equal(storedMovie.subtitleOffsetMs, 1936);
  assert.equal(storedMovie.subtitleVideoDurationMs, 6000);
  assert.deepEqual(withMovies.find(row => row.name === id), rows[0]);
  await page.close();
  const cold = await context.newPage();
  cold.setDefaultTimeout(10000);
  // Deliver the immutable app shell from loopback. All external requests are
  // blocked throughout, then disable networking for local Library playback.
  await cold.goto(server.url);
  await cold.getByRole('button', {name:'Library', exact:true}).waitFor();
  await context.setOffline(true);
  await cold.getByRole('button', {name:'Library', exact:true}).click();
  await cold.getByRole('button', {name: /^Library tone/}).click();
  await cold.getByRole('button', {name:'Play ' + label, exact:true}).click();
  await cold.getByRole('button', {name:'Pause ' + label, exact:true}).waitFor();
  await cold.waitForFunction(() => {
    const range = document.querySelector('input[type=range]');
    return range && range.valueAsNumber > 0;
  });
  assert.deepEqual(await saved(cold), withMovies);
  assert.deepEqual(outbound, []);
  await writeFile(join(out,'library-web.json'), JSON.stringify({id, sha256:digest, chooserCount:choosers,
    artifact:server.artifact.sha256, browser:browser.version(), autoplayDenied:true, cancelWithDetail:true, cases:['cancel','repeat','malformed','forged','damaged','save-failure','retry','offline-playback', 'mov', 'mp4', 'large-mov-retry',
      'cancel-before-commit', 'cancel-after-commit', 'active-tab-preserved', 'abandoned-stage-recovery']}));
} finally { await browser.close(); await server.close(); }

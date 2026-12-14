// Opt-in mounted regression: node scripts/library-import-long-web.mjs dist-web
// Requires Chrome, ffmpeg and ffprobe. Uses synthetic media and no provider.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

function movie(directory, name, hours) {
  // Only encode eight seconds; repeat the encoded packets in an ordinary MP4.
  const seed = join(directory, 'seed-' + name);
  const file = join(directory, name);
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-threads', '1', ...args]);
  ffmpeg('-f', 'lavfi', '-i', 'color=black:size=96x96:rate=1/8:duration=8',
    '-f', 'lavfi', '-i', hours === 1 ? 'sine=frequency=440:sample_rate=48000:duration=8' : 'anullsrc=r=48000:cl=mono:d=8',
    '-c:v', 'libx264', '-threads:v', '1', '-c:a', 'aac', '-threads:a', '1', '-b:a', '128k', '-t', '8', seed);
  // This regression asserts packet-copy identity and bitrate. Do not let
  // ffmpeg add a priming trim: edited movies require local PCM rendering
  // and are covered separately by library-import-edits-web.mjs.
  ffmpeg('-stream_loop', '-1', '-i', seed, '-c', 'copy', '-t', String(hours * 3600), '-use_editlist', '0', file);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a',
    '-show_entries', 'stream=duration,nb_frames:format=duration', '-of', 'json', file]));
  return { file, duration: Math.round(probe.format.duration * 1000),
    audio: Math.round(probe.streams[0].duration * 1000), packets: Number(probe.streams[0].nb_frames) };
}

async function inspect(page) {
  return page.evaluate(async () => {
    const request = op => new Promise((ok, fail) => { op.onsuccess = () => ok(op.result); op.onerror = () => fail(op.error); });
    const db = await request(indexedDB.open('innosage.audio-recorder'));
    try {
      const keys = await request(db.transaction('settings').objectStore('settings').getAllKeys());
      const stale = keys.filter(key => String(key).startsWith('recorder:import-stage:'));
      const files = await request(db.transaction('files').objectStore('files').getAll());
      const rows = [];
      for (const { name, label, content, durationMillis, subtitleVideoDurationMs } of files) {
        let mdat = 0, packets = 0;
        for (let at = 0; at + 8 <= content.size;) {
          const head = new DataView(await content.slice(at, at + 16).arrayBuffer());
          const extended = head.getUint32(0) === 1;
          const length = extended ? Number(head.getBigUint64(8)) : head.getUint32(0);
          if (length < 8 || at + length > content.size) throw new Error('Invalid MP4 box');
          if (head.getUint32(4) === 0x6d646174) mdat = length - (extended ? 16 : 8);
          if (head.getUint32(4) === 0x6d6f6f76) {
            const view = new DataView(await content.slice(at, at + length).arrayBuffer());
            for (let i = 4; i + 16 <= length; i++) {
              if (view.getUint32(i) === 0x7374737a) { packets = view.getUint32(i + 12); break; } // stsz
            }
          }
          at += length;
        }
        rows.push({ name, label, bytes: content.size, durationMillis, subtitleVideoDurationMs, mdat, packets });
      }
      return { stale, rows };
    } finally { db.close(); }
  });
}

async function check(server, profile, fixture, name, hours) {
  let context, page;
  const outbound = [], errors = [];
  const worker = 'https://api-staging.draft.innosage.co/api/transcriptions/identity';
  let configure = hours === 5;
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome', args: ['--mute-audio'], viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
    });
    await context.route(/^https?:/, route => {
      const req = route.request();
      if (req.url().startsWith(server.url) && req.method() === 'GET') return route.continue();
      // Stub only the Settings button's profile verification in a fresh context.
      if (configure && req.url() === worker && req.method() === 'GET') {
        configure = false;
        return route.fulfill({ json: { success: true, accountScope: 'a'.repeat(64) } });
      }
      outbound.push(req.method() + ' ' + req.url());
      return route.abort();
    });
    page = context.pages()[0];
    page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true });
      // These fixtures have < 12 MiB of contiguous sample metadata. A whole
      // movie or long AAC buffer must not be needed, even on share or submit.
      const read = Blob.prototype.arrayBuffer;
      window.maxRead = 0;
      Blob.prototype.arrayBuffer = function () {
        window.maxRead = Math.max(window.maxRead, this.size);
        return read.call(this);
      };
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value, key) {
        if (this.name === 'settings' && String(key).startsWith('recorder:import-stage:') &&
            window.failWrite && --window.failWrite === 0) throw new DOMException('Full', 'QuotaExceededError');
        return add.call(this, value, key);
      };
    });
    await page.goto(server.url);
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const pick = async () => {
    const chooser = page.waitForEvent('filechooser');
    await button('Import audio').click();
    await (await chooser).setFiles(fixture.file);
    await button('Import audio').waitFor({ timeout: 300_000 });
  };
  async function download() {
    const event = page.waitForEvent('download');
    await button('Share extracted audio').click();
    const audio = await event;
    assert.equal(audio.suggestedFilename(), name.replace(/mp4$/, 'm4a'));
    const path = await audio.path();
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(path)) {
      bytes += chunk.length;
      hash.update(chunk);
    }
    const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error',
      '-show_entries', 'stream=codec_name,duration,nb_frames', '-of', 'json', path]));
    assert.equal(info.streams.length, 1);
    assert.equal(info.streams[0].codec_name, 'aac');
    assert.ok(Math.abs(info.streams[0].duration * 1000 - fixture.audio) <= 100);
    assert.ok(Math.abs(info.streams[0].nb_frames - fixture.packets) <= 1);
    return { bytes, sha256: hash.digest('hex') };
  }
  try {
    await launch();
    if (configure) {
      await button('Settings').click();
      await page.getByRole('button', { name: /Transcription service.*Staging/i }).click();
      await page.getByLabel(/Staging.*Pro API key/i).fill('controlled-fixture-test-key');
      await button('Verify and save key').click();
      await page.getByText('Pro transcription access verified and saved.', { exact: true }).waitFor();
      await page.getByRole('button', { name: /Back to settings/i }).click();
      assert.equal(configure, false);
    }
    await button('Library').click();
    if (hours === 1) {
      await page.evaluate(() => { window.failWrite = 2; });
      await pick();
      await page.getByText(/Check available storage/).waitFor();
      assert.deepEqual(await inspect(page), { rows: [], stale: [] });
    }
    await pick();
    const saved = await inspect(page);
    assert.deepEqual(saved.stale, []);
    assert.equal(saved.rows.length, 1);
    const row = saved.rows[0];
    assert.equal(row.label, name);
    assert.ok(Math.abs(row.subtitleVideoDurationMs - fixture.duration) <= 5);
    assert.ok(Math.abs(row.durationMillis - fixture.audio) <= 100);
    assert.ok(Math.abs(row.packets - fixture.packets) <= 1);
    if (hours === 1) assert.ok(row.mdat > 48 * 1024 * 1024);
    else assert.ok(row.packets > 800_000 && row.mdat < 48 * 1024 * 1024);
    const open = () => page.getByRole('button', { name: new RegExp('^' + name) }).click();
    await open();
    await button('Send audio and transcribe').click();
    await page.getByText(hours === 1 ? /larger than the Free limit of 50 MB/ : /longer than the Pro limit of 4 hours/).waitFor();
    assert.deepEqual(await inspect(page), saved);
    const exported = await download();
    assert.equal(exported.bytes, row.bytes);
    const maxRead = await page.evaluate(() => window.maxRead);
    assert.ok(maxRead < 12 * 1024 * 1024);

    // A File backed by a deleted temporary path may look fine until Chrome
    // restarts. Reuse only the disk profile and origin, not the live process.
    await context.close();
    await launch();
    await button('Library').waitFor();
    await context.setOffline(true);
    await button('Library').click();
    await open();
    await button('Play ' + name).click();
    await button('Pause ' + name).waitFor();
    await page.waitForFunction(() => document.querySelector('input[type=range]')?.valueAsNumber > 0);
    assert.deepEqual(await inspect(page), saved);
    assert.deepEqual(await download(), exported);
    assert.ok(await page.evaluate(() => window.maxRead) < 12 * 1024 * 1024);
    assert.deepEqual(errors, []);
    assert.deepEqual(outbound, []);
    console.log(JSON.stringify({ artifact: server.artifact.sha256, version: context.browser().version(), hours, row, exported, maxRead, outbound }));
  } finally { await context?.close(); }
}

const server = await serveExport(process.argv[2]);
const temp = await mkdtemp(join(tmpdir(), 'recorder-long-'));
try {
  for (const hours of [1, 5]) {
    const name = 'Long-' + hours + 'h.mp4';
    const fixture = movie(temp, name, hours);
    await check(server, join(temp, 'chrome-' + hours), fixture, name, hours);
  }
} finally {
  await server.close();
  await rm(temp, { recursive: true, force: true });
}

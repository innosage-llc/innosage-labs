// Run against a local release export. Each case owns a persistent profile,
// closes the browser and reopens that same profile at the same origin.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';

const [, , url, out, ...cases] = process.argv;
const previous = process.env.RECORDER_PREVIOUS_EXPORT;
assert(['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
await mkdir(out);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const rows = page => page.getByTestId('recorder-library-row');
const ranges = page => button(page, /–.* · .* · (Untranscribed|Transcript)$/);
const clip = n => 'Recording-' + (1720000000000 + 86400000 * n) + '-take' + n + '.m4a';
const other = clip(0);
const audio = [];
for (const [i, hz] of [215, 413, 789, 964].entries()) {
  const file = join(out, i + '.m4a');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'sine=f=' + hz + ':sample_rate=48000:duration=' + (i === 1 ? 2.4 : 1.65), '-c:a', 'aac', '-b:a', '96k', file]);
  audio.push(await readFile(file, 'base64'));
}
execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', join(out, '1.m4a'), '-i', join(out, '2.m4a'),
  '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1', '-c:a', 'aac', join(out, 'all.m4a')]);
const combined = await readFile(join(out, 'all.m4a'), 'base64');

function setup() {
  window.library = () => new Promise((resolve, reject) => {
    const r = indexedDB.open('innosage.audio-recorder');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  window.saved = async () => {
    const db = await window.library();
    const r = db.transaction('files').objectStore('files').getAll();
    db.close();
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  };
  const put = IDBObjectStore.prototype.put;
  const add = IDBObjectStore.prototype.add;
  const erase = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function (key) {
    const request = erase.call(this, key);
    if (window.abortDiscard && typeof key === 'string' && key.endsWith('.pending-session')) {
      window.abortDiscard = false;
      request.addEventListener('success', () => this.transaction.abort());
    }
    return request;
  };
  // Fail the real transaction after it has queued earlier writes. Do not
  // replace Audio, suppress URL cleanup or touch the user's input devices.
  IDBObjectStore.prototype.put = function (row, ...args) {
    const request = put.call(this, row, ...args);
    if (window.abortPublish && row.joined && !row.pending) {
      window.abortPublish = false;
      this.transaction.abort();
    }
    return request;
  };
  IDBObjectStore.prototype.add = function (row, ...args) {
    const request = add.call(this, row, ...args);
    if (window.abortStage && row.pending) {
      window.abortStage = false;
      this.transaction.abort();
    }
    return request;
  };
  // Retain the patched object for WebKit's lifetime, including during GC.
  window.devices = navigator.mediaDevices;
  const input = async ({ video }) => {
    const { ctx, destination, canvas } = window.fixture;
    await ctx.resume();
    const tracks = [destination.stream.getAudioTracks()[0].clone()];
    if (video) tracks.push(canvas.captureStream(12).getVideoTracks()[0]);
    return new MediaStream(tracks);
  };
  Object.defineProperties(window.devices, {
    getUserMedia: { value: input },
    getDisplayMedia: { value: () => input({ video: true }) },
  });
  Object.defineProperty(navigator, 'canShare', { value: () => false });
}

async function seed(page, legacy, joined) {
  await page.waitForFunction(async () => (await indexedDB.databases()).some(x => x.name === 'innosage.audio-recorder'));
  await page.evaluate(async ({ ids, audio, combined, legacy, joined }) => {
    const db = await window.library();
    const tx = db.transaction('files', 'readwrite');
    const files = tx.objectStore('files');
    const add = row => files.add(row, row.name);
    const blob = value => new Blob([Uint8Array.from(atob(value), x => x.charCodeAt(0))], { type: 'audio/mp4' });
    const item = i => ({ name: ids[i], content: blob(audio[i]), recordedAt: +ids[i].split('-')[1],
      durationMillis: i === 1 ? 2400 : 1650 });
    add({ ...item(0), label: 'Untouched' });
    if (legacy) {
      const owner = { ...item(1), label: 'Prior meeting',
        pending: { expected: ids[joined ? 2 : 1], take: item(joined ? 3 : 2) } };
      if (joined) {
        owner.timeline = { mode: 'audio', takes: [1, 2].map(i => ({
          id: ids[i], recordedAt: item(i).recordedAt, durationMs: item(i).durationMillis,
        })) };
        owner.joined = { content: blob(combined) };
        owner.durationMillis = 4050;
        add({ ...item(2), parent: ids[1] });
      }
      add(owner);
      add({ name: ids[1] + '.revision.txt', content: 'Saved revision.' });
      add({ name: ids[1] + '.original.txt', content: 'Original words.' });
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    db.close();
  }, { ids: audio.map((_, i) => clip(i)), audio, legacy, joined, combined });
}

async function capture(page, tone, fault) {
  await page.evaluate(({ tone, fault }) => {
    const ctx = new AudioContext();
    const oscillator = ctx.createOscillator();
    oscillator.frequency.value = tone;
    const destination = ctx.createMediaStreamDestination();
    oscillator.connect(destination);
    oscillator.start();
    const canvas = document.createElement('canvas');
    canvas.getContext('2d').fillRect(0, 0, 100, 100);
    window.fixture = { ctx, oscillator, destination, canvas };
    window.abortPublish = fault === 'publish';
    window.abortStage = fault === 'stage';
  }, { tone, fault });
  await page.waitForTimeout(250);
  await button(page, 'Start recording').click();
  const stop = button(page, 'Stop and save recording');
  await stop.waitFor();
  await page.waitForTimeout(1350);
  await stop.click();
  if (fault) await page.waitForFunction(() => !window.abortStage && !window.abortPublish);
  await page.evaluate(() => window.fixture.ctx.close());
}

async function open(page) {
  await page.reload();
  await button(page, 'Library').click();
  await rows(page).nth(1).waitFor();
  assert.equal(await rows(page).count(), 2);
  await rows(page).first().click();
  await button(page, 'More recording actions').waitFor();
}
async function append(page, tone, fault) {
  await button(page, 'More recording actions').click();
  await page.getByText('Continue recording', { exact: true }).press('Enter');
  await capture(page, tone, fault);
  if (fault !== 'stage') await button(page, 'More recording actions').waitFor();
}

async function inspect(page, other) {
  return page.evaluate(async other => {
    const data = await window.saved();
    const byId = new Map(data.map(row => [row.name, row]));
    const owner = data.find(row => !row.parent && row.name !== other && row.content instanceof Blob);
    const published = byId.get(owner?.name + '.joined-sessions') ?? owner;
    const pending = byId.get(owner?.name + '.pending-session')?.pending ?? owner?.pending;
    const ids = published?.timeline?.takes.map(t => t.id) ?? (owner ? [owner.name] : []);
    const media = data.filter(row => row.content instanceof Blob);
    if (pending?.take.content) media.push(pending.take);
    if (published?.joined) media.push({ name: 'joined-' + ids.length, content: published.joined.content });
    const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      n => n.toString(16).padStart(2, '0')).join('');
    const details = {};
    for (const { name, content } of media) {
      const src = URL.createObjectURL(content);
      const player = new Audio();
      let timer;
      try {
        const digest = await hash(await content.arrayBuffer());
        const urlDigest = await hash(await (await fetch(src)).arrayBuffer());
        if (digest !== urlDigest) throw new Error('Read mismatch for ' + name);
        player.muted = true;
        player.src = src;
        await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Playback stalled ' + name)), 6000);
          player.onerror = () => reject(new Error('Media error ' + player.error?.code + ' for ' + name));
          player.ontimeupdate = () => { if (player.currentTime > .04) resolve(); };
          player.play().catch(reject);
        });
        details[name] = { digest, size: content.size, played: player.currentTime };
      } finally {
        clearTimeout(timer);
        player.pause();
        player.removeAttribute('src');
        player.load();
        URL.revokeObjectURL(src);
      }
    }
    return { ids, owner: owner?.name, pending: pending?.take.name, details, keys: [...byId.keys()],
      children: media.filter(r => r.parent === owner?.name && r.parent).map(r => r.name),
      revision: byId.get(owner?.name + '.revision.txt')?.content };
  }, other);
}

async function run(engine, mode) {
  const name = engine.name() + '-' + mode;
  const profile = await mkdtemp(join(process.env.BUILD_SCRATCH_DIR || tmpdir(), 'recorder-test-'));
  const legacy = /^(legacy|joined)/.test(mode);
  const joined = mode.startsWith('joined');
  const discard = mode.endsWith('discard');
  const control = mode === 'control';
  const upgrade = mode === 'upgrade';
  let uploads = 0;
  const errors = [];
  const evidence = {};
  const sources = new Map(audio.map((data, i) => [clip(i), sha(Buffer.from(data, 'base64'))]));
  let context, page, original, pending;
  let count = joined ? 2 : 1;
  async function launch(old = false) {
    context = await engine.launchPersistentContext(profile, { headless: true,
      ...(engine === chromium ? { channel: 'chrome' } : {}), viewport: { width: 1432, height: 940 } });
    await context.addInitScript(setup);
    page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request();
      const u = new URL(request.url());
      if (u.origin === new URL(url).origin) {
        if (old && u.protocol === 'http:') return route.fulfill({ path: join(previous, u.pathname === '/' ? 'index.html' : u.pathname) });
        return route.continue();
      }
      if (!u.pathname.includes('/recorder/v1/')) return route.abort();
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, x-identify-speakers' };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (u.pathname.endsWith('/guests')) return route.fulfill({ headers, json: {
        token: 'test-guest-'.padEnd(45, 'x'), environment: 'staging' } });
      if (request.method() === 'PUT') uploads++;
      return route.fulfill({ headers, json: { state: 'COMPLETED',
        transcript: '[00:00.200 - 00:00.800] Synthetic follow-up.' } });
    });
    await page.goto(url);
    await button(page, 'Library').waitFor();
  }
  async function check(stage, waiting = false) {
    console.log(name, stage);
    const result = await inspect(page, other);
    evidence[stage] = result;
    await writeFile(join(out, name + '.json'), JSON.stringify(evidence, null, 2));
    const { ids, owner, details, children } = result;
    original ??= owner;
    assert.equal(owner, original);
    assert.equal(ids.length, count);
    assert.equal(ids[0], original);
    if (legacy) assert.equal(result.revision, 'Saved revision.');
    if (waiting) pending ??= result.pending;
    assert.equal(result.pending, waiting ? pending : undefined);
    if (waiting) assert(pending && !ids.includes(pending));
    assert.equal(result.keys.includes(owner + '.pending-session'), waiting && !legacy);
    const expected = [...ids, other];
    if (waiting) expected.push(pending);
    if (count > 1) expected.push('joined-' + count);
    assert.deepEqual(Object.keys(details).sort(), expected.sort());
    const staged = waiting && !legacy ? [pending] : [];
    assert.deepEqual(children.sort(), [...ids.slice(1), ...staged].sort());
    for (const [id, media] of Object.entries(details)) {
      assert(media.size > 200 && media.played > .04);
      if (!sources.has(id)) sources.set(id, media.digest);
      assert.equal(media.digest, sources.get(id), id);
    }
    assert.equal(new Set(ids.map(id => sources.get(id))).size, count);
    return result;
  }
  async function play() {
    await button(page, /^Play /).first().click();
    await button(page, /^Pause /).first().click();
    assert.equal(await button(page, 'Retry playback').count(), 0);
  }
  async function saved() {
    await page.getByText(new RegExp('Session ' + count + ' of ' + count)).first().waitFor();
  }
  try {
    await launch(upgrade);
    if (!legacy) {
      await capture(page, 413);
      await page.waitForFunction(async () => (await window.saved()).some(row => row.content instanceof Blob));
    }
    await seed(page, legacy, joined);
    if (upgrade) {
      await check('main');
      await context.close();
      await launch();
    }
    await open(page);
    if (!legacy) {
      await check('original');
      if (upgrade) {
        await append(page, 568, 'stage');
        await open(page);
        await check('stage-rollback');
      }
      await append(page, 789, 'publish');
      await button(page, 'Retry saving session').waitFor();
    }
    await check('pending', true);
    await open(page);
    await button(page, 'Retry saving session').waitFor();
    if (!control) {
      await button(page, discard ? 'Discard this attempt' : 'Retry saving session').click();
      await button(page, 'Retry saving session').waitFor({ state: 'detached' });
      if (!discard) { count++; await saved(); }
    }
    await play();
    const result = await check('action', control);
    assert.equal(result.ids.includes(pending), !discard && !control);
    await open(page);
    await play();
    await check('reload', control);
    await context.close();
    await launch();
    await open(page);
    await play();
    await check('cold', control);
    if (!control) {
      await append(page, 1063);
      count++;
      await saved();
      await play();
      const { ids } = await check('append');
      if (upgrade) {
        // The last good render and both prior sources must outlive a later
        // interrupted discard, including after closing the page.
        pending = undefined;
        await append(page, 1271, 'publish');
        await button(page, 'Retry saving session').waitFor();
        await check('pending-again', true);
        await page.evaluate(() => { window.abortDiscard = true; });
        await button(page, 'Discard this attempt').click();
        await page.waitForFunction(() => !window.abortDiscard);
        await open(page);
        await check('discard-rollback', true);
        await button(page, 'Discard this attempt').click();
        await button(page, 'Retry saving session').waitFor({ state: 'detached' });
        await play();
        await check('discard-after-append');
      }
      await open(page);
      await page.getByRole('tab', { name: 'Markers' }).click();
      await button(page, /^Add marker at /).click();
      await button(page, /^Seek to marker at /).waitFor();
      await page.getByRole('tab', { name: 'Transcript' }).click();
      // WebKit's Playwright transport omits Blob request bodies. Inspect the
      // exact File passed to fetch, with all outgoing requests still stubbed.
      await page.evaluate(() => {
        const send = window.fetch;
        window.fetch = (input, options) => {
          if (options?.method === 'PUT') window.upload = options.body;
          return send(input, options);
        };
      });
      const selected = upgrade ? [0, 1, ids.length - 1] : [ids.length - 1];
      for (const index of selected) {
        await ranges(page).nth(index).click();
        await button(page, 'Send audio and transcribe').click();
        await button(page, 'Seek to 00:00.200').first().waitFor();
        const bytes = await page.evaluate(async () => ({
          id: window.upload.name, data: [...new Uint8Array(await window.upload.arrayBuffer())],
        }));
        assert.equal(bytes.id, ids[index]);
        assert.equal(sha(Buffer.from(bytes.data)), sources.get(bytes.id));
        (evidence.transcribed ??= []).push(bytes.id);
      }
      assert.equal(uploads, selected.length);
      await open(page);
      await play();
      await check('metadata');
    }
    await button(page, 'More recording actions').click();
    await button(page, 'Recording info').press('Enter');
    page.once('dialog', dialog => dialog.accept());
    await button(page, /^Delete recording /).click();
    await rows(page).first().waitFor();
    await context.close();
    await launch();
    const remaining = await inspect(page, other);
    assert.deepEqual(remaining.keys, [other]);
    assert.equal(remaining.details[other].digest, sources.get(other));
    evidence.deleted = remaining;
    await writeFile(join(out, name + '.json'), JSON.stringify(evidence, null, 2));
    assert.deepEqual(errors, []);
    console.log(name, 'PASS');
  } catch (error) {
    console.error(name, (await page?.locator('body').innerText().catch(() => ''))?.slice(-750));
    throw error;
  } finally {
    await context?.close();
    await rm(profile, { force: true, recursive: true });
  }
}

const modes = cases.length ? cases : ['discard', 'retry', 'control', 'legacy-discard', 'legacy-retry',
  'joined-discard', 'joined-retry', ...(previous ? ['upgrade'] : [])];
for (const engine of [webkit, chromium]) for (const mode of modes) await run(engine, mode);

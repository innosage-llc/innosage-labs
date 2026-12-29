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
const other = clip(1).replace('-take1.', '-take10.');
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
    if (sessionStorage.getItem('fail-upgrade') && row.parent && row.name.startsWith(row.parent + '.session.')) {
      request.addEventListener('success', () => this.transaction.abort());
    }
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
  Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true });
}

// Inject distinct original MP4 views only into the isolated synthetic
// fixture, then use the app's own retry path to render the combined item.
async function videoInputs(mode, name) {
  const views = mode === 'session-camera' ? ['camera'] : ['camera', 'screen'];
  return Promise.all([1, 2].map(async i => {
    const result = {};
    for (const view of views) {
      const file = join(out, name + '-' + view + '-' + i + '.mp4');
      // Distinct starts and endings per source. An intentional black camera
      // pause occupies the middle third while the screen continues changing.
      const colors = view === 'screen'
        ? (i === 1 ? ['yellow', 'cyan', 'white'] : ['lime', 'magenta', 'orange'])
        : (i === 1 ? ['red', 'black', 'lime'] : ['blue', 'black', 'yellow']);
      const span = i === 1 ? 2.4 : 1.65;
      const paint = (color, from) =>
        ",drawbox=w=iw:h=ih:c=" + color + ":t=fill:enable='gte(t," + from + ")'";
      const movie = 'color=c=' + colors[0] + ':s=192x108:r=20:d=' + span
        + paint(colors[1], span / 3) + paint(colors[2], span * 2 / 3);
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', movie,
        '-i', join(out, i + '.m4a'), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-threads', '1',
        '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-shortest', file]);
      result[view] = await readFile(file, 'base64');
    }
    return result;
  }));
}

async function seed(page, legacy, joined, separate, videos) {
  await page.waitForFunction(async () => (await indexedDB.databases()).some(x => x.name === 'innosage.audio-recorder'));
  await page.evaluate(async ({ ids, audio, combined, legacy, joined, separate, videos }) => {
    const db = await window.library();
    const tx = db.transaction(['files', 'settings'], 'readwrite');
    const files = tx.objectStore('files');
    const add = row => files.add(row, row.name);
    const blob = value => new Blob([Uint8Array.from(atob(value), x => x.charCodeAt(0))], { type: 'audio/mp4' });
    const item = i => ({ name: ids[i], content: blob(audio[i]),
      ...(videos && i ? { videos: Object.fromEntries(Object.entries(videos[i - 1])
        .map(([key, data]) => [key, new Blob([blob(data)], { type: 'video/mp4' })])) } : {}), recordedAt: +ids[i].split('-')[1],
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
      if (separate) {
        // Earlier private previews used top-level IDs for a committed child,
        // its documents and the staged media pointed to by the pending key.
        add({ name: ids[1] + '.joined-sessions', timeline: owner.timeline, joined: owner.joined, durationMillis: 4050 });
        add({ name: ids[1] + '.pending-session', pending: { expected: ids[2], take: { name: ids[3] } } });
        add({ ...item(3), parent: ids[1] });
        add({ name: ids[2] + '.revision.txt', content: 'Second revision.' });
        delete owner.timeline;
        delete owner.joined;
        delete owner.pending;
        owner.durationMillis = 2400;
        const orphan = ids[3].replace('-take3.', '-orphan.');
        add({ ...item(3), name: orphan, parent: ids[3].replace('-take3.', '-removed.') });
        add({ name: orphan + '.revision.txt', content: 'Old child.' });
        const settings = tx.objectStore('settings');
        settings.put('synthetic', 'value:transcription.' + orphan);
        settings.put('synthetic', 'value:pro.session.' + ids[2] + '.fixture');
        settings.put('other', 'value:pro.session.' + ids[0] + '.fixture');
      }
      add(owner);
      add({ name: ids[1] + '.revision.txt', content: 'Saved revision.' });
      add({ name: ids[1] + '.original.txt', content: 'Original words.' });
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    db.close();
  }, { ids: audio.map((_, i) => i ? clip(i) : other), audio, legacy, joined, combined, separate, videos });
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
    const db = await window.library();
    const request = db.transaction('settings').objectStore('settings').getAllKeys();
    db.close();
    const settings = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const byId = new Map(data.map(row => [row.name, row]));
    const owner = data.find(row => !row.parent && row.name !== other && row.content instanceof Blob);
    const published = byId.get(owner?.name + '.joined-sessions') ?? owner;
    const pending = byId.get(owner?.name + '.pending-session')?.pending ?? owner?.pending;
    const ids = published?.timeline?.takes.map(t => t.id) ?? (owner ? [owner.name] : []);
    const media = data.filter(row => row.content instanceof Blob).map(row => {
      if (!row.parent) return row;
      const prefix = row.parent + '.session.';
      if (!row.name.startsWith(prefix)) throw new Error('Session outside owner deletion range.');
      return { ...row, name: row.name.slice(prefix.length) };
    });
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
    return { ids, settings, owner: owner?.name, pending: pending?.take.name, details, keys: [...byId.keys()],
      children: media.filter(r => r.parent === owner?.name && r.parent).map(r => r.name),
      revision: byId.get(owner?.name + '.revision.txt')?.content };
  }, other);
}

// Compare both synthetic tones on decoded PCM, independent of file labels.
function measureTones(bytes, second = 911) {
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'], { input: bytes });
  const count = 24000;
  assert(pcm.length >= count * 2);
  const start = Math.floor((pcm.length / 2 - count) / 2);
  return [413, second].map(hz => {
    let a = 0, b = 0;
    for (let n = 0; n < count; n++) {
      const angle = 2 * Math.PI * n * hz / 48000;
      const sample = pcm.readInt16LE((start + n) * 2) / 32768;
      a += sample * Math.cos(angle);
      b += sample * Math.sin(angle);
    }
    return Math.hypot(a, b) / count;
  });
}

// Decode each presentation sample independently of the app. The last view
// may end slightly before its audio, so compare with its final sample there.
function verifyFrames(files, movie, view) {
  const decode = input => execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf', 'scale=4:4',
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input });
  const samples = decode(movie);
  const times = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'frame=best_effort_timestamp_time', '-of', 'json', 'pipe:0'], { input: movie })).frames
    .map(frame => Math.round(Number(frame.best_effort_timestamp_time) * 1000));
  assert.equal(samples.length, times.length * 48);
  const frames = files.filter(([key]) => key.startsWith(view + '-') && key.endsWith('.jpg'));
  assert.equal(frames.length, 3);
  const values = frames.map(([key, jpeg], index) => {
    const [hours, minutes, seconds, ms] = key.slice(view.length + 1, -4).split('-').map(Number);
    const time = ((hours * 60 + minutes) * 60 + seconds) * 1000 + ms;
    const sample = times.findLastIndex(t => t <= time);
    assert(sample >= 0);
    if (index === 0) assert.equal(time, 0);
    if (index === 2) assert.equal(sample, times.length - 1);
    const expected = [...samples.subarray(sample * 48, sample * 48 + 3)];
    const actual = [...decode(jpeg).subarray(0, 3)];
    assert(actual.every((v, k) => Math.abs(v - expected[k]) < 35), JSON.stringify({ key, expected, actual }));
    assert.equal(actual.every(v => v < 12), view === 'camera' && index === 1);
    return { time, sample: times[sample], expected, actual };
  });
  assert.notDeepEqual(values[0].expected, values[2].expected);
  return values;
}

async function addFrames(page, views) {
  const slider = page.getByRole('slider', { name: 'Frame position', exact: true });
  for (const view of views) {
    const end = Number(await slider.getAttribute('max'));
    for (const at of [0, end / 2, end]) {
      // A range input normalizes fractions such as 1.5999999999999999.
      // Native input events avoid strict string comparisons by fill().
      await slider.evaluate((element, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      }, at);
      await button(page, 'Add ' + view + ' frame').click();
      await button(page, 'Remove frame').waitFor();
      await button(page, 'Back').click();
    }
  }
}

async function run(engine, mode) {
  const name = engine.name() + '-' + mode;
  const profile = await mkdtemp(join(process.env.BUILD_SCRATCH_DIR || tmpdir(), 'recorder-test-'));
  const guard = mode.startsWith('guard-');
  const videos = ['session-camera', 'session-paired'].includes(mode) ? await videoInputs(mode, name) : undefined;
  const separate = mode.startsWith('separate');
  const legacy = /^(legacy|joined|separate)/.test(mode);
  const joined = mode.startsWith('joined') || separate;
  const discard = mode.endsWith('discard');
  const control = mode === 'control';
  const upgrade = mode === 'upgrade';
  let uploads = 0;
  const errors = [];
  const evidence = {};
  const sources = new Map(audio.map((data, i) => [i ? clip(i) : other, sha(Buffer.from(data, 'base64'))]));
  let context, page, original, pending;
  let count = joined ? 2 : 1;
  async function launch(old = false) {
    context = await engine.launchPersistentContext(profile, { headless: true,
      ...(engine === chromium ? { channel: 'chrome' } : {}), viewport: { width: 1432, height: 940 } });
    await context.addInitScript(setup);
    if (guard || (mode.startsWith('session-') && !mode.endsWith('-notify'))) await context.addInitScript(() => { window.BroadcastChannel = undefined; });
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
    if (separate) {
      assert(![...result.keys, ...result.settings].some(k => k.includes('-orphan.')));
      assert(result.keys.includes(owner + '.session.' + clip(2) + '.revision.txt'));
      assert(result.settings.includes('value:pro.session.' + owner + '.session.pro.session.' + clip(2) + '.fixture'));
      assert(!result.settings.includes('value:pro.session.' + clip(2) + '.fixture'));
    }
    if (waiting) pending ??= result.pending;
    assert.equal(result.pending, waiting ? pending : undefined);
    if (waiting) assert(pending && !ids.includes(pending));
    assert.equal(result.keys.includes(owner + '.pending-session'), waiting && (!legacy || separate));
    const expected = [...ids, other];
    if (waiting) expected.push(pending);
    if (count > 1) expected.push('joined-' + count);
    assert.deepEqual(Object.keys(details).sort(), expected.sort());
    const staged = waiting && (!legacy || separate) ? [pending] : [];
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
  async function sessionTransfer() {
    if (videos) await button(page, 'Retry saving session').click();
    else await append(page, 911);
    count++;
    await saved();
    const { ids, details } = await check('joined');
    const [owner, child] = ids;
    const second = owner + '.session.' + child;
    await page.evaluate(async keys => {
      const db = await window.library();
      const tx = db.transaction('files', 'readwrite');
      keys.forEach((key, i) => {
        const label = i ? 'Bravo' : 'Alpha';
        const save = (suffix, content) => {
          const name = key + suffix;
          tx.objectStore('files').put({ name, content }, name);
        };
        save('.original.txt', '[00:00.100 - 00:00.700] ' + label + ' spoken.');
        save('.revision.txt', label + ' edited.');
      });
      db.close();
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    }, [owner, second]);
    await open(page);
    await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }));
    const download = async label => {
      const [file] = await Promise.all([page.waitForEvent('download'), button(page, label).click()]);
      return file.path();
    };
    if (videos) {
      const both = 'screen' in videos[0];
      const whole = await download(both ? 'Download both' : 'Download video');
      const expected = await page.evaluate(async () => {
        const views = (await window.saved()).find(row => row.joined)?.joined.videos;
        return Promise.all(Object.values(views).filter(Boolean).map(async view => {
          const hash = await crypto.subtle.digest('SHA-256', await view.arrayBuffer());
          return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
        }));
      });
      const actual = both ? execFileSync('unzip', ['-Z1', whole], { encoding: 'utf8' }).trim().split('\n')
        .map(key => sha(execFileSync('unzip', ['-p', whole, key]))) : [sha(await readFile(whole))];
      assert.deepEqual(actual.sort(), expected.sort());
      evidence.whole = actual;
    } else {
      const whole = await download('Share recording');
      assert.equal(sha(await readFile(whole)), details['joined-2'].digest);
    }
    await page.evaluate(() => {
      window.shares = [];
      Object.defineProperties(navigator, {
        canShare: { configurable: true, value: () => true },
        share: { value: async ({ files }) => window.shares.push(files) },
      });
    });
    async function select(i) {
      await ranges(page).nth(i).click();
      await page.getByText(new RegExp('Session ' + (i + 1) + ' of ' + count)).first().waitFor();
      await button(page, 'More recording actions').click();
      await page.getByText('Send this session to AI', { exact: true }).press('Enter');
      await button(page, 'Download files').waitFor();
      await page.waitForTimeout(450);
      assert(await button(page, 'Share files').isVisible());
      if (videos) await page.getByRole('switch', { name: 'Audio', exact: true }).last().press('Space');
      await page.getByRole('switch', { name: 'Saved revision', exact: true }).last().press('Space');
    }
    const downloads = [];
    page.on('download', file => downloads.push(file.suggestedFilename()));
    if (mode === 'session-send' || videos) {
      for (const [i, id] of ids.entries()) {
        await select(i);
        if (videos) await addFrames(page, Object.keys(videos[i]));
        await button(page, 'Share files').click();
        await page.waitForFunction(n => window.shares.length === n, i + 1);
        const shared = await page.evaluate(async () => Promise.all(window.shares.at(-1).map(async file => {
          const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
          return [file.name, Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('')];
        })));
        const zip = await download('Download files');
        const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n');
        const media = names.find(n => /^audio\.(m4a|webm|ogg)$/.test(n));
        assert(media);
        const views = Object.entries(videos?.[i] ?? {});
        names.sort();
        const frames = {};
        assert.equal(names.filter(n => n.endsWith('.jpg')).length, views.length * 3);
        assert.deepEqual(names.filter(n => !n.endsWith('.jpg')), [media, 'meeting.txt', 'revision.txt', 'subtitles.srt',
          ...views.map(([key]) => key + '.mp4')].sort());
        const files = names.map(key => [key, execFileSync('unzip', ['-p', zip, key])]);
        assert.deepEqual(shared.sort(), files.map(([key, bytes]) => [key, sha(bytes)]));
        for (const [key, data] of views) {
          const bytes = files.find(([name]) => name === key + '.mp4')[1];
          assert.equal(sha(bytes), sha(Buffer.from(data, 'base64')));
          frames[key] = verifyFrames(files, bytes, key);
        }
        for (const [, bytes] of files.filter(([key]) => /\.(txt|srt)$/.test(key))) {
          assert.match(bytes.toString(), i ? /Bravo/ : /Alpha/);
          assert.doesNotMatch(bytes.toString(), i ? /Alpha/ : /Bravo/);
        }
        const original = files[0][1];
        assert.equal(sha(original), details[id].digest);
        const signal = measureTones(original, videos ? 789 : 911);
        assert(signal[i] > .03 && signal[1 - i] < signal[i] / 8, JSON.stringify(signal));
        evidence['session' + (i + 1)] = { shared, signal, frames };
        await button(page, 'Close').click();
      }
      assert.equal(downloads.length, 2);
      await check('afterShare');
    } else {
      await select(mode === 'session-delete-first' ? 0 : 1);
      if (mode === 'session-missing') {
        // Queue deletion of only the child after selection but before the
        // final native handoff. A still-playable joined render is insufficient.
        await page.evaluate(async key => {
          const db = await window.library();
          Object.defineProperty(navigator, 'canShare', { value: () => {
            db.transaction('files', 'readwrite').objectStore('files').delete(key);
            db.close();
            return true;
          } });
        }, second);
        await button(page, 'Share files').click();
        await page.waitForFunction(async key => !(await window.saved()).some(r => r.name === key), second);
      } else {
        // Change the owner while the chooser is open or a real ZIP read is in flight.
        const peer = await context.newPage();
        await peer.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
          ? route.continue() : route.abort());
        await peer.goto(url);
        await button(peer, 'Library').click();
        await rows(peer).first().click();
        const changing = mode.startsWith('session-append');
        const sharing = mode.includes('-share');
        if (!changing) {
          await button(peer, 'More recording actions').click();
          await button(peer, 'Recording info').press('Enter');
        }
        if (!sharing) await page.evaluate(() => {
          const stream = Blob.prototype.stream;
          Blob.prototype.stream = function () {
            const result = stream.call(this);
            if (!this.name?.startsWith('audio.')) return result;
            Blob.prototype.stream = stream;
            const reader = result.getReader();
            result.getReader = () => ({
              read: async () => {
                if (!window.resumeZip) await new Promise(resolve => { window.resumeZip = resolve; });
                const part = await reader.read();
                if (part.done) window.zipEnded = true;
                return part;
              },
              releaseLock: () => reader.releaseLock(),
            });
            return result;
          };
        });
        if (!sharing) {
          await button(page, 'Download files').click();
          await page.waitForFunction(() => !!window.resumeZip);
        }
        if (changing) {
          await append(peer, 1063);
          count++;
          await peer.getByText(/Session 3 of 3/).first().waitFor();
        } else {
          peer.once('dialog', d => d.accept());
          await button(peer, /^Delete recording /).click();
          await rows(peer).first().waitFor();
        }
        if (sharing) {
          // The menu was opened on generation two. A new generation must
          // invalidate a Web Share handoff even if the owner still exists.
          await button(page, 'Share files').evaluateAll(nodes => nodes[0]?.click());
        } else {
          await page.evaluate(() => window.resumeZip());
          await page.waitForFunction(() => window.zipEnded);
        }
      }
      await button(page, 'Download files').waitFor({ state: 'detached' });
      await page.waitForTimeout(500);
      assert.deepEqual(downloads, []);
      assert.equal(await page.evaluate(() => window.shares.length), 0);
      const left = await inspect(page, other);
      evidence.blocked = { downloads: [...downloads], shares: await page.evaluate(() => window.shares.length), left };
      if (mode.startsWith('session-delete')) assert.deepEqual(left.keys, [other]);
      else if (mode.startsWith('session-append')) {
        assert.deepEqual(left.ids.slice(0, 2), ids);
        assert.equal(left.ids.length, 3);
        await open(page);
        await select(1);
        const zip = await download('Download files');
        const bytes = execFileSync('unzip', ['-p', zip, 'audio.*']);
        assert.equal(sha(bytes), details[child].digest);
        evidence.reopened = sha(bytes);
      } else {
        assert.equal(left.details[owner].digest, details[owner].digest);
        assert.equal(left.details['joined-2'].digest, details['joined-2'].digest);
      }
      assert.equal(left.details[other].digest, sources.get(other));
    }
    assert.deepEqual(errors, []);
    assert.equal(uploads, 0);
    await writeFile(join(out, name + '.json'), JSON.stringify(evidence, null, 2));
    console.log(name, 'PASS');
  }

  async function staleDetail() {
    const single = mode.includes('single');
    const target = mode.split('-').at(-1);
    const details = await check('live');
    const share = button(page, single ? 'Share original' : 'Share recording');
    const playButton = button(page, /^Play /).first();
    await page.evaluate(() => {
      window.played = [];
      window.released = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (!this.muted) window.played.push(this);
        return play.call(this);
      };
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    });
    await playButton.click();
    await page.waitForFunction(() => window.played.some(p => p.currentTime > .05));
    await button(page, /^Pause /).first().click();
    const [download] = await Promise.all([page.waitForEvent('download'), share.click()]);
    assert.equal(sha(await readFile(await download.path())), details.details[single ? original : 'joined-2'].digest);
    // A transient storage error must not fall through to the already-loaded URL.
    const downloads = [];
    page.on('download', file => downloads.push(file.suggestedFilename()));
    await page.evaluate(() => {
      const read = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        const result = read.call(this, key);
        if (String(key).endsWith('.joined-sessions')) {
          IDBObjectStore.prototype.get = read;
          this.transaction.abort();
        }
        return result;
      };
    });
    await share.click();
    await page.getByText(/Could not check browser storage/).first().waitFor();
    assert.deepEqual(downloads, []);
    await play();
    const originalUrl = await page.evaluate(() => window.played[0].src);
    if (target === 'markdown') {
      await ranges(page).first().click();
      await button(page, 'Share transcript').click();
      await button(page, 'Download Markdown').waitFor();
    }
    if (target === 'playing') {
      await playButton.click();
      await button(page, /^Pause /).first().waitFor();
    }
    const attempts = await page.evaluate(() => {
      Object.defineProperties(navigator, {
        canShare: { value: () => true },
        share: { value: async () => window.released.push('shared') },
      });
      return window.played.length;
    });
    const deleting = await context.newPage();
    await deleting.goto(url);
    await button(deleting, 'Library').click();
    await rows(deleting).first().click();
    await button(deleting, 'More recording actions').click();
    await button(deleting, 'Recording info').press('Enter');
    deleting.once('dialog', d => d.accept());
    await button(deleting, /^Delete recording /).click();
    await rows(deleting).first().waitFor();
    const stale = target === 'play' ? playButton : target === 'markdown' ? button(page, 'Download Markdown') : share;
    // Do not rely on focus, a reload or a notification from the deleting tab.
    if (target !== 'playing') await stale.evaluateAll(nodes => nodes[0]?.click());
    await rows(page).first().waitFor();
    await page.waitForFunction(() => window.played.every(p => p.paused && !p.hasAttribute('src')));
    const result = await page.evaluate(async url => ({
      playAttempts: window.played.length, shares: window.released, revoked: !await fetch(url).then(r => r.ok, () => false),
    }), originalUrl);
    assert.deepEqual(result, { playAttempts: attempts, shares: [], revoked: true });
    assert.deepEqual(downloads, []);
    assert.equal(await share.count(), 0);
    const left = await inspect(page, other);
    assert.deepEqual(left.keys, [other]);
    assert.equal(left.details[other].digest, sources.get(other));
    assert.deepEqual(errors, []);
    await writeFile(join(out, name + '.json'), JSON.stringify({ ...evidence, target, result, downloads, left }, null, 2));
    console.log(name, 'PASS');
  }

  async function damagedPreview() {
    const removed = discard ? clip(3) : clip(2);
    await page.evaluate(async ({ removed, discard, owner, staged }) => {
      const db = await window.library();
      const tx = db.transaction('files', 'readwrite');
      const files = tx.objectStore('files');
      files.delete(removed);
      if (!discard) {
        files.delete(removed + '.revision.txt');
        files.delete(owner + '.pending-session');
        files.delete(staged);
      }
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
      db.close();
    }, { removed, discard, owner: clip(1), staged: clip(3) });
    for (const stage of ['upgrade', 'cold']) {
      await open(page);
      await play();
      if (discard) {
        await button(page, 'Retry saving session').click();
        await page.getByText(/The pending session is missing/).first().waitFor();
      } else {
        assert(await button(page, /Source unavailable$/).isDisabled());
        await page.getByText(/Session 1 of 2/).first().waitFor();
        await button(page, 'More recording actions').click();
        assert.equal(await page.getByText('Continue recording', { exact: true }).count(), 0);
        await page.keyboard.press('Escape');
        const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Share recording').click()]);
        assert.equal(sha(await readFile(await download.path())), sha(Buffer.from(combined, 'base64')));
        if (stage === 'upgrade') {
          await page.getByRole('tab', { name: 'Markers' }).click();
          await button(page, /^Add marker at /).click();
          await button(page, /^Seek to marker at /).waitFor();
        }
      }
      const snapshot = await inspect(page, other);
      assert.equal(snapshot.pending, discard ? removed : undefined);
      assert(!snapshot.keys.some(key => key.endsWith(removed)));
      assert.equal(snapshot.details[clip(1)].digest, sources.get(clip(1)));
      assert.equal(snapshot.details[other].digest, sources.get(other));
      assert.equal(snapshot.details['joined-2'].digest, sha(Buffer.from(combined, 'base64')));
      if (!discard) assert(snapshot.keys.includes(clip(1) + '.markers.json'));
      evidence[stage] = snapshot;
      if (stage === 'upgrade') { await context.close(); await launch(); }
    }
    if (discard) {
      await button(page, 'Discard this attempt').click();
      await button(page, 'Retry saving session').waitFor({ state: 'detached' });
      await check('cleared');
      await append(page, 1327);
      count++;
      await saved();
      await context.close(); await launch(); await open(page);
      const preserved = await check('continued');
      assert(!preserved.ids.includes(removed));
    }
    assert.deepEqual(errors, []);
    await writeFile(join(out, name + '.json'), JSON.stringify(evidence, null, 2));
    console.log(name, 'PASS');
  }

  async function deleteFromMain() {
    // Keep the old app loaded before the candidate stages any media. Both
    // pages must share the same origin, IndexedDB and browser process.
    const old = await context.newPage();
    await old.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin !== new URL(url).origin) return route.abort();
      if (u.protocol === 'blob:') return route.continue();
      return route.fulfill({ path: join(previous, u.pathname === '/' ? 'index.html' : u.pathname) });
    });
    await old.goto(url);
    await button(old, 'Library').click();
    await rows(old).first().click();
    await button(old, 'More recording actions').waitFor();
    const published = mode === 'main-delete-published';
    const race = mode === 'main-delete-during-retry';
    if (mode === 'main-delete-combined') {
      await append(page, 911);
      count++;
      await saved();
      await check('first-published');
    }
    await append(page, 1063, published ? undefined : 'publish');
    if (published) {
      count++;
      await saved();
      await ranges(page).last().click();
      await button(page, 'Send audio and transcribe').click();
      await button(page, 'Seek to 00:00.200').waitFor();
    } else await button(page, 'Retry saving session').waitFor();
    const staged = await check('before-delete', !published);
    if (!race) {
      await button(old, 'Back to Library').click();
      await rows(old).nth(1).waitFor();
      assert.equal(await rows(old).count(), 2);
      await rows(old).first().click();
      await button(old, 'More recording actions').waitFor();
    }
    const child = published ? staged.ids.at(-1) : staged.pending;
    const key = original + '.session.' + child;
    assert(staged.keys.includes(key));
    if (published) assert(staged.keys.includes(key + '.original.txt'));
    if (race) {
      // Delay delivery of the successful source read, without keeping its
      // transaction open. The old tab can now delete before publication.
      await page.evaluate(key => {
        const read = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = function (range, ...args) {
          const request = read.call(this, range, ...args);
          if (range?.lower === key && this.transaction.mode === 'readonly') {
            IDBObjectStore.prototype.getAll = read;
            request.addEventListener('success', () => {
              const tx = this.transaction;
              const done = tx.oncomplete;
              tx.oncomplete = event => { window.resumeRetry = () => done.call(tx, event); };
            });
          }
          return request;
        };
      }, key);
      await button(page, 'Retry saving session').click();
      await page.waitForFunction(() => !!window.resumeRetry);
    }
    await button(old, 'More recording actions').click();
    await button(old, 'Recording info').press('Enter');
    old.once('dialog', dialog => dialog.accept());
    await button(old, /^Delete recording /).click();
    await rows(old).nth(1).waitFor({ state: 'detached' });
    async function absent(stage) {
      const result = await inspect(page, other);
      assert.deepEqual(result.keys, [other]);
      assert.deepEqual(Object.keys(result.details), [other]);
      assert.equal(result.details[other].digest, sources.get(other));
      assert(!result.settings.some(key => key.includes(child) || key.includes(original)));
      evidence[stage] = result;
    }
    await absent('immediate');
    if (race) {
      await page.evaluate(() => window.resumeRetry());
      // The encoder may lose its source or the final write transaction may
      // reject the stale owner. Either failure must leave storage unchanged.
      await rows(page).first().waitFor();
      assert.equal(await button(page, 'Retry saving session').count(), 0);
      await absent('stale-retry');
    }
    await page.reload();
    await button(page, 'Library').click();
    await rows(page).first().waitFor();
    await absent('reopened');
    await context.close();
    await launch();
    await absent('restart');
    await writeFile(join(out, name + '.json'), JSON.stringify(evidence, null, 2));
    assert.deepEqual(errors, []);
    console.log(name, 'PASS');
  }
  try {
    await launch(upgrade);
    if (!legacy && !videos) {
      await capture(page, 413);
      await page.waitForFunction(async () => (await window.saved()).some(row => row.content instanceof Blob));
    }
    await seed(page, legacy || !!videos, joined, separate, videos);
    if (videos) {
      await open(page);
      return await sessionTransfer();
    }
    if (mode.startsWith('separate-missing-')) return await damagedPreview();
    if (mode === 'separate-retry') {
      await page.evaluate(() => sessionStorage.setItem('fail-upgrade', '1'));
      await page.reload();
      await button(page, 'Library').click();
      await page.getByText(/Some earlier sessions could not be updated/).waitFor();
      await rows(page).nth(1).waitFor();
      const intact = await page.evaluate(async () => {
        sessionStorage.removeItem('fail-upgrade');
        return (await window.saved()).map(row => row.name);
      });
      for (const id of [clip(2), clip(3), clip(2) + '.revision.txt']) {
        assert(intact.includes(id));
        assert(!intact.includes(clip(1) + '.session.' + id));
      }
      evidence.abortedUpgrade = intact;
    }
    if (upgrade) {
      await check('main');
      await context.close();
      await launch();
    }
    await open(page);
    if (!legacy) {
      await check('original');
      if (mode.startsWith('session-')) return await sessionTransfer();
      if (mode.startsWith('main-delete-')) return await deleteFromMain();
      if (guard) {
        if (!mode.includes('single')) {
          await append(page, 911); count++; await saved();
        }
        if (mode.endsWith('markdown')) {
          await page.evaluate(async name => {
            const db = await window.library();
            const tx = db.transaction('files', 'readwrite');
            const key = name + '.original.txt';
            tx.objectStore('files').put({ name: key, content: 'A saved transcript.' }, key);
            await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
            db.close();
          }, original);
          await open(page);
        }
        return await staleDetail();
      }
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
    if (separate) {
      assert(remaining.settings.includes('value:pro.session.' + other + '.fixture'));
      assert(!remaining.settings.some(k => [1, 2, 3].some(i => k.includes(clip(i)))));
    }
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
  'joined-discard', 'joined-retry', 'separate-discard', 'separate-retry', 'separate-missing-discard', 'separate-missing-published',
  'session-send', 'session-camera', 'session-paired', 'session-missing', 'session-delete-first', 'session-delete',
  'session-append-zip', 'session-append-share', 'session-append-zip-notify', 'session-append-share-notify',
  'guard-single-play', 'guard-single-share', 'guard-joined-play', 'guard-joined-share', 'guard-joined-playing',
  'guard-joined-markdown', ...(previous ? ['upgrade', 'main-delete-published', 'main-delete-pending', 'main-delete-combined', 'main-delete-during-retry'] : [])];
for (const engine of [webkit, chromium]) for (const mode of modes) await run(engine, mode);

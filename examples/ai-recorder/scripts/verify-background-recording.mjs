// Node 24, Chrome, ffmpeg. Run against a loopback export. Chrome's ordinary
// automation defaults disable the timer throttling this regression exercises.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { once } from 'node:events';

const url = new URL(process.argv[2]);
assert(['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol === 'http:');
const profile = await mkdtemp(join(tmpdir(), 'recorder-background-'));
const chrome = process.env.CHROME || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-pipe', '--user-data-dir=' + profile,
  '--no-first-run', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const closed = once(browser, 'close');
let id = 0, buffer = '';
const pending = new Map();
browser.stdio[4].setEncoding('utf8').on('data', chunk => {
  const packets = (buffer + chunk).split('\0');
  buffer = packets.pop();
  for (const packet of packets) {
    const message = JSON.parse(packet);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  }
});
async function call(method, params = {}, sessionId) {
  const response = new Promise(resolve => pending.set(++id, resolve));
  browser.stdio[3].write(JSON.stringify({ method, params, sessionId, id }) + '\0');
  const timer = setTimeout(() => browser.kill(), 15000);
  try {
    const reply = await Promise.race([response, closed.then(() => { throw Error('Chrome exited during ' + method); })]);
    if (reply.error) throw Error(reply.error.message);
    return reply.result;
  } finally { clearTimeout(timer); }
}

function fixtures() {
  const paints = [];
  function source(width, height) {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const track = new MediaStreamTrackGenerator({ kind: 'video' });
    track.getSettings = () => ({ width, height });
    const writer = track.writable.getWriter();
    paints.push(n => {
      if (track.readyState !== 'live' || writer.desiredSize <= 0) return;
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = 'black';
      ctx.fillRect(n % 50 * width / 55, 0, width / 12, height);
      writer.write(new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) }));
    });
    return track;
  }
  let tick = 0;
  window.paint = () => { paints.forEach(draw => draw(tick)); tick++; };
  navigator.mediaDevices.enumerateDevices = async () => [];
  navigator.mediaDevices.getDisplayMedia = async () => new MediaStream([source(960, 540)]);
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext();
    const dest = audio.createMediaStreamDestination();
    const tone = audio.createOscillator();
    tone.connect(dest);
    tone.start();
    window.keepAudio = audio;
    return new MediaStream([source(640, 360), ...dest.stream.getAudioTracks()]);
  };
  const add = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function (value, ...args) {
    if (value.videos) window.saved = value.videos;
    return add.call(this, value, ...args);
  };
}

// A short burst can end between two 30 fps slots. Verify the last picture
// reaches the writer without a timer. A queued input must not reappear
// after the camera goes black.
async function lastPicture() {
  const { framePump } = await import('/recorder-video.worker.js');
  const canvas = new OffscreenCanvas(8, 8);
  const ctx = canvas.getContext('2d');
  const seen = [];
  const writable = new WritableStream({ write(frame) {
    ctx.drawImage(frame, 0, 0);
    seen.push([...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3));
  } });
  const processor = window.MediaStreamTrackProcessor;
  let push;
  window.MediaStreamTrackProcessor = class {
    readable = new ReadableStream({ start(c) {
      push = color => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 8, 8);
        c.enqueue(new VideoFrame(canvas, { timestamp: 0 }));
      };
    } });
  };
  const feed = framePump({ writable }, 8, 8, () => seen.push('error'));
  try {
    const ready = feed.replace({});
    push('red');
    push('blue');
    push('lime');
    await ready;
    await new Promise(r => setTimeout(r, 0));
    if (seen.length !== 3 || seen.at(-1)[1] < 180) return false;
    push('red');
    push('lime');
    await feed.replace();
    await new Promise(r => setTimeout(r, 140));
    const black = frame => Array.isArray(frame) && frame.every(v => v < 8);
    const first = seen.findIndex(black);
    return first >= 3 && seen.slice(first).every(black) && !seen.includes('error');
  } finally { feed.close(); window.MediaStreamTrackProcessor = processor; }
}

let clock;
try {
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  async function evaluate(expression) {
    const reply = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: expression.includes("el?.click") }, sessionId);
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description);
    return reply.result.value;
  }
  async function click(name) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`(() => {
        const el = [...document.querySelectorAll('button')].find(b => !b.disabled &&
          [b.innerText.trim(), b.ariaLabel].includes(${JSON.stringify(name)}));
        el?.click();
        return !!el;
      })()`)) return;
      await wait(100);
    }
    throw Error('Missing ' + name + ' ' + await evaluate('document.body.innerText.slice(-500)'));
  }
  await call('Page.enable', {}, sessionId);
  await call('Page.addScriptToEvaluateOnNewDocument', { source: '(' + fixtures.toString() + ')()' }, sessionId);
  await call('Page.navigate', { url: url.href }, sessionId);
  await click('Screen + camera');
  assert(await evaluate('(' + lastPicture.toString() + ')()'));
  await evaluate("document.querySelector('[role=switch][aria-checked=true]').click()");
  await wait(250);
  clock = setInterval(() => evaluate('window.paint()').catch(() => {}), 33);
  await click('Choose screen');
  await click('Start recording');
  await wait(1500);
  assert.equal(await evaluate('document.visibilityState'), 'visible');
  const other = await call('Target.createTarget', { url: 'about:blank' });
  await call('Target.activateTarget', other);
  await wait(500);
  assert.equal(await evaluate('document.visibilityState'), 'hidden');
  await wait(9000);
  assert.equal(await evaluate('document.visibilityState'), 'hidden');
  await call('Target.activateTarget', { targetId });
  await click('Stop and save recording');
  clearInterval(clock);
  for (let i = 0; i < 60 && !await evaluate('!!window.saved'); i++) await wait(100);
  for (const key of ['screen', 'camera']) {
    const encoded = await evaluate(`new Promise(resolve => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(',').at(-1));
      r.readAsDataURL(window.saved.${key});
    })`);
    // Count moves of the dark bar in the hidden interval, even if a browser
    // duplicates frames or reports a plausible nominal frame rate.
    const rows = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-an', '-ss', '3', '-t', '7',
      '-vf', 'scale=160:1,format=gray', '-enc_time_base', '1:1000000', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { input: Buffer.from(encoded, 'base64') });
    let previous = -1, changes = 0;
    for (let i = 0; i < rows.length; i += 160) {
      const x = rows.subarray(i, i + 160).findIndex(y => y < 80);
      if (x >= 0 && x !== previous) changes++;
      previous = x;
    }
    console.log(key, changes, 'moves over 7 hidden seconds');
    assert(changes >= 7 * 20);
  }
} finally {
  clearInterval(clock);
  browser.kill();
  await closed;
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}

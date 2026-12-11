// Run against a built site: node scripts/verify-browser-meeting.mjs <site-url> <new-output-dir>
// Chrome gets a generated microphone WAV and a real shared tab playing a separate WebRTC audio track.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [, , target, outputArg] = process.argv;
assert.ok(target && outputArg, 'Usage: verify-browser-meeting.mjs <site-url> <new-output-dir>');
const output = resolve(outputArg);
await mkdir(output);
const temp = await mkdtemp(join(tmpdir(), 'recorder-meeting-browser-'));
const profile = join(temp, 'profile');
const micFile = join(temp, 'mic.wav');
const title = 'Recorder synthetic meeting ' + process.pid;
const receipt = { status: 'FAIL', url: target };
const html = '<title>' + title + '</title><button>Join test meeting</button><audio autoplay></audio>';
const server = createServer((_, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const args = ['--auto-select-tab-capture-source-by-title=' + title, '--use-fake-device-for-media-stream',
  '--use-file-for-fake-audio-capture=' + micFile, '--auto-accept-camera-and-microphone-capture', '--allow-loopback-in-peer-connection'];
const openBrowser = () => chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, ignoreDefaultArgs: ['--mute-audio'], args, acceptDownloads: true });
let context;
try {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=431:sample_rate=48000:duration=12', '-ac', '1', micFile]);
  context = await openBrowser();
  receipt.browser = context.browser().version();
  const meeting = await context.newPage();
  const fixtureOrigin = 'http://127.0.0.1:' + server.address().port;
  await context.grantPermissions(['microphone'], { origin: fixtureOrigin });
  await meeting.goto(fixtureOrigin);
  // Use a remote WebRTC receiver in the shared tab, as in a browser-based call.
  await meeting.evaluate(() => {
    document.querySelector('button').onclick = async () => {
      try {
        const audio = new AudioContext();
        await audio.resume();
        const oscillator = audio.createOscillator();
        oscillator.frequency.value = 883;
        const gain = audio.createGain();
        gain.gain.value = 0.22;
        const stream = audio.createMediaStreamDestination();
        oscillator.connect(gain).connect(stream);
        oscillator.start();
        // Authorize the synthetic device on this loopback origin so its two local
        // peers can exchange usable host candidates on machines with multicast disabled.
        const permission = await navigator.mediaDevices.getUserMedia({audio:true});
        permission.getTracks().forEach(t => t.stop());
        const sender = new RTCPeerConnection({ iceServers: [] });
        const receiver = new RTCPeerConnection({ iceServers: [] });
        window.testCall = { audio, oscillator, sender, receiver, stream };
        receiver.ontrack = async event => {
          const player = document.querySelector('audio');
          player.srcObject = new MediaStream([event.track]);
          await player.play();
          window.remotePlaying = true;
        };
        sender.addTrack(stream.stream.getAudioTracks()[0], stream.stream);
        const waiting = new Map([[sender, []], [receiver, []]]);
        async function signal(candidate, peer) {
          if (!candidate) return;
          if (peer.remoteDescription) await peer.addIceCandidate(candidate);
          else waiting.get(peer).push(candidate);
        }
        sender.onicecandidate = e => { void signal(e.candidate, receiver); };
        receiver.onicecandidate = e => { void signal(e.candidate, sender); };
        async function exchange(from, to, description) {
          await from.setLocalDescription(description);
          await to.setRemoteDescription(description);
          for (const candidate of waiting.get(to).splice(0)) await to.addIceCandidate(candidate);
        }
        await exchange(sender, receiver, await sender.createOffer());
        await exchange(receiver, sender, await receiver.createAnswer());
      } catch (e) { window.callFailure = String(e); }
    };
  });
  await meeting.getByRole('button').click();
  await meeting.waitForFunction(() => window.remotePlaying || window.callFailure);
  assert.equal(await meeting.evaluate(() => window.callFailure), undefined);
  await meeting.waitForFunction(() => window.testCall.receiver.connectionState === 'connected' || window.callFailure, undefined, {timeout:18000}).catch(async () => {
    throw new Error('Test call failed to connect: ' + JSON.stringify(await meeting.evaluate(async () => {
      const {sender,receiver} = window.testCall;
      return {sender:sender.connectionState,receiver:receiver.connectionState,tracks:receiver.getReceivers().map(r=>r.track.readyState),
        stats:Array.from((await receiver.getStats()).values()).map(s=>s.type), failure:window.callFailure};
    })));
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    window.captureAudit = { calls: [], tracks: [] };
    for (const name of ['getDisplayMedia', 'getUserMedia']) {
      const original = devices[name].bind(devices);
      devices[name] = async options => {
        window.captureAudit.calls.push({ name, camera: name === 'getUserMedia' && options.video !== false && !!options.video });
        const stream = await original(options).catch(e => {
          window.captureAudit.error = {name:e.name,message:e.message};
          throw e;
        });
        window.captureAudit.tracks.push(...stream.getTracks());
        return stream;
      };
    }
  });
  const uploads = [];
  await page.goto(target);
  const start = page.getByRole('button', { name: 'Start recording', exact: true });
  await start.waitFor();
  await page.getByRole('button', {name:'Library',exact:true}).click();
  await page.getByText('No recordings yet',{exact:true}).waitFor();
  await page.getByRole('button', {name:'Record',exact:true}).click();
  await start.waitFor();
  await page.bringToFront();
  // The public host sends its own page-load checks. Observe every write from
  // before the first capture gesture through recording, saving and download recovery.
  await page.waitForLoadState('networkidle');
  assert.equal(await page.evaluate(() => window.captureAudit.calls.length), 0);
  page.on('request', req => { if (!['HEAD','GET','OPTIONS'].includes(req.method())) uploads.push(req.method()); });
  await start.click();
  const stop = page.getByRole('button', { name: 'Stop and save recording', exact: true });
  await stop.waitFor({ timeout: 20000 });
  const activeTracks = await page.evaluate(() => window.captureAudit.tracks.map(t => ({ kind: t.kind, state: t.readyState, label: t.label })));
  assert.equal(activeTracks.filter(t => t.kind === 'audio' && t.state === 'live').length, 2);
  assert.ok(activeTracks.some(t => t.kind === 'video' && t.state === 'ended'));
  assert.equal(await page.evaluate(() => window.captureAudit.calls.some(x => x.camera)), false);
  await page.waitForTimeout(4000);
  const inbound = await meeting.evaluate(async () => {
    const stats = await window.testCall.receiver.getStats();
    const audio = Array.from(stats.values()).find(s => s.type === 'inbound-rtp' && s.kind === 'audio');
    return { packets: audio?.packetsReceived, energy: audio?.totalAudioEnergy, seconds: audio?.totalSamplesDuration };
  });
  receipt.remoteReceiver = inbound;
  assert.ok(inbound.packets > 0 && inbound.energy > 0, JSON.stringify(inbound));
  await stop.click();
  await page.getByText('Saved on this device', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'View in Library' }).click();
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.captureAudit.tracks.every(t => t.readyState === 'ended')), true);
  // Force one quota failure after a real first save. Keep the only pending Blob
  // until the user explicitly confirms a downloaded copy; never replace it.
  await page.getByRole('button',{name:'Record',exact:true}).click();
  await page.evaluate(() => {
    const native = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(...args) {
      if (this.name === 'files') throw new DOMException('Test quota','QuotaExceededError');
      return native.apply(this,args);
    };
  });
  await page.bringToFront();
  await start.click();
  await stop.waitFor({timeout:10000}).catch(async e => {
    const state = await page.evaluate(() => ({visible:document.body.innerText,calls:window.captureAudit.calls,error:window.captureAudit.error}));
    throw new Error('Second capture did not start: ' + JSON.stringify(state));
  });
  await page.waitForTimeout(1350);
  await stop.click();
  const recover = page.getByRole('button', {name:'Download unsaved audio',exact:true});
  await recover.waitFor();
  assert.equal(await start.isVisible(), false);
  const confirmCopy = page.getByRole('button',{name:'I saved my copy',exact:true});
  assert.equal(await confirmCopy.isVisible(), false);
  const guarded = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
  assert.equal(await guarded(),true);
  const fallbackDownload = page.waitForEvent('download');
  await recover.click();
  assert.equal(await (await fallbackDownload).failure(), null);
  assert.equal(await guarded(),true);
  await confirmCopy.click();
  await start.waitFor();
  assert.equal(await guarded(),false);
  receipt.quotaRecovery = 'only pending audio retained and leave warning active until explicit download acknowledgement';
  assert.deepEqual(uploads, []);
  await context.close();
  context = await openBrowser();
  const reopened = await context.newPage();
  await reopened.addInitScript(() => {
    const OriginalAudio = window.Audio;
    window.verifyPlayback = [];
    window.Audio = class extends OriginalAudio {
      constructor(...args) { super(...args); window.verifyPlayback.push(this); }
    };
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
  });
  await reopened.goto(target);
  await reopened.getByRole('button', { name: 'Library', exact: true }).click();
  const row = reopened.getByRole('button', { name: /[0-9]/ }).first();
  await row.click({ timeout: 10000 });
  const player = reopened.getByTestId('compact-recording-player');
  await player.getByRole('button', { name: /^Play / }).click();
  await reopened.waitForFunction(() => window.verifyPlayback.some(audio => !audio.paused && audio.currentTime > 0.25));
  const downloadLink = reopened.getByRole('button', { name: /^(Share original|Download audio)$/ });
  const downloadPromise = reopened.waitForEvent('download');
  await downloadLink.click();
  const download = await downloadPromise;
  const filename = join(output, download.suggestedFilename());
  await download.saveAs(filename);
  const streams = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_entries','stream=codec_type,codec_name','-of','json',filename])).streams;
  assert.deepEqual(streams.map(s => s.codec_type), ['audio']);
  const pcm = execFileSync('ffmpeg', ['-v','error','-i',filename,'-f','f32le','-ac','1','-ar','16000','pipe:1']);
  function amplitude(hz) {
    const offset = 16000, count = 16000;
    assert.ok(pcm.length >= 4 * (offset + count));
    let re = 0, im = 0;
    for (let i = 0; i < count; i++) {
      const sample = pcm.readFloatLE((i + offset) * 4), angle = 2 * Math.PI * i * hz / 16000;
      re += sample * Math.cos(angle); im += sample * Math.sin(angle);
    }
    return 2 * Math.hypot(re, im) / count;
  }
  const tones = { mic431: amplitude(431), remote883: amplitude(883), control1301: amplitude(1301) };
  for (const level of [tones.mic431, tones.remote883]) assert.ok(level > 0.002 && level > 6 * tones.control1301, JSON.stringify(tones));
  await reopened.screenshot({ path: join(output,'library-playback.png') });
  const negative = await context.newPage();
  await negative.setViewportSize({width:390,height:844});
  // Exercise the UI error paths separately. Only the successful two-source test
  // above qualifies capture and uses actual Chrome display and microphone APIs.
  await negative.addInitScript(() => {
    const devices = navigator.mediaDevices;
    window.micRequests = 0;
    devices.getDisplayMedia = async () => new MediaStream();
    devices.getUserMedia = async () => { window.micRequests++; throw new Error('unexpected'); };
  });
  await negative.goto(target);
  await negative.getByRole('button', { name:'Start recording', exact:true }).click();
  await negative.getByText(/This source shared no meeting audio/).waitFor();
  assert.equal(await negative.evaluate(() => window.micRequests),0);
  assert.equal(await negative.getByRole('button',{name:'Start recording',exact:true}).isEnabled(),true);
  const unsupported = await context.newPage();
  await unsupported.setViewportSize({width:390,height:844});
  await unsupported.addInitScript(() => Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined}));
  await unsupported.goto(target);
  await unsupported.getByText(/not supported|desktop (Chrome|browser)/i).first().waitFor();
  assert.equal(await unsupported.getByRole('button',{name:'Start recording',exact:true}).isDisabled(),true);
  assert.equal(await unsupported.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  await unsupported.screenshot({path:join(output,'narrow-unsupported.png')});
  receipt.narrowFallback = 'simulated missing display capture; actionable notice, disabled, no horizontal overflow';
  receipt.missingAudio = 'simulated empty share; user can immediately retry; microphone was never opened';
  Object.assign(receipt, { status:'PASS', source:'WebRTC receiver in a separate shared tab; generated microphone WAV', tracks: activeTracks,
    codec:streams[0].codec_name, audioStreams:streams.length, tones, bytes:(await readFile(filename)).length,
    released:true, coldReopenPlayback:true, uploads:uploads.length, physicalHeadset:'not exercised' });
} catch (e) {
  receipt.error = String(e);
  throw e;
} finally {
  await writeFile(join(output,'result.json'), JSON.stringify(receipt,null,2));
  await context?.close();
  server.close();
  await rm(temp, { recursive:true, force:true });
}
